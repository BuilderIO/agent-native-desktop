// oxlint-disable effecttsgo/node-builtin-import -- The desktop cache streams verified archive entries directly into Electron responses.
import { microsoftTodoHtml, todoImportScript } from "./MicrosoftTodoPage.ts";
import { connectionFailure } from "@agent-native/shell/storeDownload";
import { fetchStoreDownload, throwDownloadError } from "./StoreDownload.ts";
import {
  productivityConnections,
  rewritePluginRunner,
  pluginModule,
} from "./SuperProductivityAssets.ts";
import { isSourceEditableEditor } from "@agent-native/shell/editorSources";
import { isOpenDesignBackendPath } from "./OpenDesignRuntime.ts";
import type { createMicrosoftTodoImport } from "./MicrosoftTodoImport.ts";
import {
  productivityRequestGate,
  PRESENTON_FRAME_HEADER,
  presentonRequestGate,
} from "./PosthogRequestGate.ts";
import { withLocalModWork } from "./LocalModActivity.ts";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import * as NodeStreamPromises from "node:stream/promises";
import * as Mime from "effect/http/Mime";
import {
  posthogConfigScript,
  posthogContentSecurityPolicy,
  posthogPreflight,
  posthogTarget,
} from "./PosthogShell.ts";
import { posthogHostTarget, type PosthogHost } from "./PosthogHost.ts";
import * as Option from "effect/Option";
import { unpackTar } from "modern-tar";
import * as NodeZlib from "node:zlib";
import * as NodeUtil from "node:util";
import * as Yauzl from "yauzl";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";
import { framePaintScript } from "@t3tools/shared/framePaint";
import { editorStylesScript } from "./EditorStylesGuest.ts";
import { editorAgentScript } from "./EditorAgentGuest.ts";
import { editorDirtyScript, paintDirtyPath, paintDirtySource } from "./EditorDirtyGuest.ts";
import { editorFocusScript } from "./EditorFocusGuest.ts";
import { editorKeysScript } from "./EditorKeysGuest.ts";
import { editorLibraryScript, libraryRestoreBlocked } from "./EditorLibraryGuest.ts";
import { editorDialogsScript } from "./EditorDialogsGuest.ts";
import { editorSaveScript } from "./EditorSaveGuest.ts";
import { editorPrintScript } from "./EditorPrintGuest.ts";
import { editorThemeScript } from "./EditorThemeGuest.ts";
import { editorCopyScript } from "./EditorCopyGuest.ts";
import { noteFilesScript } from "./NoteFilesGuest.ts";
import {
  listBundledExcalidrawAssistantFonts,
  rewriteExcalidrawLocalCss,
  rewriteExcalidrawLocalHtml,
} from "./ExcalidrawLocalAssets.ts";
import { photoImportScript } from "./PhotoImport.ts";
import { figcraftSessionScript } from "./FigcraftSession.ts";
import { figcraftTabsScript } from "./FigcraftTabs.ts";
import { skylineMaxEntries, skylineSource } from "@agent-native/shell/skylineSource";

export interface LauncherTransfer {
  readonly signal: AbortSignal;
  readonly beforeApply?: () => Promise<void>;
}

export interface LauncherRequest extends LauncherTransfer {
  readonly expectedVersion: string | null;
  readonly onProgress: (message: string) => void;
}

export interface LauncherPackageRelease {
  readonly teamOnly?: true;
  readonly version: string;
  readonly sha256: string;
  readonly url: string;
}

type RollbackTransaction = {
  readonly commit: () => void | Promise<void>;
  readonly finalize?: () => void | Promise<void>;
};

export interface LauncherPackageUpgrade {
  readonly id: string;
  readonly from: PinnedRef;
  readonly to: PinnedRef;
  readonly automatic: boolean;
}

export interface LauncherPackageHooks {
  readonly verifyArchive?: (context: {
    readonly id: string;
    readonly version: string;
    readonly sha256: string;
    readonly files: ReadonlyMap<string, PackageEntry>;
    readonly root: string;
    readonly readEntryText: (path: string, maxBytes?: number) => Promise<string>;
  }) => void | Promise<void>;
  readonly isOpen?: (id: string) => boolean;
  readonly onBeforeRemove?: (id: string) => Promise<void>;
  readonly onBeforeUpgrade?: (context: LauncherPackageUpgrade) => void | Promise<void>;
  readonly onBeforeRollback?: (context: {
    readonly id: string;
    readonly from: { readonly version: string; readonly sha256: string };
    readonly to: { readonly version: string; readonly sha256: string };
  }) => void | RollbackTransaction | Promise<void | RollbackTransaction>;
  readonly reconcileRollback?: (context: {
    readonly id: string;
    readonly from: { readonly version: string; readonly sha256: string };
    readonly to: { readonly version: string; readonly sha256: string };
  }) => "completed" | "reverted" | Promise<"completed" | "reverted">;
  readonly inspectStatus?: (context: {
    readonly id: string;
    readonly version: string;
    readonly previousVersion?: string;
  }) =>
    | {
        readonly sourceVersion?: string | undefined;
        readonly rollbackBlockedReason?: string | undefined;
      }
    | undefined
    | Promise<
        | {
            readonly sourceVersion?: string | undefined;
            readonly rollbackBlockedReason?: string | undefined;
          }
        | undefined
      >;
  readonly resolveEdition?: (
    id: string,
    packageVersion: string,
  ) => Promise<LauncherEditionOverride | undefined>;
  readonly todoImport?: ReturnType<typeof createMicrosoftTodoImport>;
  readonly posthogHost?: PosthogHost;
  readonly desktopVersion?: string;
}

type Release = LauncherPackageRelease;
type PinnedRef = { readonly version: string; readonly sha256: string };
type InstalledMetadata = {
  readonly version: string;
  readonly sha256: string;
  readonly checkedAt: number;
  readonly previous?: PinnedRef;
  readonly skippedSha256?: string;
  readonly skippedVersion?: string;
  readonly pendingRollback?: PinnedRef;
  readonly desktopVersion?: string;
};

// "open" keeps the installed version but takes a new build of it: downloaded in the background,
// used from the next Desktop start. "manual" never downloads for an installed app.
type Frequency = "manual" | "open" | "daily" | "weekly" | "now";
const day = 86_400_000;
const intervals = { manual: Infinity, open: 0, daily: day, weekly: 7 * day, now: 0 };
const archiveBufferSize = 512 * 1024;
const maxDownload = 256 * 1024 * 1024;
// Local Rust builds can produce a larger module than the entire compressed release.
const maxEditionWasm = 512 * 1024 * 1024;
const digest = /^[a-f0-9]{64}$/;

function parsePinRef(value: unknown): PinnedRef | undefined {
  if (!value || typeof value !== "object") return undefined;
  const candidate = value as { version?: unknown; sha256?: unknown };
  if (
    typeof candidate.version === "string" &&
    candidate.version.trim().length > 0 &&
    typeof candidate.sha256 === "string" &&
    digest.test(candidate.sha256)
  ) {
    return { version: candidate.version, sha256: candidate.sha256 };
  }
  return undefined;
}

function higherDesktopVersion(
  existing: string | undefined,
  incoming: string | undefined,
): string | undefined {
  if (!incoming) return existing;
  if (!existing) return incoming;
  return compareSemverVersions(incoming, existing) > 0 ? incoming : existing;
}

function validPrevious(
  active: { readonly version: string; readonly sha256: string },
  previous: PinnedRef | undefined,
): PinnedRef | undefined {
  if (!previous || previous.version.trim().length === 0 || previous.sha256 === active.sha256) {
    return undefined;
  }
  return previous;
}

async function readMetadata(directory: string): Promise<InstalledMetadata | undefined> {
  let text: string;
  try {
    text = await NodeFSP.readFile(NodePath.join(directory, "installed.json"), "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw error;
  }
  let raw: Partial<Record<keyof InstalledMetadata, unknown>>;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    if (text.includes("pendingRollback")) throw error;
    return undefined;
  }
  const active = parsePinRef(raw);
  const previous = active && validPrevious(active, parsePinRef(raw.previous));
  const pendingRollback = parsePinRef(raw?.pendingRollback);
  if (
    raw?.pendingRollback !== undefined &&
    (!pendingRollback ||
      !previous ||
      pendingRollback.sha256 !== previous.sha256 ||
      pendingRollback.version !== previous.version ||
      !Number.isSafeInteger(raw.checkedAt))
  )
    throw new Error("Could not verify the saved versions.");
  if (!active || !Number.isSafeInteger(raw.checkedAt)) return undefined;
  return {
    ...active,
    checkedAt: raw.checkedAt as number,
    ...(previous ? { previous } : {}),
    ...(typeof raw.skippedSha256 === "string" && digest.test(raw.skippedSha256)
      ? { skippedSha256: raw.skippedSha256 }
      : {}),
    ...(typeof raw.skippedVersion === "string" && raw.skippedVersion.trim().length > 0
      ? { skippedVersion: raw.skippedVersion }
      : {}),
    ...(pendingRollback ? { pendingRollback } : {}),
    ...(typeof raw.desktopVersion === "string" && parseSemver(raw.desktopVersion)
      ? { desktopVersion: raw.desktopVersion }
      : {}),
  };
}

function packageTemp(directory: string) {
  return NodePath.join(directory, `download-${process.pid}-${NodeCrypto.randomUUID()}.tmp`);
}

async function writeMetadata(directory: string, metadata: InstalledMetadata) {
  const temp = packageTemp(directory);
  try {
    await NodeFSP.writeFile(temp, JSON.stringify(metadata), {
      flag: "wx",
      flush: true,
      mode: 0o600,
    });
    await NodeFSP.rename(temp, NodePath.join(directory, "installed.json"));
    if (HostProcess.Platform.defaultValue() !== "win32") {
      await using folder = await NodeFSP.open(directory, "r");
      await folder.sync();
    }
  } catch (error) {
    await NodeFSP.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

async function pruneOldZips(
  directory: string,
  keep: ReadonlySet<string>,
  existing?: readonly string[],
) {
  const entries = existing ?? (await NodeFSP.readdir(directory).catch(() => [] as string[]));
  await Promise.all(
    entries
      .filter(
        (name) =>
          name.endsWith(".zip") && digest.test(name.slice(0, -4)) && !keep.has(name.slice(0, -4)),
      )
      .map((name) => NodeFSP.rm(NodePath.join(directory, name), { force: true }).catch(() => {})),
  );
}

type PackageEntry = {
  readonly uncompressedSize: number;
  readonly open: () => Promise<NodeStream.Readable>;
};

// Archive paths never become filesystem paths. Only the selected web root is addressable.
async function mount(
  file: string,
  sha256: string,
  check?: {
    readonly id: string;
    readonly version: string;
    readonly verifyArchive?: LauncherPackageHooks["verifyArchive"];
  },
) {
  const hash = NodeCrypto.createHash("sha256");
  if ((await NodeFSP.stat(file)).size > maxDownload) throw new Error("Package too large");
  // A rollback or restart may have only the cached bytes, without a URL.
  let gzip = false;
  let first = true;
  for await (const chunk of NodeFS.createReadStream(file, { highWaterMark: archiveBufferSize })) {
    if (first) {
      gzip = chunk[0] === 0x1f && chunk[1] === 0x8b;
      first = false;
    }
    hash.update(chunk);
  }
  if (hash.digest("hex") !== sha256) throw new Error("Package SHA-256 mismatch");

  const files = new Map<string, PackageEntry>();
  const maxEntries = check?.id === skylineSource.id ? skylineMaxEntries : 10_000;
  const zip = gzip
    ? undefined
    : await Yauzl.openPromise(file, { strictFileNames: true, autoClose: false });
  try {
    if (zip) {
      let size = 0;
      if (zip.entryCount > maxEntries) throw new Error("Too many package entries");
      for await (const entry of zip.eachEntry()) {
        const name = entry.fileName;
        const type = (entry.externalFileAttributes >>> 16) & 0o170000;
        size += entry.uncompressedSize;
        if (size > 1024 ** 3) throw new Error("Unpacked package too large");
        if (name.endsWith("/") && (!type || type === 0o040000)) continue;
        if (
          (type && type !== 0o100000) ||
          entry.isEncrypted() ||
          files.has(name) ||
          name.includes("\0") ||
          name.split("/").some((part) => !part || part === ".")
        )
          throw new Error("Invalid package entry");
        files.set(name, {
          uncompressedSize: entry.uncompressedSize,
          open: () => zip.openReadStreamPromise(entry),
        });
      }
    } else {
      // Tar has no random-access directory. Bound the expanded bytes kept in memory.
      const tar = await NodeUtil.promisify(NodeZlib.gunzip)(await NodeFSP.readFile(file), {
        maxOutputLength: 128 * 1024 * 1024,
      });
      let count = 0;
      const entries = await unpackTar(tar, {
        strict: true,
        filter(header) {
          if (++count > maxEntries) throw new Error("Too many package entries");
          if (header.type === "directory") return false;
          if (header.type !== "file") throw new Error("Invalid package entry");
          return true;
        },
      });
      for (const {
        header: { name },
        data,
      } of entries) {
        if (
          !data ||
          files.has(name) ||
          Yauzl.validateFileName(name) ||
          name.includes("\0") ||
          name.split("/").some((part) => !part || part === ".")
        )
          throw new Error("Invalid package entry");
        files.set(name, {
          uncompressedSize: data.length,
          open: async () => NodeStream.Readable.from([data]),
        });
      }
    }
    const roots = files.has("index.html")
      ? ["index.html"]
      : [...files.keys()].filter((name) => /^[^/]+\/index\.html$/.test(name));
    if (roots.length !== 1) throw new Error("Expected one package entry point");
    const root = roots[0]!.slice(0, -"index.html".length);
    if (check?.verifyArchive) {
      await check.verifyArchive({
        id: check.id,
        version: check.version,
        sha256,
        files,
        root,
        readEntryText: async (relativePath: string, maxBytes = 4 * 1024 * 1024) => {
          const target = files.get(root + relativePath);
          if (!target) throw new Error(`Missing package entry: ${relativePath}`);
          if (target.uncompressedSize > maxBytes)
            throw new Error(`Package entry too large: ${relativePath}`);
          return new Response(
            NodeStream.Readable.toWeb(await target.open()) as ReadableStream<Uint8Array>,
          ).text();
        },
      });
    }
    return { close: () => zip?.close(), files, root };
  } catch (error) {
    zip?.close();
    throw error;
  }
}

type Mounted = Awaited<ReturnType<typeof mount>> & {
  sha256: string;
  version: string;
  checkedAt: number;
  previous?: PinnedRef;
  skippedSha256?: string;
  skippedVersion?: string;
  desktopVersion?: string;
};

async function fromDisk(
  directory: string,
  sha256: string,
  check?: {
    readonly id: string;
    readonly version: string;
    readonly verifyArchive?: LauncherPackageHooks["verifyArchive"];
  },
) {
  return mount(NodePath.join(directory, sha256 + ".zip"), sha256, check).catch((error: unknown) => {
    // A read failure is not evidence of corruption. Recovery may delete the active archive.
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code !== "ENOENT" &&
      error.code !== "ENOTDIR"
    )
      throw error;
    return undefined;
  });
}

type RollbackPins = { readonly from: PinnedRef; readonly to: PinnedRef };
type RollbackJournal =
  | (RollbackPins & { readonly state: "Pending" })
  | (RollbackPins & { readonly state: "EditorSwitched" })
  | (RollbackPins & { readonly state: "Blocked"; readonly reason: unknown })
  | { readonly state: "Settled"; readonly active: Mounted };

async function settleRollback(
  directory: string,
  id: string,
  journal: Extract<RollbackJournal, { state: "Pending" | "EditorSwitched" }>,
  metadata: InstalledMetadata,
  hooks?: LauncherPackageHooks,
  restored?: Awaited<ReturnType<typeof mount>>,
): Promise<Extract<RollbackJournal, { state: "Blocked" | "Settled" }>> {
  const { from, to } = journal;
  let archive = restored;
  try {
    if (journal.state === "Pending") {
      const outcome = await hooks?.reconcileRollback?.({ id, from, to });
      if (outcome === "completed") journal = { state: "EditorSwitched", from, to };
      else if (outcome !== "reverted")
        throw new Error("Could not confirm the saved editor version.");
    }
    const switched = journal.state === "EditorSwitched";
    const selected = switched ? to : from;
    if (!switched && hooks?.inspectStatus) {
      const editor = await hooks.inspectStatus({ id, version: from.version });
      if (editor?.sourceVersion !== from.version)
        throw new Error("Could not confirm the saved editor version.");
    }
    archive ??= await fromDisk(directory, selected.sha256, {
      id,
      version: selected.version,
      verifyArchive: hooks?.verifyArchive,
    });
    if (!archive) throw new Error("The saved package is missing or damaged.");
    const active: InstalledMetadata = {
      ...selected,
      checkedAt: metadata.checkedAt,
      ...(switched
        ? {
            skippedSha256: from.sha256,
            ...(from.version !== to.version ? { skippedVersion: from.version } : {}),
          }
        : {
            previous: to,
            ...(metadata.skippedSha256 ? { skippedSha256: metadata.skippedSha256 } : {}),
            ...(metadata.skippedVersion ? { skippedVersion: metadata.skippedVersion } : {}),
            ...(metadata.desktopVersion ? { desktopVersion: metadata.desktopVersion } : {}),
          }),
    };
    await writeMetadata(directory, active);
    if (switched) await pruneOldZips(directory, new Set([to.sha256]));
    return { state: "Settled", active: { ...archive, ...active } };
  } catch (reason) {
    archive?.close();
    return { state: "Blocked", from, to, reason };
  }
}

function hasTeamDownload(id: string, release: Release) {
  return (
    digest.test(release.sha256) &&
    /^https:\/\/github\.com\/BuilderIO\/agent-native-desktop-releases\/releases\/download\/v0\.2\.\d+\/[a-z0-9-]+\.zip$/.test(
      release.url,
    ) &&
    release.url.endsWith(`/${id}.zip`)
  );
}

async function cached(
  directory: string,
  release: Release | undefined,
  id: string,
  hooks?: LauncherPackageHooks,
): Promise<Mounted | undefined> {
  const verifyArchive = hooks?.verifyArchive;
  const metadata = await readMetadata(directory);
  // A publisher ZIP can have the same editor version as the team release.
  // Leave it on disk until the replacement has been verified and committed.
  if (release?.teamOnly) {
    if (!hasTeamDownload(id, release)) return undefined;
    if (metadata && metadata.sha256 !== release.sha256) return undefined;
    if (metadata?.pendingRollback) throw new Error("Could not verify the saved versions.");
  }
  if (metadata?.pendingRollback) {
    const result = await settleRollback(
      directory,
      id,
      {
        state: "Pending",
        from: { version: metadata.version, sha256: metadata.sha256 },
        to: metadata.pendingRollback,
      },
      metadata,
      hooks,
    );
    if (result.state === "Blocked") throw result.reason;
    return result.active;
  }
  if (metadata) {
    const archive = await fromDisk(directory, metadata.sha256, {
      id,
      version: metadata.version,
      verifyArchive,
    });
    if (archive) {
      return {
        ...archive,
        sha256: metadata.sha256,
        version: metadata.version,
        checkedAt: metadata.checkedAt,
        ...(!release?.teamOnly && metadata.previous ? { previous: metadata.previous } : {}),
        ...(metadata.skippedSha256 ? { skippedSha256: metadata.skippedSha256 } : {}),
        ...(metadata.skippedVersion ? { skippedVersion: metadata.skippedVersion } : {}),
        ...(metadata.desktopVersion ? { desktopVersion: metadata.desktopVersion } : {}),
      };
    }
  }
  const pinned =
    release && (metadata?.sha256 !== release.sha256 || metadata.version !== release.version)
      ? await fromDisk(directory, release.sha256, {
          id,
          version: release.version,
          verifyArchive,
        })
      : undefined;
  if (pinned && release) {
    const previous = validPrevious(release, metadata?.previous);
    const repaired: InstalledMetadata = {
      version: release.version,
      sha256: release.sha256,
      checkedAt: 0,
      ...(previous ? { previous } : {}),
    };
    // Two interrupted first installs can leave multiple pins but no index. Keep the
    // old bytes until the current pin is both verified and durably selected.
    const unindexed = metadata ? undefined : await pruneInterruptedDownloads(directory);
    try {
      await writeMetadata(directory, repaired);
      if (unindexed) await pruneOldZips(directory, new Set([release.sha256]), unindexed);
      if (metadata && metadata.sha256 !== release.sha256) {
        await NodeFSP.rm(NodePath.join(directory, metadata.sha256 + ".zip"), {
          force: true,
        }).catch(() => {});
      }
    } catch {
      // The verified ZIP is still usable when the index cannot be repaired.
    }
    return {
      ...pinned,
      ...repaired,
    };
  }
  if (!release?.teamOnly && metadata?.previous) {
    const fallback = await fromDisk(directory, metadata.previous.sha256, {
      id,
      version: metadata.previous.version,
      verifyArchive,
    });
    if (fallback) {
      const repaired: InstalledMetadata = {
        version: metadata.previous.version,
        sha256: metadata.previous.sha256,
        checkedAt: metadata.checkedAt,
        skippedSha256: metadata.sha256,
      };
      // Persist the verified fallback so cold restarts and unmounted status() never trust stale metadata.
      await writeMetadata(directory, repaired)
        .then(() => NodeFSP.rm(NodePath.join(directory, metadata.sha256 + ".zip"), { force: true }))
        .catch(() => {});
      return {
        ...fallback,
        ...repaired,
      };
    }
  }
  return undefined;
}

// A forced quit skips finally. Another Desktop process can still be writing to the same cache.
async function pruneInterruptedDownloads(directory: string) {
  const entries = await NodeFSP.readdir(directory, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const match =
      /^download-([1-9]\d{0,9})-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.tmp$/.exec(
        entry.name,
      );
    if (!match) continue;
    try {
      process.kill(Number(match[1]), 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") {
        await NodeFSP.unlink(NodePath.join(directory, entry.name)).catch(() => {});
      }
    }
  }
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".zip"))
    .map((entry) => entry.name);
}

async function download(
  directory: string,
  release: Release,
  id: string,
  verifyArchive?: LauncherPackageHooks["verifyArchive"],
  cancel?: AbortSignal,
  beforePublish?: LauncherRequest["beforeApply"],
) {
  const timeout = AbortSignal.timeout(120_000);
  const signal = cancel ? AbortSignal.any([timeout, cancel]) : timeout;
  const response = await fetchStoreDownload(release.url, {
    credentials: "omit",
    signal,
  });
  if (!response.ok || !response.body)
    throw new Error(`Package download failed (${response.status})`);
  const temp = packageTemp(directory);
  try {
    let bytes = 0;
    await NodeStreamPromises.pipeline(
      response.body,
      async function* (stream) {
        for await (const chunk of stream) {
          bytes += chunk.byteLength;
          if (bytes > maxDownload) throw new Error("Package too large");
          yield chunk;
        }
      },
      NodeFS.createWriteStream(temp, {
        flags: "wx",
        mode: 0o600,
        highWaterMark: archiveBufferSize,
      }),
      { signal },
    ).catch((cause: unknown) => throwDownloadError(signal, cause));
    const archive = await mount(temp, release.sha256, {
      id,
      version: release.version,
      verifyArchive,
    });
    try {
      await beforePublish?.();
      signal.throwIfAborted();
      await NodeFSP.rename(temp, NodePath.join(directory, release.sha256 + ".zip"));
      return archive;
    } catch (error) {
      archive.close();
      throw error;
    }
  } finally {
    await NodeFSP.rm(temp, { force: true });
  }
}

export interface LauncherEditionOverride {
  readonly original?: boolean;
  readonly bundledPlugins?: () => Promise<import("./EditorStock.ts").BundledStock | undefined>;
  readonly handleRuntime?: ((request: Request) => Promise<Response>) | undefined;
  readonly verifyAsset?: ((name: string, data: Uint8Array) => boolean) | undefined;
  readonly dir: string;
  readonly id: string;
  readonly bundledFonts?: string | undefined;
}

// Upstream PhotoCraft 0.24.6 requests these files but omits them from its ZIP.
// New team releases carry both files inside their verified editor download.
const photoFont = "fonts/biz-ud-pgothic/BIZUDPGothic-Regular.ttf";
const photoFontLicense = "fonts/biz-ud-pgothic/OFL.txt";

function isSafePdfcraftModelPath(name: string): boolean {
  if (!name.startsWith("models/") || name.includes("\0") || name.includes("\\")) return false;
  const parts = name.split("/");
  return parts.length >= 2 && !parts.some((part) => !part || part === "." || part === "..");
}

async function editionFile(root: string, name: string, limit: number) {
  if (name.includes("\0") || name.includes("\\")) return undefined;
  const parts = name.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) return undefined;
  const rootStat = await NodeFSP.lstat(root).catch(() => undefined);
  if (!rootStat?.isDirectory()) return undefined;
  let current = root;
  for (let i = 0; i < parts.length; i++) {
    current = NodePath.join(current, parts[i]!);
    const info = await NodeFSP.lstat(current).catch(() => undefined);
    if (!info) return undefined;
    if (i < parts.length - 1) {
      if (!info.isDirectory()) return undefined;
    } else {
      if (!info.isFile() || info.nlink !== 1 || info.size > limit) return undefined;
      return {
        path: current,
        size: info.size,
        bytes: async () => Uint8Array.from(await NodeFSP.readFile(current)),
      };
    }
  }
  return undefined;
}

export async function readEditionFile(
  root: string,
  name: string,
): Promise<Uint8Array<ArrayBuffer> | undefined> {
  const file = await editionFile(root, name, maxDownload);
  return file?.bytes();
}

export function createLauncherPackages(
  base: string,
  origin: string,
  catalog: readonly { readonly id: string; readonly web?: Release }[],
  now = Date.now,
  hooks?: LauncherPackageHooks,
) {
  // Record only a document we actually serve. Inspecting an editor or loading
  // a pinned script, image or font must never interrupt a running edit.
  async function recordPhotoEdition(id: string) {
    const marker = NodePath.join(base, "editor-source", "photocraft", "served-edition");
    const temp = marker + "." + NodeCrypto.randomUUID();
    try {
      if ((await NodeFSP.readFile(marker, "utf8").catch(() => "")) === id) return;
      if (!id) {
        await NodeFSP.rm(marker, { force: true });
        return;
      }
      await NodeFSP.mkdir(NodePath.dirname(marker), { recursive: true, mode: 0o700 });
      await NodeFSP.writeFile(temp, id, { flag: "wx", mode: 0o600 });
      await NodeFSP.rename(temp, marker);
    } catch {
      // An unavailable permission marker must not block the local editor.
      await NodeFSP.rm(temp, { force: true }).catch(() => undefined);
      await NodeFSP.rm(marker, { force: true }).catch(() => undefined);
    }
  }
  const mounted = new Map<string, Mounted>();
  // A document can still request code and borrowed data after Mods publishes its replacement.
  // Keep the exact pair it loaded until the next document takes over.
  const served = new Map<
    string,
    {
      edition: LauncherEditionOverride | undefined;
      generation: number;
      archive: Mounted | undefined;
      theme: boolean;
      held: boolean;
    }
  >();
  function releasePage(id: string) {
    const page = served.get(id);
    if (page?.archive && page.archive.files !== mounted.get(id)?.files) page.archive.close();
    served.delete(id);
  }
  function holdPage(id: string) {
    const page = served.get(id);
    if (page && hooks?.isOpen?.(id)) page.held = true;
  }
  function retire(id: string, archive: Mounted) {
    const page = served.get(id);
    if (page?.archive?.files === archive.files) {
      if (page.held) return;
      served.delete(id);
    }
    archive.close();
  }
  let generation = 0;
  type Open = { frequency: Frequency; release: Release };
  const pending = new Map<string, { task: Promise<unknown>; open: Open | undefined }>();
  const staging = new Map<string, { controller: AbortController; done: Promise<void> }>();
  const scheme = new URL(origin).protocol;
  const policyFor = (id: string) => {
    const connections =
      id === skylineSource.id
        ? skylineSource.network
        : id === "super-productivity"
          ? productivityConnections
          : [];
    return [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
      "style-src 'self' 'unsafe-inline'",
      ["connect-src 'self' blob:", ...connections].join(" "),
      "img-src 'self' blob: data:",
      "worker-src 'self' blob:",
      "media-src 'self' blob: data:",
      "font-src 'self' data:",
      // Super Productivity renders built-in plugin interfaces in srcdoc frames.
      id === "opendesign"
        ? "frame-src 'self' blob:"
        : id === "super-productivity"
          ? "frame-src 'self'"
          : "frame-src 'none'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      `frame-ancestors ${origin}`,
      id === "super-productivity"
        ? "sandbox allow-scripts allow-same-origin allow-downloads allow-forms allow-modals"
        : "sandbox allow-scripts allow-same-origin allow-downloads",
    ].join("; ");
  };

  async function enqueue<T>(id: string, work: () => Promise<T>, open?: Open) {
    const previous = pending.get(id);
    // Only adjacent ordinary opens share failures. A later Retry or a cancellable request runs independently.
    const ready =
      open && previous?.open?.frequency === open.frequency && previous.open.release === open.release
        ? previous.task
        : previous?.task.catch(() => {});
    const task = (ready ?? Promise.resolve()).then(work);
    pending.set(id, { task, open });
    try {
      return await task;
    } finally {
      if (pending.get(id)?.task === task) pending.delete(id);
    }
  }

  async function serialize<T>(
    id: string,
    frequency: Frequency | undefined,
    work: (directory: string, release: Release) => Promise<T>,
  ) {
    const release = catalog.find((app) => app.id === id)?.web;
    if (
      !release ||
      !/^[a-z0-9-]+$/.test(id) ||
      !digest.test(release.sha256) ||
      !release.url.startsWith("https://")
    )
      throw new Error("Unknown launcher package");
    const directory = NodePath.join(base, id);
    try {
      const open = frequency && { frequency, release };
      return await withLocalModWork(() => enqueue(id, () => work(directory, release), open));
    } catch (error) {
      if (!(error instanceof Error) || !("path" in error) || !("code" in error)) throw error;
      switch (error.code) {
        case "EEXIST":
        case "ENOTDIR":
        case "EISDIR":
          if (error.path === directory && error.code === "EEXIST")
            throw new Error(
              `A file named "${id}" blocks installation. Move it out of launcher-packages and try again.`,
              { cause: error },
            );
          throw new Error(
            "Check for conflicting files or folders in launcher-packages and try again.",
            { cause: error },
          );
        case "ENOSPC":
        case "EDQUOT":
          throw new Error("Free up disk space and try again.", { cause: error });
        case "EACCES":
        case "EPERM":
        case "EROFS":
          throw new Error("Check write permissions for the app folder and try again.", {
            cause: error,
          });
        default:
          throw error;
      }
    }
  }

  async function hasVerifiedPrevious(
    directory: string,
    id: string,
    active: { readonly version: string; readonly sha256: string; readonly previous?: PinnedRef },
  ): Promise<PinnedRef | undefined> {
    const previous = validPrevious(active, active.previous);
    if (!previous) return undefined;
    const verified = await fromDisk(directory, previous.sha256, {
      id,
      version: previous.version,
      verifyArchive: hooks?.verifyArchive,
    });
    if (!verified) return undefined;
    verified.close();
    return previous;
  }

  async function buildStatus(
    directory: string,
    id: string,
    active: {
      readonly version: string;
      readonly sha256: string;
      readonly previous?: PinnedRef;
      readonly skippedSha256?: string;
      readonly skippedVersion?: string;
    },
  ) {
    const previous = await hasVerifiedPrevious(directory, id, active);
    const inspected = hooks?.inspectStatus
      ? await hooks.inspectStatus({
          id,
          version: active.version,
          ...(previous ? { previousVersion: previous.version } : {}),
        })
      : undefined;
    const sourceVersion =
      inspected?.sourceVersion && inspected.sourceVersion.trim().length > 0
        ? inspected.sourceVersion
        : undefined;
    const rollbackBlockedReason =
      previous &&
      (libraryRestoreBlocked(id, active.version, previous.version) ||
        inspected?.rollbackBlockedReason?.trim() ||
        undefined);
    return {
      version: active.version,
      sha256: active.sha256,
      ...(previous ? { previousVersion: previous.version, previousSha256: previous.sha256 } : {}),
      canRollback: Boolean(previous) && !rollbackBlockedReason,
      ...(active.skippedSha256 ? { skippedSha256: active.skippedSha256 } : {}),
      ...(active.skippedVersion ? { skippedVersion: active.skippedVersion } : {}),
      ...(sourceVersion ? { sourceVersion } : {}),
      ...(rollbackBlockedReason ? { rollbackBlockedReason } : {}),
    };
  }

  return {
    holdPage,
    servingEdition(id: string, editionId: string) {
      const page = served.get(id);
      return !!page?.held && page.edition?.id === editionId;
    },
    servedEditor(id: string) {
      const entry = served.get(id);
      if (entry?.archive && entry.archive === mounted.get(id))
        return {
          editionId: entry.edition?.id ?? "stock",
          generation: entry.generation,
          theme: entry.theme,
        };
      return undefined;
    },
    version(id: string) {
      return mounted.get(id)?.version;
    },
    async installedVersion(id: string) {
      if (!/^[a-z0-9-]+$/.test(id)) throw new Error("Unknown launcher package");
      return mounted.get(id)?.version ?? (await readMetadata(NodePath.join(base, id)))?.version;
    },
    status(id: string) {
      if (!/^[a-z0-9-]+$/.test(id)) throw new Error("Unknown launcher package");
      return enqueue(id, async () => {
        const directory = NodePath.join(base, id);
        const active = mounted.get(id);
        if (active) {
          return buildStatus(directory, id, active);
        }
        const release = catalog.find((app) => app.id === id)?.web;
        const recovered = await cached(directory, release, id, hooks);
        if (!recovered) return { canRollback: false };
        try {
          return await buildStatus(directory, id, recovered);
        } finally {
          recovered.close();
        }
      });
    },
    ensure(
      id: string,
      frequency: Frequency,
      transfer?: LauncherTransfer | LauncherRequest,
      closedVersion?: string,
    ) {
      const request = transfer && "expectedVersion" in transfer ? transfer : undefined;
      const coalesce = transfer || closedVersion ? undefined : frequency;
      return serialize(id, coalesce, async (directory, release) => {
        const url = `${scheme}//${id}.artcraft.invalid/`;
        transfer?.signal.throwIfAborted();
        if (release.teamOnly && !hasTeamDownload(id, release))
          throw new Error("The Agent Native download is unavailable. Try again later.");
        // Cold recovery can reuse a ZIP without downloading, including after an interrupted index write.
        const inUse = mounted.has(id);
        let priorZips = inUse ? undefined : await pruneInterruptedDownloads(directory);
        const current = mounted.get(id) ?? (await cached(directory, release, id, hooks));
        const prior = current ?? (release.teamOnly ? await readMetadata(directory) : undefined);
        if (closedVersion && prior?.version !== closedVersion) {
          if (current && !mounted.has(id)) current.close();
          throw new Error("The installed package changed.");
        }
        if (
          request &&
          ((current?.version ?? null) !== request.expectedVersion ||
            (frequency === "now" && mounted.has(id)))
        ) {
          if (current && !mounted.has(id)) current.close();
          throw new Error("The package changed or is in use.");
        }
        // A connector update only needs the previous metadata. Mounting the old archive
        // here would mark a closed app as in use after cancellation or a failed approval.
        const closedUpdate = request !== undefined && frequency === "now";
        if (current) {
          if (closedUpdate) current.close();
          else mounted.set(id, current);
        }
        transfer?.signal.throwIfAborted();
        const checkedAt = now();
        const existing = current && {
          url,
          version: current.version,
          checkedAt: current.checkedAt,
        };
        const stagingJob = staging.get(id);
        const beforeUpgrade = async () => {
          const { version, sha256 } = release;
          if (frequency === "now") holdPage(id);
          await hooks?.onBeforeUpgrade?.({
            id,
            automatic: frequency !== "now",
            from: prior ? { version: prior.version, sha256: prior.sha256 } : { version, sha256 },
            to: { version, sha256 },
          });
        };
        const desktopVersion =
          hooks?.desktopVersion && parseSemver(hooks.desktopVersion)
            ? hooks.desktopVersion
            : undefined;
        const sameVersion =
          current !== undefined &&
          current.version === release.version &&
          current.sha256 !== release.sha256;
        const sameArchive =
          current !== undefined &&
          current.version === release.version &&
          current.sha256 === release.sha256;
        const raisedDesktopVersion =
          sameArchive &&
          desktopVersion !== undefined &&
          (!current.desktopVersion ||
            compareSemverVersions(desktopVersion, current.desktopVersion) > 0)
            ? desktopVersion
            : undefined;
        // Replace a same-version build only from a newer Desktop, or once for older installs with no note.
        const allowSameVersion =
          sameVersion &&
          (!current.desktopVersion ||
            (desktopVersion !== undefined &&
              compareSemverVersions(desktopVersion, current.desktopVersion) > 0));
        // The editor commits before installed.json. After an interrupted update, finish
        // the switch only for a matching staged package, before mounting a live page.
        const resumeSwitch =
          frequency === "open" &&
          current &&
          current.version !== release.version &&
          current.skippedSha256 !== release.sha256 &&
          current.skippedVersion !== release.version &&
          priorZips?.includes(release.sha256 + ".zip") &&
          (
            await Promise.resolve()
              .then(() => hooks?.inspectStatus?.({ id, version: current.version }))
              .catch(() => undefined)
          )?.sourceVersion === release.version;
        if (
          existing &&
          !resumeSwitch &&
          ((sameVersion && !allowSameVersion) ||
            (frequency !== "now" &&
              (frequency === "manual" ||
                (frequency === "open" && !allowSameVersion) ||
                (stagingJob && !closedVersion) ||
                current.skippedSha256 === release.sha256 ||
                current.skippedVersion === release.version ||
                (checkedAt >= existing.checkedAt &&
                  checkedAt - existing.checkedAt < intervals[frequency]))))
        ) {
          if (frequency === "now") {
            if (closedVersion && hooks?.isOpen?.(id))
              throw new Error("The package is still in use.");
            await beforeUpgrade();
          }
          if (raisedDesktopVersion) {
            await writeMetadata(directory, {
              version: current.version,
              sha256: current.sha256,
              checkedAt: current.checkedAt,
              ...(current.previous ? { previous: current.previous } : {}),
              ...(current.skippedSha256 ? { skippedSha256: current.skippedSha256 } : {}),
              ...(current.skippedVersion ? { skippedVersion: current.skippedVersion } : {}),
              desktopVersion: raisedDesktopVersion,
            })
              .then(() => {
                current.desktopVersion = raisedDesktopVersion;
              })
              .catch(() => {});
          }
          return existing;
        }
        if (stagingJob) await stagingJob.done;

        // The bundled catalog is authoritative. Never follow an unpinned "latest" release.
        const { version, sha256 } = release;
        const staged =
          !closedUpdate && current?.sha256 === sha256
            ? current
            : current &&
              (await fromDisk(directory, sha256, {
                id,
                version,
                verifyArchive: hooks?.verifyArchive,
              }));
        if (resumeSwitch && !staged && existing) return existing;
        // An open document can still load files, so never swap a background rebuild underneath it.
        if (existing && sameVersion && frequency !== "now" && staged && inUse && !closedVersion) {
          staged.close();
          return existing;
        }
        if (current !== staged) priorZips ??= await pruneInterruptedDownloads(directory);
        if (!staged && existing && frequency !== "now" && !closedVersion) {
          // Keep the mounted release serving every request for this session. A later open
          // verifies and promotes the staged bytes, without reloading a live canvas.
          const controller = new AbortController();
          const done = withLocalModWork(() =>
            download(directory, release, id, hooks?.verifyArchive, controller.signal),
          )
            .then(async (archive) => {
              archive.close();
              if (controller.signal.aborted) return;
              const active = mounted.get(id) ?? current;
              const previous = validPrevious(active, active.previous);
              const keep = new Set<string>([
                active.sha256,
                ...(previous ? [previous.sha256] : []),
                release.sha256,
              ]);
              await pruneOldZips(directory, keep, priorZips);
            })
            .catch(() => {
              // A failed automatic check leaves the working edition and timestamp untouched.
            })
            .finally(() => staging.delete(id));
          staging.set(id, { controller, done });
          return existing;
        }
        if (!current) await NodeFSP.mkdir(directory, { recursive: true, mode: 0o700 });
        if (!staged) request?.onProgress("Downloading and verifying the pinned release");
        // With no installed index, offline recovery treats the pinned ZIP itself as installed.
        const next =
          staged ??
          (await download(
            directory,
            release,
            id,
            hooks?.verifyArchive,
            transfer?.signal,
            current ? undefined : transfer?.beforeApply,
          ).catch((cause: unknown) => {
            if (
              !release.teamOnly ||
              transfer?.signal.aborted ||
              (cause instanceof Error && connectionFailure(cause.message))
            )
              throw cause;
            throw new Error("The Agent Native download failed. Try again.", { cause });
          }));
        // A closed tab only speaks for its window. Check every frame after the download,
        // inside the queue that holds back subsequent opens until the swap finishes.
        if (
          (closedVersion || request || frequency !== "now") &&
          current &&
          next !== current &&
          hooks?.isOpen?.(id)
        ) {
          if (next !== current) next.close();
          if (existing && !closedVersion && frequency !== "now") return existing;
          throw new Error("The package is still in use.");
        }
        if (current && request) {
          try {
            await request.beforeApply?.();
            request.signal.throwIfAborted();
          } catch (error) {
            if (next !== current) next.close();
            throw error;
          }
        }
        request?.onProgress("Applying the verified package");
        const upgrading = prior && prior.sha256 !== sha256;
        // A staged rebuild opens on the next launch without replaying source changes.
        if (frequency === "now" || (upgrading && (!sameVersion || frequency !== "open"))) {
          try {
            await beforeUpgrade();
          } catch (error) {
            if (next !== current) next.close();
            if (current) {
              const previous = validPrevious(current, current.previous);
              if (existing && frequency !== "now") {
                current.skippedSha256 = sha256;
                await writeMetadata(directory, {
                  version: current.version,
                  sha256: current.sha256,
                  checkedAt: current.checkedAt,
                  ...(previous ? { previous } : {}),
                  skippedSha256: sha256,
                  ...(current.skippedVersion ? { skippedVersion: current.skippedVersion } : {}),
                  ...(current.desktopVersion ? { desktopVersion: current.desktopVersion } : {}),
                }).catch(() => {});
                const keep = new Set<string>([
                  current.sha256,
                  ...(previous ? [previous.sha256] : []),
                ]);
                await pruneOldZips(directory, keep, [...(priorZips ?? []), sha256 + ".zip"]);
                return existing;
              }
              const keep = new Set<string>([
                current.sha256,
                ...(previous ? [previous.sha256] : []),
                sha256,
              ]);
              await pruneOldZips(directory, keep, priorZips);
            }
            throw error;
          }
        }
        // Keep a rollback across versions in preference to a second build of the current version.
        const keepEarlierVersion =
          sameVersion && current.previous && current.previous.version !== version;
        const previous = validPrevious(
          { version, sha256 },
          upgrading && current && !keepEarlierVersion && !release.teamOnly
            ? { version: current.version, sha256: current.sha256 }
            : current?.previous,
        );
        const installedDesktopVersion =
          current === next
            ? higherDesktopVersion(current.desktopVersion, desktopVersion)
            : desktopVersion;

        try {
          await writeMetadata(directory, {
            version,
            sha256,
            checkedAt,
            ...(previous ? { previous } : {}),
            ...(installedDesktopVersion ? { desktopVersion: installedDesktopVersion } : {}),
          });
        } catch (error) {
          if (next !== current) next.close();
          if (existing && frequency !== "now") return existing;
          throw error;
        }
        mounted.set(id, {
          ...next,
          version,
          sha256,
          checkedAt,
          ...(previous ? { previous } : {}),
          ...(installedDesktopVersion ? { desktopVersion: installedDesktopVersion } : {}),
        });
        if (current !== next) {
          if (!closedUpdate && current) retire(id, current);
          // On first Get the pin may have changed after a crash. Only prune archives already
          // present before this attempt, after the replacement index has been published.
          const keep = new Set<string>([sha256, ...(previous ? [previous.sha256] : [])]);
          await pruneOldZips(directory, keep, priorZips);
        }
        return { url, version, checkedAt };
      });
    },

    rollback(id: string, expectedVersion?: string, expectedSha256?: string) {
      return serialize(id, undefined, async (directory, release) => {
        const job = staging.get(id);
        job?.controller.abort();
        await job?.done;
        const url = `${scheme}//${id}.artcraft.invalid/`;
        const wasMounted = mounted.has(id);
        const current = mounted.get(id) ?? (await cached(directory, release, id, hooks));
        const target = current ? validPrevious(current, current.previous) : undefined;
        if (
          !current ||
          !target ||
          (expectedVersion && target.version !== expectedVersion) ||
          (expectedSha256 && target.sha256 !== expectedSha256)
        ) {
          if (!wasMounted && current) current.close();
          throw new Error("No previous package version available to roll back.");
        }
        const blocked = libraryRestoreBlocked(id, current.version, target.version);
        if (blocked) {
          if (!wasMounted) current.close();
          throw new Error(blocked);
        }
        const restored = await fromDisk(directory, target.sha256, {
          id,
          version: target.version,
          verifyArchive: hooks?.verifyArchive,
        });
        if (!restored) {
          if (!wasMounted) current.close();
          throw new Error("Previous package archive is missing or corrupted.");
        }
        const rollbackContext = {
          id,
          from: { version: current.version, sha256: current.sha256 },
          to: { version: target.version, sha256: target.sha256 },
        };
        let transaction: RollbackTransaction | undefined;
        try {
          holdPage(id);
          transaction = (await hooks?.onBeforeRollback?.(rollbackContext)) ?? undefined;
          if (transaction) {
            await writeMetadata(directory, {
              ...rollbackContext.from,
              checkedAt: current.checkedAt,
              previous: target,
              pendingRollback: target,
              ...(current.skippedSha256 ? { skippedSha256: current.skippedSha256 } : {}),
              ...(current.skippedVersion ? { skippedVersion: current.skippedVersion } : {}),
              ...(current.desktopVersion ? { desktopVersion: current.desktopVersion } : {}),
            });
          }
        } catch (error) {
          restored.close();
          if (!wasMounted) current.close();
          throw error;
        }
        mounted.delete(id);
        retire(id, current);
        try {
          await transaction?.commit();
        } catch (error) {
          restored.close();
          throw error;
        }
        const result = await settleRollback(
          directory,
          id,
          { state: "EditorSwitched", ...rollbackContext },
          current,
          hooks,
          restored,
        );
        if (result.state === "Blocked") throw result.reason;
        mounted.set(id, result.active);
        if (transaction?.finalize) {
          try {
            await transaction.finalize();
          } catch {
            // Both package and companion commits succeeded; cleanup is best-effort.
          }
        }
        return { url, version: target.version, checkedAt: current.checkedAt };
      });
    },

    remove(id: string) {
      const remove = async (directory?: string) => {
        if (!directory && !hooks?.onBeforeRemove) throw new Error("Editor cleanup is unavailable.");
        const job = staging.get(id);
        job?.controller.abort();
        await job?.done;
        await hooks?.onBeforeRemove?.(id);
        releasePage(id);
        mounted.get(id)?.close();
        mounted.delete(id);
        // Removing the app ends its PostHog session instead of leaving a token behind.
        if (id === "super-productivity") hooks?.todoImport?.cancel();
        if (id === "posthog") await hooks?.posthogHost?.signOut();
        if (directory) await NodeFSP.rm(directory, { recursive: true, force: true });
      };
      // Source-only editors have an edition and mod receipts, but no web
      // package directory. The source catalog, never a caller path, authorizes them.
      if (!catalog.some((app) => app.id === id && app.web) && isSourceEditableEditor(id))
        return withLocalModWork(() => enqueue(id, remove));
      return serialize(id, undefined, remove);
    },

    async serve(request: Request) {
      const url = new URL(request.url);
      const id = /^([a-z0-9-]+)\.artcraft\.invalid$/.exec(url.host)?.[1];
      if (!id || url.protocol !== scheme) return new Response(null, { status: 404 });
      if (id === "super-productivity" && url.pathname.startsWith("/_todo/")) {
        const attempt = /^\/_todo\/([0-9a-f-]{36})$/.exec(url.pathname)?.[1];
        if (!attempt || !hooks?.todoImport || !productivityRequestGate.authorize(request))
          return new Response(null, { status: 403 });
        if (request.method === "DELETE") {
          hooks.todoImport.cancel(attempt);
          return new Response(null, { status: 204 });
        }
        if (request.method !== "POST") return new Response(null, { status: 405 });
        return hooks.todoImport.start(attempt, request.signal);
      }
      const runtimeRequest =
        id === "presenton" || (id === "opendesign" && isOpenDesignBackendPath(url.pathname));
      // Only the application gateways accept writes. Edition assets stay read-only.
      if (
        request.method !== "GET" &&
        request.method !== "HEAD" &&
        id !== "posthog" &&
        !runtimeRequest
      )
        return new Response(null, { status: 405 });
      // Probe the existing guest origin without starting MailCraft (which can autosave sample mail).
      if (id === "mailcraft" && url.pathname === "/browser-mailbox") {
        return new Response(
          `<script>
          let present = null;
          try { present = localStorage.getItem("mailcraft.mailbox.v1") !== null || localStorage.getItem("mailcraft.ui.v1") !== null; } catch {}
          parent.postMessage({type:"mailcraft-storage",present},${JSON.stringify(origin)});
        </script>`,
          {
            headers: {
              "Content-Type": "text/html",
              "Content-Security-Policy": policyFor(id),
              "Cache-Control": "no-store",
            },
          },
        );
      }
      const documentRequest =
        url.pathname === "/" ||
        url.pathname === "/index.html" ||
        (id === "squoosh" && url.pathname === "/editor") ||
        request.destination === "document" ||
        request.destination === "iframe";
      const copy = url.searchParams.has("photoCopy");
      if (documentRequest) await pending.get(id)?.task.catch(() => {});
      const page = documentRequest || copy ? undefined : served.get(id);
      const held = page?.held || (page?.edition?.verifyAsset && page.archive === mounted.get(id));
      const app = held ? page.archive : mounted.get(id);
      const edition = held ? page.edition : await hooks?.resolveEdition?.(id, app?.version ?? "");
      if (runtimeRequest && id !== "presenton") {
        if (!edition?.handleRuntime) return new Response(null, { status: 404 });
        return edition.handleRuntime(request);
      }
      if (!app && !edition) return new Response(null, { status: 404 });
      const name = Option.getOrNull(
        Option.liftThrowable(decodeURIComponent)(
          edition && id === "squoosh" && url.pathname === "/editor"
            ? "index.html"
            : url.pathname.slice(1) || "index.html",
        ),
      );
      if (!name) return new Response(null, { status: 400 });
      const headers = {
        // Both stock and built indexes pass through injectIndex as UTF-8 strings.
        // Some guests omit a charset declaration, so Chromium would guess Windows-1252.
        "Content-Type":
          name === "index.html"
            ? "text/html; charset=utf-8"
            : Option.getOrElse(Mime.getType(name), () => "application/octet-stream"),
        "Content-Security-Policy": policyFor(id),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
        "Permissions-Policy":
          "camera=(), microphone=(), geolocation=(), display-capture=(), clipboard-read=(), usb=(), serial=(), hid=()",
      };
      if (id === "jspaint" && edition && url.pathname === paintDirtyPath) {
        return new Response(request.method === "HEAD" ? null : paintDirtySource(origin, edition), {
          headers: { ...headers, "Content-Type": "text/javascript; charset=utf-8" },
        });
      }
      const injectIndex = (html: string) => {
        const theme = app ? editorThemeScript(url, app, origin) : "";
        if (!copy && mounted.get(id) === app) {
          releasePage(id);
          served.set(id, {
            edition,
            held: false,
            generation: ++generation,
            archive: app,
            theme: !!theme && /<\/body>/i.test(html),
          });
        }
        const script =
          (id === "super-productivity" ? todoImportScript() : "") +
          (id === "notecraft" ? noteFilesScript(origin) : "") +
          (app ? editorCopyScript(id) : "") +
          (app ? editorFocusScript(url, app, origin) : "") +
          editorKeysScript(id) +
          (app ? editorLibraryScript(url, app, origin) : "") +
          editorStylesScript(origin) +
          framePaintScript(origin) +
          theme +
          (app ? editorAgentScript(url, app, origin) : "") +
          (id === "jspaint" && edition
            ? `<script defer src="${paintDirtyPath}"></script>`
            : app
              ? editorDirtyScript(url, app, origin, edition)
              : "") +
          (app ? editorDialogsScript(url, app, origin) : "") +
          (app ? editorSaveScript(url, app, origin) : "") +
          editorPrintScript(id, origin) +
          (app ? (figcraftTabsScript(url, app, origin, edition) ?? "") : "") +
          (figcraftSessionScript(url, app, origin) ?? "") +
          (app ? photoImportScript(url, app, origin) : "");
        return script ? html.replace(/<\/body>/i, () => script + "</body>") : html;
      };
      // Never serve the standalone Node bundle as public files. Next owns
      // routing, including server components. Only HTML gets the desktop hooks.
      if (id === "presenton") {
        if (!edition?.handleRuntime) return new Response(null, { status: 404 });
        if (
          !(url.pathname === "/" && !url.search && request.method === "GET") &&
          !presentonRequestGate.authorize(request)
        )
          return new Response(null, { status: 403 });
        const forwarded = new Headers(request.headers);
        forwarded.delete(PRESENTON_FRAME_HEADER);
        const reply = await edition.handleRuntime(new Request(request, { headers: forwarded }));
        // The API and uploaded documents are data, never executable editor pages.
        const html = /^text\/html(?:;|$)/i.test(reply.headers.get("content-type") ?? "");
        if (!html) return reply;
        if (
          !reply.ok ||
          request.method !== "GET" ||
          /^\/(?:api|app_data|static|_next)(?:\/|$)/i.test("/" + name)
        ) {
          await reply.body?.cancel();
          return new Response(null, { status: reply.ok ? 403 : reply.status });
        }
        // Hide the broken Export menu until Desktop supports both PDF and PPTX.
        const page = (await reply.text()).replace(
          /<\/head>/i,
          "<style>#presentation-slides-wrapper button[aria-busy]:has(> svg.lucide-arrow-right-from-line) { display: none !important; }</style></head>",
        );
        return new Response(injectIndex(page), {
          status: reply.status,
          headers: { ...headers, "Content-Type": "text/html; charset=utf-8" },
        });
      }
      if (edition && id === "posthog") {
        const target = posthogTarget(url.pathname);
        const posthogHeaders = {
          ...headers,
          "Content-Security-Policy": posthogContentSecurityPolicy(policyFor(id)),
        };
        const hostTarget = hooks?.posthogHost ? posthogHostTarget(url.pathname) : undefined;
        if (hostTarget && hooks?.posthogHost) {
          const { "Content-Type": _type, ...hostHeaders } = posthogHeaders;
          return hooks.posthogHost.handle(request, hostTarget, hostHeaders);
        }
        if (request.method !== "GET" && request.method !== "HEAD")
          return new Response(null, { status: 405 });
        if (target.kind === "missing") return new Response(null, { status: 404 });
        if (target.kind === "config" || target.kind === "preflight") {
          // Which account is signed in is not for other guests to read.
          const config =
            target.kind === "config" && hooks?.posthogHost
              ? await hooks.posthogHost.config(request)
              : { signedIn: null };
          if (!config) return new Response(null, { status: 403, headers: posthogHeaders });
          const body =
            target.kind === "config"
              ? posthogConfigScript(config.signedIn)
              : JSON.stringify(posthogPreflight);
          return new Response(request.method === "HEAD" ? null : body, {
            headers: {
              ...posthogHeaders,
              "Content-Type": target.kind === "config" ? "text/javascript" : "application/json",
            },
          });
        }
        const file = target.kind === "file" ? target.name : "index.html";
        const data = await readEditionFile(edition.dir, file);
        if (!data || (edition.verifyAsset && !edition.verifyAsset(file, data))) {
          return new Response(null, { status: 404 });
        }
        return new Response(request.method === "HEAD" ? null : data, {
          headers: {
            ...posthogHeaders,
            "Content-Type": Option.getOrElse(Mime.getType(file), () => "application/octet-stream"),
          },
        });
      }
      if (edition) {
        let asset = name;
        const wasm = name.endsWith(".wasm");
        const limit = wasm ? maxEditionWasm : maxDownload;
        // Upstream ignores this directory, so local changes can escape review.
        // Serve every plugin asset from verified stock.
        const pluginAsset =
          id === "super-productivity" && name.startsWith("assets/bundled-plugins/");
        if (
          pluginAsset &&
          !edition.bundledPlugins &&
          (edition.id !== "stock" || !edition.verifyAsset)
        )
          return new Response(null, { status: 404 });
        let file =
          pluginAsset && edition.bundledPlugins
            ? undefined
            : await editionFile(edition.dir, asset, limit);
        if (!file && id === "photocraft" && name.startsWith("app/snippets/")) {
          asset = name.slice(4);
          file = await editionFile(edition.dir, asset, limit);
        }
        // Editions with per-file integrity checks must verify the exact bytes before serving.
        if (file && wasm && !edition.verifyAsset) {
          const body = request.method === "HEAD" ? null : await NodeFS.openAsBlob(file.path);
          if (body && body.size !== file.size) return new Response(null, { status: 404 });
          return new Response(body, {
            headers: { ...headers, "Content-Length": String(file.size) },
          });
        }
        let data = await file?.bytes();
        if (data && edition.verifyAsset && !edition.verifyAsset(asset, data))
          return new Response(null, { status: 404 });
        if (pluginAsset && edition.bundledPlugins) {
          const stock = await edition.bundledPlugins().catch(() => undefined);
          if (!stock) return new Response(null, { status: 503 });
          data = await readEditionFile(stock.dir, name);
          if (!data || !stock.verifyAsset(name, data)) return new Response(null, { status: 404 });
        }
        if (!data && id === "photocraft" && edition.bundledFonts && name.startsWith("fonts/")) {
          data = await readEditionFile(edition.bundledFonts, name.slice("fonts/".length));
        }
        if (data) {
          let content: Uint8Array<ArrayBuffer> | string | null = null;
          if (request.method !== "HEAD") {
            if (name === "index.html") {
              const decoded = new TextDecoder("utf-8").decode(data);
              const localized = id === "excalidraw" ? rewriteExcalidrawLocalHtml(decoded) : decoded;
              content = injectIndex(localized);
              if (id === "photocraft")
                await recordPhotoEdition(edition.verifyAsset ? edition.id : "");
            } else if (
              id === "super-productivity" &&
              name === "assets/bundled-plugins/ms-todo-import/index.html"
            ) {
              content = microsoftTodoHtml(new TextDecoder().decode(data));
            } else if (id === "super-productivity" && name.endsWith(".js") && edition.verifyAsset) {
              // Only transform bytes that passed the edition or pinned stock check above.
              if (
                /^assets\/bundled-plugins\/[a-z0-9-]+\/plugin\.js$/.test(name) &&
                url.search === "?module"
              ) {
                content = pluginModule(new TextDecoder().decode(data));
              } else if (!name.includes("/")) {
                content = rewritePluginRunner(new TextDecoder().decode(data));
              } else {
                content = data;
              }
            } else if (id === "excalidraw" && name.startsWith("assets/") && name.endsWith(".css")) {
              const bundledAssistant = await listBundledExcalidrawAssistantFonts(edition.dir);
              content = rewriteExcalidrawLocalCss(
                new TextDecoder("utf-8").decode(data),
                (fileName) => bundledAssistant.has(fileName),
              );
            } else {
              content = data;
            }
          }
          return new Response(content, { headers });
        }
        // Managed builds can omit large data files. Borrow only known data from the
        // verified archive, never its index or executable code.
        if (
          !(id === "pdfcraft" && isSafePdfcraftModelPath(name)) &&
          !(
            id === "photocraft" &&
            (name === "fonts/manifest.txt" || name === photoFont || name === photoFontLicense)
          )
        )
          return new Response(null, { status: 404 });
      }
      if (!app) return new Response(null, { status: 404 });
      let entry = app.files.get(app.root + name);
      // PhotoCraft 0.24.6 imports its root snippets relative to app/photocraft-web.js.
      if (!entry && id === "photocraft" && name.startsWith("app/snippets/")) {
        entry = app.files.get(app.root + name.slice(4));
      }
      if (!entry) return new Response(null, { status: 404 });
      const body =
        request.method === "HEAD"
          ? null
          : (NodeStream.Readable.toWeb(await entry.open()) as ReadableStream<Uint8Array>);
      const content =
        body && name === "index.html" ? injectIndex(await new Response(body).text()) : body;
      if (id === "photocraft" && body && name === "index.html")
        await recordPhotoEdition("package:" + app.sha256);
      return new Response(content, { headers });
    },

    close() {
      for (const job of staging.values()) job.controller.abort();
      for (const id of served.keys()) releasePage(id);
      for (const app of mounted.values()) app.close();
      mounted.clear();
    },
  };
}
