// oxlint-disable effecttsgo/node-builtin-import -- A reviewed ZIP is staged in a private folder and the an-mod CLI runs as a separate process.
import { msg } from "gt-i18n";
import { m } from "../i18n/messages.ts";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { limits } from "../../../../agent-native/upstream/packages/mods/src/modArchive.ts";
import { inspectModPatch } from "../../../../agent-native/upstream/packages/mods/desktop/modSafety.ts";
import { cliEnvironment, forgetMissingCliApp } from "./CliApps.ts";
import {
  AN_MOD_CLI_PACKAGE,
  awaitConfirmWithSignal,
  execCliProcess,
  cliError,
  cliShutdown,
  type CliExec,
} from "./CommunityAppCli.ts";
import type { CommunityModOrigin } from "./CommunitySafety.ts";
import {
  isAbortError,
  isGitHubProvenanceError,
  resolvePublicGitHubHead,
  resolvePublicGitHubRef,
} from "./GitHubProvenance.ts";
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
  /** Verified 40-character commit SHA pinned to the target app repository's public default branch. */
  readonly appRevision: string;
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

export interface FullSourceDeps {
  readonly fetcher?: Fetcher;
  readonly checkAppRevoked: (revision: string) => Promise<void>;
  readonly checkRevoked: (patch: string, origin: CommunityModOrigin) => Promise<void>;
  readonly exec?: CliExec;
  readonly trash: (dir: string) => Promise<void>;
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
  readonly revision?: string;
}

const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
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
  const exec = deps.exec ?? execCliProcess;
  const staged = new Map<string, Staged>();
  const controllers = new Set<AbortController>();
  let running = false;

  function stage(
    parts: ReturnType<typeof describe> & { readonly appRevision: string },
    source: FullSourceReview["source"],
    extra: { zip?: Buffer; link?: string; revision?: string },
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

  async function checkRevokedParts(
    parts: {
      readonly patch: string;
      readonly patchSha: string;
      readonly title: string;
      readonly hosts: readonly string[];
    },
    revision?: string,
  ) {
    await deps.checkRevoked(parts.patch, {
      ...(revision && { revision }),
      sha: parts.patchSha,
      title: parts.title,
      hosts: parts.hosts,
    });
  }

  async function revoked(item: Staged) {
    await checkRevokedParts(
      {
        patch: item.patch,
        patchSha: item.review.patchSha,
        title: item.review.title,
        hosts: item.hosts,
      },
      item.revision,
    );
    await deps.checkAppRevoked(item.review.appRevision);
  }

  async function resolveAppRevision(repo: string, signal?: AbortSignal) {
    const [owner, name] = repo.split("/") as [string, string];
    const revision = await resolvePublicGitHubHead(
      fetcher,
      owner,
      name,
      signal ? { signal } : undefined,
    );
    await deps.checkAppRevoked(revision);
    return revision;
  }

  return {
    /** A ZIP made by `an-mod share`, pinning its target app repository to its public default HEAD. */
    async fromZip(bytes: Buffer, options?: { readonly signal?: AbortSignal }) {
      const files = readModZip(bytes);
      const manifest = files.get("mod.json");
      const patch = files.get("changes.patch");
      if (!manifest || !patch) throw new NotFullSourceError();
      const parts = describe(manifest, patch);
      await checkRevokedParts(parts);
      const appRevision = await resolveAppRevision(parts.repo, options?.signal);
      return stage({ ...parts, appRevision }, { repo: "", url: "" }, { zip: bytes });
    },

    /** A GitHub folder made by `an-mod share`, pinning both the mod commit and the target app HEAD. */
    async fromLink(input: string, options?: { readonly signal?: AbortSignal }) {
      if (process.argv.includes("--agent-native-desktop-smoke"))
        throw new Error("Importing from GitHub is disabled during desktop smoke tests.");
      const location = parseModUrl(input);
      if (location.file && location.file !== "mod.json") throw new NotFullSourceError();
      let provenanceError: Error | undefined;
      for (const { ref, dir } of location.candidates) {
        let commit: string | undefined;
        try {
          commit = await resolvePublicGitHubRef(fetcher, location.owner, location.repo, ref, {
            errorMessage: "GitHub did not return this mod. Try again later.",
            ...(options?.signal ? { signal: options.signal } : {}),
          });
        } catch (error) {
          if (isGitHubProvenanceError(error)) {
            provenanceError ??= error;
            continue;
          }
          throw error;
        }
        if (!commit) continue;
        const base = (name: string) =>
          rawUrl(location.owner, location.repo, commit, [dir, name].filter(Boolean).join("/"));
        const manifest = await fetchFile(
          fetcher,
          base("mod.json"),
          limits["mod.json"],
          options?.signal,
        );
        if (!manifest) continue;
        const patch = await fetchFile(
          fetcher,
          base("changes.patch"),
          limits["changes.patch"],
          options?.signal,
        );
        if (!patch) throw new Error("This mod is incomplete: changes.patch is missing.");
        if (!(await fetchFile(fetcher, base("README.md"), limits["README.md"], options?.signal)))
          throw new Error("This mod is incomplete: README.md is missing.");
        const parts = describe(manifest, patch);
        await checkRevokedParts(parts, commit);
        const appRevision = await resolveAppRevision(parts.repo, options?.signal);
        const url =
          `https://github.com/${location.owner}/${location.repo}/tree/${commit}` +
          (dir ? "/" + dir : "");
        return stage(
          { ...parts, appRevision },
          { repo: location.owner + "/" + location.repo, url },
          { link: url, revision: commit },
        );
      }
      if (provenanceError) throw provenanceError;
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
      signalOrOptions?: AbortSignal | { readonly signal?: AbortSignal },
    ): Promise<FullSourceOutcome> {
      const callerSignal =
        signalOrOptions instanceof AbortSignal ? signalOrOptions : signalOrOptions?.signal;
      const item = staged.get(reviewId);
      if (!item) throw new Error("Review this mod again.");
      if (callerSignal?.aborted) return { outcome: "cancelled" };
      if (running) throw new Error("Another mod is being prepared. Wait for it to finish.");
      running = true;
      const runController = new AbortController();
      controllers.add(runController);
      const signal = callerSignal
        ? AbortSignal.any([runController.signal, callerSignal])
        : runController.signal;
      let discard: (() => Promise<void>) | undefined;
      try {
        const { review } = item;
        await revoked(item);
        if (signal.aborted) return { outcome: "cancelled" };
        if (!(await awaitConfirmWithSignal(confirm, review, signal)))
          return { outcome: "cancelled" };
        await revoked(item);
        if (signal.aborted) return { outcome: "cancelled" };
        const home = await NodeFSP.realpath(
          deps.home ?? (process.env.AGENT_NATIVE_PROFILE_ROOT || NodeOS.homedir()),
        );
        const parent = NodePath.join(home, "Agent Native Source");
        await NodeFSP.mkdir(parent, { recursive: true });
        if ((await NodeFSP.realpath(parent)) !== parent)
          throw new Error("A link is already where this app would be saved.");
        const dir = NodePath.join(
          parent,
          `${review.repo.replace("/", "-")}-${review.patchSha.slice(0, 12)}`,
        );
        const existing = await NodeFSP.lstat(dir).catch(() => undefined);
        if (existing && (!existing.isDirectory() || existing.isSymbolicLink()))
          throw new Error("A file is already where this app would be saved.");
        if (!existing) {
          await NodeFSP.mkdir(dir, { mode: 0o700 });
          const created = await NodeFSP.lstat(dir);
          // Only this run's new folder is disposable. Keep partial checkouts recoverable
          // in the Trash and never touch a replacement folder or an earlier install.
          discard = async () => {
            const current = await NodeFSP.lstat(dir);
            if (
              !current.isDirectory() ||
              current.dev !== created.dev ||
              current.ino !== created.ino ||
              (await NodeFSP.realpath(dir)) !== dir
            )
              return;
            if ((await NodeFSP.readdir(dir)).length) await deps.trash(dir);
            else await NodeFSP.rmdir(dir);
            await forgetMissingCliApp(home, dir, review.repo);
          };
        }
        if ((await NodeFSP.realpath(dir)) !== dir)
          throw new Error("A link is already where this app would be saved.");
        await forgetMissingCliApp(home, dir, review.repo);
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
        if (signal.aborted) return { outcome: "cancelled" };
        let result: unknown;
        try {
          const { stdout } = await exec(
            "npx",
            [
              "--yes",
              AN_MOD_CLI_PACKAGE,
              `${review.repo}@${review.appRevision}`,
              reference,
              "--expect-patch",
              review.patchSha,
              "--dir",
              dir,
              "--yes",
              "--json",
            ],
            { cwd, env: cliEnvironment(home), timeout: runLimitMs, maxBuffer: 1 << 20, signal },
          );
          result = JSON.parse(stdout);
        } catch (error) {
          if (signal.aborted || isAbortError(error)) return { outcome: "cancelled" };
          throw new Error(cliError(error), { cause: error });
        }
        const { state, root, source } = (result ?? {}) as Record<string, unknown>;
        if (state !== "started" && state !== "source_ready")
          throw new Error(m(msg("Could not prepare this app. Try importing the mod again.")));
        discard = undefined;
        // Only a folder the CLI created inside the new folder is ever shown to the person.
        const reported = typeof source === "string" ? source : root;
        const real =
          typeof reported === "string" && NodePath.isAbsolute(reported)
            ? await NodeFSP.realpath(reported).catch(() => undefined)
            : undefined;
        const folder = real?.startsWith(dir + NodePath.sep) || real === dir ? real : dir;
        return state === "started" ? { outcome: "opened", folder } : { outcome: "source", folder };
      } catch (error) {
        if (signal.aborted || isAbortError(error)) return { outcome: "cancelled" };
        throw error;
      } finally {
        await discard?.().catch(() => {});
        controllers.delete(runController);
        running = false;
      }
    },

    dispose() {
      for (const controller of controllers) controller.abort(cliShutdown);
      controllers.clear();
      staged.clear();
    },
  };
}
