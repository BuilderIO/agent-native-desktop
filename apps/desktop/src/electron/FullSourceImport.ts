// oxlint-disable effecttsgo/node-builtin-import -- A reviewed ZIP is staged in a private folder and the an-mod CLI runs as a separate process.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { limits } from "../../../../agent-native/upstream/packages/mods/src/modArchive.ts";
import { inspectModPatch } from "../../../../agent-native/upstream/packages/mods/desktop/modSafety.ts";
import { cliEnvironment } from "./CliApps.ts";
import type { CommunityModOrigin } from "./CommunitySafety.ts";
import {
  fetchFile,
  parseJson,
  parseModUrl,
  rawUrl,
  readModZip,
  type Fetcher,
} from "./ModGitHubSource.ts";

/**
 * A mod that edits any file of any app is not applied here. Desktop only reads the package,
 * pins exactly what the person reviewed and hands it to the an-mod CLI in a separate process,
 * after the person confirms. The CLI clones the app into its own folder and applies the change.
 */
export interface FullSourceReview {
  readonly reviewId: string;
  /** The app's GitHub repository, from the package's own target. It is the app's identity. */
  readonly repo: string;
  readonly app: string;
  readonly title: string;
  readonly summary: string;
  readonly author?: string;
  readonly files: readonly string[];
  /** sha256 of changes.patch. The CLI refuses a package whose patch differs. */
  readonly patchSha: string;
  /** What the CLI's own checks may refuse or want the person to know. Informational only. */
  readonly notes: readonly string[];
  readonly source: { readonly repo: string; readonly url: string };
}

export type FullSourceOutcome =
  | { readonly outcome: "opened"; readonly folder: string }
  | { readonly outcome: "source"; readonly folder: string }
  | { readonly outcome: "cancelled" };

type Exec = (
  file: string,
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeout: number; maxBuffer: number },
) => Promise<{ stdout: string }>;

export interface FullSourceDeps {
  readonly fetcher?: Fetcher;
  readonly checkRevoked: (patch: string, origin: CommunityModOrigin) => Promise<void>;
  readonly exec?: Exec;
  readonly home?: string;
  readonly tmp?: string;
}

interface Staged {
  readonly review: FullSourceReview;
  readonly patch: string;
  readonly hosts: readonly string[];
  /** A ZIP is held in memory and written only after the person confirms. */
  readonly zip?: Buffer;
  /** A GitHub link is already pinned to the reviewed commit. */
  readonly link?: string;
}

const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const commitName = /^[a-f0-9]{40}$/;
const ownerName = /^[a-z\d](?:[a-z\d-]{0,38})$/i;
const repoName = /^[\w.-]{1,100}$/;
const hostName = /^[a-z0-9.-]{1,253}(?::\d{1,5})?$/i;
const unsafeText = /[\p{Cc}\p{Bidi_Control}\uFFFD]/u;
const maxStaged = 16;
const runLimitMs = 30 * 60_000;
const notPortable =
  "Only mods made with an-mod share can change a whole app. Make the ZIP or GitHub folder with an-mod share.";

/** The package is not one `an-mod share` writes, so this route has nothing to add to the earlier error. */
// oxlint-disable-next-line effecttsgo/extends-native-error -- thrown across the Electron IPC boundary outside an Effect runtime.
export class NotFullSourceError extends Error {
  constructor() {
    super(notPortable);
    this.name = "NotFullSourceError";
  }
}

const plain = (value: unknown, max: number) =>
  typeof value === "string" && value.trim() !== "" && value.length <= max && !unsafeText.test(value)
    ? value.trim()
    : undefined;

// Only the result line matters. A clone or build can print far more than a buffer should hold,
// so the child's other output is dropped rather than allowed to stop it.
const defaultExec: Exec = (file, args, options) =>
  new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn(file, [...args], {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "ignore"],
      timeout: options.timeout,
    });
    const chunks: Buffer[] = [];
    let size = 0;
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= options.maxBuffer) chunks.push(chunk);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      const stdout = Buffer.concat(chunks).toString("utf8");
      if (code === 0 && size <= options.maxBuffer) resolve({ stdout });
      else reject(Object.assign(new Error(`an-mod exited with ${code}`), { stdout }));
    });
  });

/** The text an error from the CLI shows. Only its own `error` field, short and without control characters. */
function cliError(error: unknown) {
  const out = (error as { stdout?: unknown } | null)?.stdout;
  try {
    const message = (JSON.parse(typeof out === "string" ? out : "") as { error?: unknown }).error;
    if (typeof message === "string" && message.trim()) {
      const text = message
        .replace(/[\p{Cc}\p{Bidi_Control}]+/gu, " ")
        .trim()
        .slice(0, 300);
      return /expect-patch/.test(text)
        ? "The an-mod command line tool does not support this yet. Try again after it updates."
        : text;
    }
  } catch {
    // Not JSON: fall through to the general message.
  }
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT"
    ? "Install Node.js 22.18 or newer, then try again."
    : "Could not prepare this app. Check that Node.js 22.18 or newer, Git and a network connection are available.";
}

function describe(manifestBytes: Buffer, patchBytes: Buffer) {
  const manifest = parseJson(manifestBytes) as Record<string, unknown> | null;
  const metadata = manifest?.metadata as { networkHosts?: unknown } | undefined;
  const hosts = metadata?.networkHosts ?? [];
  const app = manifest?.app;
  const target = manifest?.target as { repo?: unknown; subdir?: unknown } | undefined;
  const [owner, name, ...extra] = typeof target?.repo === "string" ? target.repo.split("/") : [];
  const title = plain(manifest?.title, 120);
  const summary = plain(manifest?.summary, 600);
  const author = plain(manifest?.author, 80);
  if (
    manifest?.schemaVersion !== 2 ||
    manifest.kind !== "source" ||
    typeof app !== "string" ||
    !slug.test(app) ||
    typeof manifest.id !== "string" ||
    !slug.test(manifest.id) ||
    target?.subdir !== "." ||
    !owner ||
    !name ||
    extra.length ||
    !ownerName.test(owner) ||
    !repoName.test(name) ||
    name === "." ||
    name === ".." ||
    name.includes("..") ||
    !title ||
    !summary ||
    !Array.isArray(hosts) ||
    !hosts.every((host) => typeof host === "string" && hostName.test(host))
  )
    throw new NotFullSourceError();
  let patch: string;
  try {
    patch = new TextDecoder("utf-8", { fatal: true }).decode(patchBytes);
  } catch {
    throw new NotFullSourceError();
  }
  const found = inspectModPatch(patch, hosts as string[]);
  if (!found.files.length) throw new Error("This mod does not change any files.");
  return {
    patch,
    hosts: hosts as string[],
    repo: `${owner}/${name}`,
    app,
    title,
    summary,
    ...(author ? { author } : {}),
    files: found.files,
    patchSha: NodeCrypto.hash("sha256", patch),
    notes: [...found.blocked, ...found.warnings].map((note) => note.slice(0, 200)).slice(0, 12),
  };
}

export function createFullSourceImports(deps: FullSourceDeps) {
  const fetcher = deps.fetcher ?? fetch;
  const exec = deps.exec ?? defaultExec;
  const staged = new Map<string, Staged>();
  let running = false;

  function stage(
    parts: ReturnType<typeof describe>,
    source: FullSourceReview["source"],
    extra: { zip?: Buffer; link?: string },
  ) {
    const reviewId = NodeCrypto.randomBytes(16).toString("hex");
    const { patch, hosts, ...shown } = parts;
    const review: FullSourceReview = { reviewId, ...shown, source };
    staged.set(reviewId, { review, patch, hosts, ...extra });
    // The oldest review is dropped first, so a long session never grows without bound.
    for (const key of staged.keys()) {
      if (staged.size <= maxStaged) break;
      staged.delete(key);
    }
    return review;
  }

  async function revoked(item: Staged) {
    await deps.checkRevoked(item.patch, {
      sha: item.review.patchSha,
      title: item.review.title,
      hosts: item.hosts,
    });
  }

  async function resolveCommit(owner: string, repo: string, ref: string) {
    if (commitName.test(ref)) return ref;
    const response = await fetcher(
      `https://api.github.com/repos/${owner}/${repo}/commits/${encodeURIComponent(ref)}`,
      {
        headers: { Accept: "application/vnd.github.sha", "X-GitHub-Api-Version": "2022-11-28" },
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      },
    ).catch(() => {
      throw new Error("Could not reach GitHub. Check your connection and try again.");
    });
    if (response.status === 404 || response.status === 422) return undefined;
    if (!response.ok) throw new Error("GitHub did not return this mod. Try again later.");
    const commit = (await response.text()).trim();
    return commitName.test(commit) ? commit : undefined;
  }

  return {
    /** A ZIP made by `an-mod share`. */
    async fromZip(bytes: Buffer) {
      const files = readModZip(bytes);
      const manifest = files.get("mod.json");
      const patch = files.get("changes.patch");
      if (!manifest || !patch) throw new NotFullSourceError();
      const parts = describe(manifest, patch);
      const item = stage(parts, { repo: "", url: "" }, { zip: bytes });
      await revoked(staged.get(item.reviewId)!);
      return item;
    },

    /** A GitHub folder made by `an-mod share`, pinned to the commit that was read. */
    async fromLink(input: string) {
      if (process.argv.includes("--agent-native-desktop-smoke"))
        throw new Error("Importing from GitHub is disabled during desktop smoke tests.");
      const location = parseModUrl(input);
      if (location.file && location.file !== "mod.json") throw new NotFullSourceError();
      for (const { ref, dir } of location.candidates) {
        const commit = await resolveCommit(location.owner, location.repo, ref);
        if (!commit) continue;
        const base = (name: string) =>
          rawUrl(location.owner, location.repo, commit, [dir, name].filter(Boolean).join("/"));
        const manifest = await fetchFile(fetcher, base("mod.json"), limits["mod.json"]);
        if (!manifest) continue;
        const patch = await fetchFile(fetcher, base("changes.patch"), limits["changes.patch"]);
        if (!patch) throw new Error("This mod is incomplete: changes.patch is missing.");
        if (!(await fetchFile(fetcher, base("README.md"), limits["README.md"])))
          throw new Error("This mod is incomplete: README.md is missing.");
        const url =
          `https://github.com/${location.owner}/${location.repo}/tree/${commit}` +
          (dir ? "/" + dir : "");
        const item = stage(
          describe(manifest, patch),
          { repo: location.owner + "/" + location.repo, url },
          { link: url },
        );
        await revoked(staged.get(item.reviewId)!);
        return item;
      }
      throw new Error(
        "No mod found at this link. Link to the folder that contains mod.json, or to the repository if it is at the top.",
      );
    },

    /**
     * Runs the reviewed package through an-mod once `confirm` agrees. Desktop never applies the patch
     * or builds anything. Each app and patch gets its own new folder, so no existing app is touched.
     */
    async run(
      reviewId: string,
      confirm: (review: FullSourceReview) => Promise<boolean>,
    ): Promise<FullSourceOutcome> {
      const item = staged.get(reviewId);
      if (!item) throw new Error("Review this mod again.");
      if (running) throw new Error("Another mod is being prepared. Wait for it to finish.");
      running = true;
      try {
        const { review } = item;
        await revoked(item);
        if (!(await confirm(review))) return { outcome: "cancelled" };
        const home = await NodeFSP.realpath(
          deps.home ?? (process.env.AGENT_NATIVE_PROFILE_ROOT || NodeOS.homedir()),
        );
        const parent = NodePath.join(home, "Agent Native Source");
        await NodeFSP.mkdir(parent, { recursive: true });
        const dir = NodePath.join(
          parent,
          `${review.repo.replace("/", "-")}-${review.patchSha.slice(0, 12)}`,
        );
        const existing = await NodeFSP.lstat(dir).catch(() => undefined);
        if (existing && (!existing.isDirectory() || existing.isSymbolicLink()))
          throw new Error("A file is already where this app would be saved.");
        if (!existing) await NodeFSP.mkdir(dir);
        if ((await NodeFSP.realpath(dir)) !== dir)
          throw new Error("A link is already where this app would be saved.");
        await using staging = await NodeFSP.mkdtempDisposable(
          NodePath.join(deps.tmp ?? NodeOS.tmpdir(), "full-source-"),
        );
        const cwd = NodePath.join(staging.path, "run");
        await NodeFSP.mkdir(cwd, { mode: 0o700 });
        let reference = item.link;
        if (item.zip) {
          const folder = NodePath.join(staging.path, "zip");
          await NodeFSP.mkdir(folder, { mode: 0o700 });
          reference = NodePath.join(folder, "mod.zip");
          await NodeFSP.writeFile(reference, item.zip, { flag: "wx", mode: 0o600 });
        }
        if (!reference) throw new Error("Review this mod again.");
        let result: unknown;
        try {
          const { stdout } = await exec(
            "npx",
            [
              "--yes",
              "an-mod@latest",
              review.repo,
              reference,
              "--expect-patch",
              review.patchSha,
              "--dir",
              dir,
              "--yes",
              "--json",
            ],
            { cwd, env: cliEnvironment(home), timeout: runLimitMs, maxBuffer: 1 << 20 },
          );
          result = JSON.parse(stdout);
        } catch (error) {
          throw new Error(cliError(error), { cause: error });
        }
        const { state, root, source } = (result ?? {}) as Record<string, unknown>;
        if (state !== "started" && state !== "source_ready")
          throw new Error("Could not prepare this app. Open the folder to check it.");
        // Only a folder the CLI created inside the new folder is ever shown to the person.
        const reported = typeof source === "string" ? source : root;
        const real =
          typeof reported === "string" && NodePath.isAbsolute(reported)
            ? await NodeFSP.realpath(reported).catch(() => undefined)
            : undefined;
        const folder = real?.startsWith(dir + NodePath.sep) || real === dir ? real : dir;
        return state === "started" ? { outcome: "opened", folder } : { outcome: "source", folder };
      } finally {
        running = false;
      }
    },

    dispose() {
      staged.clear();
    },
  };
}
