// oxlint-disable effecttsgo/node-builtin-import -- Reads the agent's listing files and stages the saved snapshot in a disposable folder for gh.
import * as NodeCrypto from "node:crypto";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { scanModText } from "@t3tools/shared/modPrivacy";
import { exportManifest, isPng, manifestFile } from "./CommunityManifest.ts";
import type {
  createGitHubApps,
  GitHubRevocationCheckResult,
  GitHubRevocationOptions,
} from "./GitHubApps.ts";
import type { createLocalApps } from "./LocalApps.ts";

export const communityCaps = {
  name: 80,
  description: 500,
  recipeBytes: 16 * 1024,
  imageBytes: 512 * 1024,
  reason: 500,
  listingId: 100,
} as const;

export const communityAppListingPrompt =
  "Prepare the listing assets for this app locally. Write a specific 2-3 sentence plain-language description (500 characters max: state the concrete user outcome, what the app does, and any limit; avoid vague marketing or internal jargon like draft, preview, or patch). Refine these files in place when the user requests changes. Write listing.json last each time. Do not push, deploy or change the app. Write listing.json with name (1-80 characters, matching app.json) and description (500 max), app.yaml with the build and verification steps (16 KiB max), icon.png, tile-1.png and tile-2.png (PNG, each under 512 KiB, stripped of metadata chunks such as tEXt, iTXt, zTXt, eXIf, iCCP, and tIME). For icon.png, use actual art from upstream when available and license-compatible, or create a clear original new icon that reads crisply at 32px. For tile-1.png and tile-2.png, capture two distinct, real screenshots of the running saved app using only synthetic data in an isolated local session and verify both PNGs at card size (~280-320px wide) so layout and text stay legible. Never draw fake mockups, placeholder cards, or solid-color images, and never use personal data, emails, local paths, or existing browser profiles. If you cannot verify the images, stop and ask. Do not sign in, submit, upload, or publish anything. Call app_open_publish_app again to verify all files and open the listing for review.";

export interface CommunityDraft {
  repo?: string;
  revision?: string;
  name: string;
  description: string;
  icon: string;
  tiles: [string, string];
  recipe: string;
}
export type CommunityListing = {
  id: string;
  repo: string;
  revision: string;
  stars: number;
  featured?: boolean;
  name: string;
  description: string;
  icon: string;
  tiles: string[];
  recipe: string;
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
  | "revoked-update"
  | "revoked"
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
      "revoked-update": "This app update was blocked for safety.",
      revoked: "This app revision was blocked and can’t be installed.",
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
  /** App data folder where the last validated public app withdrawal list is cached atomically. */
  cacheDir?: string;
}

const listPath = "/_agent-native/community-apps";
const revocationCacheName = "community-app-revocations.json";
const maxRevocationCacheBytes = 4 * 1024 * 1024;
const dataUrl = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/;
const repoName = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const revisionName = /^[a-f0-9]{40}$/;
const revocationToken = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const slugName = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const controlChars = /[\p{Cc}\p{Bidi_Control}\uFFFD]/u;
export const validListingText = (value: unknown, max: number): value is string =>
  typeof value === "string" && !!value.trim() && value.length <= max && !controlChars.test(value);
export const validListingId = (value: unknown): value is string =>
  validListingText(value, communityCaps.listingId) && value === value.trim();
export function publicListing(item: Record<string, unknown>) {
  return (
    (item.status === undefined || item.status === "approved") &&
    !item.withdrawn &&
    !item.blocked &&
    !item.revoked
  );
}

export const isValidCommunityRepo = (value: unknown): value is string =>
  typeof value === "string" &&
  repoName.test(value) &&
  !value.endsWith("/.") &&
  !value.includes("..") &&
  !/-\/|^[^/]*--|\.git$/i.test(value);

export const isValidCommunityRevision = (value: unknown): value is string =>
  typeof value === "string" && revisionName.test(value);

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

export const validImage = (value: unknown): value is string => {
  if (typeof value !== "string" || value.length > Math.ceil(communityCaps.imageBytes / 3) * 4 + 22)
    return false;
  const match = dataUrl.exec(value);
  return !!match && decodedBytes(match[1]!) <= communityCaps.imageBytes;
};

const validOptionalText = (value: unknown, max: number) =>
  value === undefined || value === null || (typeof value === "string" && value.length <= max);

const validOptionalRecipe = (value: unknown) =>
  value === undefined ||
  value === null ||
  (typeof value === "string" && Buffer.byteLength(value) <= communityCaps.recipeBytes);

const validOptionalIcon = (value: unknown) =>
  value === undefined || value === null || value === "" || validImage(value);

const validOptionalTiles = (value: unknown): value is string[] | undefined | null =>
  value === undefined ||
  value === null ||
  (Array.isArray(value) && value.length <= 2 && value.every(validImage));

function parseListing(value: unknown): CommunityListing | undefined {
  if (!value || typeof value !== "object") return undefined;
  const item = value as Record<string, unknown>;
  const { id, repo, revision, stars, name, description, icon, tiles, recipe } = item;
  if (
    !publicListing(item) ||
    !validListingId(id) ||
    !isValidCommunityRepo(repo) ||
    !isValidCommunityRevision(revision)
  )
    return undefined;
  const parsedStars = stars === undefined || stars === null ? 0 : stars;
  if (typeof parsedStars !== "number" || !Number.isFinite(parsedStars) || parsedStars < 0)
    return undefined;
  const fallbackName = repo.split("/")[1]!.slice(0, communityCaps.name);
  const parsedName = name === undefined || name === null ? fallbackName : name;
  if (
    typeof parsedName !== "string" ||
    parsedName.trim() === "" ||
    parsedName.length > communityCaps.name ||
    controlChars.test(parsedName) ||
    !validOptionalText(description, communityCaps.description) ||
    (typeof description === "string" && controlChars.test(description.replaceAll(/\r?\n/g, ""))) ||
    !validOptionalRecipe(recipe) ||
    !validOptionalIcon(icon) ||
    !validOptionalTiles(tiles)
  )
    return undefined;
  return {
    id,
    repo,
    revision,
    stars: parsedStars,
    ...(item.featured === true && { featured: true }),
    name: parsedName.trim(),
    description: typeof description === "string" ? description : "",
    icon: typeof icon === "string" ? icon : "",
    tiles: Array.isArray(tiles) ? tiles : [],
    recipe: typeof recipe === "string" ? recipe : "",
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
    if (meta && (!isValidCommunityRepo(meta.repo) || !revisionName.test(meta.revision)))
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
    if (!isValidCommunityRepo(repo)) throw new CommunityAppsError("github", [slug]);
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
        if (!repo || !isValidCommunityRepo(repo) || (destination && destination !== repo))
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

  const revocationFailed = "Could not check for blocked apps. Check your connection and try again.";
  const cacheFile = deps.cacheDir ? NodePath.join(deps.cacheDir, revocationCacheName) : undefined;
  let lastRevoked: Set<string> | undefined;
  let freshUntil = 0;
  let requestNumber = 0;
  let appliedRequest = 0;
  let opening: Promise<Set<string> | undefined> | undefined;
  let cacheQueue: Promise<unknown> = Promise.resolve();

  const parseRevocationList = (value: unknown): Set<string> | undefined => {
    const items = (value as { revoked?: unknown } | null)?.revoked;
    if (
      !Array.isArray(items) ||
      !items.every((entry) => typeof entry === "string" && revocationToken.test(entry))
    )
      return undefined;
    return new Set(items.map((entry) => entry.toLowerCase()));
  };

  function persistRevocations(blocked: ReadonlySet<string>): Promise<void> {
    if (!cacheFile) return Promise.resolve();
    const payload = JSON.stringify({ revoked: [...blocked] });
    const next = cacheQueue.then(async () => {
      const dir = NodePath.dirname(cacheFile);
      await NodeFSP.mkdir(dir, { recursive: true, mode: 0o700 });
      if (!(await NodeFSP.lstat(dir)).isDirectory()) return;
      const temp = NodePath.join(dir, `.${revocationCacheName}.${NodeCrypto.randomUUID()}.tmp`);
      try {
        await NodeFSP.writeFile(temp, payload, { flag: "wx", mode: 0o600 });
        await NodeFSP.rename(temp, cacheFile);
      } catch (error) {
        await NodeFSP.rm(temp, { force: true }).catch(() => {});
        throw error;
      }
    });
    cacheQueue = next.catch(() => {});
    return next;
  }

  async function readCachedRevocations(): Promise<Set<string> | undefined> {
    if (!cacheFile) return undefined;
    await cacheQueue;
    const info = await NodeFSP.lstat(cacheFile).catch(() => undefined);
    if (!info?.isFile() || info.nlink !== 1 || info.size > maxRevocationCacheBytes)
      return undefined;
    let handle: NodeFSP.FileHandle;
    try {
      handle = await NodeFSP.open(
        cacheFile,
        (NodeFSP.constants?.O_RDONLY ?? 0) | O_NOFOLLOW | (NodeFSP.constants?.O_NONBLOCK ?? 0),
      );
    } catch {
      return undefined;
    }
    try {
      const opened = await handle.stat();
      if (
        !opened.isFile() ||
        opened.ino !== info.ino ||
        opened.dev !== info.dev ||
        opened.size !== info.size
      )
        return undefined;
      const bytes = await handle.readFile();
      if (bytes.length > maxRevocationCacheBytes) return undefined;
      return parseRevocationList(JSON.parse(bytes.toString("utf8")));
    } catch {
      return undefined;
    } finally {
      await handle.close();
    }
  }

  async function revocations(): Promise<Set<string>> {
    const request = ++requestNumber;
    let body: unknown;
    try {
      body = await send({ method: "GET", path: listPath + "/revocations" });
    } catch {
      throw new CommunityAppsError("unavailable", [revocationFailed]);
    }
    const blocked = parseRevocationList(body);
    if (!blocked) throw new CommunityAppsError("unavailable", [revocationFailed]);
    // A slow background request must not overwrite a newer check made at confirmation.
    if (request < appliedRequest && lastRevoked) return lastRevoked;
    appliedRequest = request;
    lastRevoked = blocked;
    freshUntil = performance.now() + 3 * 60_000;
    // Best effort: the fresh list still gates this operation when the cache write fails.
    await persistRevocations(blocked).catch(() => {});
    return lastRevoked;
  }

  // All opens share one deadline. After it expires the same settled promise serves
  // subsequent opens until the underlying fetch updates the cache or fails.
  function forOpen() {
    if (lastRevoked && performance.now() < freshUntil) return lastRevoked;
    if (!opening) {
      opening = new Promise<Set<string> | undefined>((resolve) => {
        // oxlint-disable-next-line effecttsgo/global-timers -- Bound the wait, not the background refresh.
        const timer = setTimeout(() => resolve(undefined), 2_000);
        void revocations()
          .then(resolve, () => resolve(undefined))
          .finally(() => {
            clearTimeout(timer);
            opening = undefined;
          });
      });
    }
    return opening;
  }

  async function checkRevoked(
    revision: string,
    options: GitHubRevocationOptions = {},
  ): Promise<GitHubRevocationCheckResult> {
    if (!revocationToken.test(revision))
      throw new CommunityAppsError("invalid", ["Pin the install to the full 40-character commit."]);
    const normalized = revision.toLowerCase();
    let blocked: Set<string> | undefined;
    if (options.mode === "document") blocked = lastRevoked;
    else if (options.mode === "open") blocked = await forOpen();
    else {
      try {
        blocked = await revocations();
      } catch (error) {
        if (
          options.failClosed !== false ||
          !(error instanceof CommunityAppsError) ||
          error.code !== "unavailable"
        )
          throw error;
      }
    }
    const known = blocked ?? lastRevoked ?? (await readCachedRevocations());
    if (known?.has(normalized))
      throw new CommunityAppsError(
        options.updateFrom && !known.has(options.updateFrom.toLowerCase())
          ? "revoked-update"
          : "revoked",
      );
    return { skipped: !blocked, usedCache: !blocked && known !== undefined };
  }

  async function verifyPin(repo: string, revision: string): Promise<void> {
    if (!isValidCommunityRepo(repo))
      throw new CommunityAppsError("invalid", ["Enter a GitHub repository as owner/name."]);
    if (!isValidCommunityRevision(revision))
      throw new CommunityAppsError("invalid", ["Pin the install to the full 40-character commit."]);
    await checkRevoked(revision);
  }

  return {
    async list(): Promise<CommunityListing[]> {
      const body = await send({ method: "GET", path: listPath });
      const items = (body as { apps?: unknown } | null)?.apps;
      const seen = new Set<string>();
      const repos = new Set<string>();
      return Array.isArray(items)
        ? items.flatMap((item) => {
            const listing = parseListing(item);
            if (!listing || seen.has(listing.id)) return [];
            const repo = listing.repo.toLowerCase();
            if (repos.has(repo)) return [];
            repos.add(repo);
            seen.add(listing.id);
            return [listing];
          })
        : [];
    },

    revocations,
    checkRevoked,
    verifyPin,

    async report(id: string, revision: string, reason: string): Promise<void> {
      const trimmed = reason.trim();
      if (
        !validListingId(id) ||
        !isValidCommunityRevision(revision) ||
        !trimmed ||
        trimmed.length > communityCaps.reason
      )
        throw new CommunityAppsError("invalid", ["Say what is wrong with this app."]);
      await send({
        method: "POST",
        path: listPath + "/report",
        body: { id: id.trim(), revision, reason: trimmed },
      });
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
    ): Promise<{ repo: string; revision: string; status: "approved" | "pending" }> {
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
        if (!isValidCommunityRevision(draft.revision))
          throw new CommunityAppsError("invalid", ["revision"]);
        const body = await send({
          method: "POST",
          path: listPath,
          body: draft,
          ...(target ? { headers: { "X-Agent-Native-Store-Account": target.account } } : {}),
        });
        const status = (body as { status?: unknown } | null)?.status;
        if (status !== "approved" && status !== "pending")
          throw new CommunityAppsError("unavailable", ["response"]);
        pending.delete(id);
        approved.delete(id);
        return { repo: draft.repo!, revision: draft.revision, status };
      } finally {
        running.delete(id);
      }
    },
  };
}
