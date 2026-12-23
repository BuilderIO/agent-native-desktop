// oxlint-disable effecttsgo/node-builtin-import -- Reads the agent's listing files and stages the saved snapshot in a disposable folder for gh.
import * as NodeCrypto from "node:crypto";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { scanModText } from "@t3tools/shared/modPrivacy";
import { exportManifest, isPng, manifestFile } from "./CommunityManifest.ts";
import type { createGitHubApps } from "./GitHubApps.ts";
import type { createLocalApps } from "./LocalApps.ts";

export const communityCaps = {
  name: 80,
  description: 500,
  recipeBytes: 16 * 1024,
  imageBytes: 512 * 1024,
} as const;

export interface CommunityDraft {
  repo?: string;
  revision?: string;
  name: string;
  description: string;
  icon: string;
  tiles: [string, string];
  recipe: string;
}
export type CommunityListing = CommunityDraft & {
  repo: string;
  revision: string;
  id: string;
  stars: number;
};

export type CommunityErrorCode =
  | "invalid"
  | "too-large"
  | "private"
  | "private-content"
  | "missing"
  | "preview-required"
  | "changed"
  | "busy"
  | "repo-exists"
  | "github"
  | "unauthorized"
  | "unavailable";

// oxlint-disable-next-line effecttsgo/extends-native-error -- thrown across the Electron IPC boundary outside an Effect runtime.
class CommunityAppsError extends Error {
  readonly code: CommunityErrorCode;
  readonly reasons: readonly string[];
  constructor(code: CommunityErrorCode, reasons: readonly string[] = []) {
    const messages: Record<CommunityErrorCode, string> = {
      invalid: "Check the listing details and try again.",
      "too-large": "Reduce the size of the listing files.",
      private: "Private repositories cannot be listed publicly.",
      "private-content": "Remove private information from the listing.",
      missing: "Ask your agent to generate the missing listing files.",
      "preview-required": "Preview the listing before publishing.",
      changed: "The app changed. Reopen the preview before publishing.",
      busy: "This app is already being submitted.",
      "repo-exists": "Choose a new repository name.",
      github:
        reasons[0] === "sign-in"
          ? "Sign in to GitHub with GitHub CLI before publishing."
          : "GitHub could not publish this app. Check repository access and retry.",
      unauthorized: "Sign in to Agent Native to submit your app.",
      unavailable: "Apps & Mods could not accept this request. Try again.",
    };
    super([messages[code], ...reasons].join(" "));
    this.name = "CommunityAppsError";
    this.code = code;
    this.reasons = reasons;
  }
}

export interface CommunityRequest {
  readonly method: "GET" | "POST" | "DELETE";
  readonly path: string;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}
export type CommunityTransport = (
  request: CommunityRequest,
) => Promise<{ readonly status: number; readonly json: unknown }>;
export type CommandRunner = (
  file: "gh" | "git",
  args: readonly string[],
  cwd: string,
) => Promise<string>;

export interface CommunityDeps {
  transport?: CommunityTransport;
  run?: CommandRunner;
  tmp?: () => Promise<string>;
}

const listPath = "/_agent-native/community-apps";
const dataUrl = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/;
const repoName = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const revisionName = /^[a-f0-9]{40}$/;
const slugName = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

const defaultTransport: CommunityTransport = async () => {
  throw new Error("Dispatch is not connected");
};

export const defaultRun: CommandRunner = (file, args, cwd) =>
  new Promise((resolve, reject) => {
    NodeChildProcess.execFile(
      file,
      [...args],
      {
        cwd,
        maxBuffer: 1 << 20,
        timeout: 120000,
        env: {
          ...process.env,
          PATH: [process.env.PATH, "/opt/homebrew/bin", "/usr/local/bin"]
            .filter(Boolean)
            .join(NodePath.delimiter),
          GH_PROMPT_DISABLED: "1",
          GIT_TERMINAL_PROMPT: "0",
        },
      },
      (error, stdout, stderr) =>
        error ? reject(new Error(stderr.trim() || error.message)) : resolve(stdout),
    );
  });

const decodedBytes = (base64: string) =>
  Math.floor((base64.length * 3) / 4) - (base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0);

const validImage = (value: unknown): value is string => {
  if (typeof value !== "string") return false;
  const match = dataUrl.exec(value);
  return !!match && decodedBytes(match[1]!) <= communityCaps.imageBytes;
};

const validText = (name: unknown, description: unknown, recipe: unknown) =>
  typeof name === "string" &&
  name.trim() !== "" &&
  name.length <= communityCaps.name &&
  typeof description === "string" &&
  description.trim() !== "" &&
  description.length <= communityCaps.description &&
  typeof recipe === "string" &&
  Buffer.byteLength(recipe) <= communityCaps.recipeBytes;

function parseListing(value: unknown): CommunityListing | undefined {
  if (!value || typeof value !== "object") return undefined;
  const item = value as Record<string, unknown>;
  const { id, repo, revision, stars, name, description, icon, tiles, recipe } = item;
  if (
    typeof id !== "string" ||
    typeof repo !== "string" ||
    !repoName.test(repo) ||
    typeof revision !== "string" ||
    !revisionName.test(revision) ||
    typeof stars !== "number" ||
    !Number.isFinite(stars) ||
    stars < 0 ||
    !validText(name, description, recipe) ||
    !validImage(icon) ||
    !Array.isArray(tiles) ||
    tiles.length !== 2 ||
    !tiles.every(validImage)
  )
    return undefined;
  return {
    id,
    repo,
    revision,
    stars,
    name: name as string,
    description: description as string,
    icon,
    tiles: [tiles[0] as string, tiles[1] as string],
    recipe: recipe as string,
  };
}

const O_NOFOLLOW = NodeFSP.constants?.O_NOFOLLOW ?? 0;

/** Reads one regular, single-link file in the workspace root without following links. */
async function readRoot(root: string, file: string, limit: number): Promise<Buffer> {
  const path = NodePath.join(root, file);
  const info = await NodeFSP.lstat(path).catch(() => undefined);
  if (!info) throw new CommunityAppsError("missing", [file]);
  if (!info.isFile() || info.nlink !== 1) throw new CommunityAppsError("invalid", [file]);
  if (info.size > limit) throw new CommunityAppsError("too-large", [file]);
  const handle = await NodeFSP.open(
    path,
    NodeFSP.constants.O_RDONLY | O_NOFOLLOW | NodeFSP.constants.O_NONBLOCK,
  );
  try {
    const opened = await handle.stat();
    if (
      !opened.isFile() ||
      opened.ino !== info.ino ||
      opened.dev !== info.dev ||
      opened.size !== info.size
    )
      throw new CommunityAppsError("invalid", [file]);
    const bytes = await handle.readFile();
    if (bytes.length > limit) throw new CommunityAppsError("too-large", [file]);
    return bytes;
  } finally {
    await handle.close();
  }
}

interface Assets {
  draft: CommunityDraft;
  files: ReadonlyArray<readonly [string, Buffer]>;
}

async function readAssets(root: string): Promise<Assets> {
  const listingBytes = await readRoot(root, "listing.json", communityCaps.recipeBytes);
  let listing: unknown;
  try {
    listing = JSON.parse(listingBytes.toString("utf8"));
  } catch {
    throw new CommunityAppsError("invalid", ["listing.json"]);
  }
  const { name, description } = (listing && typeof listing === "object" ? listing : {}) as Record<
    string,
    unknown
  >;
  if (typeof name !== "string" || name.trim() === "")
    throw new CommunityAppsError("invalid", ["name"]);
  if (name.length > communityCaps.name) throw new CommunityAppsError("too-large", ["name"]);
  if (typeof description !== "string" || description.trim() === "")
    throw new CommunityAppsError("invalid", ["description"]);
  if (description.length > communityCaps.description)
    throw new CommunityAppsError("too-large", ["description"]);

  const recipeBytes = await readRoot(root, "app.yaml", communityCaps.recipeBytes);
  let recipe: string;
  try {
    recipe = new TextDecoder("utf-8", { fatal: true }).decode(recipeBytes);
  } catch {
    throw new CommunityAppsError("invalid", ["app.yaml"]);
  }

  const images: Array<readonly [string, Buffer]> = [];
  for (const file of ["icon.png", "tile-1.png", "tile-2.png"]) {
    const bytes = await readRoot(root, file, communityCaps.imageBytes);
    if (!isPng(bytes)) throw new CommunityAppsError("invalid", [file]);
    images.push([file, bytes]);
  }

  const findings = [name, description, recipe].flatMap((text, index) =>
    scanModText(text, ["name", "description", "app.yaml"][index]).blocking.map((item) => item.kind),
  );
  if (findings.length) throw new CommunityAppsError("private-content", [...new Set(findings)]);

  const url = (bytes: Buffer) => `data:image/png;base64,${bytes.toString("base64")}`;
  return {
    draft: {
      name: name.trim(),
      description: description.trim(),
      icon: url(images[0]![1]),
      tiles: [url(images[1]![1]), url(images[2]![1])],
      recipe,
    },
    files: [
      ["listing.json", Buffer.from(JSON.stringify({ name, description }))],
      ["app.yaml", recipeBytes],
      ...images,
    ],
  };
}

export const slugify = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "app";

const hash = (value: unknown) =>
  NodeCrypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");

interface Pending {
  fingerprint: string;
  slug: string;
  draft: CommunityDraft;
  repo?: string;
  revision?: string;
}

export function createCommunityApps(
  apps: ReturnType<typeof createLocalApps>,
  github: Pick<ReturnType<typeof createGitHubApps>, "metadata">,
  deps: CommunityDeps = {},
) {
  const transport = deps.transport ?? defaultTransport;
  const run = deps.run ?? defaultRun;
  const tmp = deps.tmp ?? (() => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "community-app-")));
  const approved = new Map<string, string>();
  const pending = new Map<string, Pending>();
  const running = new Set<string>();

  const send = async (request: CommunityRequest) => {
    let response;
    try {
      response = await transport({
        ...request,
        headers:
          request.method === "POST"
            ? { ...request.headers, "X-Agent-Native-CSRF": "1", "Content-Type": "application/json" }
            : {},
      });
    } catch (error) {
      throw new CommunityAppsError("unavailable", [
        error instanceof Error ? error.message : "Offline",
      ]);
    }
    if (response.status < 200 || response.status >= 300)
      throw new CommunityAppsError(
        response.status === 401 || response.status === 403
          ? "unauthorized"
          : response.status === 400 || response.status === 413
            ? "invalid"
            : "unavailable",
        [
          typeof (response.json as { message?: unknown } | null)?.message === "string"
            ? (response.json as { message: string }).message.slice(0, 300)
            : `HTTP ${response.status}`,
        ],
      );
    return response.json;
  };

  async function inspect(id: string) {
    const entry = (await apps.list()).find((item) => item.id === id);
    if (!entry) throw new CommunityAppsError("missing", ["app"]);
    const meta = await github.metadata(id);
    if (meta?.isPrivate) throw new CommunityAppsError("private", [meta.repo]);
    if (meta && (!repoName.test(meta.repo) || !revisionName.test(meta.revision)))
      throw new CommunityAppsError("invalid", ["repo"]);
    const assets = await readAssets(await apps.workspace(id));
    const draft: CommunityDraft = meta
      ? { repo: meta.repo, revision: meta.revision, ...assets.draft }
      : assets.draft;
    return {
      draft,
      files: assets.files,
      imported: !!meta,
      fingerprint: hash([entry.updatedAt, draft]),
    };
  }

  async function recoverUpload(folder: string, state: Pending) {
    const { slug } = state;
    // A restart can lose the receipt between the push and Store submission.
    // Never push to an existing repository or change its visibility.
    const api = (path: string, query: string) =>
      run("gh", ["api", "--hostname", "github.com", path, "--jq", query], folder)
        .then((value) => value.trim())
        .catch(() => {
          throw new CommunityAppsError("github", [slug]);
        });
    const repo = (await api("user", ".login")) + "/" + slug;
    if (!repoName.test(repo)) throw new CommunityAppsError("github", [slug]);
    const path = "repos/" + repo;
    const [name, visibility] = (await api(path, ".full_name, .visibility")).split(/\s+/);
    if (name?.toLowerCase() !== repo.toLowerCase())
      throw new CommunityAppsError("repo-exists", [slug]);
    if (visibility !== "public") throw new CommunityAppsError("private", [repo]);
    const [revision, remoteTree] = (
      await api(path + "/commits/HEAD", ".sha, .commit.tree.sha")
    ).split(/\s+/);
    const tree = (await run("git", ["write-tree"], folder)).trim();
    if (!revision || !revisionName.test(revision) || !tree || remoteTree !== tree)
      throw new CommunityAppsError("repo-exists", [slug]);
    state.repo = repo;
    state.revision = revision;
  }

  async function snapshotAndPush(
    id: string,
    slug: string,
    state: Pending,
    files: Assets["files"],
    destination?: string,
  ) {
    const parent = await tmp();
    try {
      const folder = await apps.export(id, parent);
      if ((await inspect(id)).fingerprint !== state.fingerprint)
        throw new CommunityAppsError("changed");
      for (const [file, bytes] of files)
        await NodeFSP.writeFile(NodePath.join(folder, file), bytes);
      await NodeFSP.writeFile(
        NodePath.join(folder, manifestFile),
        exportManifest({
          name: state.draft.name,
          description: state.draft.description,
        }),
        {
          flag: "wx",
        },
      );
      await run("gh", ["auth", "status"], folder).catch(() => {
        throw new CommunityAppsError("github", ["sign-in"]);
      });
      const git = (...args: string[]) => run("git", args, folder);
      await git("init", "-q", "-b", "main");
      await git("add", "-A");
      if (!state.repo) {
        let url: string;
        try {
          url = (
            await run("gh", ["repo", "create", destination ?? slug, "--public"], folder)
          ).trim();
        } catch (error) {
          const text = error instanceof Error ? error.message : "";
          if (!/already exists/i.test(text)) throw new CommunityAppsError("github", [slug]);
          return await recoverUpload(folder, state);
        }
        const repo = /github\.com\/([^/\s]+\/[^/\s]+?)(?:\.git)?\s*$/.exec(url)?.[1];
        if (!repo || !repoName.test(repo) || (destination && destination !== repo))
          throw new CommunityAppsError("github", ["repo"]);
        state.repo = repo;
      }
      if (destination && destination !== state.repo) throw new CommunityAppsError("changed");
      const visibility = (
        await run(
          "gh",
          ["repo", "view", state.repo, "--json", "isPrivate", "-q", ".isPrivate"],
          folder,
        )
      ).trim();
      if (visibility !== "false") throw new CommunityAppsError("private", [state.repo]);
      await git(
        "-c",
        "user.name=Agent Native",
        "-c",
        "user.email=noreply@users.noreply.github.com",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-q",
        "-m",
        "Publish app",
      );
      const revision = (await git("rev-parse", "HEAD")).trim();
      await git("remote", "add", "origin", `https://github.com/${state.repo}.git`);
      await git(
        "-c",
        "credential.helper=",
        "-c",
        "credential.helper=!gh auth git-credential",
        "push",
        "origin",
        "HEAD:main",
      ).catch(() => {
        throw new CommunityAppsError("github", ["push"]);
      });
      state.revision = revision;
    } finally {
      await NodeFSP.rm(parent, { recursive: true, force: true });
    }
  }

  return {
    async list(): Promise<CommunityListing[]> {
      const body = await send({ method: "GET", path: listPath });
      const items = (body as { apps?: unknown } | null)?.apps;
      return Array.isArray(items)
        ? items.flatMap((item) => {
            const listing = parseListing(item);
            return listing ? [listing] : [];
          })
        : [];
    },

    async preview(id: string): Promise<CommunityDraft> {
      const { draft, fingerprint } = await inspect(id);
      approved.set(id, fingerprint);
      return draft;
    },

    async publish(
      id: string,
      slug?: string,
      target?: { account: string; repo: string },
    ): Promise<{ repo: string; status: "pending" }> {
      if (running.has(id)) throw new CommunityAppsError("busy");
      running.add(id);
      try {
        const expected = approved.get(id);
        if (!expected) throw new CommunityAppsError("preview-required");
        const saved = pending.get(id);
        const retry = slug && slug !== saved?.slug ? undefined : saved;
        if (retry?.revision && retry.fingerprint !== expected)
          throw new CommunityAppsError("changed");
        let draft: CommunityDraft;
        if (retry?.revision && retry.repo) {
          draft = { ...retry.draft, repo: retry.repo, revision: retry.revision };
        } else {
          const current = await inspect(id);
          if (current.fingerprint !== expected) throw new CommunityAppsError("changed");
          if (current.imported) {
            draft = current.draft;
          } else {
            const chosen = slug ?? retry?.slug ?? slugify(current.draft.name);
            if (!slugName.test(chosen) || chosen.endsWith(".git") || /^\.+$/.test(chosen))
              throw new CommunityAppsError("invalid", ["slug"]);
            const state: Pending =
              retry && retry.slug === chosen
                ? retry
                : { slug: chosen, draft: current.draft, fingerprint: expected };
            state.fingerprint = expected;
            state.draft = current.draft;
            pending.set(id, state);
            await snapshotAndPush(id, chosen, state, current.files, target?.repo);
            draft = { ...current.draft, repo: state.repo!, revision: state.revision! };
          }
        }
        if (target && draft.repo !== target.repo) throw new CommunityAppsError("changed");
        const body = await send({
          method: "POST",
          path: listPath,
          body: draft,
          ...(target ? { headers: { "X-Agent-Native-Store-Account": target.account } } : {}),
        });
        if ((body as { status?: unknown } | null)?.status !== "pending")
          throw new CommunityAppsError("unavailable", ["response"]);
        pending.delete(id);
        approved.delete(id);
        return { repo: draft.repo!, status: "pending" };
      } finally {
        running.delete(id);
      }
    },
  };
}
