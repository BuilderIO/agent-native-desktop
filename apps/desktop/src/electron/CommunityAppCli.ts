// oxlint-disable effecttsgo/node-builtin-import -- Hands pinned public GitHub app installs to the an-mod CLI in a separate process.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { isValidCommunityRepo, isValidCommunityRevision } from "./CommunityApps.ts";
import { parseRepo } from "./GitHubApps.ts";

export interface CommunityAppCliTarget {
  readonly repo: string;
  readonly owner: string;
  readonly name: string;
  readonly revision: string;
  readonly trustNote: string;
}

export type CommunityAppCliOutcome =
  | { readonly outcome: "opened"; readonly folder: string; readonly revision: string }
  | { readonly outcome: "source"; readonly folder: string; readonly revision: string }
  | { readonly outcome: "cancelled"; readonly revision: string };

type Exec = (
  file: string,
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeout: number; maxBuffer: number },
) => Promise<{ stdout: string }>;

type Fetcher = (
  input: string,
  init: RequestInit,
) => Promise<Pick<Response, "ok" | "status" | "text">>;

export interface CommunityAppCliDeps {
  readonly checkRevoked: (revision: string) => Promise<void>;
  readonly env?: (home: string) => NodeJS.ProcessEnv;
  readonly exec?: Exec;
  readonly fetcher?: Fetcher;
  readonly home?: string;
  readonly tmp?: string;
}

const runLimitMs = 30 * 60_000;

const defaultExec: Exec = (file, args, options) =>
  NodeUtil.promisify(NodeChildProcess.execFile)(file, [...args], options);

const defaultEnv = (home: string): NodeJS.ProcessEnv => ({
  ...process.env,
  HOME: home,
  PATH: [process.env.PATH, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"]
    .filter(Boolean)
    .join(NodePath.delimiter),
  GIT_TERMINAL_PROMPT: "0",
});

export function communityAppTrustNote(owner: string) {
  return `Only install if you trust @${owner}. This code hasn’t been independently reviewed. Community code can change any part of the app. It could read your files, run commands or send data over the internet.`;
}

function cliError(error: unknown) {
  const out = (error as { stdout?: unknown } | null)?.stdout;
  try {
    const message = (JSON.parse(typeof out === "string" ? out : "") as { error?: unknown }).error;
    if (typeof message === "string" && message.trim())
      return message
        .replace(/[\p{Cc}\p{Bidi_Control}]+/gu, " ")
        .trim()
        .slice(0, 300);
  } catch {
    // Not JSON: fall through to the general message.
  }
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT"
    ? "Install Node.js 22.18 or newer, then try again."
    : "Could not prepare this app. Check that Node.js 22.18 or newer, Git and a network connection are available.";
}

/**
 * Hands an arbitrary public GitHub repository install to `an-mod app owner/repo@<sha> --dir <parent> --yes --json`.
 * Pins HEAD to an exact 40-character SHA when unpinned, checks revocations before confirmation and
 * again before execution, and requires explicit confirmation before any repository code runs.
 */
export function createCommunityAppCli(deps: CommunityAppCliDeps) {
  const exec = deps.exec ?? defaultExec;
  const fetcher = deps.fetcher ?? fetch;
  const buildEnv = deps.env ?? defaultEnv;
  let running = false;

  async function resolvePin(repo: string, revision?: string): Promise<string> {
    if (revision !== undefined) {
      if (!isValidCommunityRevision(revision))
        throw new Error("Pin the install to the full 40-character commit.");
      return revision;
    }
    const [owner, name] = repo.split("/") as [string, string];
    const response = await fetcher(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/commits/HEAD`,
      {
        headers: { Accept: "application/vnd.github.sha", "X-GitHub-Api-Version": "2022-11-28" },
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      },
    ).catch(() => {
      throw new Error("Could not reach GitHub. Check your connection and try again.");
    });
    if (response.status === 404 || response.status === 422)
      throw new Error("Could not find a public commit for this repository on GitHub.");
    if (!response.ok) throw new Error("GitHub did not return this repository. Try again later.");
    const sha = (await response.text()).trim();
    if (!isValidCommunityRevision(sha))
      throw new Error("GitHub did not return a valid commit SHA.");
    return sha;
  }

  return {
    async install(
      repoInput: string,
      options: {
        readonly revision?: string;
        readonly name?: string;
        readonly confirm: (target: CommunityAppCliTarget) => Promise<boolean>;
      },
    ): Promise<CommunityAppCliOutcome> {
      const repo = parseRepo(repoInput);
      if (!isValidCommunityRepo(repo))
        throw new Error("Enter a GitHub repository as owner/name or a github.com URL.");
      const [owner, repoShort] = repo.split("/") as [string, string];
      const revision = await resolvePin(repo, options.revision);
      await deps.checkRevoked(revision);
      if (running) throw new Error("Another app is being prepared. Wait for it to finish.");
      running = true;
      try {
        const target: CommunityAppCliTarget = {
          repo,
          owner,
          name: options.name?.trim() || repoShort,
          revision,
          trustNote: communityAppTrustNote(owner),
        };
        if (!(await options.confirm(target))) return { outcome: "cancelled", revision };
        // Re-check revocations right before spawning the CLI so a withdrawal during prompt aborts.
        await deps.checkRevoked(revision);
        const home = await NodeFSP.realpath(
          deps.home ?? (process.env.AGENT_NATIVE_PROFILE_ROOT || NodeOS.homedir()),
        );
        const parent = NodePath.join(home, "Agent Native Source");
        await NodeFSP.mkdir(parent, { recursive: true });
        if ((await NodeFSP.realpath(parent)) !== parent)
          throw new Error("A link is already where this app would be saved.");
        await using staging = await NodeFSP.mkdtempDisposable(
          NodePath.join(deps.tmp ?? NodeOS.tmpdir(), "community-app-cli-"),
        );
        let result: unknown;
        try {
          const { stdout } = await exec(
            "npx",
            [
              "--yes",
              "an-mod@latest",
              "app",
              `${repo}@${revision}`,
              "--dir",
              parent,
              "--yes",
              "--json",
            ],
            { cwd: staging.path, env: buildEnv(home), timeout: runLimitMs, maxBuffer: 1 << 20 },
          );
          result = JSON.parse(stdout);
        } catch (error) {
          throw new Error(cliError(error), { cause: error });
        }
        const { state, root, source } = (result ?? {}) as Record<string, unknown>;
        if (state !== "started" && state !== "source_ready")
          throw new Error("Could not prepare this app. Open the folder to check it.");
        const reported = typeof source === "string" ? source : root;
        const real =
          typeof reported === "string" && NodePath.isAbsolute(reported)
            ? await NodeFSP.realpath(reported).catch(() => undefined)
            : undefined;
        const folder = real?.startsWith(parent + NodePath.sep) || real === parent ? real : parent;
        return state === "started"
          ? { outcome: "opened", folder, revision }
          : { outcome: "source", folder, revision };
      } finally {
        running = false;
      }
    },
  };
}
