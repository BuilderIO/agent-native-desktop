// oxlint-disable effecttsgo/node-builtin-import -- Managed editor source checkouts, private Git index diffs, Trunk builds and atomic editions.
import {
  BlockedModError,
  ModCheckUnavailable,
  type AdaptedDraft,
  type CommunityModOrigin,
} from "./CommunitySafety.ts";
import { finishEditorAssets } from "../../../../agent-native/upstream/mods/editorAssets.ts";
import editorBuilds from "../../../../agent-native/upstream/mods/editor-builds.json" with { type: "json" };
import { checkBundledPlugins } from "./SuperProductivityAssets.ts";
import { genOfficeSourcePatch } from "./GenOfficeSource.ts";
import { mailCraftSourcePatch } from "./MailCraftSource.ts";
import {
  buildElectronApp,
  bundleNativeApp,
  nativeBundle,
  nativeExecutable,
  nativeIdentity,
  nativeService,
  publishNativeApp,
} from "./NativeSourceApp.ts";
import { defaultAppFlowyRunner } from "./AppFlowyApp.ts";
import { packageForPatch } from "@agent-native/shell/sourcePackages";
import {
  composeEditorChange,
  mergeIndependent,
  adaptationFor,
  adaptationId,
  carryAdapted,
  readAdapted,
  writeAdapted,
  type AdaptedMod,
} from "./AdaptedMods.ts";
import { rebuildSaved } from "./ProductionBuild.ts";
import { adaptSource, type AdaptationRequest } from "./ModAdaptation.ts";
import {
  commitReviewed,
  ReviewedConflict,
  isReviewedConflict,
  ReviewedDraftChanged,
  type ReviewedChange,
  type ReviewedState,
  patchMismatch,
} from "./ReviewedTransaction.ts";
import {
  alreadyApplied,
  preservesSyntax,
  changesBetween,
  doesOnly,
  unclearPlace,
} from "../../../../agent-native/upstream/packages/mods/desktop/place.ts";
import {
  editorSourceById,
  editorSourceSpecs,
  isPnpmEditorSource,
  type EditorSourceSpec,
} from "@agent-native/shell/editorSources";
import { resolveReplay } from "./EditorReplay.ts";
import { sourcePathAllowed } from "./SourcePathPolicy.ts";
import { skylineProtectedText } from "@agent-native/shell/skylineSource";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import { fingerprint, savedAssets } from "./EditionAssets.ts";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import { ownToolDirs, removeAll, sizeOf } from "./BuildFiles.ts";
import { disk } from "./EditionFs.ts";
import * as NodePath from "node:path";
import type { GetStage } from "./BackgroundGet.ts";
import { createEditorBuildTools, type EditorSetupPlan } from "./EditorBuildTools.ts";
import { finalizeExcalidrawDist } from "./ExcalidrawLocalAssets.ts";
import { renderPosthogShell } from "./PosthogShell.ts";
import { buildSlots } from "./buildSlots.ts";
import { buildFilmCraft } from "./FilmCraftBuild.ts";
import { buildOpenDaw } from "./OpenDawBuild.ts";
import { trackLocalModWork } from "./LocalModActivity.ts";
import { savedAppsChanged } from "./savedAppsChange.ts";
import {
  checkpointTitleForPatch,
  createCheckpoints,
  recoverUninstall,
  removedDigest,
  restoreSource,
  validatePersonalPatch,
  type PersonalEdition,
  type RestoreTarget,
  reviewedTitle,
  type CheckpointEntry,
} from "./Checkpoints.ts";

import { finalizeSquooshDist } from "./SquooshLocalAssets.ts";
import {
  createModHistory,
  modEditingGuide,
  modProposalGuide,
  registerModProposalHost,
  syncModAgentFiles,
  type ModProposalHost,
} from "./ModProposals.ts";
import { extractPatchFiles, sourceModKey, type SourceModAppId } from "./SourceModPackage.ts";
import { createTeamRevisions, type TeamUpdate } from "./TeamRevisions.ts";
import * as Schema from "effect/Schema";

import {
  reviewedBlock,
  ReviewedError,
  withFailureEvidence,
  type FailureEvidence,
} from "./ReviewedFailure.ts";
const isBlockedMod = Schema.is(BlockedModError);
const isModCheckUnavailable = Schema.is(ModCheckUnavailable);
const isReviewedDraftChanged = Schema.is(ReviewedDraftChanged);

export type { EditorSetupPlan } from "./EditorBuildTools.ts";

class UnsavedEditsError extends ReviewedError {
  constructor(message: string) {
    super("unsaved-edits", message);
  }
}

const commit = /^[a-f0-9]{40}$/;
const unmodifiedSource = NodeCrypto.hash("sha256", "");
const maxPatch = 2 * 1024 * 1024;
const GiB = 1024 ** 3;
// A build stops below this much free space so Desktop and its databases can still write.
export const BUILD_DISK_FLOOR = 2 * GiB;
// A build starts only with room above the floor for what it may write. A cold PhotoCraft
// build peaked at 6,063 MiB (Cargo target, Cargo home, toolchain), so a cold Rust build
// budgets 8 GiB. A warm one grew about 190 MiB.
export function buildStartBytes(spec: EditorSourceSpec, cold: boolean) {
  // Two Next outputs, dependencies, the managed Python environment and download caches.
  if (cold && spec.id === "presenton") return BUILD_DISK_FLOOR + 6 * GiB;
  // A clean GenOffice build peaked at 4.6 GB. Each rebuild packages another 650 MB app.
  if (spec.kind === "npm-electron") return BUILD_DISK_FLOOR + (cold ? 6 : 2) * GiB;
  const rust = spec.kind === "rust-trunk" || spec.kind === "npm-wasm";
  return BUILD_DISK_FLOOR + (rust && cold ? 8 : 1) * GiB;
}

// The step a tool run belongs to. Anything this cannot place, such as a git command that only
// inspects the checkout, stays unnamed rather than guessed.
function failureStage(program: string, args: readonly string[]): FailureEvidence["stage"] {
  if (program === "git")
    return args[0] === "fetch" ? "download" : args[0] === "apply" ? "patch" : undefined;
  return args[0] === "install" || args[0] === "ci" ? "dependencies" : "build";
}

// A cold build can run for a long time. Stop stalled tools, while keeping a hard cap on Git.
export function editorCommandDeadline(
  program: string,
  fail: (error: Error) => void,
  timeout?: number,
) {
  // oxlint-disable-next-line effecttsgo/global-timers -- Runs for the lifetime of a child process outside any Effect fiber.
  const timer = setTimeout(
    () => fail(new Error(`${program} timed out.`)),
    timeout ?? (program === "git" ? 600_000 : 1_800_000),
  );
  return {
    output() {
      if (program !== "git") timer.refresh();
    },
    close: () => clearTimeout(timer),
  };
}

/** Whole decimal GB, as Finder shows it, that setting up source editing asks for. */
export function setupFreeGB(spec: EditorSourceSpec) {
  return Math.max(5, Math.ceil(buildStartBytes(spec, true) / 1_000_000_000));
}
const gigabytes = (bytes: number) => Math.ceil(bytes / 1_000_000_000) + " GB";

/** A build refused or stopped to keep free disk space. The kept version and edits are untouched. */
export class BuildDiskSpaceError extends ReviewedError {
  constructor(message: string) {
    super("disk-space", message);
  }
}

interface Edition {
  origins?: PersonalEdition["origins"];
  /** The published executable of a native app, under the name in its `hashKey`. */
  mailCraftHash?: string;
  genOfficeHash?: string;
  personal?: boolean;
  id: string;
  digest: string;
  sourceDigest: string;
  /** Only set for plugins generated before a fresh checkout is handed to the editor. */
  pluginRevision?: string;
}

interface Checkout {
  id: string;
  revision: string;
  basePatchDigest: string;
  version?: string | undefined;
}

type ChatSave = { thread: string; resume?: boolean | undefined };

interface State extends ReviewedState {
  // Fully matching reviewed mods owned by a pre-existing draft. Never delete them on Undo.
  draftMods?: readonly string[] | undefined;
  // During a reviewed install over edits, recovery must return to this draft, not stock.
  pendingDraft?: string | undefined;
  active: Checkout;
  skipAutomatic?: string | undefined;
  prior?: Checkout | undefined;
  stock?: Edition | undefined;
  saved?: Edition | undefined;
  previous?: Edition | undefined;
  preview?: Edition | undefined;
}

export interface EditorBuildSummary {
  readonly outcome: "succeeded" | "failed" | "cancelled";
  readonly durationMs: number;
  readonly message?: string;
}

export interface EditorBaseInfo {
  readonly base: string;
  readonly specRevision: string;
  readonly matchesSpec: boolean;
  readonly hasSavedEdition: boolean;
}

export interface EditorSourceStatus {
  readonly prepared: boolean;
  readonly hasReviewedPatch?: boolean;
  readonly saved: boolean;
  /** The saved edition carries changes to republish. A stock install and a rollback to stock have none. */
  readonly rebuildable?: boolean;
  readonly canRollback: boolean;
  readonly rollbackUnavailableReason?: string;
  readonly preview: boolean;
  readonly previewing: boolean;
  readonly inactivePreviewId?: string;
  /** The original is available or can be built on request from the prepared checkout. */
  readonly canViewOriginal?: boolean;
  readonly viewingOriginal?: boolean;
  readonly building?: boolean;
  readonly buildAction?: "prepare" | "preview" | "upgrade";
  readonly buildStartedAt?: number;
  readonly coldBuild?: boolean;
  readonly lastBuild?: EditorBuildSummary;
  readonly updatePending?: boolean;
  readonly activeVersion?: string;
  readonly version: string;
  readonly revision: string;
}

type VerifyAsset = (name: string, data: Uint8Array) => boolean;

export interface EditorActiveDist {
  readonly original?: boolean;
  readonly verifyAsset?: VerifyAsset;
  readonly unmodified?: boolean;
  readonly dir: string;
  readonly id: string;
  readonly preview: boolean;
  readonly version?: string;
}

export interface EditorPackageRollbackTransaction {
  readonly commit: () => Promise<void>;
  readonly revert: () => Promise<void>;
  readonly finalize: () => Promise<void>;
}

export interface EditorPackageStatusInfo {
  readonly sourceVersion?: string;
  readonly rollbackBlockedReason?: string;
}

export interface EditorSourceEditionsOptions {
  readonly confirmReplay?: (
    spec: EditorSourceSpec,
    files: string[],
    signal: AbortSignal,
  ) => Promise<boolean>;
  readonly beforeMailRepair?: () => Promise<void>;
  readonly community?: import("./CommunitySafety.ts").CommunityVersions;
  readonly browserMail?: boolean;
  readonly keepUnfinishedOnRemove?: boolean;
  readonly servingEdition?: ((id: string, editionId: string) => boolean) | undefined;
  readonly beforeEditionSwitch?: (id: string) => Promise<void>;
  readonly onFallback?: (name: string) => void;
  /** A first build moves from download to install to build; null when the job ends. */
  readonly onStage?: (app: string, stage: GetStage | null, startedAt: number) => void;
  readonly basePatchesDir?: (id: string) => string | undefined;
  /** A checked mod that was reviewed after this app was built, by digest. */
  readonly livePatch?: (spec: EditorSourceSpec, digest: string) => Promise<string | undefined>;
  /** The unmodified build shipped inside the app, for editors that have one. */
  readonly bundledStock?: (
    id: string,
  ) => { readonly dir: string; readonly verifyAsset?: VerifyAsset } | undefined;
  readonly preparePresenton?: (workspace: string, node: string) => Promise<void>;
  readonly skylineIdentityReady?: () => boolean;
  readonly resolveSpec?: (id: string) => EditorSourceSpec | undefined;
  readonly env?: NodeJS.ProcessEnv;
  readonly now?: () => number;
  readonly freeBytes?: () => Promise<number>;
  /** How often a running build checks free space. */
  readonly diskPollMs?: number;
  /** Whether missing build tools may be downloaded on this platform. */
  readonly autoInstall?: boolean;
  readonly buildCommand?: (input: {
    spec: EditorSourceSpec;
    workspace: string;
    webDir: string;
    distDir: string;
    fontsDir: string;
    env: NodeJS.ProcessEnv;
    signal?: AbortSignal | undefined;
  }) => Promise<void>;
}

export function validEditorPatch(
  spec: EditorSourceSpec,
  patch: string,
  scope: "mod" | "base" = "mod",
): boolean {
  if (!patch.endsWith("\n") || /(?![\t\n])\p{Cc}/u.test(patch) || patch.includes("\uFFFD")) {
    return false;
  }
  const lines = patch.slice(0, -1).split("\n");
  let i = 0;
  while (i < lines.length) {
    const file = /^diff --git a\/(.+) b\/\1$/.exec(lines[i++] ?? "")?.[1];
    if (!file || !sourcePathAllowed(spec, file, scope)) return false;
    const added = lines[i] === "new file mode 100644";
    const deleted = lines[i] === "deleted file mode 100644";
    if (added || deleted) i++;
    if (/^index [0-9a-f]+\.\.[0-9a-f]+(?: 100644)?$/.test(lines[i] ?? "")) i++;
    if (
      lines[i++] !== (added ? "--- /dev/null" : `--- a/${file}`) ||
      lines[i++] !== (deleted ? "+++ /dev/null" : `+++ b/${file}`)
    ) {
      return false;
    }
    do {
      const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@(?: .*)?$/.exec(lines[i++] ?? "");
      if (!hunk) return false;
      let before = Number(hunk[1] ?? 1);
      let after = Number(hunk[2] ?? 1);
      if ((added && before) || (deleted && after)) return false;
      let changed = false;
      while (before || after) {
        // Git accepts an empty line as blank context inside a hunk. It consumes
        // one line on both sides, unlike a missing line at the end of a patch.
        const line = lines[i++];
        const prefix = line === "" ? " " : line?.[0];
        if (prefix !== " " && prefix !== "+" && prefix !== "-") return false;
        if (prefix !== " ") changed = true;
        if (prefix !== " " && spec.kind === "npm-vite" && skylineProtectedText.test(line ?? "")) {
          return false;
        }
        if (prefix !== "+") before--;
        if (prefix !== "-") after--;
        if (before < 0 || after < 0) return false;
        if (lines[i] === "\\ No newline at end of file") i++;
      }
      if (!changed) return false;
    } while (lines[i]?.startsWith("@@ "));
  }
  return true;
}

// Source maps are about two thirds of the output and only help debugging. Keep the bundle and
// move it out of the shared workspace so the next build starts clean.
async function finalizeWorkspaceDist(
  spec: Pick<EditorSourceSpec, "id" | "name">,
  built: string,
  outDir: string,
) {
  async function prune(dir: string) {
    for (const entry of await NodeFSP.readdir(dir, { withFileTypes: true })) {
      const file = NodePath.join(dir, entry.name);
      if (entry.isDirectory()) await prune(file);
      else if (entry.name.endsWith(".map")) await disk.rm(file);
    }
  }
  await prune(built);
  const index = NodePath.join(built, "index.html");
  const template = await NodeFSP.readFile(index, "utf8").catch(() => "");
  if (!template) throw new Error(`${spec.name} build did not produce its standalone shell.`);
  if (spec.id === "posthog") await NodeFSP.writeFile(index, renderPosthogShell(template));
  await NodeFSP.rename(built, outDir);
}

async function exists(path: string) {
  return NodeFSP.lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
}

async function checkDirectory(path: string) {
  if (!(await exists(path))?.isDirectory()) {
    throw new Error(`Expected a managed directory at ${path}.`);
  }
}

function nodeBuildFailure(
  spec: EditorSourceSpec,
  cwd: string,
  message: string,
  stderr: string,
  source?: { workspace: string; delta: string },
) {
  // Only describe a compiler location in the verified source delta. Never forward
  // compiler output, source excerpts, identifiers or absolute paths to chat.
  if (source) {
    const match = /^([^:\r\n]+\.[jt]sx?):(\d{1,7}):(\d{1,5}): ERROR: (.+)$/m.exec(stderr);
    if (match) {
      const file = NodePath.relative(source.workspace, NodePath.resolve(cwd, match[1]!));
      const reason = /has already been declared|Multiple exports/.test(match[4]!)
        ? "duplicate declaration or export"
        : /^(?:Expected|Unexpected|Unterminated)\b/.test(match[4]!)
          ? "syntax error"
          : undefined;
      if (reason && file.length <= 200 && extractPatchFiles(spec.id, source.delta)?.includes(file))
        return new ReviewedConflict({
          message: `Fix the ${reason} at ${file}:${match[2]}:${match[3]}.`,
          sourceBuild: true,
          cause: new Error(message),
        });
    }
  }
  // A loader can wrap Node's original error and push the missing path outside the display tail.
  const file = /Cannot find module '([^\r\n]+\.node)'/.exec(stderr)?.[1];
  const error = new Error(message);
  return file && stderr.includes("MODULE_NOT_FOUND")
    ? Object.assign(error, { missingNativeModule: file })
    : error;
}

const repairMarker = ".agent-native-repair";

async function markMissingBinding(workspace: string, file: string) {
  const modules = NodePath.join(workspace, "node_modules");
  if (file !== NodePath.normalize(file)) return;
  await checkDirectory(modules);
  // A compiler may report /private/var for a workspace opened through /var.
  // Check the real managed directory without resolving the missing file itself.
  const root = file.startsWith(modules + NodePath.sep) ? modules : await NodeFSP.realpath(modules);
  if (!file.startsWith(root + NodePath.sep)) return;
  if (await exists(file)) return;
  // Yarn Classic can publish its integrity file even if an extracted cache entry lost its binding.
  // Mark just this installation. The next successful staged replacement drops the marker with it.
  await NodeFSP.writeFile(NodePath.join(modules, repairMarker), "", { flag: "wx" });
  const relative = NodePath.relative(root, file).split(NodePath.sep).join("/");
  return /^(?:.*\/node_modules\/)?@rollup\/rollup-([a-z0-9-]+)\/rollup\.\1\.node$/.test(relative);
}

async function publicationMarker(dir: string) {
  const stat = await NodeFSP.lstat(dir, { bigint: true });
  if (!stat.isDirectory() || stat.ino === 0n) return undefined;
  return NodePath.join(dir, `${NodePath.basename(dir)}.${stat.dev}.${stat.ino}.publishing`);
}

async function pruneInterruptedPublications(appDir: string) {
  const entries = await NodeFSP.readdir(appDir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const owner = /^\.node-install-([1-9]\d{0,9})-[a-zA-Z0-9]{6}$/.exec(entry.name);
    if (!owner) continue;
    try {
      process.kill(Number(owner[1]), 0);
      continue;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") continue;
    }
    const dir = NodePath.join(appDir, entry.name);
    const marker = await publicationMarker(dir).catch(() => undefined);
    if (!marker) continue;
    const proof = await exists(marker).catch(() => undefined);
    if (!proof?.isFile() || proof.size !== 0) continue;
    await disk.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

const telegramMark = "M23.775 58.77";
const markedFiles = /\.(?:js|mjs|css|html|svg|json)$/;

async function hasTelegramMark(dir: string): Promise<boolean> {
  for (const entry of await NodeFSP.readdir(dir, { withFileTypes: true })) {
    const file = NodePath.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (await hasTelegramMark(file)) return true;
    } else if (entry.isFile() && markedFiles.test(entry.name)) {
      if ((await NodeFSP.readFile(file, "utf8")).includes(telegramMark)) return true;
    }
  }
  return false;
}

// Skyline carries its own icon and name. These files replace upstream's before every build and
// are not part of the editable source.
async function overlaySkylineBrand(source: string, mods: string) {
  const brand = NodePath.join(mods, "brand");
  if (!(await exists(NodePath.join(brand, "public")))?.isDirectory()) {
    throw new Error("Skyline's brand files are missing from this app.");
  }
  for (const dir of ["public", "src"]) {
    await NodeFSP.cp(NodePath.join(brand, dir), NodePath.join(source, dir), {
      recursive: true,
      force: true,
    });
  }
  const pub = NodePath.join(source, "public");
  for (const name of ["get", "share", "unsupported.png"]) {
    await disk.rm(NodePath.join(pub, name), { recursive: true, force: true });
  }
  for (const name of await NodeFSP.readdir(pub)) {
    if (name.includes("-dev")) await disk.rm(NodePath.join(pub, name), { recursive: true });
  }
}

// A download of the GPL-3.0 client carries the license, the source notice and the base patches.
async function finishSkylineDist(distDir: string, mods: string) {
  if (await hasTelegramMark(distDir)) throw new Error("A Telegram logo is still in the build.");
  for (const name of ["LICENSE", "SOURCE.md"]) {
    await NodeFSP.copyFile(NodePath.join(mods, name), NodePath.join(distDir, name));
  }
  const patches = NodePath.join(distDir, "source-patches");
  await NodeFSP.mkdir(patches);
  for (const name of (await NodeFSP.readdir(mods)).filter((item) => item.endsWith(".patch"))) {
    await NodeFSP.copyFile(NodePath.join(mods, name), NodePath.join(patches, name));
  }
}

export function editorModsName(id: string) {
  const spec = editorSourceById(id);
  return spec?.kind === "npm-vite" ? spec.modsDir : id;
}

function defaultBasePatchesDir(id: string): string | undefined {
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resources) return NodePath.join(resources, "editor-mods", editorModsName(id));
  return undefined;
}

async function loadReviewedPatch(
  spec: EditorSourceSpec,
  dir?: string,
  digest = spec.reviewedPatchSha256,
) {
  if (!digest || !dir || !/^[a-f0-9]{64}$/.test(digest)) return;
  const extraPatches = [
    ...(spec.additionalReviewedPatches ?? []),
    ...(spec.retiredReviewedPatches ?? []),
  ];
  const previousOwner = spec.previousReviewedPatchSha256?.includes(digest)
    ? spec.reviewedPatchSha256
    : extraPatches.find((patch) => patch.previousPatchIds?.includes(digest))?.sha256;
  if (
    !previousOwner &&
    digest !== spec.reviewedPatchSha256 &&
    !extraPatches.some((p) => p.sha256 === digest)
  )
    return;
  const packaged = packageForPatch(spec.id, previousOwner ?? digest);
  if (packaged && packaged.manifest.base !== spec.revision) return;
  const reviewed = NodePath.join(dir, packaged?.id ?? "reviewed");
  if (!(await exists(reviewed))?.isDirectory()) return;
  const file = NodePath.join(
    reviewed,
    packaged
      ? previousOwner
        ? NodePath.join("previous", digest + ".patch")
        : "changes.patch"
      : (digest === spec.reviewedPatchSha256 ? spec.revision : digest) + ".patch",
  );
  const info = await exists(file);
  if (!info?.isFile() || info.nlink !== 1 || info.size > maxPatch) return;
  const text = await NodeFSP.readFile(file, "utf8");
  if (NodeCrypto.hash("sha256", text) === digest && validEditorPatch(spec, text)) {
    return text;
  }
}

type ConfiguredReviewedMod = {
  readonly id: string;
  readonly name: string;
  readonly sha256: string;
  readonly previousPatchIds: readonly string[];
  readonly retired?: true;
  readonly supersededByBase?: true;
};

function specReviewedMods(spec: EditorSourceSpec): ConfiguredReviewedMod[] {
  return [
    ...(spec.reviewedPatchSha256
      ? [
          {
            id: spec.id + ":" + spec.reviewedPatchSha256,
            name: packageForPatch(spec.id, spec.reviewedPatchSha256)?.manifest.title ?? spec.name,
            sha256: spec.reviewedPatchSha256,
            previousPatchIds: spec.previousReviewedPatchSha256 ?? [],
          },
        ]
      : []),
    ...(spec.additionalReviewedPatches ?? []).map((patch) => ({
      id: spec.id + ":" + patch.sha256,
      name: patch.name,
      sha256: patch.sha256,
      previousPatchIds: patch.previousPatchIds ?? [],
    })),
    ...(spec.retiredReviewedPatches ?? []).map((patch) => ({
      id: spec.id + ":" + patch.sha256,
      name: patch.name,
      sha256: patch.sha256,
      previousPatchIds: patch.previousPatchIds ?? [],
      retired: true as const,
      ...(patch.supersededByBase ? { supersededByBase: true as const } : {}),
    })),
  ];
}

const nativeBasePatches: Readonly<Record<string, string>> = {
  genoffice: genOfficeSourcePatch,
  mailcraft: mailCraftSourcePatch,
};

async function loadBasePatches(spec: EditorSourceSpec, dir?: string) {
  // A native app can carry a Desktop-owned patch that its browser build must not get.
  const nativePatch = spec.native && nativeBasePatches[spec.id];
  if (nativePatch) {
    if (!validEditorPatch(spec, nativePatch, "base"))
      throw new Error(`Invalid ${spec.name} source patch.`);
    return { patches: [nativePatch], digest: NodeCrypto.hash("sha256", nativePatch) };
  }
  if (!dir || !(await exists(dir))?.isDirectory()) {
    return { patches: [] as string[], digest: NodeCrypto.hash("sha256", "") };
  }
  const names = (await NodeFSP.readdir(dir))
    .filter((name) => name.endsWith(".patch"))
    .sort((a, b) => a.localeCompare(b));
  const patches: string[] = [];
  const hash = NodeCrypto.createHash("sha256");
  const files = names.map((name) => NodePath.join(dir, name));
  if (names.some((name) => name.endsWith("-file-window.patch"))) {
    files.unshift(NodePath.join(dir, "..", "shared", "001-file-window.patch"));
  }
  for (const file of files) {
    const name = NodePath.basename(file);
    const info = await NodeFSP.lstat(file);
    if (!info.isFile() || info.nlink !== 1 || info.size > maxPatch) {
      throw new Error(`Invalid default mod patch ${name}.`);
    }
    const text = await NodeFSP.readFile(file, "utf8");
    if (!text) continue;
    if (!validEditorPatch(spec, text, "base")) {
      throw new Error(`Unsupported file in default mod patch ${name}.`);
    }
    patches.push(text);
    hash.update(name).update("\0").update(text).update("\0");
  }
  return { patches, digest: hash.digest("hex") };
}

function workspaceGuide(spec: EditorSourceSpec) {
  const allowedPaths = `- Allowed paths: ${spec.editableRoots.map((r) => `\`${r}${r.endsWith("/") ? "**" : ""}\``).join(" and ")}.`;
  const proposal = modProposalGuide({
    app: spec.id,
    name: spec.name,
    version: spec.version,
    revision: spec.revision,
    hasBasePatches: true,
  });
  if (spec.kind === "static") {
    return [
      `# ${spec.name} source mod workspace`,
      "",
      `Pinned upstream: ${spec.source} (${spec.version} @ ${spec.revision.slice(0, 12)})`,
      "",
      "You are editing plain static HTML, CSS, and JavaScript source for this app.",
      allowedPaths,
      "- Do NOT edit files outside those paths.",
      modEditingGuide(".js, .mjs, .css, .html, .json, .svg, .txt or .md"),
      "",
      proposal,
    ].join("\n");
  }
  if (spec.kind !== "rust-trunk") {
    const lockfile =
      spec.kind === "node-rollup" || spec.kind.startsWith("npm-") || spec.kind === "node-angular"
        ? "`package-lock.json`"
        : spec.kind === "bun-vite"
          ? "`bun.lock`"
          : isPnpmEditorSource(spec)
            ? "`pnpm-lock.yaml`"
            : "`yarn.lock`";
    return [
      `# ${spec.name} source mod workspace`,
      "",
      `Pinned upstream: ${spec.source} (${spec.version} @ ${spec.revision.slice(0, 12)})`,
      "",
      spec.native
        ? spec.native.guide.editing
        : spec.kind === "node-rollup"
          ? "You are editing Squoosh TypeScript and Preact source. Desktop builds it with Rollup."
          : spec.kind === "node-angular"
            ? "You are editing real upstream TypeScript/Angular source for this app."
            : spec.id === "openpencil"
              ? "You are editing OpenPencil's TypeScript and Vue source. Desktop builds it with Vite."
              : spec.kind === "pnpm-next" || spec.kind === "npm-next-standalone"
                ? "You are editing the app's TypeScript and React source. Desktop builds it with Next.js."
                : "You are editing the upstream TypeScript source for this app.",
      ...(spec.native ? [spec.native.guide.keep] : []),
      ...(spec.kind === "npm-vite"
        ? [
            "- Telegram's API terms require sponsored messages to stay visible. Never hide, remove, filter or restyle them, and never touch files or code that mention them.",
            "- Skyline is an unofficial client. Never add the Telegram logo or any other Telegram mark.",
          ]
        : []),
      allowedPaths,
      `- Do NOT edit \`package.json\`, ${lockfile}, build or TypeScript configs, or files outside those paths.`,
      modEditingGuide(
        (spec.extraExtensions?.map((extension) => extension + ", ").join("") ?? "") +
          ".ts, .tsx, .js, .jsx, .mjs, .cjs, .css, .scss, .html, .json, .svg, .txt or .md",
      ),
      "",
      proposal,
    ].join("\n");
  }
  return [
    `# ${spec.name} source mod workspace`,
    "",
    `Pinned upstream: ${spec.source} (${spec.version} @ ${spec.revision.slice(0, 12)})`,
    "",
    spec.native?.guide.editing ??
      "You are editing real upstream Rust/WebAssembly + web source for this app.",
    `- Allowed paths: \`${spec.webDir}/**\` and \`crates/*/src/**\`.`,
    "- Do NOT edit `Cargo.toml`, `Cargo.lock`, `Trunk.toml`, `build.rs`, or files outside those paths.",
    spec.native?.guide.keep ??
      `- Preserve \`<canvas id="${spec.canvasId}"></canvas>\` in \`${spec.webDir}/index.html\` so launcher mods keep working.`,
    modEditingGuide(".rs, .html, .js, .mjs, .css, .json, .svg, .wgsl, .txt or .md"),
    "",
    proposal,
  ].join("\n");
}

export function createEditorSourceEditions(
  root: string,
  options: EditorSourceEditionsOptions = {},
) {
  const resolveSpec = options.resolveSpec ?? editorSourceById;
  const now = options.now ?? Date.now;
  const basePatchesDir = options.basePatchesDir ?? defaultBasePatchesDir;
  const reviewedPatch = async (spec: EditorSourceSpec, digest = spec.reviewedPatchSha256) =>
    (await loadReviewedPatch(spec, basePatchesDir(spec.id), digest)) ??
    (digest ? await options.livePatch?.(spec, digest) : undefined);
  const home = NodePath.join(root, "home");
  const temp = NodePath.join(root, "tmp");
  const cargoHome = NodePath.join(root, "cargo-home");
  const fontsBase = NodePath.join(root, "fonts");
  const translationsBase = NodePath.join(root, "craft-i18n");
  const previewing = new Set<string>();
  // Serves the unmodified build in place of the kept edition. Never written to disk:
  // comparing never moves, deletes or rebuilds an edition, and a restart shows the kept one.
  const showingOriginal = new Set<string>();
  // Status and protocol reads recreate appManager. Dismissing the warning
  // doesn't repair a build, so remember the broken selection across reads.
  const failedSelections = new Map<string, string>();
  const loggedFallbacks = new Set<string>();
  // appManager is created per request. Share the in-flight scan and its verified file
  // digests across an editor's chunk requests, never the asset contents.
  const verifiedAssets = new Map<string, { key: string; ready: Promise<VerifyAsset> }>();
  const runtimeNodes = new Map<string, Promise<string>>();
  const setupAllowed = new Set<string>();
  const activeJobs = new Map<
    string,
    {
      action: "prepare" | "preview" | "upgrade";
      startedAt: number;
      cold: boolean;
      stage?: GetStage;
    }
  >();
  const lastBuilds = new Map<string, EditorBuildSummary>();
  // Aborts the tools of the build running for an app when disk space runs low or it is cancelled.
  const buildSignals = new Map<string, AbortSignal>();
  const buildGuards = new Set<AbortController>();
  // Checkouts whose AFFiNE install is running now.
  const installing = new Set<string>();
  let buildsStopped = false;
  const freeSpace = (dir: string) =>
    options.freeBytes
      ? options.freeBytes()
      : NodeFSP.statfs(dir).then(({ bavail, bsize }) => bavail * bsize);

  const baseEnv: NodeJS.ProcessEnv = {
    PATH: [
      NodePath.join(NodeOS.homedir(), ".cargo/bin"),
      NodePath.join(NodeOS.homedir(), ".bun/bin"),
      NodePath.join(NodeOS.homedir(), ".local/bin"),
      "/opt/homebrew/bin",
      "/usr/local/bin",
      "/usr/bin",
      "/bin",
      process.env.PATH,
    ]
      .filter(Boolean)
      .join(NodePath.delimiter),
    HOME: home,
    TMPDIR: temp,
    CARGO_HOME: cargoHome,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_TERMINAL_PROMPT: "0",
    CI: "1",
    DO_NOT_TRACK: "1",
    TRUNK_SKIP_VERSION_CHECK: "true",
    TRUNK_BUILD_MINIFY: "false",
    ...options.env,
  };

  const tools = createEditorBuildTools(
    root,
    baseEnv,
    options.autoInstall === undefined ? {} : { autoInstall: options.autoInstall },
  );
  const skylineIdentityReady = options.skylineIdentityReady ?? (() => false);

  function requireSpec(id: string): EditorSourceSpec {
    const spec = resolveSpec(id);
    if (
      !spec ||
      !commit.test(spec.revision) ||
      (spec.kind === "rust-trunk" &&
        ((spec.id !== "notecraft" && !commit.test(spec.fontsRevision ?? "")) ||
          (spec.i18nRevision !== undefined && !commit.test(spec.i18nRevision))))
    ) {
      throw new Error(`Source editing is not configured for ${id}.`);
    }
    return spec;
  }

  async function initialize(appDir: string) {
    for (const dir of [root, home, temp, cargoHome, fontsBase, appDir]) {
      await NodeFSP.mkdir(dir, { recursive: true, mode: 0o700 });
      await checkDirectory(dir);
    }
  }

  // Downloads are git fetches, installs are package installs, and every other tool run is the
  // build. Commands that only inspect the checkout have no stage.
  function toolStage(program: string, args: readonly string[]): GetStage | undefined {
    return program === "git"
      ? args[0] === "fetch"
        ? "downloading"
        : undefined
      : args[0] === "install" ||
          args[0] === "ci" ||
          (args[1] === "workspaces" && args[2] === "focus") ||
          (program === "node" && (args[1] === "install" || args[1] === "--ensure"))
        ? "installing"
        : "building";
  }

  // Every shown job reports, including a reviewed mod's apply build.
  function reportStage(id: string, stage: GetStage | undefined) {
    const job = activeJobs.get(id);
    if (!job || !options.onStage || !stage || job.stage === stage) return;
    job.stage = stage;
    options.onStage(id, stage, job.startedAt);
  }

  const run: typeof runTool = (spec, cwd, program, args, opts) =>
    toolStage(program, args) === "building"
      ? buildSlots.run(
          () => runTool(spec, cwd, program, args, opts),
          buildSignals.get(spec.id),
          () => reportStage(spec.id, "waiting"),
        )
      : runTool(spec, cwd, program, args, opts);

  async function runTool(
    spec: EditorSourceSpec,
    cwd: string,
    program: "git" | "cargo" | "wasm-bindgen" | "trunk" | "node" | "yarn" | "bun" | "npm" | "pnpm",
    args: string[],
    opts: {
      input?: string | undefined;
      gitIndex?: string | undefined;
      source?: { workspace: string; delta: string };
      env?: NodeJS.ProcessEnv | undefined;
      timeout?: number | undefined;
    } = {},
  ) {
    const command = await tools.command(spec, program);
    const mergedEnv: NodeJS.ProcessEnv = {
      ...command.env,
      ...opts.env,
      ...(opts.gitIndex ? { GIT_INDEX_FILE: opts.gitIndex } : {}),
    };
    if (spec.kind === "npm-vite") {
      delete mergedEnv.TELEGRAM_API_ID;
      delete mergedEnv.TELEGRAM_API_HASH;
    }
    if (spec.id === "opendaw" && program !== "git") delete mergedEnv.CI;
    // Squoosh resolves tsc with which() and passes its path through a shell. A
    // relative bin directory keeps spaces in the app data path out of the command.
    if (spec.kind === "node-rollup" && program === "node") {
      mergedEnv.PATH = ["./node_modules/.bin", mergedEnv.PATH].join(NodePath.delimiter);
    }
    // The PostHog build script shells out to bin names such as oxfmt that only its checkout provides.
    if (isPnpmEditorSource(spec) && program === "node") {
      mergedEnv.PATH = [
        NodePath.join(cwd, "node_modules/.bin"),
        NodePath.join(cwd, "../node_modules/.bin"),
        mergedEnv.PATH,
      ]
        .filter(Boolean)
        .join(NodePath.delimiter);
    }
    const finalArgs = [...(command.prefixArgs ?? []), ...args];
    const signal = buildSignals.get(spec.id);
    signal?.throwIfAborted();
    reportStage(spec.id, toolStage(program, args));
    // Each tool leads its own process group, so stopping it also stops the cargo or npm processes
    // it started. Only spawn honours detached: execFile drops it.
    return new Promise<string>((resolve, reject) => {
      const child = NodeChildProcess.spawn(command.program, finalArgs, {
        cwd,
        env: mergedEnv,
        detached: true,
        stdio: "pipe",
      });
      const output = { stdout: [] as Buffer[], stderr: [] as Buffer[] };
      let bytes = 0;
      let failure: Error | undefined;
      let stopped: Error | undefined;
      let stoppedBecause: "timeout" | "output-limit" | undefined;
      const stop = () => {
        try {
          if (child.pid) return void process.kill(-child.pid, "SIGKILL");
        } catch {}
        child.kill("SIGKILL");
      };
      // A timeout or runaway output stops the whole group at once, so a tool that ignores SIGTERM
      // cannot outlive it, and nothing more is kept.
      const fail = (error: Error) => {
        if (failure) return;
        failure = stopped = error;
        stop();
      };
      const deadline = editorCommandDeadline(
        program,
        (error) => {
          if (!failure) stoppedBecause = "timeout";
          fail(error);
        },
        opts.timeout,
      );
      const collect = (stream: "stdout" | "stderr") => (chunk: Buffer) => {
        if (failure) return;
        bytes += chunk.length;
        if (bytes > 24 * 1024 * 1024) {
          if (!failure) stoppedBecause = "output-limit";
          return fail(new Error(`${program} printed more output than it may.`));
        }
        deadline.output();
        output[stream].push(chunk);
      };
      child.stdout.on("data", collect("stdout"));
      child.stderr.on("data", collect("stderr"));
      child.on("error", (error) => {
        failure ??= error;
      });
      child.on("close", (code, killedBy) => {
        deadline.close();
        signal?.removeEventListener("abort", stop);
        const stdout = Buffer.concat(output.stdout).toString("utf8");
        const stderr = Buffer.concat(output.stderr).toString("utf8");
        // merge-tree reports unmerged stages on stdout with exit status 1.
        const conflicts =
          program === "git" &&
          args[2] === "merge-tree" &&
          code === 1 &&
          /^[a-f0-9]{40}\0[^\0]/.test(stdout);
        const error =
          failure ??
          (code === 0 || conflicts
            ? undefined
            : new Error(`Command failed: ${command.program} exited with ${code ?? killedBy}`));
        if (signal?.aborted) {
          reject(signal.reason);
        } else if (error) {
          // Only what the runner itself saw: its deadline, its output cap, a missing binary or a
          // numeric exit. A signal or an unexplained error names a step but no cause.
          const cause =
            stoppedBecause ??
            ((error as NodeJS.ErrnoException).code === "ENOENT"
              ? "tool-missing"
              : !failure && typeof code === "number"
                ? "exit"
                : undefined);
          const stage = failureStage(program, args);
          const found: FailureEvidence = { ...(stage && { stage }), ...(cause && { cause }) };
          const settle = (error: Error) => reject(withFailureEvidence(error, found));
          // Turbo can print V8's fatal error on stdout, then leave only npm's exit
          // summary on stderr. Keep the diagnosis without forwarding the stack.
          const heap =
            /JavaScript heap out of memory|FATAL ERROR: (?:Reached heap limit|Ineffective mark-compacts near heap limit)/i;
          const message =
            !failure && program === "npm" && (heap.test(stdout) || heap.test(stderr))
              ? "JavaScript heap out of memory."
              : (error as NodeJS.ErrnoException).code === "ENOENT"
                ? `Finish setting up ${spec.name} build tools and try again.`
                : (stopped?.message ?? (stderr.trim() || stdout.trim() || error.message)).slice(
                    -2000,
                  );
          const detail = `${program} failed. ${message}`;
          if (
            (program === "trunk" || program === "cargo") &&
            !failure &&
            opts.source &&
            /error(?:\[E\d+\])?:/.test(stderr)
          ) {
            const files = extractPatchFiles(spec.id, opts.source.delta);
            for (const match of stderr.matchAll(/--> ([^:\r\n]+\.rs):(\d{1,7}):(\d{1,5})/g)) {
              const path = files?.find(
                (file) =>
                  file === match[1] ||
                  file ===
                    NodePath.relative(opts.source!.workspace, NodePath.resolve(cwd, match[1]!)),
              );
              if (path)
                return settle(
                  new ReviewedConflict({
                    message: `Fix the Rust compiler error at ${path}:${match[2]}:${match[3]}.`,
                    sourceBuild: true,
                    cause: new Error(detail),
                  }),
                );
            }
          }
          settle(
            (spec.kind === "node-vite" ||
              spec.kind === "bun-vite" ||
              spec.kind === "pnpm-esbuild") &&
              (program === "node" || program === "bun")
              ? nodeBuildFailure(
                  spec,
                  cwd,
                  detail,
                  stderr,
                  !failure && code === 1 ? opts.source : undefined,
                )
              : new Error(detail),
          );
        } else {
          resolve(stdout);
        }
      });
      signal?.addEventListener("abort", stop, { once: true });
      child.stdin.on("error", (err: NodeJS.ErrnoException) => {
        if (err.code !== "EPIPE") fail(err);
      });
      child.stdin.end(opts.input);
    });
  }

  function appPaths(id: string) {
    const spec = resolveSpec(id);
    const appDir = NodePath.join(root, spec?.native?.dataDir ?? id);
    const stateFile = NodePath.join(appDir, "editions.json");
    const targetDir = NodePath.join(appDir, "target");
    const dir = (edition: Edition) => NodePath.join(appDir, edition.id);
    const dist = (edition: Edition) => NodePath.join(dir(edition), "dist");
    const changes = (edition: Edition) => NodePath.join(dir(edition), "changes.patch");
    const delta = (edition: Edition) => NodePath.join(dir(edition), "latest.patch");
    return { appDir, stateFile, targetDir, dir, dist, changes, delta };
  }

  // The first queued mutation and all readers share this startup step. Status
  // never waits behind a long build, and a failed repair leaves the old record in force.
  const startup = new Map<string, Promise<void>>();
  function initialRepair(id: string) {
    let ready = startup.get(id);
    if (!ready) {
      ready = Promise.resolve()
        .then(() => options.community && appManager(id).repairUninstall())
        .catch(() => undefined);
      startup.set(id, ready);
    }
    return ready;
  }
  function appManager(id: string) {
    const spec = requireSpec(id);
    const paths = appPaths(id);
    const { native } = spec;
    const communityId = options.browserMail ? "mailcraft-browser" : id;
    const history = createModHistory(NodePath.join(paths.appDir, "history"), {
      app: id,
      version: spec.version,
    });
    const refresh = (workspace: string) =>
      syncModAgentFiles(workspace, history, workspaceGuide(spec)).catch(() => undefined);
    // The newest saved change is kept so a later chat can isolate it. History never blocks a save.
    const remember = async (edition: Edition, active: Checkout, kind: "edit" | "reviewed") => {
      const patch = await NodeFSP.readFile(paths.delta(edition), "utf8").catch(() => "");
      await history
        .record({
          kind,
          base: active.revision,
          basePatchDigest: active.basePatchDigest,
          patch,
        })
        .catch(() => undefined);
    };

    async function verify(edition: Edition | undefined, manifest?: Map<string, string>) {
      if (edition && (await fingerprint(paths.dir(edition), manifest)) !== edition.digest) {
        throw new Error(`The saved ${spec.name} edition has changed.`);
      }
    }

    async function readStored(): Promise<State | undefined> {
      if (!(await exists(paths.stateFile))) return undefined;
      const state = JSON.parse(await NodeFSP.readFile(paths.stateFile, "utf8")) as State;
      if (
        state.pendingDraft !== undefined &&
        (!commit.test(state.pendingDraft) || !state.pendingTree || !commit.test(state.pendingTree))
      ) {
        throw new Error("Invalid interrupted editor installation.");
      }
      if (state.skipAutomatic !== undefined && !commit.test(state.skipAutomatic)) {
        throw new Error(`Invalid ${spec.name} update preference.`);
      }
      for (const ref of [state.active, state.prior]) {
        if (
          ref !== undefined &&
          (!/^workspace(?:-[a-zA-Z0-9]{6})?$/.test(ref.id) ||
            !commit.test(ref.revision) ||
            !/^[a-f0-9]{64}$/.test(ref.basePatchDigest) ||
            (ref.version !== undefined && (typeof ref.version !== "string" || !ref.version.trim())))
        ) {
          throw new Error(`Invalid local ${spec.name} workspace.`);
        }
      }
      for (const edition of [state.stock, state.preview, state.saved, state.previous]) {
        if (
          edition !== undefined &&
          (!/^edition-[a-zA-Z0-9]{6}$/.test(edition.id) ||
            !/^[a-f0-9]{64}$/.test(edition.digest) ||
            !/^[a-f0-9]{64}$/.test(edition.sourceDigest))
        ) {
          throw new Error(`Invalid local ${spec.name} edition.`);
        }
      }
      return state;
    }

    async function repairUninstall() {
      const state = await readStored();
      const community = options.community;
      const saved = state?.saved;
      const previous = state?.previous;
      const undo = state?.reviewedUndo;
      if (!community || !state || state.pendingTree || !saved || !previous || !undo?.length) return;
      if (id === "mailcraft") await options.beforeMailRepair?.();
      const fixed = await recoverUninstall(
        checkout(state.active),
        community,
        communityId,
        saved,
        previous,
        undo,
      );
      if (fixed)
        await writeState(state, { ...state, ...fixed }, (commit) =>
          community.publish(communityId, fixed.saved, commit),
        );
    }

    async function read(): Promise<State | undefined> {
      await initialRepair(id);
      return readStored();
    }

    async function writeState(
      old: State | undefined,
      next: State,
      publishState: (commit: () => Promise<void>) => Promise<void>,
      beforeCommit?: () => Promise<void>,
    ) {
      const stage = NodePath.join(
        paths.appDir,
        `.editions-${NodeCrypto.randomBytes(16).toString("hex")}.tmp`,
      );
      await NodeFSP.writeFile(stage, JSON.stringify(next), { flag: "wx", flush: true });
      try {
        await unchanged(old);
        await publishState(async () => {
          await beforeCommit?.();
          await NodeFSP.rename(stage, paths.stateFile);
        });
      } catch (error) {
        await NodeFSP.rm(stage, { force: true });
        throw error;
      }
    }

    async function unchanged(state: State | undefined) {
      if (JSON.stringify(await readStored()) !== JSON.stringify(state)) {
        throw new Error(`The ${spec.name} edition changed. Try again.`);
      }
    }

    async function cleanupRetired(old: State, next: State) {
      for (const [ref, saved] of [
        [old.active, old.saved],
        [old.prior, old.previous],
      ] as const) {
        if (!ref || ref.id === next.active.id || ref.id === next.prior?.id) continue;
        const retired = checkout(ref);
        await retired
          .assertClean(saved)
          .then(() => disk.rm(retired.workspace, { recursive: true, force: true }))
          .catch(() => undefined);
      }
      for (const item of [old.stock, old.preview, old.saved, old.previous]) {
        if (
          item &&
          // A retired page may still load assets. The next startup sweeps its directory.
          !options.servingEdition?.(id, item.id) &&
          ![next.stock, next.preview, next.saved, next.previous].some((e) => e?.id === item.id)
        ) {
          await disk.rm(paths.dir(item), { recursive: true, force: true }).catch(() => undefined);
        }
      }
    }

    // Names the version the next published save creates. Calls for one app are serialized.
    let checkpointTitle: string | undefined;
    let restoredFrom: string | undefined;
    let restoring: PersonalEdition["origins"];
    let removingPatches: string[] | undefined;
    // Every saved version lands in the history. History never blocks a save.
    async function track(old: State | undefined, next: State) {
      const moved = !!old && old.active.id !== next.active.id;
      if (!moved && old?.saved?.id === next.saved?.id) return;
      const title = checkpointTitle ?? "Saved changes";
      checkpointTitle = undefined;
      try {
        const repo = checkout(next.active);
        const book = createCheckpoints(repo.git);
        if (old && moved) await book.carry(checkout(old.active).workspace);
        const entry = {
          baseTree: await repo.baseTree(),
          baseRevision: next.active.revision,
          basePatchDigest: next.active.basePatchDigest,
        };
        // Versions kept before history existed become its first entry.
        if (!moved && old?.saved && !(await book.list()).length)
          await book.record({
            ...entry,
            tree: await repo.savedTree(old.saved),
            origins: next.previous?.id === old.saved.id ? next.previous.origins : old.saved.origins,
            personal: old.saved.personal,
            title: "Earlier changes",
          });
        await book.record({
          ...entry,
          tree: await repo.savedTree(next.saved),
          origins: next.saved?.origins,
          personal: next.saved?.personal,
          title,
          restoredFrom,
        });
      } catch {
        // A missing history entry only shortens the list.
      }
    }

    async function publish(
      old: State | undefined,
      next: State,
      opts: {
        readonly beforeCommit?: (() => Promise<void>) | undefined;
        readonly deferCleanup?: boolean;
        readonly keepDraft?: boolean | AdaptedDraft | undefined;
      } = {},
    ) {
      // The app may have reopened while a build was running.
      if (old?.saved && old.saved.id !== next.saved?.id) await options.beforeEditionSwitch?.(id);
      if (next.preview && next.preview.id !== old?.preview?.id)
        await options.community?.checkPreview(communityId, old?.saved);
      const switching =
        !!options.community &&
        (old?.saved?.id !== next.saved?.id || old?.saved?.origins !== next.saved?.origins);
      const consumed = switching
        ? await options.community?.snapshot(
            communityId,
            old,
            next,
            next.saved && isStock(next, next.saved) ? [] : restoring,
            opts.keepDraft,
            removingPatches,
            old?.saved && next.saved && old.active.id === next.active.id
              ? () => removedDigest(checkout(old.active), old.saved!, next.saved!)
              : undefined,
          )
        : undefined;
      // Only later, independent changes can be shared from a private restore.
      if (
        old?.saved?.personal &&
        next.saved &&
        next.saved.id !== old.previous?.id &&
        next.saved.sourceDigest !== unmodifiedSource
      )
        next.saved = { ...next.saved, personal: true };
      const switchBundle = !!native && old?.saved?.id !== next.saved?.id;
      if (switchBundle && next.saved) {
        const files = new Map<string, string>();
        await verify(next.saved, files);
        const hash = files.get("dist/" + nativeIdentity(native));
        if (!hash) throw new Error(`Missing ${spec.name} executable.`);
        next.saved = { ...next.saved, [native.hashKey]: hash };
      }
      await writeState(
        old,
        next,
        async (commit) => {
          const commitState = () =>
            switching && options.community
              ? options.community.publish(communityId, next.saved, commit, consumed)
              : commit();
          if (switchBundle) {
            await options.beforeEditionSwitch?.(id);
            await publishDockBundle(next.saved, commitState, !!opts.keepDraft && !restoring);
          } else await commitState();
        },
        opts.beforeCommit,
      );
      savedAppsChanged();
      // Before cleanup, so a retired checkout can still hand its history over.
      await track(old, next);
      if (old && !opts.deferCleanup) {
        await cleanupRetired(old, next);
      }
    }

    // A sparse checkout lacks the files of the folders it leaves out, so another checkout cannot be
    // fetched from it. Those editors fetch the pinned source again, under the same rules.
    const fetchFrom = (checkoutDir: string) =>
      "sparseRules" in spec && spec.sparseRules ? spec.source : checkoutDir;

    async function fetchRepo(stage: string, sourceUrl: string, revision: string) {
      const remote =
        sourceUrl.startsWith("http") && !sourceUrl.endsWith(".git")
          ? `${sourceUrl}.git`
          : sourceUrl;
      await run(spec, stage, "git", ["init", "--quiet"]);
      // Directories under another license are filtered out before any file is downloaded.
      const sparseRules = "sparseRules" in spec ? spec.sparseRules : undefined;
      const sparse = !!sparseRules && sourceUrl === spec.source;
      await run(spec, stage, "git", [
        "fetch",
        "--quiet",
        "--no-auto-maintenance",
        "--no-tags",
        "--depth=1",
        ...(sparse ? ["--filter=blob:none"] : []),
        remote,
        revision,
      ]);
      if (sparse) {
        await run(spec, stage, "git", ["sparse-checkout", "set", "--no-cone", ...sparseRules]);
      }
      // Skip Git LFS smudge filters so repos with LFS test fixtures check out offline
      // without invoking git-lfs, while repos without LFS behave identically.
      await run(spec, stage, "git", [
        "-c",
        "filter.lfs.process=",
        "-c",
        "filter.lfs.smudge=cat",
        "-c",
        "filter.lfs.clean=cat",
        "-c",
        "filter.lfs.required=false",
        "checkout",
        "--quiet",
        "--detach",
        revision,
      ]);
    }

    async function ensureAssetRepo(base: string, source: string, revision: string) {
      const dir = NodePath.join(base, revision);
      await NodeFSP.mkdir(base, { recursive: true, mode: 0o700 });
      await checkDirectory(base);
      if ((await exists(NodePath.join(dir, ".git")))?.isDirectory()) return dir;
      const stage = await NodeFSP.mkdtemp(NodePath.join(base, "fetch-"));
      try {
        await fetchRepo(stage, source, revision);
        // Two editors can finish the same shared checkout concurrently.
        try {
          await NodeFSP.rename(stage, dir);
        } catch (error) {
          if (!(await exists(NodePath.join(dir, ".git")))?.isDirectory()) throw error;
        }
        return dir;
      } finally {
        await disk.rm(stage, { recursive: true, force: true });
      }
    }

    async function hasNodeDeps(workspace: string) {
      const modules = NodePath.join(workspace, "node_modules");
      if (!(await exists(NodePath.join(modules, ".yarn-integrity")))?.isFile()) return false;
      if (await exists(NodePath.join(modules, repairMarker))) return false;
      for (const entry of ["vite/bin/vite.js", "vite/dist/node/cli.js"]) {
        const file = await exists(NodePath.join(modules, entry));
        if (!file?.isFile() || file.size === 0) return false;
      }
      return true;
    }

    async function installNodeDeps(workspace: string) {
      const yarnCache = NodePath.join(root, "yarn-cache");
      await NodeFSP.mkdir(yarnCache, { recursive: true, mode: 0o700 });
      await run(
        spec,
        workspace,
        "yarn",
        [
          "install",
          "--frozen-lockfile",
          "--ignore-scripts",
          "--non-interactive",
          "--cache-folder",
          yarnCache,
        ],
        { timeout: 300_000 },
      );
    }

    // Both Bun and pnpm prerequisites run tsx. Its Unix socket must fit even under a long profile path.
    function prerequisiteTemp() {
      return NodeFSP.mkdtempDisposable("/tmp/an-prereq-");
    }

    async function ensureBunDepsAndPrereqs(workspace: string) {
      if (spec.kind !== "bun-vite") return;
      const readyMarker = NodePath.join(workspace, ".agent-native-bun-prereqs-ready");
      if ((await exists(readyMarker))?.isFile()) return;
      const bunCache = NodePath.join(root, "bun-cache");
      await NodeFSP.mkdir(bunCache, { recursive: true, mode: 0o700 });
      const bunEnv: NodeJS.ProcessEnv = {
        BUN_INSTALL_CACHE_DIR: bunCache,
        HYPERFRAMES_SKIP_SKILLS: "1",
        HYPERFRAMES_NO_TELEMETRY: "1",
        DO_NOT_TRACK: "1",
      };
      const viteCandidates = [
        NodePath.join(workspace, spec.webDir, "node_modules/vite/bin/vite.js"),
        NodePath.join(workspace, "node_modules/vite/bin/vite.js"),
      ];
      let hasVite = false;
      for (const candidate of viteCandidates) {
        if ((await exists(candidate))?.isFile()) {
          hasVite = true;
          break;
        }
      }
      if (!hasVite) {
        await run(spec, workspace, "bun", ["install", "--frozen-lockfile", "--ignore-scripts"], {
          env: bunEnv,
          timeout: 300_000,
        });
      }
      await using scratch = await prerequisiteTemp();
      for (const filter of spec.workspacePrereqFilters) {
        await run(spec, workspace, "bun", ["run", "--filter", filter, "build"], {
          env: { ...bunEnv, TMPDIR: scratch.path },
          timeout: 300_000,
        });
      }
      await NodeFSP.writeFile(readyMarker, `${spec.revision}\n`);
    }

    async function angularPackageScript(packages: string) {
      const source = await NodeFSP.readFile(NodePath.join(packages, "build-packages.js"), "utf8");
      const safe = source.replace(
        "execAsync(`cd ${pluginPath} && ${plugin.buildCommand}`)",
        "execAsync(plugin.buildCommand, { cwd: pluginPath })",
      );
      if (safe === source) throw new Error("Check the Super Productivity package build command.");
      return safe;
    }

    async function angularReady(workspace: string) {
      const marker = NodePath.join(workspace, ".agent-native-angular-prereqs-ready");
      return (
        (await NodeFSP.readFile(marker, "utf8").catch(() => "")) === `plugins:${spec.revision}\n`
      );
    }

    async function ensureAngularDepsAndPrereqs(workspace: string) {
      if (spec.kind !== "node-angular") return;
      const readyMarker = NodePath.join(workspace, ".agent-native-angular-prereqs-ready");
      if (await angularReady(workspace)) return;
      const npmCache = NodePath.join(root, "npm-cache");
      await NodeFSP.mkdir(npmCache, { recursive: true, mode: 0o700 });
      const npmEnv: NodeJS.ProcessEnv = {
        npm_config_cache: npmCache,
        npm_config_ignore_scripts: "true",
        NG_CLI_ANALYTICS: "false",
        DO_NOT_TRACK: "1",
      };
      const ngCli = NodePath.join(workspace, "node_modules/@angular/cli/bin/ng.js");
      if (!(await exists(ngCli))?.isFile()) {
        await run(spec, workspace, "npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], {
          env: npmEnv,
        });
      }
      const tsPatchBin = NodePath.join(workspace, "node_modules/ts-patch/bin/ts-patch.js");
      if ((await exists(tsPatchBin))?.isFile()) {
        await run(spec, workspace, "node", [tsPatchBin, "install", "-s"], {
          env: npmEnv,
          timeout: 60_000,
        });
      }
      // The managed Node distribution includes npm-cli.js but no bin/npm link.
      // Upstream runs npm ci in plugin-dev, then npm run build in each workspace.
      const npm = await tools.command(spec, "npm");
      await using bin = await NodeFSP.mkdtempDisposable(NodePath.join(temp, "angular-bin-"));
      await NodeFSP.symlink(npm.prefixArgs![0]!, NodePath.join(bin.path, "npm"));
      npmEnv.PATH = [bin.path, npm.env.PATH].join(NodePath.delimiter);

      // Upstream interpolates an unquoted absolute path into a shell command.
      // Keep the runner outside the checkout even if the process is killed.
      // Its only relative dependency and __dirname lookup are in plugin-dev.
      const packages = NodePath.join(workspace, "packages");
      const script = NodePath.join(bin.path, "runner", "build-packages.cjs");
      await NodeFSP.mkdir(NodePath.dirname(script));
      await NodeFSP.symlink(
        NodePath.join(packages, "plugin-dev"),
        NodePath.join(NodePath.dirname(script), "plugin-dev"),
        "dir",
      );
      await NodeFSP.writeFile(script, await angularPackageScript(packages), { flag: "wx" });
      await run(spec, workspace, "node", [script], { env: npmEnv, timeout: 900_000 });
      await NodeFSP.writeFile(readyMarker, `plugins:${spec.revision}\n`);
    }

    async function ensurePnpmDepsAndPrereqs(workspace: string) {
      if (!isPnpmEditorSource(spec)) return;
      const readyMarker = NodePath.join(workspace, ".agent-native-pnpm-ready");
      if ((await exists(readyMarker))?.isFile()) return;
      const store = NodePath.join(root, "pnpm-store");
      await NodeFSP.mkdir(store, { recursive: true, mode: 0o700 });
      const pnpmEnv: NodeJS.ProcessEnv = {
        npm_config_store_dir: store,
        COREPACK_ENABLE_AUTO_PIN: "0",
      };
      // Install scripts stay off. Only the reviewed build steps below run project code.
      await run(
        spec,
        workspace,
        "pnpm",
        [
          "install",
          "--frozen-lockfile",
          "--ignore-scripts",
          ...spec.installFilters.flatMap((filter) => ["--filter", filter]),
        ],
        { env: pnpmEnv, timeout: 900_000 },
      );
      // Native SQLite is required by the local server. Keep all other install hooks off.
      if (spec.kind === "pnpm-next") {
        await run(
          spec,
          workspace,
          "pnpm",
          ["--filter", "@open-design/daemon", "rebuild", "better-sqlite3"],
          { env: pnpmEnv, timeout: 300_000 },
        );
      }
      await using scratch = await prerequisiteTemp();
      for (const prereq of spec.workspacePrereqs) {
        await run(
          spec,
          NodePath.join(workspace, prereq.dir),
          "pnpm",
          [
            ...(prereq.filters?.flatMap((filter) => ["--filter", filter]) ?? []),
            ...(prereq.script
              ? ["run", prereq.script]
              : prereq.filters
                ? ["build"]
                : ["run", "build"]),
          ],
          { env: { ...pnpmEnv, TMPDIR: scratch.path }, timeout: 900_000 },
        );
      }
      await NodeFSP.writeFile(readyMarker, `${spec.revision}\n`);
    }

    async function writeExcludeAndGuide(workspace: string) {
      const excludePath = NodePath.join(workspace, ".git/info/exclude");
      await NodeFSP.mkdir(NodePath.dirname(excludePath), { recursive: true });
      const lines = [
        ".DS_Store",
        "target/",
        "dist/",
        ".angular/",
        "node_modules/",
        "packages/*/node_modules/",
        "packages/*/dist/",
        "src/app/config/env.generated.ts",
        `${spec.webDir}/build/`,
        ".agent-native-mod-guide.md",
        ".agent-native-proposal/",
        ".agent-native-base-patches/",
        ".agent-native-bun-prereqs-ready",
        ".agent-native-angular-prereqs-ready",
        ".agent-native-pnpm-ready",
      ];
      await NodeFSP.writeFile(excludePath, lines.join("\n") + "\n");
      await NodeFSP.writeFile(
        NodePath.join(workspace, ".agent-native-mod-guide.md"),
        workspaceGuide(spec),
      );
    }

    function checkout(ref: Checkout, indexName = "draft.index", scratch?: string) {
      const workspace = NodePath.join(paths.appDir, ref.id);
      const webDir = NodePath.join(workspace, spec.webDir);
      const entryFile = NodePath.join(
        webDir,
        spec.native
          ? spec.native.entryFile
          : spec.kind === "node-rollup"
            ? "rollup.config.js"
            : spec.kind === "node-angular" || spec.kind === "pnpm-esbuild"
              ? "src/index.html"
              : spec.kind === "pnpm-next" || spec.kind === "npm-next-standalone"
                ? "app/layout.tsx"
                : spec.id === "openslide"
                  ? "open-slide.config.ts"
                  : spec.id === "affine"
                    ? "src/index.tsx"
                    : "index.html",
      );
      const index = NodePath.join(scratch ?? NodePath.join(workspace, ".git"), indexName);
      const inspectEnv = scratch
        ? {
            GIT_OPTIONAL_LOCKS: "0",
            GIT_OBJECT_DIRECTORY: scratch,
            GIT_ALTERNATE_OBJECT_DIRECTORIES: NodePath.join(workspace, ".git", "objects"),
          }
        : undefined;
      const basePatchCache = NodePath.join(workspace, ".agent-native-base-patches");

      const git = (args: string[], input?: string) =>
        run(spec, workspace, "git", ["-c", "core.hooksPath=/dev/null", ...args], {
          input,
          env: inspectEnv,
        });
      const indexed = (args: string[], input?: string) =>
        run(spec, workspace, "git", ["-c", "core.hooksPath=/dev/null", ...args], {
          input,
          gitIndex: index,
          env: inspectEnv,
        });

      async function saveBasePatchesCopy(patches: readonly string[]) {
        await disk.rm(basePatchCache, { recursive: true, force: true });
        await NodeFSP.mkdir(basePatchCache, { recursive: true, mode: 0o700 });
        for (const [idx, text] of patches.entries()) {
          await NodeFSP.writeFile(
            NodePath.join(basePatchCache, `${String(idx).padStart(3, "0")}.patch`),
            text,
          );
        }
      }

      async function readBasePatchesCopy(): Promise<string[]> {
        if (!(await exists(basePatchCache))?.isDirectory()) return [];
        const names = (await NodeFSP.readdir(basePatchCache))
          .filter((name) => name.endsWith(".patch"))
          .sort((a, b) => a.localeCompare(b));
        return Promise.all(
          names.map((name) => NodeFSP.readFile(NodePath.join(basePatchCache, name), "utf8")),
        );
      }

      // Without the left-out folders, AFFiNE's install rewrites these, so they are restored
      // afterwards. The note outlives a killed app, which tells the next run the rewrite is ours.
      const rewritten = [
        "tsconfig.json",
        "tools/revert-update/tsconfig.json",
        "tools/utils/src/workspace.gen.ts",
      ];
      const installNote = NodePath.join(workspace, ".git", "agent-native-installing");

      async function restoreRewritten() {
        await run(spec, workspace, "git", ["checkout", "--quiet", "HEAD", "--", ...rewritten]);
        await NodeFSP.rm(installNote, { force: true });
      }

      async function recoverInstall() {
        if (spec.id !== "affine" || installing.has(workspace) || !(await exists(installNote)))
          return;
        // Someone may have edited one since the app was killed, so keep what is there first.
        const replaced = await NodeFSP.mkdtemp(
          NodePath.join(workspace, ".git", "agent-native-replaced-"),
        );
        for (const file of rewritten) {
          await NodeFSP.cp(NodePath.join(workspace, file), NodePath.join(replaced, file)).catch(
            (error: NodeJS.ErrnoException) => {
              if (error.code !== "ENOENT") throw error;
            },
          );
        }
        await restoreRewritten();
      }

      async function checkWorkspace() {
        for (const path of [workspace, NodePath.join(workspace, ".git"), webDir, entryFile]) {
          if (!(await exists(path))) {
            throw new Error(`The managed ${spec.name} workspace is incomplete.`);
          }
        }
        if ((await git(["rev-parse", "HEAD"])).trim() !== ref.revision) {
          throw new Error(
            `The managed ${spec.name} checkout no longer matches the pinned revision.`,
          );
        }
        await recoverInstall();
        // Git diff refreshes file timestamps in the index. Keep that refresh private
        // when a reviewed Excalidraw install must preserve even partially staged files.
        const inspect = spec.isolate ? indexed : git;
        if (spec.isolate) {
          await NodeFSP.copyFile(NodePath.join(workspace, ".git", "index"), index);
        }
        const changed = (await inspect(["diff", "--no-ext-diff", "--name-only", ref.revision]))
          .split("\n")
          .filter(Boolean);
        const untracked = (await git(["ls-files", "--others", "--exclude-standard"]))
          .split("\n")
          .filter(Boolean);
        for (const file of [...changed, ...untracked]) {
          // Recover a killed older build only when the untracked runner still
          // matches exactly. Leave unrelated files and edits alone.
          if (
            spec.kind === "node-angular" &&
            /^packages\/\.build-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.cjs$/.test(file) &&
            untracked.includes(file)
          ) {
            const path = NodePath.join(workspace, file);
            if (
              (await NodeFSP.lstat(path)).isFile() &&
              (await NodeFSP.readFile(path, "utf8")) ===
                (await angularPackageScript(NodePath.dirname(path)))
            ) {
              await disk.rm(path, { force: true });
              continue;
            }
          }
          if (!sourcePathAllowed(spec, file, "base")) {
            const allowedLabel =
              spec.kind === "rust-trunk"
                ? `${spec.webDir}/ and crates/*/src/`
                : spec.editableRoots.join(" and ");
            throw new Error(
              `Only regular source files in ${allowedLabel} can be edited (${file} is not allowed).`,
            );
          }
        }
      }

      async function tree() {
        return (await indexed(["write-tree"])).trim();
      }

      async function stageBase(baseRevision = ref.revision, basePatches?: readonly string[]) {
        await indexed(["read-tree", baseRevision]);
        const patches = basePatches ?? (await readBasePatchesCopy());
        for (const text of patches) {
          if (text) await indexed(["apply", "--cached", "--whitespace=nowarn", "-"], text);
        }
      }

      async function baseTree(baseRevision = ref.revision, basePatches?: readonly string[]) {
        await stageBase(baseRevision, basePatches);
        return tree();
      }

      async function snapshot() {
        await checkWorkspace();
        await indexed(["read-tree", ref.revision]);
        const addPaths = [
          ...spec.editableRoots,
          ...(spec.baseOnlyPaths ?? []).filter(
            (path) => !spec.editableRoots.some((root) => path.startsWith(root)),
          ),
        ];
        await indexed(["add", "--all", "--", ...addPaths]);
        return tree();
      }

      async function patch(from: string, to: string, scope: "mod" | "base" = "mod") {
        const text = await git([
          "diff",
          "--no-ext-diff",
          "--no-renames",
          "--no-textconv",
          "--full-index",
          from,
          to,
        ]);
        if (Buffer.byteLength(text) > maxPatch || (text && !validEditorPatch(spec, text, scope))) {
          const allowedLabel =
            spec.kind === "rust-trunk"
              ? `${spec.webDir}/ and crates/*/src/`
              : spec.editableRoots.join(" and ");
          throw new Error(
            `Only plain-text source edits in ${allowedLabel} up to 2 MB are supported.`,
          );
        }
        return text;
      }

      async function savedTree(
        saved?: Edition,
        baseRevision = ref.revision,
        basePatches?: readonly string[],
      ) {
        await stageBase(baseRevision, basePatches);
        if (!saved) return tree();
        const text = await NodeFSP.readFile(paths.changes(saved), "utf8");
        if (Buffer.byteLength(text) > maxPatch || (text && !validEditorPatch(spec, text))) {
          throw new Error(`The stored ${spec.name} source patch is invalid.`);
        }
        if (text) await indexed(["apply", "--cached", "--whitespace=nowarn", "-"], text);
        return tree();
      }

      async function replace(before: string, after: string, state?: State) {
        const text = await patch(before, after, "base");
        if (state) {
          if ((await snapshot()) !== before) {
            if (state.pendingDraft)
              throw new ReviewedDraftChanged({
                message: "The draft changed. Review it again.",
                cause: undefined,
              });
            throw new Error("The draft changed. Review it again.");
          }
          await unchanged(state);
        }
        if (text) await git(["apply", "--whitespace=nowarn", "-"], text);
      }

      async function planPatch(
        state: State,
        text: string,
        before: string,
        replaceEdition = false,
        threeWay = false,
      ) {
        const base = state.saved ? await baseTree() : before;
        await indexed(["read-tree", base]);
        await indexed(
          ["apply", ...(threeWay ? ["--3way"] : []), "--cached", "--whitespace=nowarn", "-"],
          text,
        );
        const incoming = await tree();
        const target =
          replaceEdition || base === before
            ? incoming
            : await mergeIndependent({ indexed, tree, patch }, base, before, incoming);
        if (!target || target === before) throw reviewedBlock("no-change");
        return { target, patch: await patch(before, target) };
      }

      async function stageReviewedPatch(
        state: State,
        text: string,
        before: string,
        begin?: (target: string) => Promise<void>,
        replaceEdition = false,
        threeWay = false,
      ) {
        const plan = await planPatch(state, text, before, replaceEdition, threeWay);
        await begin?.(plan.target);
        await history.staging(() => replace(before, plan.target, state));
        return plan.patch;
      }

      async function assertClean(saved?: Edition, restoring = false) {
        if (!restoring || !saved?.sourceDigest) await verify(saved);
        const draft = await snapshot();
        const matches =
          restoring && saved?.sourceDigest
            ? NodeCrypto.hash("sha256", await patch(await baseTree(), draft)) === saved.sourceDigest
            : draft === (await savedTree(saved));
        if (
          !matches ||
          (await git(["diff", "--no-ext-diff", "--cached", "--name-only", ref.revision])).trim()
        ) {
          throw new UnsavedEditsError(
            `Discard or keep your ${spec.name} draft and clear staged changes before continuing.`,
          );
        }
        return draft;
      }

      async function replay(
        base: Checkout,
        saved: Edition,
        expected: string,
        retiring?: string,
        confirm?: ((files: string[]) => Promise<boolean>) | undefined,
        prepare?: (trees: { priorBase: string; edited: string }) => Promise<string>,
      ) {
        await git([
          "fetch",
          "--quiet",
          "--no-auto-maintenance",
          "--no-tags",
          "--depth=1",
          "--upload-pack=git upload-pack",
          NodePath.join(paths.appDir, base.id),
          base.revision,
        ]);
        const priorBasePatches = await checkout(base).readBasePatchesCopy();
        const priorBase = await baseTree(base.revision, priorBasePatches);
        const edited = await savedTree(saved, base.revision, priorBasePatches);
        if (edited !== expected) {
          throw new Error(`The saved ${spec.name} edition changed during the update.`);
        }
        let retained = edited;
        if (retiring) {
          // Remove the old mod on the base it was built for, before replaying unrelated edits.
          await indexed(["read-tree", edited]);
          await indexed(["apply", "--cached", "--reverse", "-"], retiring);
          retained = await tree();
          await indexed(["apply", "--cached", "-"], retiring);
          if ((await tree()) !== edited) throw reviewedBlock("stale-revision");
        } else if (prepare) {
          retained = await prepare({ priorBase, edited });
        }
        const userPatch = await patch(priorBase, retained);
        const newBase = await baseTree();
        if (!userPatch) return newBase;

        async function side(treeId: string, parent: string) {
          return (
            await git([
              "-c",
              "user.name=Agent-Native",
              "-c",
              "user.email=editor@localhost",
              "commit-tree",
              treeId,
              "-p",
              parent,
              "-m",
              `Replay saved ${spec.name} changes`,
            ])
          ).trim();
        }
        // Apply user patch cleanly against the new base if possible, otherwise fall back to 3-way merge-tree.
        await indexed(["read-tree", newBase]);
        const applied = await indexed(
          ["apply", "--cached", "--whitespace=nowarn", "-"],
          userPatch,
        ).then(() => true, patchMismatch);
        if (applied) {
          const direct = await tree();
          await replace(newBase, direct);
          return direct;
        }
        const baseCommit = await side(priorBase, base.revision);
        const upstream = await side(newBase, baseCommit);
        const local = await side(retained, baseCommit);
        const output = await git([
          "merge-tree",
          "--write-tree",
          "-z",
          "--no-messages",
          upstream,
          local,
        ]);
        const [merged, ...stages] = output.split("\0");
        if (!merged || !commit.test(merged) || stages.pop() !== "")
          throw new Error(`Invalid ${spec.name} merge result.`);
        const result = stages.length
          ? await resolveReplay(
              { indexed, tree },
              workspace,
              spec.name,
              newBase,
              merged,
              stages,
              (file) => sourcePathAllowed(spec, file),
              confirm,
            )
          : merged;
        await replace(newBase, result);
        return result;
      }

      async function ensureNodeDeps(before: string, signal?: AbortSignal) {
        await pruneInterruptedPublications(paths.appDir);
        if (await hasNodeDeps(workspace)) return "warm";

        // Yarn Classic installs every workspace, including the standalone Next.js example
        // and its platform binaries. Give Yarn only the pinned non-example manifests.
        await indexed(["read-tree", before]);
        const manifests = (
          await indexed(["ls-files", "-z", "--", "*/package.json", ":!examples/**"])
        )
          .split("\0")
          .filter(Boolean);
        manifests.push("package.json");
        const modules = manifests.map((file) =>
          NodePath.join(NodePath.dirname(file), "node_modules"),
        );
        await using install = await NodeFSP.mkdtempDisposable(
          NodePath.join(paths.appDir, `.node-install-${process.pid}-`),
        );
        const marker = await publicationMarker(install.path);
        const copied = await copyNodeDeps(install.path, manifests, modules);
        if (!copied) {
          await indexed([
            "checkout-index",
            "--prefix=" + install.path + NodePath.sep,
            "--",
            "yarn.lock",
            ...manifests,
          ]);
          signal?.throwIfAborted();
          await installNodeDeps(install.path);
        }
        signal?.throwIfAborted();
        if (!(await hasNodeDeps(install.path))) {
          throw new Error(
            `${spec.name} build dependencies are incomplete. Retry setup to install Vite.`,
          );
        }
        // Yarn can outlive Desktop. Only mark this directory for crash cleanup once Yarn has exited.
        if (marker) await NodeFSP.writeFile(marker, "", { flag: "wx" });

        // Publish the root integrity file last, preserving relative workspace links.
        for (const dir of modules) {
          const from = NodePath.join(install.path, dir);
          if (!(await exists(from))?.isDirectory()) continue;
          const dest = NodePath.join(workspace, dir);
          if (!(await exists(dest))) {
            await NodeFSP.rename(from, dest);
            continue;
          }
          await checkDirectory(dest);
          const previous = NodePath.join(install.path, "previous", dir);
          await NodeFSP.mkdir(NodePath.dirname(previous), { recursive: true });
          await NodeFSP.rename(dest, previous);
          try {
            await NodeFSP.rename(from, dest);
          } catch (error) {
            await NodeFSP.rename(previous, dest);
            throw error;
          }
        }
        return copied ? "copied" : "installed";
      }

      // An app update or a private checkout usually has the same manifests as the active
      // workspace. Its packages are then copied, as APFS clones, instead of installed again.
      // Symlinks stay verbatim: Yarn links workspace packages relatively, so each link resolves
      // inside this checkout, never the active one. Expects the index at the build tree.
      async function copyNodeDeps(target: string, manifests: string[], modules: string[]) {
        const state = await read().catch(() => undefined);
        if (!state || state.active.id === ref.id) return false;
        const source = NodePath.join(paths.appDir, state.active.id);
        if (!(await hasNodeDeps(source))) return false;
        try {
          const files = ["yarn.lock", ...manifests];
          const tracked = (
            await run(spec, source, "git", [
              "ls-files",
              "-z",
              "--",
              "*/package.json",
              ":!examples/**",
            ])
          )
            .split("\0")
            .filter(Boolean);
          if ([...tracked, "package.json"].sort().join("\0") !== [...manifests].sort().join("\0"))
            return false;
          const ours = new Map(
            (await indexed(["ls-files", "-s", "-z", "--", ...files]))
              .split("\0")
              .filter(Boolean)
              .map((line) => [line.slice(line.indexOf("\t") + 1), line.split(" ")[1]] as const),
          );
          const theirs = (
            await run(spec, source, "git", ["hash-object", "--no-filters", "--", ...files])
          )
            .trim()
            .split("\n");
          if (files.some((file, index) => !ours.get(file) || ours.get(file) !== theirs[index]))
            return false;
          for (const dir of modules) {
            const from = NodePath.join(source, dir);
            if (!(await exists(from))?.isDirectory()) continue;
            await NodeFSP.cp(from, NodePath.join(target, dir), {
              recursive: true,
              verbatimSymlinks: true,
              errorOnExist: true,
              force: false,
              mode: NodeFSP.constants.COPYFILE_FICLONE,
            });
          }
          // Outside APFS this is a real copy, so the build's disk guard still applies.
          buildSignals.get(id)?.throwIfAborted();
          if (await hasNodeDeps(target)) return true;
        } catch (error) {
          if (buildSignals.get(id)?.aborted) throw error;
        }
        // A partial copy is never used. Yarn installs from scratch.
        for (const dir of modules)
          await disk.rm(NodePath.join(target, dir), { recursive: true, force: true });
        return false;
      }

      async function checkRepair(tree: string, signal: AbortSignal, required: number) {
        signal.throwIfAborted();
        const available = await freeSpace(workspace);
        if (available < required) throw new Error("Not enough free space to repair this install.");
        if (
          (await snapshot()) !== tree ||
          (await git(["diff", "--no-ext-diff", "--cached", "--name-only", ref.revision])).trim()
        ) {
          throw new ReviewedError("draft-changed", "Your draft changed during installation.");
        }
        signal.throwIfAborted();
      }

      async function build(
        before: string,
        latest: string | undefined,
        mods: readonly AdaptedMod[],
        recovery?: { signal: AbortSignal; retrying: boolean },
      ): Promise<Edition> {
        let warm = false;
        if (spec.kind === "npm-vite" && !skylineIdentityReady())
          throw new Error("Skyline needs a runtime Telegram API identity.");
        const base = await baseTree();
        const text = await patch(base, before);
        const fontsDir =
          spec.kind === "rust-trunk" && spec.fontsRevision
            ? await ensureAssetRepo(fontsBase, spec.fontsSource, spec.fontsRevision)
            : "";
        const translations =
          spec.kind === "rust-trunk" && spec.i18nRevision && !options.buildCommand
            ? await ensureAssetRepo(
                translationsBase,
                "https://github.com/storytold/craft-i18n",
                spec.i18nRevision,
              )
            : "";
        const stage = await NodeFSP.mkdtemp(NodePath.join(paths.appDir, "edition-"));
        const candidate: Edition = {
          id: NodePath.basename(stage),
          digest: "",
          sourceDigest: NodeCrypto.hash("sha256", text),
        };
        const outDir = paths.dist(candidate);
        const buildEnv: NodeJS.ProcessEnv =
          spec.kind === "npm-vite"
            ? {
                NODE_ENV: "production",
                APP_ENV: "test",
                APP_NAME: spec.name,
                APP_TITLE: spec.name,
              }
            : spec.kind === "node-vite"
              ? {
                  NODE_ENV: "production",
                  VITE_APP_DISABLE_SENTRY: "true",
                }
              : spec.kind === "node-angular"
                ? {
                    NODE_ENV: "production",
                    NG_CLI_ANALYTICS: "false",
                    DO_NOT_TRACK: "1",
                  }
                : spec.kind === "bun-vite"
                  ? {
                      NODE_ENV: "production",
                      HYPERFRAMES_SKIP_SKILLS: "1",
                      HYPERFRAMES_NO_TELEMETRY: "1",
                      DO_NOT_TRACK: "1",
                      ...(spec.id === "openpencil" ? { VITE_OPENPENCIL_CLOUD: "off" } : {}),
                      // The release build's channel picks its icons and update behavior.
                      ...(spec.id === "opencode"
                        ? { OPENCODE_CHANNEL: "prod", OPENCODE_VERSION: spec.version }
                        : {}),
                    }
                  : isPnpmEditorSource(spec)
                    ? {
                        NODE_ENV: "production",
                        DEBUG: "0",
                        DO_NOT_TRACK: "1",
                        NEXT_TELEMETRY_DISABLED: "1",
                        ...(spec.id === "opendesign" ? { OD_WEB_PROD: "1" } : {}),
                      }
                    : spec.kind !== "rust-trunk"
                      ? {}
                      : {
                          ...(fontsDir && { CRAFT_FONTS_DIR: fontsDir, CRAFT_FONTS_REQUIRED: "1" }),
                          ...(translations && {
                            CRAFT_I18N_DIR: translations,
                            CRAFT_I18N_REQUIRED: "1",
                          }),
                          CARGO_TARGET_DIR: paths.targetDir,
                          // Cargo hashes the workspace wrapper into local crate filenames. A
                          // pass-through keeps stock and edited crates apart but shares dependencies.
                          ...(ref.id.startsWith("original-") && {
                            CARGO_BUILD_RUSTC_WORKSPACE_WRAPPER: "/usr/bin/env",
                          }),
                          CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS:
                            "-Ctarget-feature=+simd128 -Zlocation-detail=none",
                          // Local interactive builds skip fat LTO and debug symbols so edits rebuild quickly.
                          CARGO_PROFILE_DEV_OPT_LEVEL: "1",
                          CARGO_PROFILE_DEV_DEBUG: "0",
                          CARGO_PROFILE_DEV_INCREMENTAL: "true",
                          CARGO_PROFILE_WEB_RELEASE_LTO: "false",
                          CARGO_PROFILE_WEB_RELEASE_CODEGEN_UNITS: "16",
                          CARGO_PROFILE_WEB_RELEASE_OPT_LEVEL: "1",
                          CARGO_PROFILE_WEB_RELEASE_INCREMENTAL: "true",
                          CARGO_PROFILE_WASM_RELEASE_LTO: "false",
                          CARGO_PROFILE_WASM_RELEASE_CODEGEN_UNITS: "16",
                          CARGO_PROFILE_WASM_RELEASE_OPT_LEVEL: "1",
                          CARGO_PROFILE_WASM_RELEASE_INCREMENTAL: "true",
                          CARGO_PROFILE_RELEASE_LTO: "false",
                          CARGO_PROFILE_RELEASE_CODEGEN_UNITS: "16",
                          CARGO_PROFILE_RELEASE_OPT_LEVEL: "1",
                          CARGO_PROFILE_RELEASE_INCREMENTAL: "true",
                        };
        try {
          if (options.buildCommand) {
            await options.buildCommand({
              spec,
              workspace,
              webDir,
              distDir: outDir,
              fontsDir,
              env: { ...baseEnv, ...buildEnv },
              signal: buildSignals.get(id),
            });
          } else if (spec.kind === "static") {
            // Stage only the pinned runtime files from the verified Git tree so tests, tooling,
            // and ignored workspace files never enter the served edition.
            const scratch = NodePath.join(stage, "source");
            await NodeFSP.mkdir(scratch, { mode: 0o700 });
            await indexed(["read-tree", before]);
            await indexed(["checkout-index", "--all", "--prefix=" + scratch + NodePath.sep]);
            await NodeFSP.mkdir(outDir, { mode: 0o700, recursive: true });
            // JS Paint uses Tracky Mouse directly. Its separate demo site contains symlinks.
            const demo = NodePath.join(scratch, "lib", "tracky-mouse", "website");
            for (const name of spec.files) {
              const from = NodePath.join(scratch, name);
              if (!(await exists(from))) {
                throw new Error(`${spec.name} build is missing required runtime entry ${name}.`);
              }
              await NodeFSP.cp(from, NodePath.join(outDir, name), {
                recursive: true,
                filter: (path) => path !== demo,
              });
            }
            await disk.rm(scratch, { recursive: true, force: true });
          } else if (spec.kind === "npm-wasm") {
            await buildOpenDaw({ workspace, webDir, outDir, spec, run, baseEnv });
          } else if (spec.kind === "node-rollup") {
            // Rollup generates sources and moves its output. Build only the reviewed Git
            // tree so ignored files cannot influence npm or overwrite the working draft.
            const scratch = NodePath.join(stage, "source");
            await NodeFSP.mkdir(scratch, { mode: 0o700 });
            await indexed(["read-tree", before]);
            await indexed(["checkout-index", "--all", "--prefix=" + scratch + NodePath.sep]);
            await run(spec, scratch, "npm", [
              "ci",
              "--include=dev",
              "--ignore-scripts",
              "--no-audit",
              "--no-fund",
            ]);
            await run(spec, scratch, "node", ["node_modules/rollup/dist/bin/rollup", "-c"], {
              timeout: 300_000,
            });
            const output = NodePath.join(scratch, ".tmp/build/static");
            await checkDirectory(NodePath.join(scratch, ".tmp"));
            await checkDirectory(NodePath.join(scratch, ".tmp/build"));
            await checkDirectory(output);
            await NodeFSP.rename(output, outDir);
            await disk.rm(scratch, { recursive: true, force: true });
          } else if (spec.kind === "npm-next-standalone") {
            if (!options.preparePresenton) throw new Error("Presenton setup is unavailable.");
            await options.preparePresenton(workspace, (await tools.command(spec, "node")).program);
            const output = NodePath.join(webDir, ".next-build");
            const env = {
              NEXT_TELEMETRY_DISABLED: "1",
              PRESENTON_ELECTRON_BUILD: "true",
              CYPRESS_INSTALL_BINARY: "0",
              PUPPETEER_SKIP_DOWNLOAD: "true",
            };
            if (
              !(await exists(NodePath.join(webDir, "node_modules/next/dist/bin/next")))?.isFile()
            ) {
              await run(
                spec,
                webDir,
                "npm",
                ["ci", "--include=dev", "--ignore-scripts", "--no-audit", "--no-fund"],
                { env, timeout: 900_000 },
              );
            }
            await disk.rm(output, { recursive: true, force: true });
            await run(spec, webDir, "npm", ["run", "build"], {
              env: { ...env, NODE_ENV: "production" },
              timeout: 900_000,
            });
            await NodeFSP.rename(NodePath.join(output, "standalone"), outDir);
            await NodeFSP.rename(
              NodePath.join(output, "static"),
              NodePath.join(outDir, ".next-build", "static"),
            );
            await NodeFSP.cp(NodePath.join(webDir, "public"), NodePath.join(outDir, "public"), {
              recursive: true,
            });
          } else if (spec.kind === "npm-vite") {
            const mods = basePatchesDir(id);
            if (!mods) throw new Error("Skyline's bundled source files are missing from this app.");
            const scratch = NodePath.join(stage, "source");
            await NodeFSP.mkdir(scratch, { mode: 0o700 });
            await indexed(["read-tree", before]);
            await indexed(["checkout-index", "--all", "--prefix=" + scratch + NodePath.sep]);
            await overlaySkylineBrand(scratch, mods);
            await run(spec, scratch, "npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"]);
            await run(
              spec,
              scratch,
              "node",
              [
                "node_modules/vite/bin/vite.js",
                "build",
                "--sourcemap",
                "false",
                "--outDir",
                outDir,
                "--emptyOutDir",
              ],
              { env: buildEnv },
            );
            await disk.rm(scratch, { recursive: true, force: true });
          } else if (spec.kind === "node-angular") {
            await ensureAngularDepsAndPrereqs(workspace);
            const loadEnvScript = NodePath.join(workspace, "tools/load-env.js");
            if ((await exists(loadEnvScript))?.isFile()) {
              await run(spec, workspace, "node", [loadEnvScript, "--ensure"], {
                env: buildEnv,
                timeout: 60_000,
              });
            }
            const ngCli = NodePath.join(workspace, "node_modules/@angular/cli/bin/ng.js");
            if (!(await exists(ngCli))?.isFile()) {
              throw new Error(
                `${spec.name} build dependencies are incomplete (missing Angular CLI).`,
              );
            }
            const ngOut = NodePath.join(stage, "ng-out");
            await run(
              spec,
              workspace,
              "node",
              [
                ngCli,
                "build",
                "--configuration",
                "production",
                "--source-map=false",
                "--output-path",
                ngOut,
              ],
              { env: buildEnv },
            );
            const browserOut = NodePath.join(ngOut, "browser");
            const sourceOut = (await exists(browserOut))?.isDirectory() ? browserOut : ngOut;
            await checkDirectory(sourceOut);
            await disk.rm(outDir, { recursive: true, force: true });
            await NodeFSP.rename(sourceOut, outDir);
            await disk.rm(ngOut, { recursive: true, force: true });
          } else if (spec.kind === "yarn-workspace" && spec.id === "affine") {
            // The licensing boundary is the checkout. Refuse to build if a left-out folder appeared.
            for (const folder of ["packages/backend", "packages/common/native"]) {
              if ((await exists(NodePath.join(workspace, folder))) !== undefined) {
                throw new Error(
                  `${spec.name} source contains a directory that is not MIT licensed.`,
                );
              }
            }
            const yarn = ".yarn/releases/yarn-4.18.0.cjs";
            const env = {
              YARN_ENABLE_IMMUTABLE_INSTALLS: "1",
              BUILD_TYPE: "stable",
              PUBLIC_PATH: "/",
              HUSKY: "0",
              ELECTRON_SKIP_BINARY_DOWNLOAD: "1",
              PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "1",
              SENTRYCLI_SKIP_DOWNLOAD: "1",
            };
            // Refuse to start if a rewritten file already differs, so nobody's edit is discarded.
            await recoverInstall();
            const edited = (
              await run(spec, workspace, "git", ["diff", "--name-only", "HEAD", "--", ...rewritten])
            ).trim();
            if (edited) {
              throw new Error(
                `Only regular source files in ${spec.editableRoots.join(" and ")} can be edited (${edited.split("\n")[0]} is not allowed).`,
              );
            }
            await NodeFSP.writeFile(installNote, "");
            installing.add(workspace);
            try {
              await run(
                spec,
                workspace,
                "node",
                [
                  yarn,
                  "workspaces",
                  "focus",
                  "@affine/monorepo",
                  "@affine/web",
                  "@affine-tools/cli",
                ],
                { env, timeout: 900_000 },
              );
              await run(spec, workspace, "node", [yarn, "affine", "bundle", "-p", "@affine/web"], {
                env,
                timeout: 600_000,
                ...(latest && { source: { workspace, delta: latest } }),
              });
            } finally {
              await restoreRewritten().finally(() => installing.delete(workspace));
            }
            await finalizeWorkspaceDist(spec, NodePath.join(webDir, "dist"), outDir);
          } else if (spec.kind === "yarn-workspace") {
            const yarn = ".yarn/releases/yarn-4.17.1.cjs";
            const env = { YARN_ENABLE_IMMUTABLE_INSTALLS: "1" };
            await run(spec, workspace, "node", [yarn, "workspaces", "focus", "@actual-app/web"], {
              env,
              timeout: 900_000,
            });
            await run(spec, workspace, "node", [yarn, "workspace", "plugins-service", "build"], {
              env,
              timeout: 300_000,
            });
            await run(
              spec,
              workspace,
              "node",
              [yarn, "workspace", "@actual-app/web", "build:browser"],
              { env, timeout: 600_000, ...(latest && { source: { workspace, delta: latest } }) },
            );
            await finalizeWorkspaceDist(spec, NodePath.join(webDir, "build"), outDir);
          } else if (spec.kind === "node-vite") {
            warm =
              (await ensureNodeDeps(before, buildSignals.get(id) ?? recovery?.signal)) !==
              "installed";
            if (recovery?.retrying) await checkRepair(before, recovery.signal, 512_000_000);
            const viteBin = NodePath.join(workspace, "node_modules/vite/bin/vite.js");
            await run(
              spec,
              webDir,
              "node",
              [
                viteBin,
                "build",
                "--base",
                "./",
                "--sourcemap",
                "false",
                "--outDir",
                outDir,
                "--emptyOutDir",
              ],
              {
                env: buildEnv,
                timeout: 300_000,
                ...(latest && { source: { workspace, delta: latest } }),
              },
            );
          } else if (isPnpmEditorSource(spec)) {
            await ensurePnpmDepsAndPrereqs(workspace);
            // The licensing boundary is the checkout. Refuse to build if an excluded directory appeared.
            if (spec.sparseRules && (await exists(NodePath.join(workspace, "ee"))) !== undefined) {
              throw new Error(`${spec.name} source contains a directory that is not MIT licensed.`);
            }
            const built = NodePath.join(webDir, spec.distDir);
            await disk.rm(built, { recursive: true, force: true });
            await run(spec, webDir, spec.build.program, [...spec.build.args], {
              env: buildEnv,
              timeout: 900_000,
              ...(latest && { source: { workspace, delta: latest } }),
            });
            await finalizeWorkspaceDist(spec, built, outDir);
          } else if (spec.kind === "bun-vite") {
            await ensureBunDepsAndPrereqs(workspace);
            const viteCandidates = [
              NodePath.join(webDir, "node_modules/vite/bin/vite.js"),
              NodePath.join(workspace, "node_modules/vite/bin/vite.js"),
            ];
            let viteBin: string | undefined;
            for (const candidate of viteCandidates) {
              if ((await exists(candidate))?.isFile()) {
                viteBin = candidate;
                break;
              }
            }
            if (!viteBin) {
              throw new Error(`${spec.name} build dependencies are incomplete (missing Vite).`);
            }
            // OpenCode's service worker plugin globs a fixed ./dist, so it builds there and the
            // result moves into place. HyperFrames accepts --outDir directly.
            const inPlace = spec.id === "opencode";
            // OpenPencil resolves its workspaces through Bun's source exports.
            const nativeConfig = spec.id === "openpencil";
            await run(
              spec,
              webDir,
              nativeConfig ? "bun" : "node",
              [
                viteBin,
                "build",
                ...(nativeConfig ? ["--configLoader", "native"] : []),
                ...(inPlace ? [] : ["--outDir", outDir]),
                "--emptyOutDir",
              ],
              {
                env: buildEnv,
                timeout: 300_000,
                ...(latest && { source: { workspace, delta: latest } }),
              },
            );
            if (inPlace) {
              await disk.rm(outDir, { recursive: true, force: true });
              await NodeFSP.rename(NodePath.join(webDir, "dist"), outDir);
            }
          } else if (native) {
            const values: Record<string, string> = {
              profileDir: NodePath.join(NodePath.dirname(root), native.profileDir),
              appDir: paths.appDir,
              service: nativeService(native, root),
            };
            const env = Object.fromEntries(
              Object.entries(native.build.env).map(([key, value]) => [
                key,
                value.replace(/\{(profileDir|appDir|service)\}/g, (_, name) => values[name]!),
              ]),
            );
            const { execFile } = defaultAppFlowyRunner();
            const options = {
              env: { ...buildEnv, ...env },
              timeout: native.build.timeoutMs,
              ...(latest && { source: { workspace, delta: latest } }),
            };
            if (native.build.tool === "electron") {
              await NodeFSP.mkdir(outDir, { mode: 0o700, recursive: true });
              await buildElectronApp(
                native,
                workspace,
                outDir,
                (cwd, program, args) => run(spec, cwd, program, args, options),
                execFile,
              );
            } else {
              await run(spec, workspace, native.build.tool, [...native.build.args], options);
              await bundleNativeApp(
                native,
                workspace,
                paths.targetDir,
                outDir,
                spec.version,
                spec.revision,
                execFile,
              );
            }
          } else if (spec.kind === "rust-trunk" && spec.build === "xtask-web") {
            // The repository's own bundler writes its site under the Cargo target directory.
            const site = NodePath.join(buildEnv.CARGO_TARGET_DIR ?? paths.targetDir, "web-site");
            await disk.rm(site, { recursive: true, force: true });
            await run(spec, webDir, "cargo", ["xtask", "web", "--dev"], {
              env: buildEnv,
              timeout: 1_800_000,
              ...(latest && { source: { workspace, delta: latest } }),
            });
            await NodeFSP.cp(site, outDir, { recursive: true });
          } else if (spec.id === "effectcraft") {
            // Upstream packages the WASM library with its own loader, worker and offline assets.
            await run(spec, workspace, "cargo", ["run", "--locked", "-p", "xtask", "--", "web"], {
              env: buildEnv,
              timeout: 1_800_000,
              ...(latest && { source: { workspace, delta: latest } }),
            });
            await NodeFSP.rename(NodePath.join(buildEnv.CARGO_TARGET_DIR!, "web", "dist"), outDir);
          } else if (spec.id === "filmcraft") {
            const targetDir = buildEnv.CARGO_TARGET_DIR;
            if (!targetDir) throw new Error("Missing FilmCraft build directory.");
            await buildFilmCraft(webDir, targetDir, outDir, (program, args) =>
              run(spec, workspace, program, args, {
                env: buildEnv,
                timeout: 1_800_000,
                ...(latest && { source: { workspace, delta: latest } }),
              }),
            );
          } else {
            await run(
              spec,
              webDir,
              "trunk",
              [
                "build",
                "--dist",
                outDir,
                "--public-url",
                "./",
                "--filehash=true",
                "--no-sri=true",
                "--locked",
              ],
              {
                env: buildEnv,
                ...(latest && { source: { workspace, delta: latest } }),
              },
            );
          }
          // Finish the staged edition before hashing or publishing. Retained editions can
          // still use their original archive for assets that older local builds omitted.
          if (
            spec.kind === "rust-trunk" &&
            Object.hasOwn(editorBuilds, spec.id) &&
            !options.buildCommand
          ) {
            if (spec.id === "pdfcraft") {
              // Upstream verifies each downloaded OCR model against its own pinned digest.
              await run(
                spec,
                workspace,
                "cargo",
                ["xtask", "models", NodePath.join(outDir, "models")],
                {
                  env: buildEnv,
                  timeout: 600_000,
                },
              );
            }
            await finishEditorAssets(spec.id, workspace, outDir, fontsDir, translations);
          }
          if (native) {
            if (!(await exists(NodePath.join(outDir, nativeExecutable(native))))?.isFile())
              throw new Error(`Missing ${spec.name} executable.`);
          } else if (spec.kind === "npm-next-standalone") {
            if (
              !(await exists(NodePath.join(outDir, "server.js")))?.isFile() ||
              !(await exists(NodePath.join(outDir, ".next-build/BUILD_ID")))?.isFile()
            ) {
              throw new Error("Presenton did not produce its local server.");
            }
          } else {
            const indexHtmlPath = NodePath.join(outDir, "index.html");
            if (!(await exists(indexHtmlPath))?.isFile()) {
              throw new Error(`${spec.name} build did not produce index.html.`);
            }
            if (spec.finalize === "localFonts") {
              await finalizeExcalidrawDist(workspace, outDir);
            } else if (spec.finalize === "offlineAssets") {
              await finalizeSquooshDist(outDir);
            } else if (spec.finalize === "skyline") {
              await finishSkylineDist(outDir, basePatchesDir(id)!);
            }
            const html = await NodeFSP.readFile(indexHtmlPath, "utf8");
            if (spec.kind === "rust-trunk") {
              if (!html.includes(`id="${spec.canvasId}"`)) {
                throw new Error(
                  `${spec.name} build must keep <canvas id="${spec.canvasId}"> in index.html.`,
                );
              }
            } else if (
              "entryMarker" in spec &&
              !html.toLowerCase().includes(spec.entryMarker.toLowerCase())
            ) {
              throw new Error(
                `${spec.name} build must preserve the ${spec.name} entry document in index.html.`,
              );
            }
          }
          if (before !== (await snapshot())) {
            throw new Error("The draft changed during the build. Preview it again.");
          }
          await NodeFSP.writeFile(paths.changes(candidate), text, { flag: "wx" });
          if (latest) await NodeFSP.writeFile(paths.delta(candidate), latest, { flag: "wx" });
          await writeAdapted(stage, mods);
          candidate.digest = await fingerprint(stage);
          return candidate;
        } catch (error) {
          await disk.rm(stage, { recursive: true, force: true });
          if (
            error instanceof Error &&
            "missingNativeModule" in error &&
            typeof error.missingNativeModule === "string"
          ) {
            const missingRollup = await markMissingBinding(workspace, error.missingNativeModule);
            if (missingRollup && warm && recovery && !recovery.retrying) {
              // Stay inside this reviewed transaction. A second failure keeps the usual
              // repair marker and manual Retry, without applying the patch again.
              await checkRepair(before, recovery.signal, 4_000_000_000);
              return build(before, latest, mods, { signal: recovery.signal, retrying: true });
            }
          }
          throw error;
        }
      }

      return {
        workspace,
        git,
        prepared: async () =>
          !!(await exists(NodePath.join(workspace, ".git")))?.isDirectory() &&
          !!(await exists(entryFile))?.isFile(),
        indexed,
        tree,
        saveBasePatchesCopy,
        readBasePatchesCopy,
        checkWorkspace,
        baseTree,
        snapshot,
        patch,
        savedTree,
        replace,
        assertClean,
        stagedFiles: () =>
          git(["diff", "--no-ext-diff", "--cached", "--name-only", "-z", ref.revision]),
        planPatch,
        stageReviewedPatch,
        replay,
        build,
      };
    }

    async function ensureTools(
      confirm: (plan: EditorSetupPlan) => Promise<boolean>,
      reviewed = false,
      signal?: AbortSignal,
    ) {
      setupAllowed.delete(id);
      await initialize(paths.appDir);
      const state = await read();
      const needsCheckout = !state || !(await checkout(state.active).prepared());
      if (reviewed && state && needsCheckout)
        throw new Error("Repair your local checkout before changing mods.");
      // Setup asks for approval before any tool download or checkout write, so this
      // check runs first. A no-op setup never asks and is never refused.
      await tools.ensure(
        spec,
        needsCheckout,
        async (plan) => {
          const needed = buildStartBytes(spec, true);
          if ((await freeSpace(paths.appDir)) < needed)
            throw new BuildDiskSpaceError(
              `Not enough free space to set up ${spec.name}. Free at least ${gigabytes(needed)} and try again. Your current version and edits are unchanged.`,
            );
          return confirm(plan);
        },
        signal,
      );
      signal?.throwIfAborted();
      setupAllowed.add(id);
    }

    async function isColdBuild() {
      if (spec.kind === "node-vite") {
        const state = await read();
        const activeWorkspace = state
          ? checkout(state.active).workspace
          : NodePath.join(paths.appDir, "workspace");
        return !(await hasNodeDeps(activeWorkspace));
      }
      if (spec.kind === "node-angular") {
        const state = await read();
        const activeWorkspace = state
          ? checkout(state.active).workspace
          : NodePath.join(paths.appDir, "workspace");
        return !(await angularReady(activeWorkspace));
      }
      if (spec.kind === "bun-vite" || isPnpmEditorSource(spec)) {
        const state = await read();
        const activeWorkspace = state
          ? checkout(state.active).workspace
          : NodePath.join(paths.appDir, "workspace");
        return !(
          await exists(
            NodePath.join(
              activeWorkspace,
              spec.kind === "bun-vite"
                ? ".agent-native-bun-prereqs-ready"
                : ".agent-native-pnpm-ready",
            ),
          )
        )?.isFile();
      }
      if (spec.kind === "static") return false;
      if (native?.build.tool === "electron") return !(await read())?.saved;
      if (spec.kind !== "rust-trunk") return true;
      if (native?.build.tool === "cargo")
        return !(await exists(NodePath.join(paths.targetDir, native.build.binary)))?.isFile();
      // Only a finished compile is warm. An interrupted one can leave the target with no output.
      const out = NodePath.join(paths.targetDir, "wasm32-unknown-unknown", spec.cargoProfile);
      for (const name of new Set([spec.cargoBin, spec.cargoBin.replaceAll("-", "_")])) {
        if ((await exists(NodePath.join(out, name + ".wasm")))?.isFile()) return false;
      }
      return true;
    }

    // The original is built in the background, so it is guarded like a build but never shows as one.
    async function trackJob<T>(
      action: "prepare" | "preview" | "upgrade" | "original",
      work: () => Promise<T>,
      cancel?: AbortSignal,
    ): Promise<T> {
      if (buildsStopped) throw new Error("Desktop closed during the build.");
      const startedAt = now();
      const cold = action === "prepare" || (await isColdBuild());
      const shown = action !== "original";
      if (action !== "original") activeJobs.set(id, { action, startedAt, cold });
      const untrack = shown ? trackLocalModWork(() => true) : () => {};
      const guard = new AbortController();
      buildGuards.add(guard);
      if (buildsStopped) guard.abort(new Error("Desktop closed during the build."));
      const outer = buildSignals.get(id);
      const relay = () => guard.abort(cancel?.reason ?? outer?.reason);
      cancel?.addEventListener("abort", relay, { once: true });
      outer?.addEventListener("abort", relay, { once: true });
      // oxlint-disable-next-line effecttsgo/global-timers -- The job owns this poll and clears it when it ends.
      const watch = setInterval(() => {
        void freeSpace(paths.appDir).then(
          (free) => {
            if (free < BUILD_DISK_FLOOR && !guard.signal.aborted)
              guard.abort(
                new BuildDiskSpaceError(
                  `Stopped building ${spec.name} because the disk is almost full. Your current version and edits are unchanged. Free up space and try again.`,
                ),
              );
          },
          () => undefined,
        );
      }, options.diskPollMs ?? 1000);
      try {
        if (cancel?.aborted || outer?.aborted) relay();
        // An update of a native npm app installs a second workspace beside the kept version.
        // GenOffice's grew by 3.1 GiB, more than a warm rebuild budgets.
        const needed =
          buildStartBytes(spec, cold) +
          (action === "upgrade" && spec.kind === "npm-electron" ? 2 * GiB : 0);
        if ((await freeSpace(paths.appDir)) < needed)
          throw new BuildDiskSpaceError(
            `Not enough free space to build ${spec.name}. Free at least ${gigabytes(needed)} and try again. Your current version and edits are unchanged.`,
          );
        guard.signal.throwIfAborted();
        buildSignals.set(id, guard.signal);
        const result = await work().catch(async (error: unknown) => {
          if (!(guard.signal.reason instanceof BuildDiskSpaceError)) throw error;
          // The Cargo cache is the build's own scratch output and is what grows during a build.
          await disk.rm(paths.targetDir, { recursive: true, force: true });
          throw guard.signal.reason;
        });
        if (action !== "prepare" && shown) {
          lastBuilds.set(id, { outcome: "succeeded", durationMs: now() - startedAt });
        }
        return result;
      } catch (error) {
        if (action !== "prepare" && shown) {
          lastBuilds.set(id, {
            outcome: cancel?.aborted ? "cancelled" : "failed",
            durationMs: now() - startedAt,
            message: error instanceof Error ? error.message : String(error),
          });
        }
        throw error;
      } finally {
        buildGuards.delete(guard);
        clearInterval(watch);
        cancel?.removeEventListener("abort", relay);
        outer?.removeEventListener("abort", relay);
        if (outer) buildSignals.set(id, outer);
        else buildSignals.delete(id);
        untrack();
        if (shown) activeJobs.delete(id);
        if (shown) options.onStage?.(id, null, startedAt);
      }
    }

    async function prepare(signal?: AbortSignal, beforePublish?: () => void) {
      signal?.throwIfAborted();
      await initialize(paths.appDir);
      signal?.throwIfAborted();
      const state = await read();
      if (state && (await checkout(state.active).prepared())) {
        setupAllowed.delete(id);
        const repo = checkout(state.active);
        // Takes a half-installed mod back out before the workspace is edited again.
        const current = await recoverPending(state).catch(() => state);
        if (!current.preview && !current.pendingTree)
          await history.settle(() => repo.assertClean(current.saved)).catch(() => undefined);
        if (spec.kind === "node-angular") {
          const stockOk = current.stock
            ? await verify(current.stock).then(
                () => true,
                () => false,
              )
            : false;
          // The Angular build reads the workspace, so it is the original only at the base tree.
          if (!stockOk && (await repo.snapshot()) === (await repo.baseTree())) {
            const stock = await trackJob(
              "prepare",
              async () => repo.build(await repo.baseTree(), undefined, []),
              signal,
            );
            await publish(current, { ...current, stock });
          }
        }
        await refresh(repo.workspace);
        return repo.workspace;
      }
      if (!setupAllowed.has(id)) {
        throw new Error(`Confirm ${spec.name} setup before preparing the source workspace.`);
      }
      setupAllowed.delete(id);
      return trackJob(
        "prepare",
        async () => {
          const base = await loadBasePatches(spec, basePatchesDir(id));
          const ref: Checkout = {
            id: "workspace",
            revision: spec.revision,
            basePatchDigest: base.digest,
            version: spec.version,
          };
          const stage = await NodeFSP.mkdtemp(NodePath.join(paths.appDir, "fetch-"));
          try {
            await fetchRepo(stage, spec.source, spec.revision);
            await writeExcludeAndGuide(stage);
            const dest = NodePath.join(paths.appDir, ref.id);
            await disk.rm(dest, { recursive: true, force: true });
            await NodeFSP.rename(stage, dest);
            const repo = checkout(ref);
            await repo.saveBasePatchesCopy(base.patches);
            const rootTree = (
              await run(spec, dest, "git", ["rev-parse", `${ref.revision}^{tree}`])
            ).trim();
            const patchedBase = await repo.baseTree();
            if (patchedBase !== rootTree) {
              await repo.replace(rootTree, patchedBase);
            }
            const stock =
              spec.kind === "node-angular"
                ? await repo.build(patchedBase, undefined, [])
                : undefined;
            try {
              if (stock) {
                const { verifyAsset } = await forServing(stock);
                if (!verifyAsset) throw new Error("Missing plugin integrity checks.");
                checkBundledPlugins(repo.workspace, { dir: paths.dist(stock), verifyAsset });
                stock.pluginRevision = ref.revision;
                signal?.throwIfAborted();
                beforePublish?.();
              }
              await publish(state, { active: ref, ...(stock ? { stock } : {}) });
            } catch (error) {
              if (stock) await disk.rm(paths.dir(stock), { recursive: true, force: true });
              throw error;
            }
            await refresh(repo.workspace);
            return repo.workspace;
          } finally {
            await disk.rm(stage, { recursive: true, force: true });
          }
        },
        signal,
      );
    }

    async function reviewedPatchFor(state: State | undefined, baseDigest?: string) {
      if (!spec.reviewedPatchSha256 || hasSavedMod(state) || state?.preview) return;
      const dir = basePatchesDir(id);
      if (
        state &&
        (state.active.revision !== spec.revision ||
          state.active.basePatchDigest !==
            (baseDigest ?? (await loadBasePatches(spec, dir)).digest))
      )
        return;
      return loadReviewedPatch(spec, dir);
    }

    type ResolvedModVersion =
      | { readonly kind: "none" }
      | { readonly kind: "ambiguous" }
      | {
          readonly kind: "matched";
          readonly digest: string;
          readonly patch: string;
          readonly current: boolean;
        };

    // Single shared recognition rule for cards, receipt fallback, and base upgrades:
    // trust a recorded family receipt first (never falling back to another raw version),
    // and treat multiple raw matches without a receipt as ambiguous.
    async function resolveModVersion(
      repo: ReturnType<typeof checkout>,
      saved: string,
      records: readonly AdaptedMod[],
      mod: ConfiguredReviewedMod,
    ): Promise<ResolvedModVersion> {
      const digests = [...new Set([mod.sha256, ...mod.previousPatchIds.toReversed()])];
      const matches = async (patch: string) => {
        await repo.indexed(["read-tree", saved]);
        return repo
          .indexed(["apply", "--cached", "--reverse", "--check", "-"], patch)
          .then(() => true, patchMismatch);
      };
      const receiptForDigest = (digest: string) =>
        records.find((entry) =>
          entry.version ? entry.version === digest : entry.id === id + ":" + digest,
        );
      const familyReceipts = digests
        .map((digest) => ({ digest, receipt: receiptForDigest(digest) }))
        .filter(
          (item): item is { digest: string; receipt: AdaptedMod } => item.receipt !== undefined,
        );
      if (familyReceipts.length) {
        for (const { digest, receipt } of familyReceipts) {
          if (!(await matches(receipt.patch))) continue;
          const published = await reviewedPatch(spec, digest);
          if (!published) continue;
          return {
            kind: "matched",
            digest,
            patch: published,
            current: digest === mod.sha256,
          };
        }
        return { kind: "none" };
      }
      const hits: Array<{ digest: string; patch: string }> = [];
      for (const digest of digests) {
        const published = await reviewedPatch(spec, digest);
        if (!published) continue;
        if (await matches(published)) hits.push({ digest, patch: published });
      }
      if (hits.length === 1) {
        const hit = hits[0]!;
        return {
          kind: "matched",
          digest: hit.digest,
          patch: hit.patch,
          current: hit.digest === mod.sha256,
        };
      }
      return hits.length > 1 ? { kind: "ambiguous" } : { kind: "none" };
    }

    // A listed mod is offered before its patch is downloaded, so its text is still empty.
    // `earlier` names downloaded versions of a mod that this app now ships, oldest first.
    async function batchPatch(digest?: string, listed = false, earlier: readonly string[] = []) {
      const text = await reviewedPatch(spec, digest);
      if (!text && !listed) return;
      const published = () => NodeFSP.readFile(paths.stateFile, "utf8").catch(() => undefined);
      const before = await published();
      const state = await read();
      // A bundled change doesn't invalidate a reviewed patch on the same revision.
      // Match against the saved checkout's own base. Listing mods must never build.
      const mismatch = state && state.active.revision !== spec.revision;
      let installed = false;
      // Listing runs beside queued builds, so its checks stage in a private index.
      const indexName = `list-${NodeCrypto.randomUUID()}.index`;
      await using _ = {
        [Symbol.asyncDispose]: async () => {
          if (!state) return;
          await disk.rm(NodePath.join(paths.appDir, state.active.id, ".git", indexName), {
            force: true,
          });
        },
      };
      let older: string | undefined;
      let retiredMod = false;
      if (text && state?.saved) {
        await verify(state.saved);
        const records = await readAdapted(paths.dir(state.saved));
        const repo = checkout(state.active, indexName);
        const saved = await repo.savedTree(state.saved);
        const targetDigest = digest ?? spec.reviewedPatchSha256 ?? NodeCrypto.hash("sha256", text);
        const foundMod = specReviewedMods(spec).find((entry) => entry.sha256 === targetDigest);
        retiredMod = Boolean(foundMod?.retired);
        const mod: ConfiguredReviewedMod = foundMod
          ? {
              ...foundMod,
              previousPatchIds: [...foundMod.previousPatchIds, ...earlier],
            }
          : {
              id: id + ":" + targetDigest,
              name: spec.name,
              sha256: targetDigest,
              previousPatchIds: [...earlier],
            };
        const resolved = await resolveModVersion(repo, saved, records, mod);
        if (resolved.kind === "matched") {
          if (resolved.current) installed = true;
          else older = resolved.patch;
        }
      }
      // Listing runs outside the build queue. A publish during the checks can retire what
      // they read, so the caller retries in the queue.
      if ((await published()) !== before) throw new Error("The saved edition changed.");
      const found = installed || !!older;
      return {
        text: older ?? text ?? "",
        installed: found,
        ...(!retiredMod && older && text && !mismatch && !state?.preview
          ? { replacement: { id: id + ":" + NodeCrypto.hash("sha256", text), patch: text } }
          : {}),
        prepared: !!state,
        undo: state?.reviewedUndo,
        drift: !!mismatch && !state?.preview && !found,
        blocked: state?.preview
          ? "Keep or discard your preview first."
          : mismatch && !found
            ? "This change needs adaptation to the current source."
            : undefined,
      };
    }

    async function commitIsolated(
      state: State,
      isolated: ReturnType<typeof checkout>,
      change: ReviewedChange,
      mods: readonly AdaptedMod[],
    ) {
      // Keep the transaction's intermediate journal private. Crash recovery for a normal
      // install must never treat an identical user draft as an interrupted workspace.
      let next = state;
      // For Get, the caller locks cancellation at the first shared write.
      // Assigning the candidate to next still leaves the live edition untouched.
      const { beforePublish: _beforePublish, ...privateChange } = change;
      await commitReviewed<Edition, State>(
        state,
        {
          ...isolated,
          replace: (from, to) => isolated.replace(from, to),
        },
        change.operation === "install" ? privateChange : change,
        {
          verify,
          publish: async (_, value) => {
            next = value;
          },
          build: (tree, delta) =>
            trackJob("preview", () => isolated.build(tree, delta, mods), change.signal),
          stockless: !!spec.requiresLocalEdition,
          retire: (edition) => disk.rm(paths.dir(edition), { recursive: true, force: true }),
        },
      );
      return next;
    }

    // A reversible merge can still change a copy the person made. Check where it landed.
    async function combineDraft(
      repo: ReturnType<typeof checkout>,
      saved: string,
      draft: string,
      target: string,
    ) {
      const combined = await mergeDraft(repo, saved, draft, target);
      if (!combined) return;
      if (combined === draft)
        return (await alreadyApplied(repo, saved, target, draft)) ? draft : undefined;
      return checkedDraft(repo, saved, draft, target, combined);
    }

    async function checkedDraft(
      repo: ReturnType<typeof checkout>,
      saved: string,
      draft: string,
      target: string,
      combined: string,
    ) {
      const changes = await changesBetween(repo, saved, target);
      return (await doesOnly(repo, draft, combined, changes)) &&
        (await preservesSyntax(repo, draft, combined))
        ? combined
        : undefined;
    }

    // Check both application orders in the private index and require that removing
    // the mod restores the exact draft.
    async function mergeDraft(
      repo: ReturnType<typeof checkout>,
      saved: string,
      draft: string,
      target: string,
    ) {
      const mod = await repo.patch(saved, target);
      const edits = await repo.patch(saved, draft);
      const apply = async (text: string, reverse = false) => {
        await repo.indexed(
          ["apply", "--cached", "--whitespace=nowarn", ...(reverse ? ["--reverse"] : []), "-"],
          text,
        );
        return repo.tree();
      };
      await repo.indexed(["read-tree", draft]);
      const combined = await apply(mod).catch(patchMismatch);
      if (!combined) {
        const merged = await mergeIndependent(repo, saved, draft, target);
        if (merged) return merged;
        // The draft can already hold the mod, as when an agent edit lands while a Get
        // builds. Keep it only when removing the mod leaves exactly the other edits.
        await repo.indexed(["read-tree", draft]);
        const rest = await apply(mod, true);
        if (rest === saved || (await apply(mod)) !== draft) return;
        await repo.indexed(["read-tree", target]);
        if ((await apply(await repo.patch(saved, rest))) === draft) return draft;
        return;
      }
      if ((await apply(mod, true)) !== draft) return;
      await repo.indexed(["read-tree", target]);
      if ((await apply(edits)) === combined) return combined;
    }

    // A reviewed build must contain only the kept source and the selected changes. Never
    // stash a draft, run it as part of Get, or use the user's index to construct a build.
    async function commitWithEditorDraft(
      state: State,
      repo: ReturnType<typeof checkout>,
      change: ReviewedChange,
      mods: readonly AdaptedMod[],
      draftPatch?: string,
      reverse = false,
      expectedOriginal?: string,
      adapted?: AdaptedDraft,
    ) {
      if (state.preview || state.pendingTree)
        throw new Error("Finish the current source change first.");
      await verify(state.saved);
      const saved = await repo.savedTree(state.saved);
      const draft = await repo.snapshot();
      if (expectedOriginal && draft !== expectedOriginal)
        throw new Error("Your draft changed. Try again.");
      const staged = await repo.stagedFiles();
      if (saved === draft && !staged && !state.draftMods?.length && !draftPatch) return false;
      const changed = async (from: string, to: string) =>
        new Set(
          (await repo.indexed(["diff", "--no-renames", "--name-only", "-z", from, to]))
            .split("\0")
            .filter(Boolean),
        );
      const edits = await changed(saved, draft);
      const stagedPaths = new Set(staged.split("\0"));
      const uncertain = (item = change.patches[0]) =>
        new ReviewedConflict({
          ...(item && { modId: item.id }),
          message: unclearPlace(
            item?.name ?? "this mod",
            change.operation === "update" ? "update" : "remove",
          ),
          unclearPlace: true,
          cause: undefined,
        });
      const preserved = new Set(state.draftMods);
      const writable = new Set<string>();
      const protectedPaths = new Set<string>();
      let combined: { target: string; tree: string } | undefined;
      for (const { id: modId, patch } of change.patches) {
        const files = extractPatchFiles(spec.id, patch);
        if (!files) throw new Error("The reviewed source has changed.");
        if (draftPatch) {
          for (const id of change.combinedIds ?? [modId]) {
            if (reverse) preserved.delete(id);
            else preserved.add(id);
          }
          for (const file of files) protectedPaths.add(file);
          continue;
        }
        if (preserved.delete(modId)) {
          // The user owned these files before Get. Keep them as a draft on removal or Undo.
          for (const file of files) protectedPaths.add(file);
          continue;
        }
        if (!files.some((file) => edits.has(file) || stagedPaths.has(file))) {
          for (const file of files) writable.add(file);
          continue;
        }
        // Match every affected blob against the pinned result. A shared filename or a
        // partial reverse-apply match is insufficient to identify an existing Code window.
        let expected: string | undefined;
        if (change.operation === "install" || change.operation === "remove") {
          await repo.indexed(["read-tree", saved]);
          const flags = change.operation === "remove" ? ["--reverse"] : [];
          expected = await repo
            .indexed(["apply", "--cached", ...flags, "-"], patch)
            .then(() => repo.tree(), patchMismatch);
        } else if (change.operation === "undo") {
          expected = await repo.savedTree(state.previous);
        }
        const differences =
          expected &&
          change.operation !== "remove" &&
          (change.operation !== "undo" || state.previous) &&
          (await changed(expected, draft));
        if (differences && files.every((file) => !differences.has(file))) {
          preserved.add(modId);
          for (const file of files) protectedPaths.add(file);
          continue;
        }
        const unstaged = !files.some((file) => stagedPaths.has(file));
        if (expected && change.patches.length === 1 && unstaged) {
          const tree = await combineDraft(repo, saved, draft, expected).catch(patchMismatch);
          if (tree) {
            combined = { target: expected, tree };
            for (const file of files) writable.add(file);
            continue;
          }
        }
        if (change.operation !== "install")
          throw uncertain(change.patches.find((item) => item.id === modId));
        throw new ReviewedConflict({
          modId,
          // Only a single patch can prove that both merge orders preserve these edits.
          retryAlone: !!expected && unstaged && change.patches.length > 1,
          message: `Your ${spec.name} draft overlaps this mod. Adapt the mod to keep your changes.`,
          cause: undefined,
        });
      }

      change.signal.throwIfAborted();
      await using temp = await NodeFSP.mkdtempDisposable(NodePath.join(paths.appDir, "reviewed-"));
      const isolated = checkout({ ...state.active, id: NodePath.basename(temp.path) });
      await fetchRepo(temp.path, fetchFrom(repo.workspace), state.active.revision);
      await writeExcludeAndGuide(temp.path);
      await isolated.saveBasePatchesCopy(await repo.readBasePatchesCopy());
      const stock = (await isolated.indexed(["rev-parse", "HEAD^{tree}"])).trim();
      await isolated.replace(stock, await isolated.savedTree(state.saved));

      const next = await commitIsolated(state, isolated, change, mods);

      try {
        const target = await repo.savedTree(next.saved);
        await repo.indexed(["read-tree", draft]);
        const update = await changed(saved, target);
        for (const file of update) {
          if (protectedPaths.has(file) && !writable.has(file)) update.delete(file);
          else if (!writable.has(file) || protectedPaths.has(file)) {
            throw new Error("The selected mods changed. Refresh Apps & Mods and try again.");
          }
        }
        if (combined) {
          if (target !== combined.target)
            throw new Error("The selected mods changed. Refresh Apps & Mods and try again.");
          await repo.indexed(["read-tree", combined.tree]);
        } else if (update.size) {
          await repo.indexed([
            "--literal-pathspecs",
            "restore",
            "--staged",
            "--source=" + target,
            "--",
            ...update,
          ]);
        }
        let projected = await repo.tree();
        if (draftPatch) {
          const apply = async (from: string, backwards: boolean) => {
            await repo.indexed(["read-tree", from]);
            await repo.indexed(
              [
                "apply",
                "--cached",
                "--whitespace=nowarn",
                ...(backwards ? ["--reverse"] : []),
                "-",
              ],
              draftPatch,
            );
            return repo.tree();
          };
          const result = await apply(projected, reverse).catch(patchMismatch);
          if (!result) throw uncertain();
          // A fresh suggestion already binds the complete original snapshot.
          // For a later Remove or Undo, reconstruct the two sides of the
          // agent contribution independently of what's in the live file.
          if (!expectedOriginal) {
            const withMod = reverse ? saved : target;
            const without = await apply(withMod, true).catch(patchMismatch);
            if (
              !without ||
              !(await checkedDraft(
                repo,
                reverse ? withMod : without,
                draft,
                reverse ? without : withMod,
                result,
              ))
            )
              throw uncertain();
          }
          projected = result;
        }
        const latest = await repo.snapshot();
        const changedDraft = () =>
          new ReviewedError("draft-changed", "Your draft changed during installation. Try again.");
        if ((await repo.stagedFiles()) !== staged) throw changedDraft();
        if (latest !== draft) {
          // The verified build still contains only the saved edition and the stock
          // patches. Recheck both merge orders against the newest live edits.
          if (
            change.operation !== "install" ||
            expectedOriginal ||
            draftPatch ||
            staged ||
            protectedPaths.size
          )
            throw changedDraft();
          const merged =
            latest === saved
              ? target
              : await combineDraft(repo, saved, latest, target).catch(patchMismatch);
          if (!merged || merged === latest) throw changedDraft();
          projected = merged;
        }
        change.signal.throwIfAborted();
        const pending = { ...state, pendingTree: projected, pendingDraft: latest };
        if (change.operation === "install") change.beforePublish?.();
        await publish(state, pending);
        try {
          await repo.replace(latest, projected, pending);
          change.signal.throwIfAborted();
          await publish(
            pending,
            { ...next, draftMods: [...preserved] },
            {
              keepDraft: adapted && { ...adapted, remaining: projected !== target },
            },
          );
        } catch (error) {
          // Only this exact pre-write rejection proves no Git apply ran. Drop our
          // journal by compare-and-swap, without touching the newer draft.
          if (isReviewedDraftChanged(error)) await publish(pending, state);
          else await recoverPending(pending);
          throw error;
        }
      } catch (error) {
        if (next.saved && next.saved.id !== state.saved?.id && change.operation !== "undo")
          await disk.rm(paths.dir(next.saved), { recursive: true, force: true });
        throw error;
      }
      return true;
    }

    // Editions created before per-mod receipts identify installed changes by
    // reverse application. Import only exact pinned matches on shared files.
    async function receiptsFor(
      state: State,
      repo: ReturnType<typeof checkout>,
      saved: string,
      patches: readonly string[],
    ) {
      if (!state.saved) return [];
      const receipts = await readAdapted(paths.dir(state.saved));
      const pathsChanged = new Set(
        patches.flatMap((patch) => extractPatchFiles(spec.id, patch) ?? []),
      );
      for (const mod of specReviewedMods(spec)) {
        const family = [mod.sha256, ...mod.previousPatchIds];
        if (
          family.some((digest) =>
            receipts.some((m) => m.version === digest || m.id === id + ":" + digest),
          )
        )
          continue;
        const resolved = await resolveModVersion(repo, saved, receipts, mod);
        if (resolved.kind !== "matched") continue;
        if (!extractPatchFiles(spec.id, resolved.patch)?.some((file) => pathsChanged.has(file)))
          continue;
        receipts.push({
          id: id + ":" + resolved.digest,
          patch: resolved.patch,
          version: resolved.digest,
        });
      }
      return receipts;
    }

    async function applyComposed(
      repo: ReturnType<typeof checkout>,
      from: string,
      change: ReviewedChange,
    ) {
      await repo.indexed(["read-tree", from]);
      const reverse = change.operation === "remove";
      for (const item of change.patches) {
        await repo.indexed(
          ["apply", "--cached", "--whitespace=nowarn", ...(reverse ? ["--reverse"] : []), "-"],
          item.patch,
        );
      }
      return repo.tree();
    }

    async function applyReviewed(
      change: ReviewedChange,
      addition?: AdaptedMod,
      expectedOriginal?: string,
    ) {
      await options.beforeEditionSwitch?.(id);
      const state = await read();
      const trusted = await Promise.all(
        change.patches.map((item) => reviewedPatch(spec, NodeCrypto.hash("sha256", item.patch))),
      );
      const replacements = await Promise.all(
        change.patches.map(async (item) =>
          item.replacement
            ? (await reviewedPatch(spec, NodeCrypto.hash("sha256", item.replacement.patch))) ===
                item.replacement.patch && item.replacement.id === item.id
            : change.operation !== "update",
        ),
      );
      const allowOlderRevision =
        !!addition || change.operation === "undo" || change.operation === "remove";
      const retiredDigests = new Set(
        (spec.retiredReviewedPatches ?? []).flatMap((patch) => [
          patch.sha256,
          ...(patch.previousPatchIds ?? []),
        ]),
      );
      if (
        (change.operation === "install" || change.operation === "update") &&
        change.patches.some(
          (item) =>
            retiredDigests.has(NodeCrypto.hash("sha256", item.patch)) ||
            (item.replacement &&
              retiredDigests.has(NodeCrypto.hash("sha256", item.replacement.patch))),
        )
      )
        throw new Error("This mod has been retired and can no longer be installed.");
      if (
        !state ||
        (!allowOlderRevision && state.active.revision !== spec.revision) ||
        change.patches.some((item, index) => item.patch !== trusted[index]) ||
        replacements.includes(false)
      )
        throw new Error("The reviewed patch or editor version changed.");
      if (
        options.community &&
        !addition?.draftPatch &&
        (change.operation === "install" || change.operation === "update")
      )
        await options.community.assertInstalledAllowed(
          await options.community.origins(communityId, state.saved),
        );
      // An overlapping adaptation includes the local changes in the Store patch.
      // Gate both the normal build and the build on a newer bundled base.
      const adapted = addition?.draftPatch
        ? await options.community?.checkAdaptation(communityId, state.saved, addition.patch)
        : undefined;
      const base = await loadBasePatches(spec, basePatchesDir(id));
      if (state.active.revision === spec.revision && state.active.basePatchDigest !== base.digest) {
        // Never retarget an agent's reviewed snapshot. Undo and removal belong
        // to the saved checkout, even after the user rolls back an update.
        if (addition && expectedOriginal !== (await checkout(state.active).snapshot()))
          throw new ReviewedError("draft-changed", "Your changes moved. Try again.");
        if (change.operation === "install" || change.operation === "update") {
          change.signal.throwIfAborted();
          return upgrade(true, { state, change, addition, expectedOriginal, adapted });
        }
      }
      const repo = checkout(state.active);
      const untrack = trackLocalModWork(() => true);
      try {
        const current = await recoverPending(state);
        await verify(current.saved);
        const baseTree = await repo.baseTree();
        const saved = current.saved ? await repo.savedTree(current.saved) : baseTree;
        const stored = await receiptsFor(
          current,
          repo,
          saved,
          change.patches.map((item) => item.patch),
        );
        const internalChange: ReviewedChange =
          change.operation === "remove"
            ? {
                ...change,
                patches: change.patches.map((item) => {
                  const version = NodeCrypto.hash("sha256", item.patch);
                  const receipt = stored.find(
                    (mod) =>
                      mod.id === item.id ||
                      mod.version === version ||
                      mod.id === id + ":" + version,
                  );
                  return receipt && receipt.id !== item.id ? { ...item, id: receipt.id } : item;
                }),
              }
            : change;
        const resolved = await composeEditorChange(
          repo,
          baseTree,
          saved,
          stored,
          internalChange,
          addition,
        );
        checkpointTitle = reviewedTitle(change);
        if (change.operation === "remove")
          removingPatches = change.patches.map((item) => NodeCrypto.hash("sha256", item.patch));
        const affected = (mod: AdaptedMod) =>
          internalChange.patches.some((item) => item.id === mod.id);
        const combined =
          change.operation === "undo" && change.patches.length > 1
            ? stored.find((mod) => affected(mod) && mod.combinedDraftPatch)?.combinedDraftPatch
            : undefined;
        const removing =
          change.operation === "remove" || change.operation === "undo"
            ? (combined ?? stored.find(affected)?.draftPatch)
            : undefined;
        let draftPatch = addition?.draftPatch ?? removing;
        if (change.operation === "undo" && current.previous && !draftPatch) {
          await verify(current.previous);
          draftPatch = (await readAdapted(paths.dir(current.previous))).find(affected)?.draftPatch;
        }
        const isolate =
          spec.isolate ||
          !!draftPatch ||
          !!addition ||
          change.operation === "install" ||
          change.operation === "update";
        if (
          !isolate ||
          !(await commitWithEditorDraft(
            current,
            repo,
            resolved.change,
            resolved.mods,
            draftPatch,
            !!removing,
            expectedOriginal,
            adapted,
          ))
        ) {
          const recovery =
            spec.repairDependencies &&
            change.operation === "install" &&
            !addition &&
            !expectedOriginal
              ? { signal: change.signal, retrying: false }
              : undefined;
          await commitReviewed<Edition, State>(current, repo, resolved.change, {
            verify,
            publish,
            build: (tree, delta) =>
              trackJob(
                "preview",
                () => repo.build(tree, delta, resolved.mods, recovery),
                change.signal,
              ),
            retire: (edition) => disk.rm(paths.dir(edition), { recursive: true, force: true }),
            // The hosted Excalidraw fallback cannot reopen a board stored on the local origin.
            stockless: isPnpmEditorSource(spec) || !!spec.requiresLocalEdition,
          }).catch(async (error: unknown) => {
            // An agent edit that lands during the live build leaves the mod in the draft
            // beside the edit. Build the mod once more in a private checkout instead.
            if (!isReviewedDraftChanged(error) || !recovery) throw error;
            const latest = await read();
            const kept =
              latest &&
              (await commitWithEditorDraft(latest, repo, resolved.change, resolved.mods).catch(
                (cause: unknown) => {
                  if (isReviewedConflict(cause)) throw cause;
                  return false;
                },
              ));
            if (!kept) throw error;
          });
        }
        const installed = (await read())?.saved;
        if (change.operation !== "undo" && installed && installed.id !== state.saved?.id) {
          await remember(installed, state.active, "reviewed");
          await refresh(repo.workspace);
        }
        previewing.delete(id);
        showingOriginal.delete(id);
      } finally {
        removingPatches = undefined;
        untrack();
      }
    }

    // Only an exact interrupted pendingTree (unmodified since the aborted reviewed op) may be
    // cleaned automatically. User edits made after a crash are preserved untouched for review.
    async function recoverPending(state: State): Promise<State> {
      if (!state.pendingTree) return state;
      const active = checkout(state.active);
      if (!(await active.prepared())) return state;
      await verify(state.saved);
      const current = await active.snapshot();
      const original = state.pendingDraft ?? (await active.savedTree(state.saved));
      if (current === state.pendingTree || current === original) {
        if (current !== original) await active.replace(current, original, state);
        const cleaned: State = { ...state, pendingTree: undefined, pendingDraft: undefined };
        await publish(state, cleaned);
        return cleaned;
      }
      return state;
    }

    async function checkpoints(): Promise<{
      checkpoints: CheckpointEntry[];
      dirty: boolean;
      savedDigest?: string | undefined;
    }> {
      const state = await read();
      if (!state) return { checkpoints: [], dirty: false };
      const repo = checkout(state.active);
      if (!(await repo.prepared())) throw new Error("The app source is unavailable.");
      const saved = await repo.savedTree(state.saved);
      const draft = await repo.snapshot();
      return {
        checkpoints: await createCheckpoints(repo.git).entries(
          saved,
          await repo.baseTree(),
          state.saved?.origins,
        ),
        dirty: draft !== saved,
        savedDigest: state.saved
          ? await history.authoredDigest(paths.delta(state.saved)).catch(() => undefined)
          : undefined,
      };
    }

    async function saveCheckpoint() {
      const state = await read();
      if (!state) throw new Error(`Open ${spec.name} before saving a checkpoint.`);
      const repo = checkout(state.active);
      const saved = await repo.savedTree(state.saved);
      const draft = await repo.snapshot();
      await createCheckpoints(repo.git).record({
        tree: draft,
        origins: await options.community?.origins(communityId, state.saved, draft !== saved),
        personal: state.saved?.personal,
        baseTree: await repo.baseTree(),
        baseRevision: state.active.revision,
        basePatchDigest: state.active.basePatchDigest,
        title:
          draft === saved ? "Checkpoint" : checkpointTitleForPatch(await repo.patch(saved, draft)),
      });
    }

    async function personalEdition(state: State | undefined): Promise<PersonalEdition> {
      const bundled = await loadBasePatches(spec, basePatchesDir(id));
      const base = bundled.patches.length ? `${spec.revision}:${bundled.digest}` : spec.revision;
      if (!state) return { base, patch: "" };
      const repo = checkout(state.active);
      if (state.pendingTree || !(await repo.prepared()))
        throw new Error("Finish preparing or saving the app before syncing.");
      if (
        state.active.revision !== spec.revision ||
        state.active.basePatchDigest !== bundled.digest ||
        JSON.stringify(await repo.readBasePatchesCopy()) !== JSON.stringify(bundled.patches)
      )
        throw new Error("Update the app before syncing your changes.");
      if ((await repo.git(["rev-parse", "HEAD"])).trim() !== spec.revision)
        throw new Error("The app checkout no longer matches the pinned revision.");
      if (!state.saved) return { base, patch: "" };
      await verify(state.saved);
      const patch = await NodeFSP.readFile(paths.changes(state.saved), "utf8");
      if (NodeCrypto.hash("sha256", patch) !== state.saved.sourceDigest)
        throw new Error("The saved source patch is invalid.");
      validatePersonalPatch(patch, (text) => validEditorPatch(spec, text));
      const origins = await options.community?.origins(communityId, state.saved);
      return { base, patch, ...(origins && { origins }) };
    }

    async function restoreCheckpoint(target: RestoreTarget) {
      await options.beforeEditionSwitch?.(id);
      const existing = await read();
      if (!existing) throw new Error(`Open ${spec.name} before restoring a version.`);
      const state = typeof target === "string" ? await recoverPending(existing) : existing;
      if (state.preview || state.pendingTree)
        throw new Error("Keep or discard the current preview first.");
      const repo = checkout(state.active);
      if (typeof target === "string") await verify(state.saved);
      await restoreSource(target, state, repo, {
        ...(options.community && {
          legacyOrigins: (digest) => options.community!.legacyOrigins(communityId, digest),
          draftOrigins: () => options.community!.origins(communityId, state.saved, true),
          async sameSource(rows) {
            if (
              state.saved &&
              rows &&
              JSON.stringify(rows) !== JSON.stringify(state.saved.origins ?? [])
            ) {
              restoring = rows;
              try {
                await publish(
                  state,
                  { ...state, saved: { ...state.saved, origins: rows } },
                  { keepDraft: true },
                );
              } finally {
                restoring = undefined;
              }
            } else if (await options.community?.pending(communityId))
              await options.community?.discard(communityId);
          },
          checkRestore: (...args) => options.community!.checkRestore(communityId, ...args),
        }),
        personalEdition: () => personalEdition(state),
        valid: (patch) => validEditorPatch(spec, patch),
        history,
        async build(patch, personal, title, rows, from, recheck) {
          restoring = rows;
          checkpointTitle = title;
          restoredFrom = from;
          try {
            return await preview(
              patch,
              repo.workspace,
              undefined,
              personal ? state : undefined,
              recheck,
            );
          } finally {
            checkpointTitle = undefined;
            restoredFrom = undefined;
            restoring = undefined;
          }
        },
      });
      return status();
    }

    const proposalHost = (): ModProposalHost => ({
      app: spec.id as SourceModAppId,
      root: paths.appDir,
      revision: spec.revision,
      version: spec.version,
      valid: (patch) => validEditorPatch(spec, patch),
      history,
      git: (cwd, args, options) =>
        run(spec, cwd, "git", args, { input: options?.input, gitIndex: options?.index }),
      read: async () => {
        const existing = await read();
        if (!existing) throw new Error(`Prepare ${spec.name} source first.`);
        const state = await recoverPending(existing);
        const base = await loadBasePatches(spec, basePatchesDir(id));
        if (state.active.basePatchDigest !== base.digest)
          throw new Error(`Stale proposal: ${spec.name} changed its bundled edits. Update first.`);
        await verify(state.saved);
        return {
          id: state.active.id,
          revision: state.active.revision,
          basePatches: await checkout(state.active).readBasePatchesCopy(),
          saved: state.saved
            ? await NodeFSP.readFile(paths.changes(state.saved), "utf8")
            : undefined,
        };
      },
    });

    function isStock(state: State, edition: Edition) {
      return (
        edition.sourceDigest === unmodifiedSource ||
        edition.sourceDigest === state.stock?.sourceDigest
      );
    }

    function hasSavedMod(state: State | undefined) {
      return (
        !!state?.saved &&
        (!spec.requiresLocalEdition || state.saved.sourceDigest !== unmodifiedSource)
      );
    }

    async function stageReviewed() {
      const existing = await read();
      const text = await reviewedPatchFor(existing);
      if (!existing || !text) {
        throw new Error("This source patch requires the current stock edition.");
      }
      const state = await recoverPending(existing);
      const repo = checkout(state.active);
      return repo.stageReviewedPatch(state, text, await repo.assertClean(state.saved));
    }

    // Lives outside the editable checkout. Only a hard exit between review and publication
    // leaves this receipt. Never put the patch or the chat identifier on disk here.
    const saveFile = NodePath.join(paths.appDir, "interrupted-save");
    function saveFingerprint(state: State, tree: string, thread: string) {
      const { id, revision, basePatchDigest } = state.active;
      return NodeCrypto.hash(
        "sha256",
        JSON.stringify([thread, id, revision, basePatchDigest, state.saved?.id, tree]),
      );
    }

    async function matchesSave(state: State, tree: string, thread: string) {
      const receipt = await NodeFSP.readFile(saveFile, "utf8").catch(() => undefined);
      return receipt === saveFingerprint(state, tree, thread);
    }

    async function draft(expectedWorkspace?: string, thread?: string) {
      const existing = await read();
      const active = existing && checkout(existing.active);
      if (
        !existing ||
        !active ||
        !(await active.prepared()) ||
        (expectedWorkspace !== undefined && active.workspace !== expectedWorkspace)
      ) {
        if (expectedWorkspace !== undefined) throw new Error("Source workspace unavailable.");
        return { patch: "", interruptedSave: false };
      }
      const state = await recoverPending(existing);
      const tree = await active.snapshot();
      const patch = await active.patch(await active.savedTree(state.saved), tree);
      const interruptedSave =
        !!thread &&
        !!patch &&
        !state.preview &&
        !state.pendingTree &&
        (await matchesSave(state, tree, thread));
      return { patch, interruptedSave };
    }

    // Authoritative base revision for team/file mod operations: uses the existing
    // checkout's revision when prepared (including an existing kept edition), or
    // the shipped spec revision when clean/unprepared.
    async function baseInfo(): Promise<EditorBaseInfo> {
      const state = await read();
      if (!state) {
        return {
          base: spec.revision,
          specRevision: spec.revision,
          matchesSpec: true,
          hasSavedEdition: false,
        };
      }
      const base = await loadBasePatches(spec, basePatchesDir(id));
      const activeBase = state.active.revision;
      return {
        base: activeBase,
        specRevision: spec.revision,
        matchesSpec: activeBase === spec.revision && state.active.basePatchDigest === base.digest,
        hasSavedEdition: !!state.saved,
      };
    }

    // The saved edition's own patch, never the live draft. It is only shareable while the
    // checkout still sits on the source revision this app version ships.
    async function shareDiff() {
      const state = await read();
      if (!state?.saved || state.preview) return undefined;
      const base = await loadBasePatches(spec, basePatchesDir(id));
      if (state.active.revision !== spec.revision || state.active.basePatchDigest !== base.digest)
        return undefined;
      await verify(state.saved);
      if (state.saved.personal) {
        const repo = checkout(state.active);
        const latest = await NodeFSP.readFile(paths.delta(state.saved), "utf8").catch(() => "");
        if (!latest || Buffer.byteLength(latest) > maxPatch || !validEditorPatch(spec, latest))
          return undefined;
        const stock = await repo.baseTree(spec.revision, base.patches);
        try {
          await repo.indexed(["apply", "--cached", "--whitespace=nowarn", "-"], latest);
          return { patch: await repo.patch(stock, await repo.tree()), base: spec.revision };
        } catch {
          return undefined;
        }
      }
      const text = await NodeFSP.readFile(paths.changes(state.saved), "utf8");
      if (!text || Buffer.byteLength(text) > maxPatch || !validEditorPatch(spec, text))
        return undefined;
      return { patch: text, base: spec.revision };
    }

    // An imported recipe is never applied across source revisions. It lands in the draft only,
    // so the person reviews, builds and keeps it like any change of their own.
    async function stageImported(text: string, importBase: string, team?: TeamUpdate, fit = false) {
      // Fitting tries the change on this version. Git refuses anything that does not match.
      if (importBase !== spec.revision && !fit) {
        throw new Error(`This mod targets another version of ${spec.name}.`);
      }
      if (!text || Buffer.byteLength(text) > maxPatch || !validEditorPatch(spec, text)) {
        throw new Error(`This mod is not a valid ${spec.name} source change.`);
      }
      const state = await read();
      const base = await loadBasePatches(spec, basePatchesDir(id));
      if (
        !state ||
        state.active.revision !== spec.revision ||
        state.active.basePatchDigest !== base.digest
      ) {
        throw new Error(`Update ${spec.name} before adding this mod.`);
      }
      if (state.preview) throw reviewedBlock("blocked-preview");
      const recovered = await recoverPending(state);
      const repo = checkout(recovered.active);
      const revisions = createTeamRevisions(NodePath.join(paths.appDir, "team-revisions.json"));
      const next = sourceModKey({ app: spec.id, base: importBase, patch: text });
      // Only a proven revision of this team mod can replace an entire kept edition.
      const canReplace = async (before: string) => {
        if (!team?.supersedesKey || !recovered.saved || !hasSavedMod(recovered)) return false;
        const patch = await NodeFSP.readFile(paths.changes(recovered.saved), "utf8");
        const kept = sourceModKey({ app: spec.id, base: importBase, patch });
        return revisions.canReplace(team, kept, next, before);
      };
      let before: string;
      try {
        before = await repo.assertClean(recovered.saved);
      } catch (error) {
        if (!team || !(error instanceof UnsavedEditsError) || (await repo.stagedFiles()))
          throw error;
        before = await repo.savedTree(recovered.saved);
        const draft = await repo.snapshot();
        if (!(await revisions.matches(team, next, draft, before))) throw error;
        const plan = await repo.planPatch(recovered, text, before, await canReplace(before));
        if (plan.target !== draft) throw error;
        await unchanged(recovered);
        return revisions.finish(team, next, plan.patch);
      }
      let patch: string;
      try {
        patch = await repo.stageReviewedPatch(
          recovered,
          text,
          before,
          team ? (target) => revisions.begin(team, next, before, target) : undefined,
          await canReplace(before),
          fit,
        );
      } catch (error) {
        throw new Error("This mod does not apply cleanly to your copy.", { cause: error });
      }
      if (!team) return { tag: "Imported", patch } as const;
      return revisions.finish(team, next, patch);
    }

    async function preview(
      reviewedPatch: string,
      applyWorkspace?: string,
      chatSave?: ChatSave,
      personal?: State,
      recheck?: () => Promise<void>,
    ) {
      await options.beforeEditionSwitch?.(id);
      if (!personal) await prepare();
      const state = personal ?? (await read());
      if (!state) throw new Error(`Prepare ${spec.name} source before building a preview.`);
      const active = checkout(state.active);
      if (
        applyWorkspace !== undefined &&
        (state.preview ||
          state.pendingTree ||
          active.workspace !== applyWorkspace ||
          !reviewedPatch)
      )
        throw new Error("The workspace or preview changed. Review your changes again.");
      if (!personal) await verify(state.saved);
      const before = await active.snapshot();
      const saved = await active.savedTree(state.saved);
      const latest = await active.patch(saved, before);
      if (reviewedPatch !== latest) {
        throw new Error("The draft changed. Review it again before building.");
      }
      if (!latest) throw new Error("No source changes found to preview.");
      const adapted = state.saved
        ? await carryAdapted(
            await receiptsFor(state, active, saved, [latest]),
            active,
            before,
            saved,
          )
        : [];
      if (chatSave?.resume && !(await matchesSave(state, before, chatSave.thread)))
        throw new Error("The interrupted save no longer matches these changes.");
      if (chatSave && !chatSave.resume) {
        await disk.rm(saveFile, { force: true });
        await NodeFSP.writeFile(saveFile, saveFingerprint(state, before, chatSave.thread), {
          flag: "wx",
          mode: 0o600,
          flush: true,
        });
      }
      let candidate: Edition | undefined;
      try {
        candidate = await trackJob("preview", () =>
          active.build(before, personal ? undefined : latest, adapted),
        );
        if (applyWorkspace !== undefined) {
          await verify(candidate);
          if (before !== (await active.snapshot()))
            throw new Error("The draft changed during the build.");
          if (personal) await verify(state.saved);
          if (personal && (await active.stagedFiles()))
            throw new Error("Staged files changed during the build.");
          await recheck?.();
          await keep(state, personal ? { ...candidate, personal: true } : candidate);
        } else {
          await publish(state, { ...state, preview: candidate });
          previewing.add(id);
          showingOriginal.delete(id);
        }
        return { editionId: candidate.id, distDir: paths.dist(candidate) };
      } catch (error) {
        if (candidate) await disk.rm(paths.dir(candidate), { recursive: true, force: true });
        throw error;
      } finally {
        if (chatSave) await disk.rm(saveFile, { force: true }).catch(() => undefined);
      }
    }

    function publishDockBundle(
      saved: Edition | undefined,
      commit: () => Promise<void>,
      installing = false,
    ) {
      if (!native) throw new Error(`${spec.name} has no app bundle.`);
      return publishNativeApp(
        native,
        paths.appDir,
        saved && { dist: paths.dist(saved), hash: saved[native.hashKey] },
        async () => {
          if (saved && options.community)
            await options.community.checkPublication(
              await options.community.origins(communityId, saved),
              installing,
            );
          await options.beforeEditionSwitch?.(id);
        },
        commit,
      );
    }

    async function verifiedBundle(saved: Edition) {
      const hash = native && saved[native.hashKey];
      if (!hash) return false;
      const files = new Map<string, string>();
      return verify(saved, files).then(
        () => files.get("dist/" + nativeIdentity(native)) === hash,
        () => false,
      );
    }

    // The receipt commits last. After an interruption only its verified edition
    // can restore the Dock bundle, never the contents of a leftover staging folder.
    async function restoreBundle(
      state: State,
      saved: Edition,
      passive: boolean,
      beforePublish?: () => void,
    ) {
      if (!native || !(await verifiedBundle(saved))) return false;
      const matches = () =>
        NodeFSP.readFile(NodePath.join(paths.appDir, nativeIdentity(native))).then(
          (bytes) => NodeCrypto.hash("sha256", bytes) === saved[native.hashKey],
          () => false,
        );
      if (await matches()) return true;
      if (passive) return false;
      await options.beforeEditionSwitch?.(id);
      await unchanged(state);
      beforePublish?.();
      await publishDockBundle(saved, async () => {
        await unchanged(state);
        if (!(await matches()))
          throw new Error(`The restored ${spec.name} executable has changed.`);
      });
      return true;
    }

    async function rebuild(signal?: AbortSignal, beforePublish?: () => void) {
      if (native) await options.beforeEditionSwitch?.(id);
      const state = await read();
      if (
        !state?.saved ||
        state.preview ||
        state.pendingTree ||
        state.pendingDraft ||
        state.active.revision !== spec.revision ||
        state.active.basePatchDigest !== (await loadBasePatches(spec, basePatchesDir(id))).digest
      )
        throw new Error("Finish reviewing or updating the app before rebuilding.");
      const active = checkout(state.active);
      await rebuildSaved(state.saved, paths.dir, {
        // A lost Mac bundle invalidates the edition digest. Check the workspace
        // against the committed source digest instead, including any saved mods.
        clean: () => active.assertClean(state.saved, !!native),
        build: (tree, latest, mods) =>
          trackJob("preview", () => active.build(tree, latest, mods), signal),
        verify,
        publish: (saved) => {
          signal?.throwIfAborted();
          beforePublish?.();
          return publish(state, { ...state, saved });
        },
      });
    }

    // PostHog has no packaged stock build, so the first install builds the unmodified source.
    async function installBase(signal?: AbortSignal, beforePublish?: () => void) {
      if (native) {
        signal?.throwIfAborted();
        const installed = await read();
        if (installed?.saved) {
          if (!(await restoreBundle(installed, installed.saved, false, beforePublish))) {
            await options.beforeEditionSwitch?.(id);
            await rebuild(signal, beforePublish);
          }
          return status();
        }
      }
      await prepare(signal, beforePublish);
      signal?.throwIfAborted();
      const state = await read();
      if (!state) throw new Error(`Prepare ${spec.name} source before installing it.`);
      // Angular preparation already built and verified the original. Don't compile it twice.
      if (state.saved || (spec.kind === "node-angular" && state.stock?.pluginRevision))
        return status();
      const active = checkout(state.active);
      const before = await active.snapshot();
      if (before !== (await active.baseTree())) {
        throw new Error("Review or discard your source changes before installing.");
      }
      const candidate = await trackJob(
        "preview",
        () => active.build(before, undefined, []),
        signal,
      );
      try {
        signal?.throwIfAborted();
        beforePublish?.();
        await publish(state, { ...state, preview: candidate });
        previewing.add(id);
        showingOriginal.delete(id);
        const installed = await save();
        await cloneOriginal().catch(() => undefined);
        return installed;
      } catch (error) {
        previewing.delete(id);
        showingOriginal.delete(id);
        await disk.rm(paths.dir(candidate), { recursive: true, force: true });
        throw error;
      }
    }

    async function save() {
      await options.beforeEditionSwitch?.(id);
      const state = await read();
      const shown = state?.preview;
      if (!state || !shown || !previewing.has(id)) {
        throw new Error("Build and preview your changes before keeping them.");
      }
      const active = checkout(state.active);
      const base = await active.baseTree();
      if (
        (await fingerprint(paths.dir(shown))) !== shown.digest ||
        (await active.patch(base, await active.snapshot())) !==
          (await NodeFSP.readFile(paths.changes(shown), "utf8"))
      ) {
        throw new Error("Draft or preview changed. Build preview again before keeping.");
      }
      await keep(state, shown);
      previewing.delete(id);
      showingOriginal.delete(id);
      return status();
    }
    async function keep(state: State, shown: Edition) {
      const active = checkout(state.active);
      // Recorded before the version is committed: a kept change is never missing from history.
      const kind = await history.keeping(shown.id, state.saved?.id).catch(() => "edit" as const);
      // A partial write mixed with newer edits must remain private to this workspace.
      await remember(shown, state.active, state.pendingDraft ? "reviewed" : kind);
      checkpointTitle ??= checkpointTitleForPatch(
        await NodeFSP.readFile(paths.delta(shown), "utf8").catch(() => ""),
      );
      await publish(
        state,
        {
          active: state.active,
          ...(state.stock ? { stock: state.stock } : {}),
          saved: shown,
          previous: state.saved,
          skipAutomatic: state.skipAutomatic,
        },
        { keepDraft: true },
      );
      await history.unstage().catch(() => undefined);
      await refresh(active.workspace);
    }

    // A restart drops the in-memory preview session. Its saved build may still
    // block new mods even if the checkout was removed or edited afterwards.
    async function discardInactivePreview(expectedId: string) {
      const state = await read();
      if (!state?.preview || state.preview.id !== expectedId || previewing.has(id)) {
        throw new Error("The preview changed. Review it again before discarding.");
      }
      const active = checkout(state.active);
      let dirty = false;
      if (await active.prepared()) {
        const current = await active.snapshot();
        const saved = await active.savedTree(state.saved);
        const patch = await active.patch(await active.baseTree(), current);
        if (NodeCrypto.hash("sha256", patch) === state.preview.sourceDigest) {
          await verify(state.saved);
          const target = state.pendingDraft ?? saved;
          if (target !== current) await active.replace(current, target, state);
          dirty = target !== saved;
        } else {
          dirty = current !== saved;
        }
      }
      await publish(state, {
        ...state,
        preview: undefined,
        pendingTree: undefined,
        pendingDraft: undefined,
      });
      if (!dirty) {
        await options.community?.discard(communityId);
        await history.unstage().catch(() => undefined);
      }
      return { ...(await status()), dirty };
    }

    async function discard(reviewedPatch?: string, trialId?: string) {
      const state = await read();
      if (trialId && (state?.preview?.id !== trialId || !previewing.has(id) || !reviewedPatch))
        throw new Error("The draft changed. Review it again before discarding.");
      if (!state) return status();
      const active = checkout(state.active);
      await verify(state.saved);
      const before = await active.snapshot();
      const target = await active.savedTree(state.saved);
      if (reviewedPatch !== undefined && reviewedPatch !== (await active.patch(target, before))) {
        // Stop only the build we started. Newer source edits and their safety record stay intact.
        if (
          !state.preview ||
          (await NodeFSP.readFile(paths.delta(state.preview), "utf8").catch(() => undefined)) !==
            reviewedPatch
        )
          throw new Error("The draft changed. Review it again before discarding.");
        await publish(state, { ...state, preview: undefined });
        previewing.delete(id);
        showingOriginal.delete(id);
        return { ...(await status()), dirty: true };
      }
      await active.replace(before, target, state);
      await publish(state, {
        ...state,
        preview: undefined,
        pendingTree: undefined,
        pendingDraft: undefined,
      });
      await options.community?.discard(communityId);
      await history.unstage().catch(() => undefined);
      previewing.delete(id);
      showingOriginal.delete(id);
      return status();
    }

    async function rollbackVersion() {
      const state = await read();
      return state?.prior && state.saved ? checkoutVersion(state.prior) : undefined;
    }

    async function rollback(failedUpgrade?: string) {
      await options.beforeEditionSwitch?.(id);
      const existing = await read();
      if (!existing?.saved) return status();
      const state = await recoverPending(existing);
      const { saved, prior } = state;
      const previous = rollbackEdition(state);
      if (!previous && !hasSavedMod(state)) return status();
      if (!saved || (failedUpgrade && (!prior || paths.dist(saved) !== failedUpgrade)))
        return status();
      const active = checkout(state.active);
      if (state.draftMods?.some((mod) => state.reviewedUndo?.includes(mod))) {
        throw new Error(
          `Use Undo in Mods to restore the previous version and keep your ${spec.name} draft.`,
        );
      }
      const before = await active.assertClean(saved, true);
      if (prior) {
        await checkout(prior)
          .assertClean(previous)
          .catch((cause) => {
            throw new Error(
              "The previous saved edition is missing or damaged on disk. Keep your current build or restore the missing edition from backup.",
              { cause },
            );
          });
      } else {
        await verify(previous).catch((cause) => {
          throw new Error(
            "The previous saved edition is missing or damaged on disk. Keep your current build or restore the missing edition from backup.",
            { cause },
          );
        });
      }
      checkpointTitle = "Undid last change";
      await publish(
        state,
        {
          active: prior ?? state.active,
          ...(state.stock && !prior ? { stock: state.stock } : {}),
          saved: previous,
          skipAutomatic: prior ? state.active.revision : state.skipAutomatic,
        },
        {
          beforeCommit: prior
            ? undefined
            : async () => active.replace(before, await active.savedTree(previous), state),
        },
      );
      previewing.delete(id);
      showingOriginal.delete(id);
      return status();
    }

    async function upgrade(
      automatic = false,
      request?: {
        state: State;
        change: ReviewedChange;
        addition?: AdaptedMod | undefined;
        adapted?: AdaptedDraft | undefined;
        expectedOriginal?: string | undefined;
      },
      signal?: AbortSignal,
    ) {
      await options.beforeEditionSwitch?.(id);
      const existing = request?.state ?? (await read());
      if (!existing) return;
      const install = request?.change;
      const upgradeSignal = install?.signal ?? signal ?? new AbortController().signal;
      upgradeSignal.throwIfAborted();
      const old = checkout(existing.active);
      const base = await loadBasePatches(spec, basePatchesDir(id));
      const upToDate =
        existing.active.revision === spec.revision &&
        existing.active.basePatchDigest === base.digest;
      if (upToDate || (automatic && existing.skipAutomatic === spec.revision)) {
        if (install) throw new Error("Update and replay your saved edition in Custom mods first.");
        return;
      }
      if (!(await old.prepared())) {
        if (existing.saved || install)
          throw new Error(
            `Repair your local copy of ${spec.name} before updating to keep your edits.`,
          );
        return;
      }
      if (existing.preview) throw new Error("Keep or discard your preview first.");
      const state = await recoverPending(existing);
      if (!request && options.community && state.saved)
        await options.community.assertInstalledAllowed(
          await options.community.origins(communityId, state.saved),
        );
      await initialize(paths.appDir);
      // A reviewed install carries unsaved edits onto the new base instead of refusing.
      // The old workspace stays untouched until the new one is published.
      let expected: string;
      let carried: { readonly patch: string; readonly tree: string } | undefined;
      try {
        expected = await old.assertClean(state.saved);
      } catch (error) {
        if (!install || !(error instanceof UnsavedEditsError)) throw error;
        expected = await old.savedTree(state.saved);
        const tree = await old.snapshot();
        const text = await old.patch(expected, tree);
        carried = text ? { patch: text, tree } : undefined;
      }
      if (request?.addition && request.expectedOriginal !== (carried?.tree ?? expected))
        throw new ReviewedError("draft-changed", "Your edits changed. Try again.");
      const stage = await NodeFSP.mkdtemp(NodePath.join(paths.appDir, "workspace-"));
      const nextRef: Checkout = {
        id: NodePath.basename(stage),
        revision: spec.revision,
        basePatchDigest: base.digest,
        version: spec.version,
      };
      let saved: Edition | undefined;
      let stock: Edition | undefined;
      let installed: Edition | undefined;
      const untrack = trackLocalModWork(() => true);
      try {
        const sameRevision = state.active.revision === spec.revision;
        // The existing pin is already local, and replay must also work when upstream is unavailable.
        await fetchRepo(
          stage,
          sameRevision ? fetchFrom(old.workspace) : spec.source,
          spec.revision,
        );
        await writeExcludeAndGuide(stage);
        const candidate = checkout(nextRef);
        await candidate.saveBasePatchesCopy(base.patches);
        const rootTree = (
          await run(spec, stage, "git", ["rev-parse", `${nextRef.revision}^{tree}`])
        ).trim();
        const patchedBase = await candidate.baseTree();
        if (patchedBase !== rootTree) {
          await candidate.replace(rootTree, patchedBase);
        }
        await candidate.checkWorkspace();
        stock =
          spec.kind === "node-angular"
            ? await trackJob(
                "upgrade",
                () => candidate.build(patchedBase, undefined, []),
                upgradeSignal,
              )
            : undefined;
        // A new bundled patch can change the same lines as a retired mod. In that case the
        // old version cannot be reconstructed on the new base to compute an ordinary update.
        const prior =
          install?.operation === "update" && install.patches.length === 1
            ? install.patches[0]
            : undefined;
        let retiring: ReviewedChange["patches"][number] | undefined;
        if (prior?.replacement && state.saved) {
          await candidate.indexed(["read-tree", patchedBase]);
          const compatible = await candidate
            .indexed(["apply", "--cached", "--check", "-"], prior.patch)
            .then(() => true, patchMismatch);
          if (!compatible) retiring = prior;
        }
        const swapped: Array<{
          readonly mod: ConfiguredReviewedMod;
          readonly currentPatch: string;
        }> = [];
        // The person's own and unlisted mods that stay in the saved tree while Store mods swap.
        let unswapped: AdaptedMod[] = [];
        let strippedSuperseded = false;
        let supersededStripRequired = false;
        const asked = (mod: ConfiguredReviewedMod) =>
          install?.patches.find(
            (item) =>
              item.id === mod.id ||
              [mod.sha256, ...mod.previousPatchIds].includes(NodeCrypto.hash("sha256", item.patch)),
          );
        const wanted = (item: ReviewedChange["patches"][number]) =>
          item.replacement?.patch ?? item.patch;
        const stripStoreMods =
          state.saved && (sameRevision ? !request?.addition : !retiring)
            ? async ({ priorBase, edited }: { priorBase: string; edited: string }) => {
                upgradeSignal.throwIfAborted();
                const dir = basePatchesDir(id);
                const configured = await Promise.all(
                  specReviewedMods(spec).map(async (mod) => ({
                    mod,
                    digests: new Set([mod.sha256, ...mod.previousPatchIds]),
                    currentPatch: await loadReviewedPatch(spec, dir, mod.sha256),
                  })),
                );
                const swappable = (entry: (typeof configured)[number]) => {
                  const item = asked(entry.mod);
                  if (!entry.currentPatch || !item) return !!entry.currentPatch;
                  // A requested update that still fits the new base is applied on its own below,
                  // which records its Undo.
                  if (install?.operation === "update" && item !== retiring) return false;
                  return wanted(item) === entry.currentPatch;
                };
                const savedReceipts = await readAdapted(paths.dir(state.saved!));
                const workingReceipts = [...savedReceipts];
                const toRemove: Array<{
                  readonly id: string;
                  readonly mod: ConfiguredReviewedMod;
                  readonly oldPatch: string;
                  readonly currentPatch: string | undefined;
                }> = [];
                const matchedMods = new Set<string>();
                for (const receipt of savedReceipts) {
                  const digest =
                    receipt.version ??
                    (receipt.id.startsWith(id + ":") ? receipt.id.slice(id.length + 1) : undefined);
                  const found = digest
                    ? configured.find((entry) => entry.digests.has(digest))
                    : undefined;
                  if (receipt.draftPatch) {
                    if (found?.mod.supersededByBase) {
                      supersededStripRequired = true;
                      throw new ReviewedConflict({
                        message: `${found.mod.name} includes personal edits and cannot be updated automatically. Your current version is still active.`,
                        cause: undefined,
                      });
                    }
                    // On the same version these replay in place, edits included.
                    if (sameRevision) {
                      if (found) matchedMods.add(found.mod.id);
                      continue;
                    }
                    throw new ReviewedConflict({
                      message: `One of your installed ${spec.name} mods includes personal edits and cannot be updated automatically. Your current version is still active.`,
                      cause: undefined,
                    });
                  }
                  // Unlisted and non-superseded retired mods stay in the saved tree and replay with the person's changes.
                  if (!found || (found.mod.retired && !found.mod.supersededByBase)) continue;
                  matchedMods.add(found.mod.id);
                  if (found.mod.supersededByBase) {
                    supersededStripRequired = true;
                    const oldPatch =
                      (digest ? await loadReviewedPatch(spec, dir, digest) : undefined) ??
                      receipt.standalone ??
                      receipt.patch;
                    toRemove.push({
                      id: receipt.id,
                      mod: found.mod,
                      oldPatch,
                      currentPatch: undefined,
                    });
                    continue;
                  }
                  if (sameRevision && !swappable(found)) continue;
                  if (!found.currentPatch) {
                    throw new ReviewedConflict({
                      message: `One of your installed ${spec.name} mods does not have an update for ${spec.version} yet. Your current version is still active.`,
                      cause: undefined,
                    });
                  }
                  const oldPatch =
                    (digest ? await loadReviewedPatch(spec, dir, digest) : undefined) ??
                    receipt.standalone ??
                    receipt.patch;
                  toRemove.push({
                    id: receipt.id,
                    mod: found.mod,
                    oldPatch,
                    currentPatch: found.currentPatch,
                  });
                }
                for (const entry of configured.toSorted((a, b) =>
                  a.mod.id.localeCompare(b.mod.id),
                )) {
                  if (
                    matchedMods.has(entry.mod.id) ||
                    (entry.mod.retired && !entry.mod.supersededByBase)
                  )
                    continue;
                  const resolved = await resolveModVersion(
                    candidate,
                    edited,
                    savedReceipts,
                    entry.mod,
                  );
                  if (resolved.kind === "none") continue;
                  if (entry.mod.supersededByBase) {
                    supersededStripRequired = true;
                    if (resolved.kind === "ambiguous") {
                      throw new ReviewedConflict({
                        message: `${entry.mod.name} matches more than one version and cannot be updated automatically. Your current version is still active.`,
                        cause: undefined,
                      });
                    }
                    workingReceipts.push({
                      id: entry.mod.id,
                      patch: resolved.patch,
                      version: resolved.digest,
                    });
                    matchedMods.add(entry.mod.id);
                    toRemove.push({
                      id: entry.mod.id,
                      mod: entry.mod,
                      oldPatch: resolved.patch,
                      currentPatch: undefined,
                    });
                    continue;
                  }
                  if (sameRevision && (resolved.kind === "ambiguous" || !swappable(entry)))
                    continue;
                  if (resolved.kind === "ambiguous") {
                    throw new ReviewedConflict({
                      message: `${entry.mod.name} matches more than one version and cannot be updated automatically. Your current version is still active.`,
                      cause: undefined,
                    });
                  }
                  if (!entry.currentPatch) {
                    throw new ReviewedConflict({
                      message: `${entry.mod.name} does not have an update for ${spec.version} yet. Your current version is still active.`,
                      cause: undefined,
                    });
                  }
                  workingReceipts.push({
                    id: entry.mod.id,
                    patch: resolved.patch,
                    version: resolved.digest,
                  });
                  matchedMods.add(entry.mod.id);
                  toRemove.push({
                    id: entry.mod.id,
                    mod: entry.mod,
                    oldPatch: resolved.patch,
                    currentPatch: entry.currentPatch,
                  });
                }
                if (!toRemove.length) return edited;
                let currentTree = edited;
                let currentReceipts = workingReceipts;
                for (const item of toRemove.toReversed()) {
                  const removed = await composeEditorChange(
                    candidate,
                    priorBase,
                    currentTree,
                    currentReceipts,
                    {
                      operation: "remove",
                      patches: [{ id: item.id, name: item.mod.name, patch: item.oldPatch }],
                      signal: upgradeSignal,
                    },
                  );
                  currentTree = await applyComposed(candidate, currentTree, removed.change);
                  currentReceipts = removed.mods;
                }
                for (const item of toRemove) {
                  if (item.currentPatch) {
                    swapped.push({ mod: item.mod, currentPatch: item.currentPatch });
                  } else {
                    strippedSuperseded = true;
                  }
                }
                unswapped = currentReceipts;
                return currentTree;
              }
            : undefined;
        const ask = options.confirmReplay;
        const confirm =
          !automatic && !install && ask
            ? (files: string[]) => ask(spec, files, upgradeSignal)
            : undefined;
        const swapStoreMods = async (from: Edition) => {
          const tree = await candidate.replay(
            state.active,
            from,
            expected,
            undefined,
            confirm,
            stripStoreMods,
          );
          if (!swapped.length) {
            return strippedSuperseded
              ? { tree, mods: sameRevision ? await carryAdapted(unswapped, candidate, tree) : [] }
              : { tree };
          }
          const applied = await composeEditorChange(
            candidate,
            patchedBase,
            tree,
            sameRevision ? await carryAdapted(unswapped, candidate, tree) : [],
            {
              operation: "install",
              patches: swapped.map((entry) => ({
                id: entry.mod.id,
                name: entry.mod.name,
                patch: entry.currentPatch,
              })),
              signal: upgradeSignal,
            },
          );
          const withMods = await applyComposed(candidate, tree, applied.change);
          await candidate.replace(tree, withMods);
          return { tree: withMods, mods: applied.mods };
        };
        let merged: string | undefined;
        let swappedMods: AdaptedMod[] | undefined;
        if (state.saved && stripStoreMods) {
          try {
            const result = await swapStoreMods(state.saved);
            merged = result.tree;
            swappedMods = result.mods;
          } catch (error) {
            // Edits inside a Store mod can keep it from coming out, but on the same version
            // everything may still replay together unless a superseded retired mod must come out.
            if (!sameRevision || supersededStripRequired) throw error;
            upgradeSignal.throwIfAborted();
            if (!isReviewedConflict(error)) patchMismatch(error);
          }
          const target = retiring && wanted(retiring);
          if (merged && swapped.some((entry) => entry.currentPatch === target))
            retiring = undefined;
          if (sameRevision && (!merged || retiring)) {
            merged = undefined;
            swappedMods = undefined;
            swapped.length = 0;
            const partial = await candidate.snapshot();
            if (partial !== patchedBase) await candidate.replace(partial, patchedBase);
          }
        }
        if (state.saved && !merged)
          merged = await candidate.replay(
            state.active,
            state.saved,
            expected,
            retiring?.patch,
            confirm,
          );
        const remaining = install?.patches.filter(
          (item) => !swapped.some((entry) => entry.currentPatch === wanted(item)),
        );
        if (retiring?.replacement && merged) {
          const replacement = retiring.replacement.patch;
          await candidate.indexed(["read-tree", merged]);
          await candidate.indexed(["apply", "--cached", "-"], replacement);
          const target = await candidate.tree();
          await candidate.indexed(["apply", "--cached", "--reverse", "-"], replacement);
          if ((await candidate.tree()) !== merged) throw reviewedBlock("stale-revision");
          if (/^deleted file mode /m.test(await candidate.patch(expected, target, "base")))
            throw reviewedBlock("deletion-prevented");
          await candidate.replace(merged, target);
          merged = target;
        }
        upgradeSignal.throwIfAborted();
        const mods = swappedMods
          ? swappedMods
          : sameRevision && state.saved && merged
            ? await carryAdapted(await readAdapted(paths.dir(state.saved)), candidate, merged)
            : [];
        if (merged) {
          if ((await candidate.snapshot()) !== merged) {
            throw new Error(`The ${spec.name} update changed during setup.`);
          }
          saved = await trackJob(
            "upgrade",
            () => candidate.build(merged, undefined, mods),
            upgradeSignal,
          );
          if (retiring) await verify(saved);
        }
        const updated: State = {
          active: nextRef,
          ...(stock ? { stock } : {}),
          saved,
          previous: state.saved,
          prior: state.saved ? state.active : undefined,
        };
        // A Get on an older bundled base is one transaction. Keep the previous
        // checkout live until both replay and the selected change have succeeded.
        const addition = request?.addition;
        const resolved =
          install && remaining?.length && !retiring
            ? await composeEditorChange(
                candidate,
                patchedBase,
                merged ?? patchedBase,
                mods,
                { ...install, patches: remaining },
                addition,
              )
            : undefined;
        const next = resolved
          ? await commitIsolated(updated, candidate, resolved.change, resolved.mods)
          : updated;
        if (install) installed = next.saved;
        let adapted = resolved && request?.adapted;
        if (carried) {
          const target = await candidate.savedTree(next.saved);
          let draft = carried.tree;
          try {
            // Reconstruct the original draft in the private checkout so the
            // same placement check includes changes from the new base too.
            const prior = await candidate.savedTree(
              state.saved,
              state.active.revision,
              await old.readBasePatchesCopy(),
            );
            await candidate.indexed(
              ["apply", "--cached", "--whitespace=nowarn", "-"],
              carried.patch,
            );
            if (prior !== expected || (await candidate.tree()) !== carried.tree)
              throw new ReviewedError("draft-changed", "Your edits changed. Try again.");
            if (addition?.draftPatch) {
              // Reproduce the reviewed contribution on its exact input. Only
              // the new bundled changes may differ from this approved result.
              await candidate.indexed(
                ["apply", "--cached", "--whitespace=nowarn", "-"],
                addition.draftPatch,
              );
              draft = await candidate.tree();
            }
            await candidate.indexed(["read-tree", target]);
            // A verified adaptation already includes edits in its own files.
            const included = addition?.draftPatch && extractPatchFiles(spec.id, addition.patch);
            const remaining = included
              ? carried.patch
                  .split(/(?=^diff --git )/m)
                  .filter((part) => {
                    const file = extractPatchFiles(spec.id, part)?.[0];
                    return !file || !included.includes(file);
                  })
                  .join("")
              : carried.patch;
            if (remaining) {
              try {
                await candidate.indexed(
                  ["apply", "--cached", "--whitespace=nowarn", "-"],
                  remaining,
                );
              } catch (cause) {
                patchMismatch(cause);
                // A nearby edit may change only Git's context. Require a reversible
                // merge and the same placement check below as a direct application.
                const mergedDraft =
                  !included && (await mergeIndependent(candidate, prior, draft, target));
                if (!mergedDraft) throw cause;
                await candidate.indexed(["read-tree", mergedDraft]);
              }
            }
          } catch (cause) {
            const files = extractPatchFiles(spec.id, carried.patch) ?? [];
            patchMismatch(cause);
            throw new ReviewedConflict({
              message: `Your unsaved ${spec.name} edits conflict with this update${files.length ? ` in ${files.join(", ")}` : ""}. Nothing was changed. Save your edits and try again.`,
              cause,
            });
          }
          const withEdits = await candidate.tree();
          if (adapted && withEdits !== target) adapted = { ...adapted, remaining: true };
          const source = addition?.draftPatch ? (merged ?? patchedBase) : target;
          if (!(await checkedDraft(candidate, expected, draft, source, withEdits)))
            throw new ReviewedConflict({
              message:
                "This change overlaps your unsaved edits. Nothing was changed. Save your edits and try again.",
              cause: undefined,
              ...(install?.operation === "update" && { unclearPlace: true }),
            });
          await candidate.replace(target, withEdits);
          if ((await candidate.snapshot()) !== withEdits) {
            throw new ReviewedError(
              "draft-changed",
              `Your unsaved ${spec.name} edits changed during the update.`,
            );
          }
          if ((await old.snapshot()) !== carried.tree) {
            throw new ReviewedError(
              "draft-changed",
              `Your unsaved ${spec.name} edits changed during the update. Try again.`,
            );
          }
        } else {
          await candidate.assertClean(next.saved);
          await old.assertClean(state.saved);
        }
        upgradeSignal.throwIfAborted();
        checkpointTitle = install ? reviewedTitle(install) : `Updated ${spec.name}`;
        install?.beforePublish?.();
        await publish(state, next, { keepDraft: adapted });
      } catch (error) {
        if (installed) await disk.rm(paths.dir(installed), { recursive: true, force: true });
        if (stock) await disk.rm(paths.dir(stock), { recursive: true, force: true });
        if (saved) await disk.rm(paths.dir(saved), { recursive: true, force: true });
        await disk.rm(stage, { recursive: true, force: true, maxRetries: 3 });
        throw error;
      } finally {
        untrack();
      }
      if (installed) {
        await remember(installed, nextRef, "reviewed");
        await refresh(stage);
      }
    }

    // A Desktop release can change the bundled native patch while the editor keeps its
    // version, so the package update never runs. The kept edition then misses guest fixes.
    async function nativeBaseChanged() {
      const state = await read();
      if (!state?.saved || state.preview || state.pendingTree) return false;
      if (state.active.revision !== spec.revision || state.skipAutomatic === spec.revision)
        return false;
      const base = await loadBasePatches(spec, basePatchesDir(id)).catch(() => undefined);
      return !!base && state.active.basePatchDigest !== base.digest;
    }

    function checkoutVersion(ref: Checkout): string | undefined {
      return ref.version ?? (ref.revision === spec.revision ? spec.version : undefined);
    }

    function hasMatchingPriorCheckout(
      state: State,
      fromVersion: string,
      toVersion: string,
    ): state is State & { readonly prior: Checkout; readonly previous: Edition } {
      if (!state.prior || !state.previous) return false;
      if (state.prior.version) return state.prior.version === toVersion;
      const activeVer = checkoutVersion(state.active);
      return state.prior.revision !== state.active.revision && activeVer === fromVersion;
    }

    const damagedPreviousReason =
      "The previous saved edition is missing or damaged on disk. Keep your current build or restore the missing edition from backup.";

    function missingPriorMessage(
      activeVersion: string | undefined,
      fromVersion: string,
      toVersion: string,
    ) {
      return `Your saved ${spec.name} edits are built for ${activeVersion ?? fromVersion} and have no saved ${toVersion} edition to restore with it. Keep ${fromVersion}, or roll back to stock in Mods before restoring ${toVersion}.`;
    }

    function missingBackupMessage(
      activeVersion: string | undefined,
      fromVersion: string,
      toVersion: string,
    ) {
      return `The saved ${toVersion} edition for ${spec.name} is missing or damaged on disk. Keep ${fromVersion} or restore the missing edition from backup; your current ${activeVersion ?? fromVersion} edits are preserved.`;
    }

    function rollbackEdition(state: State) {
      if (state.previous || state.prior || !spec.requiresLocalEdition) return state.previous;
      return hasOriginal(state) ? state.stock : undefined;
    }

    async function rollbackTargetHealth(
      state: State | undefined,
    ): Promise<{ readonly canRollback: boolean; readonly reason?: string }> {
      if (!state?.saved) return { canRollback: false };
      if (state.prior) {
        // Status runs outside the writer queue. Its Git snapshot must leave both the
        // earlier checkout's draft index and its object database alone.
        await using scratch = await NodeFSP.mkdtempDisposable(
          NodePath.join(NodeOS.tmpdir(), "editor-status-"),
        );
        const ok = await checkout(state.prior, "index", scratch.path)
          .assertClean(state.previous)
          .then(
            () => true,
            () => false,
          );
        return ok ? { canRollback: true } : { canRollback: false, reason: damagedPreviousReason };
      }
      const previous = rollbackEdition(state);
      if (previous) {
        const ok = await verify(previous).then(
          () => true,
          () => false,
        );
        return ok ? { canRollback: true } : { canRollback: false, reason: damagedPreviousReason };
      }
      return { canRollback: hasSavedMod(state) };
    }

    async function inspectPackageStatus(context: {
      readonly version: string;
      readonly previousVersion?: string;
    }): Promise<EditorPackageStatusInfo | undefined> {
      const state = await read();
      if (!state) return undefined;
      const hasPreview = previewing.has(id) && !!state.preview;
      const sourceVersion = hasPreview || state.saved ? checkoutVersion(state.active) : undefined;
      let rollbackBlockedReason: string | undefined;
      if (context.previousVersion) {
        if (hasPreview || state.preview) {
          rollbackBlockedReason =
            "Keep or discard your active source preview before restoring an earlier version.";
        } else if (state.saved) {
          const activeVer = checkoutVersion(state.active);
          if (activeVer !== context.previousVersion) {
            const clean = await checkout(state.active)
              .assertClean(state.saved)
              .then(
                () => true,
                () => false,
              );
            if (!clean) {
              rollbackBlockedReason = `Discard or keep your ${spec.name} draft and clear staged changes before restoring an earlier version.`;
            } else if (!hasMatchingPriorCheckout(state, context.version, context.previousVersion)) {
              const targetHealth = await rollbackTargetHealth(state);
              rollbackBlockedReason = targetHealth.canRollback
                ? missingPriorMessage(activeVer, context.version, context.previousVersion)
                : missingBackupMessage(activeVer, context.version, context.previousVersion);
            } else {
              const priorOk = await checkout(state.prior)
                .assertClean(state.previous)
                .then(
                  () => true,
                  () => false,
                );
              if (!priorOk) {
                rollbackBlockedReason = missingBackupMessage(
                  activeVer,
                  context.version,
                  context.previousVersion,
                );
              }
            }
          }
        }
      }
      if (!sourceVersion && !rollbackBlockedReason) return undefined;
      return {
        ...(sourceVersion ? { sourceVersion } : {}),
        ...(rollbackBlockedReason ? { rollbackBlockedReason } : {}),
      };
    }

    async function preparePackageRollback(context: {
      readonly fromVersion: string;
      readonly toVersion: string;
    }): Promise<EditorPackageRollbackTransaction | undefined> {
      const existing = await read();
      if (!existing || (!existing.saved && !existing.preview)) return undefined;
      if (previewing.has(id) || existing.preview) {
        throw new Error(
          "Keep or discard your active source preview before restoring an earlier version.",
        );
      }
      if (!existing.saved) return undefined;
      const state = await recoverPending(existing);
      await checkout(state.active).assertClean(state.saved);
      const activeVer = checkoutVersion(state.active);
      if (activeVer === context.toVersion) return undefined;
      if (!hasMatchingPriorCheckout(state, context.fromVersion, context.toVersion)) {
        const targetHealth = await rollbackTargetHealth(state);
        throw new Error(
          targetHealth.canRollback
            ? missingPriorMessage(activeVer, context.fromVersion, context.toVersion)
            : missingBackupMessage(activeVer, context.fromVersion, context.toVersion),
        );
      }
      try {
        await checkout(state.prior).assertClean(state.previous);
      } catch (cause) {
        throw new Error(missingBackupMessage(activeVer, context.fromVersion, context.toVersion), {
          cause,
        });
      }
      const nextState: State = {
        active: { ...state.prior, version: context.toVersion },
        saved: state.previous,
        skipAutomatic: state.active.revision,
      };
      // Package metadata is written outside the source queue. Edits made during that
      // gap leave editions.json unchanged, so publish cannot detect them.
      async function switchEdition(from: State, to: State) {
        await checkout(to.active).assertClean(to.saved);
        await checkout(from.active).assertClean(from.saved);
        await publish(from, to, { deferCleanup: true });
      }
      return {
        commit: () =>
          serial(id, async () => {
            await switchEdition(state, nextState);
            previewing.delete(id);
            showingOriginal.delete(id);
          }),
        revert: () => serial(id, () => switchEdition(nextState, state)),
        finalize: () =>
          serial(id, async () => {
            await cleanupRetired(state, nextState);
          }),
      };
    }

    async function reconcilePackageRollback(context: {
      readonly fromVersion: string;
      readonly toVersion: string;
    }): Promise<"completed" | "reverted"> {
      const state = await read();
      if (state?.active && state.saved && !state.pendingDraft && !state.preview) {
        const activeVer = checkoutVersion(state.active);
        await verify(state.saved);
        if (activeVer === context.toVersion) return "completed";
        if (activeVer === context.fromVersion) return "reverted";
      }
      throw new Error(
        `Could not confirm the saved ${spec.name} version. Check the saved edition and try again.`,
      );
    }

    async function planRemoval() {
      const state = await read();
      // Once the pointer moves, retry can finish deleting the detached files
      // without requiring the partially removed checkout to work.
      if (!state) {
        for (const entry of await NodeFSP.readdir(paths.appDir, { withFileTypes: true })) {
          if (entry.isDirectory() && /^\.uninstall-[a-zA-Z0-9]{6}$/.test(entry.name))
            await disk.rm(NodePath.join(paths.appDir, entry.name), {
              recursive: true,
              force: true,
            });
        }
        const remaining = await NodeFSP.readdir(paths.appDir);
        if (!remaining.length) await NodeFSP.rmdir(paths.appDir);
        else if (
          options.keepUnfinishedOnRemove &&
          remaining.some((name) => /^workspace(?:-[a-zA-Z0-9]{6})?$/.test(name))
        )
          throw new Error("Missing editor installation record.");
        return;
      }
      if (state.preview || state.pendingTree)
        throw new Error(`Finish reviewing your ${spec.name} changes before uninstalling.`);

      // Only a clean, detached Desktop checkout can be discarded. Never follow
      // links to an external repository or drop a draft, index or user branch.
      const repo = checkout(state.active);
      await checkDirectory(repo.workspace);
      await checkDirectory(NodePath.join(repo.workspace, ".git"));
      await checkDirectory(NodePath.join(repo.workspace, ".agent-native-base-patches"));
      await repo.assertClean(state.saved);
      const refs = await repo.git(["for-each-ref", "--format=%(refname)"]);
      const entries = await history.list();
      // An update leaves the old checkout in `prior`. For a packaged Electron app it holds only
      // the publisher's source and packages unless the person has edits.
      const preserve =
        (!!state.prior && spec.kind !== "npm-electron") ||
        !!state.draftMods?.length ||
        refs.split("\n").some((ref) => ref && ref !== "refs/agent-native/checkpoints") ||
        entries.some((entry) => entry.kind === "edit") ||
        (state.saved && state.saved.sourceDigest !== unmodifiedSource && !entries.length);
      await unchanged(state);
      return { state, preserve };
    }

    async function remove() {
      await options.beforeEditionSwitch?.(id);
      if (!(await exists(root))) return;
      await checkDirectory(root);
      if (!(await exists(paths.appDir))) return;
      await checkDirectory(paths.appDir);
      let plan;
      try {
        plan = await planRemoval();
      } catch (error) {
        // The old browser editor has no remaining UI to finish or discard a draft.
        if (!options.keepUnfinishedOnRemove) throw error;
        const kept = await NodeFSP.mkdtemp(NodePath.join(root, `.kept-${id}-`));
        await NodeFSP.rename(paths.appDir, kept);
        savedAppsChanged();
        return;
      }
      if (!plan) return;
      const { state, preserve } = plan;
      // Keep personal source and its Git history out of both the active
      // inventory and the workspace path reused by a subsequent Get.
      const retained = preserve
        ? await NodeFSP.mkdtemp(NodePath.join(root, `.kept-${id}-`))
        : undefined;
      const trash = await NodeFSP.mkdtemp(NodePath.join(paths.appDir, ".uninstall-"));
      const moved: Array<[string, string]> = [];
      async function detach(name: string | undefined, destination = trash) {
        if (!name) return;
        const from = NodePath.join(paths.appDir, name);
        if (!(await exists(from))) return;
        const to = NodePath.join(destination, name);
        await NodeFSP.rename(from, to);
        moved.push([from, to]);
      }
      try {
        for (const edition of [state.stock, state.saved, state.previous]) await detach(edition?.id);
        if (spec.kind === "rust-trunk") await detach("target");
        await detach("history", retained);
        await detach(state.prior?.id, retained);
        await detach(state.active.id, retained);
        if (native) await detach(nativeBundle(native));
        await detach("editions.json");
      } catch (error) {
        for (const [from, to] of moved.reverse()) await NodeFSP.rename(to, from);
        await NodeFSP.rmdir(trash);
        if (retained) await NodeFSP.rmdir(retained);
        throw error;
      }
      savedAppsChanged();
      await disk.rm(trash, { recursive: true, force: true });
      if (spec.kind === "npm-electron") {
        // Kept source keeps the user's edits, not the packages npm can fetch again.
        if (retained) {
          const kept = [state.active, state.prior].flatMap((edition) => edition?.id ?? []);
          await removeAll(kept.map((name) => NodePath.join(retained, name, "node_modules")));
        }
        await removeAll(await ownToolDirs(root, paths.appDir));
      }
      // Documents and unrelated directories under this profile are never ours.
      if (!(await NodeFSP.readdir(paths.appDir)).length) await NodeFSP.rmdir(paths.appDir);
    }

    /** Files an unfinished first install left for a retry. An installed app has none to offer. */
    async function unfinishedFiles() {
      const state = await read();
      if (state?.stock || state?.saved) return [];
      return [paths.appDir, ...(await ownToolDirs(root, paths.appDir))];
    }

    async function buildFiles() {
      if (!(await exists(paths.appDir))) return 0;
      let total = 0;
      for (const path of await unfinishedFiles()) total += await sizeOf(path);
      return total;
    }

    async function removeBuildFiles() {
      if (!(await exists(paths.appDir))) return;
      await checkDirectory(paths.appDir);
      await removeAll(await unfinishedFiles());
      savedAppsChanged();
    }

    async function status(): Promise<EditorSourceStatus> {
      const state = await read();
      const prepared = !!state && (await checkout(state.active).prepared());
      const base = await loadBasePatches(spec, basePatchesDir(id));
      const updatePending =
        prepared &&
        (state.active.revision !== spec.revision || state.active.basePatchDigest !== base.digest);
      const job = activeJobs.get(id);
      const lastBuild = lastBuilds.get(id);
      const coldBuild = job ? job.cold : await isColdBuild();
      const activeVersion = state ? checkoutVersion(state.active) : undefined;
      const rb = await rollbackTargetHealth(state);
      const savedChanges = state?.saved
        ? await NodeFSP.readFile(paths.changes(state.saved), "utf8").catch(() => "")
        : "";
      return {
        prepared,
        ...((await reviewedPatchFor(state, base.digest)) ? { hasReviewedPatch: true } : {}),
        saved: !!state?.saved,
        ...(savedChanges.trim() ? { rebuildable: true } : {}),
        canRollback: rb.canRollback,
        ...(rb.reason ? { rollbackUnavailableReason: rb.reason } : {}),
        preview: !!state?.preview,
        ...(state?.preview && !previewing.has(id) ? { inactivePreviewId: state.preview.id } : {}),
        previewing: previewing.has(id) && !!state?.preview,
        ...(!native &&
        state?.saved &&
        !(previewing.has(id) && state.preview) &&
        (hasOriginal(state) || (prepared && !state.stock && !state.preview && !state.pendingTree))
          ? { canViewOriginal: true, ...(showingOriginal.has(id) ? { viewingOriginal: true } : {}) }
          : {}),
        ...(job ? { building: true, buildAction: job.action, buildStartedAt: job.startedAt } : {}),
        coldBuild,
        ...(lastBuild ? { lastBuild } : {}),
        ...(updatePending ? { updatePending: true } : {}),
        ...(activeVersion ? { activeVersion } : {}),
        version: spec.version,
        revision: spec.revision,
      };
    }

    async function forServing(
      edition: Edition,
      fallback = false,
    ): Promise<Pick<EditorActiveDist, "verifyAsset" | "unmodified">> {
      if (
        id !== "super-productivity" &&
        id !== "posthog" &&
        id !== "opendesign" &&
        id !== "openpencil" &&
        id !== "openslide" &&
        id !== "opendaw" &&
        id !== "actual-budget" &&
        id !== "affine" &&
        id !== "pireel"
      ) {
        if (!fallback) {
          await verify(edition);
          return {};
        }
        // The page may keep using this earlier build after the selected
        // build is repaired. Verify each byte stream against this scan.
        const files = new Map<string, string>();
        await verify(edition, files);
        return {
          verifyAsset: (name, data) =>
            files.get(NodePath.join("dist", name)) === NodeCrypto.hash("sha256", data),
        };
      }
      const key = edition.id + ":" + edition.digest;
      // Asset verification also accepts local edits. Only the original studio can use devices.
      const source =
        id === "opendaw" ? { unmodified: edition.sourceDigest === unmodifiedSource } : {};
      // Serving a mod and its original plugins alternates between two editions.
      const slot = edition.pluginRevision ? id + ":plugins" : id;
      const cached = verifiedAssets.get(slot);
      if (cached?.key === key) return { ...source, verifyAsset: await cached.ready };
      {
        const files = new Map<string, string>();
        const ready: Promise<VerifyAsset> = verify(edition, files).then((): VerifyAsset => {
          return (name, data) => {
            const expected = files.get(NodePath.join("dist", name));
            if (expected && NodeCrypto.hash("sha256", data) === expected) return true;
            if (verifiedAssets.get(slot)?.ready === ready) verifiedAssets.delete(slot);
            return false;
          };
        });
        verifiedAssets.set(slot, { key, ready });
        void ready.catch(() => {
          if (verifiedAssets.get(slot)?.ready === ready) verifiedAssets.delete(slot);
        });
        return { ...source, verifyAsset: await ready };
      }
    }

    function hasOriginal(state: State) {
      if (state.stock) return state.stock.sourceDigest !== state.saved?.sourceDigest;
      return !!options.bundledStock?.(id);
    }

    // The first install is the unmodified build. A clone keeps it as the original
    // after later edits replace it, without a second build or a shared directory.
    async function cloneOriginal() {
      const state = await read();
      if (!state?.saved || state.stock || options.bundledStock?.(id)) return;
      const stage = await NodeFSP.mkdtemp(NodePath.join(paths.appDir, "edition-"));
      const stock: Edition = { ...state.saved, id: NodePath.basename(stage) };
      try {
        await disk.cp(paths.dir(state.saved), stage, {
          verbatimSymlinks: true,
          recursive: true,
          mode: NodeFSP.constants.COPYFILE_FICLONE,
        });
        await verify(stock);
        await publish(state, { ...state, stock });
      } catch (error) {
        await disk.rm(stage, { recursive: true, force: true });
        throw error;
      }
    }

    // Quitting or a crash mid-operation leaves its staging behind. This runs before the app's
    // first queued operation of a launch, so no stage is in use; anything published is kept.
    async function sweepLeftovers() {
      if (!(await exists(root))?.isDirectory() || !(await exists(paths.appDir))?.isDirectory())
        return;
      const state = await read();
      const kept = new Set(
        [state?.active, state?.prior, state?.stock, state?.saved, state?.previous, state?.preview]
          .filter((item) => item !== undefined)
          .map((item) => item.id),
      );
      for (const entry of await NodeFSP.readdir(paths.appDir, { withFileTypes: true })) {
        const { name } = entry;
        if (entry.isFile() && /^\.editions-[a-f0-9]{32}\.tmp$/.test(name)) {
          await disk.rm(NodePath.join(paths.appDir, name), { force: true });
        } else if (
          state?.active &&
          /^(?:edition|workspace|original|fetch|reviewed)-[a-zA-Z0-9]{6}$/.test(name) &&
          !kept.has(name)
        )
          await disk.rm(NodePath.join(paths.appDir, name), { recursive: true, force: true });
      }
    }

    // Most editors build from their workspace, which holds the user's edits. Build the
    // original once from a private checkout at the base tree instead.
    async function ensureOriginal(signal?: AbortSignal) {
      if (signal?.aborted) return false;
      const state = await read();
      if (!state?.saved || state.stock || state.preview || state.pendingTree) return false;
      if (options.bundledStock?.(id)) return false;
      const repo = checkout(state.active);
      if (!(await repo.prepared())) return false;
      if (signal?.aborted) return false;
      const stock = await trackJob(
        "original",
        async () => {
          await using temp = await NodeFSP.mkdtempDisposable(
            NodePath.join(paths.appDir, "original-"),
          );
          const isolated = checkout({ ...state.active, id: NodePath.basename(temp.path) });
          await fetchRepo(temp.path, fetchFrom(repo.workspace), state.active.revision);
          await writeExcludeAndGuide(temp.path);
          await isolated.saveBasePatchesCopy(await repo.readBasePatchesCopy());
          const root = (await isolated.indexed(["rev-parse", "HEAD^{tree}"])).trim();
          const base = await isolated.baseTree();
          if (base !== root) await isolated.replace(root, base);
          return await isolated.build(base, undefined, []);
        },
        signal,
      );
      try {
        await publish(state, { ...state, stock });
      } catch (error) {
        await disk.rm(paths.dir(stock), { recursive: true, force: true });
        throw error;
      }
      return true;
    }

    async function originalDist(state: State): Promise<EditorActiveDist | undefined> {
      if (state.stock) {
        const verified = await forServing(state.stock).catch(() => undefined);
        const activeVersion = checkoutVersion(state.active);
        if (verified)
          return {
            ...verified,
            dir: paths.dist(state.stock),
            id: state.stock.id,
            preview: false,
            ...(activeVersion ? { version: activeVersion } : {}),
          };
      }
      const bundled = options.bundledStock?.(id);
      return bundled
        ? {
            dir: bundled.dir,
            id: "default",
            preview: false,
            version: spec.version,
            ...(bundled.verifyAsset ? { verifyAsset: bundled.verifyAsset } : {}),
          }
        : undefined;
    }

    // `commit` makes the flip, or skips it when what the user agreed to changed while this waited.
    async function viewOriginal(
      original: boolean,
      commit: (flip: () => void) => void | Promise<void> = (flip) => flip(),
    ) {
      if (original) {
        const state = await read();
        if (
          !state?.saved ||
          (previewing.has(id) && state.preview) ||
          !(await originalDist(state))
        ) {
          throw new Error(`The original ${spec.name} is not on this computer.`);
        }
      }
      await commit(() => (original ? showingOriginal.add(id) : showingOriginal.delete(id)));
      return status();
    }

    async function activeDist(passive = false): Promise<EditorActiveDist | undefined> {
      const warn = (key: string) => {
        if (passive || failedSelections.get(id) === key) return;
        failedSelections.set(id, key);
        options.onFallback?.(spec.name);
      };
      const state = await read().catch(() => {
        warn("unreadable");
        return null;
      });
      if (state === null) return undefined;
      if (!passive && !state?.saved) failedSelections.delete(id);
      if (!state) return undefined;
      const activeVersion = checkoutVersion(state.active);
      if (previewing.has(id) && state.preview) {
        const verified = await forServing(state.preview).catch(() => undefined);
        if (verified) {
          return {
            ...verified,
            dir: paths.dist(state.preview),
            id: state.preview.id,
            preview: true,
            ...(activeVersion ? { version: activeVersion } : {}),
          };
        }
        if (!passive) {
          options.onFallback?.(spec.name);
          previewing.delete(id);
          showingOriginal.delete(id);
        }
      }
      if (showingOriginal.has(id) && state.saved) {
        const original = await originalDist(state);
        if (original) return { ...original, original: true };
        if (!passive) showingOriginal.delete(id);
      }
      if (native) {
        if (!state.saved || !(await restoreBundle(state, state.saved, passive))) return;
        return {
          dir: paths.appDir,
          id: state.saved.id,
          preview: false,
          ...(isStock(state, state.saved) && { original: true }),
          ...(activeVersion ? { version: activeVersion } : {}),
        };
      }
      const candidates: ReadonlyArray<readonly [Edition | undefined, string | undefined]> = [
        [state.saved, activeVersion],
        [
          state.saved ? state.previous : undefined,
          state.prior ? checkoutVersion(state.prior) : activeVersion,
        ],
        [
          spec.kind === "node-angular" || spec.requiresLocalEdition ? state.stock : undefined,
          activeVersion,
        ],
      ];
      for (const [edition, editionVersion] of candidates) {
        if (!edition) continue;
        const fallback = !!state.saved && edition !== state.saved;
        const verified = await forServing(edition, fallback).catch(() => undefined);
        if (!passive && edition === state.saved) {
          if (verified) failedSelections.delete(id);
          else warn(edition.id + ":" + edition.digest);
        }
        if (verified && edition === state.previous && state.saved && !isStock(state, edition)) {
          try {
            await options.community?.checkFallback(communityId, edition, state.saved);
          } catch (error) {
            if (!isBlockedMod(error) && !isModCheckUnavailable(error)) throw error;
            // Skip a withdrawn backup. With no original, let Get fetch one.
            const original = await originalDist(state);
            return original && { ...original, original: true };
          }
        }
        if (
          !passive &&
          verified &&
          fallback &&
          state.saved &&
          !loggedFallbacks.has(state.saved.id)
        ) {
          loggedFallbacks.add(state.saved.id);
          // oxlint-disable-next-line effecttsgo/global-console -- A silent fall back to an older edition must reach the main-process log.
          console.warn(
            `[editor-edition] ${id}: serving ${edition.id} because saved ${state.saved.id} failed verification`,
          );
        }
        if (verified) {
          return {
            ...verified,
            dir: paths.dist(edition),
            id: edition.id,
            preview: false,
            ...(isStock(state, edition) && { original: true }),
            ...(editionVersion ? { version: editionVersion } : {}),
          };
        }
      }
      return undefined;
    }

    return {
      async runtimeContext() {
        const state = await read();
        if (
          !state ||
          (spec.kind !== "pnpm-next" && spec.kind !== "npm-next-standalone") ||
          state.active.revision !== spec.revision
        )
          return;
        const workspace = checkout(state.active).workspace;
        let node = runtimeNodes.get(id);
        if (!node) {
          node = tools.command(spec, "node").then((command) => command.program);
          runtimeNodes.set(id, node);
          void node.catch(() => runtimeNodes.delete(id));
        }
        return { workspace, node: await node };
      },
      proposalHost,
      repairUninstall,
      sweepLeftovers,
      adapt: async (request: AdaptationRequest): ReturnType<typeof adaptSource> => {
        const existing = await read();
        if (!existing || existing.preview) {
          throw new Error("Finish the current source change first.");
        }
        const state = await recoverPending(existing);
        if (state.pendingTree) {
          throw new Error("Finish the current source change first.");
        }
        const repo = checkout(state.active);
        const allowDraft =
          spec.allowDraft || spec.kind === "rust-trunk" || !!spec.reviewedPatchSha256;
        const original = allowDraft ? await repo.snapshot() : await repo.assertClean(state.saved);
        let saved = original;
        if (allowDraft) {
          await verify(state.saved);
          saved = await repo.savedTree(state.saved);
          if (original !== saved) {
            await repo.patch(saved, original);
            if (request.action !== "reviewedAdapt") {
              // The agent edits a copy of the draft. Bind the request to
              // the complete change from the last kept edition, including those edits.
              const inspection = await adaptSource(state, repo, state.active.revision, original, {
                ...request,
                ...(request.action === "reviewedApply" &&
                  request.candidate && { candidate: { ...request.candidate } }),
                action: "reviewedInspect",
              });
              const { patch } = inspection;
              if (request.action === "reviewedInspect" && patch === "") return inspection;
              if (!patch) throw new Error("No changes to review.");
              await repo.indexed(["read-tree", original]);
              await repo.indexed(["apply", "--cached", "--whitespace=nowarn", "-"], patch);
              const combined = await repo.patch(saved, await repo.tree());
              if (!combined) throw new Error("No changes to review.");
              if (request.action === "reviewedInspect") return { patch: combined };
              if (request.expected !== combined)
                throw new Error("The suggestion changed. Review it again.");
              request = { ...request, expected: patch };
            }
          }
        }
        const marked: typeof repo = {
          ...repo,
          replace: (...args) => history.staging(() => repo.replace(...args)),
        };
        const result = await adaptSource(
          state,
          marked,
          state.active.revision,
          original,
          request,
          original === saved &&
            (!request.candidate ||
              (state.previous?.id === request.candidate.edition && !!state.reviewedUndo)),
        );
        if (request.action !== "reviewedApply") return result;
        const target = request.mods[0];
        if (!result.patch || !target || target.app !== id || target.base !== spec.revision)
          throw new Error("This adaptation no longer matches the editor.");
        const selected = request.mods.slice(0, request.requested ?? 1);
        const receipts = await receiptsFor(
          state,
          repo,
          saved,
          selected.map((mod) => mod.patch),
        );
        if (request.previousPatch) {
          const version = NodeCrypto.hash("sha256", request.previousPatch);
          if (!receipts.some((m) => m.version === version || m.id === id + ":" + version))
            receipts.push({ id: adaptationId(target), patch: request.previousPatch, version });
        }
        const addition = await adaptationFor(
          target,
          result.patch,
          repo,
          original,
          saved,
          receipts,
          selected,
          result.removals,
        );
        await unchanged(state);
        await applyReviewed(
          {
            operation: request.previousPatch ? "update" : "install",
            ...(addition.members && { combinedIds: addition.members.map((mod) => mod.id) }),
            patches: [
              {
                id: addition.id,
                name: target.name,
                patch: request.previousPatch ?? target.patch,
                ...(request.previousPatch && {
                  replacement: { id: addition.id, patch: target.patch },
                }),
              },
            ],
            signal: new AbortController().signal,
          },
          addition,
          original,
        );
        return { applied: true };
      },
      batchPatch,
      applyReviewed,
      ensureTools,
      reviewNeedsTools: async () => {
        const state = await read();
        return !!state && (await checkout(state.active).prepared()) && !(await tools.hasGit());
      },
      prepare,
      stageReviewed,
      hasReviewedPatch: async () => Boolean(await reviewedPatchFor(await read())),
      draft,
      baseInfo,
      shareDiff,
      stageImported,
      rebuild,
      async canLaunchNative() {
        const state = await read();
        return !!native && !!state?.saved && verifiedBundle(state.saved);
      },
      preview,
      installBase,
      save,
      discard,
      discardInactivePreview,
      rollback,
      checkpoints,
      saveCheckpoint,
      restoreCheckpoint,
      personalEdition: async () => personalEdition(await read()),
      upgrade,
      nativeBaseChanged,
      rollbackVersion,
      inspectPackageStatus,
      preparePackageRollback,
      reconcilePackageRollback,
      remove,
      buildFiles,
      removeBuildFiles,
      status,
      viewOriginal,
      ensureOriginal,
      async originalPlugins() {
        const state = await read();
        const stock = state?.stock;
        if (
          !state ||
          !stock ||
          stock.pluginRevision !== spec.revision ||
          state.active.revision !== spec.revision ||
          stock.sourceDigest !== unmodifiedSource
        )
          return;
        const { verifyAsset } = await forServing(stock);
        if (!verifyAsset) throw new Error("Missing plugin integrity checks.");
        return { dir: paths.dist(stock), verifyAsset };
      },
      activeDist: (passive = false) =>
        native && !passive ? serial(id, () => activeDist()) : activeDist(passive),
      async modVersion(previous = false, storedOnly = false) {
        const state = storedOnly ? await readStored() : await read();
        const version = previous ? state?.previous : state?.saved;
        return state && version && !isStock(state, version) ? version.id : undefined;
      },
      // Called inside ledger recovery. Never recursively start a repair.
      savedModVersion: async () => (await readStored())?.saved,
      async phoneVersion() {
        return (await read())?.saved?.id;
      },
      async phoneAssets(version: string) {
        const saved = (await read())?.saved;
        if (!saved || saved.id !== version) throw new Error("Saved app changed");
        return savedAssets(paths.dir(saved), saved.digest);
      },
    };
  }

  for (const { id } of editorSourceSpecs)
    registerModProposalHost(appPaths(id).appDir, () => appManager(id).proposalHost());

  const queues = new Map<string, Promise<unknown>>();
  const originalInFlight = new Map<
    string,
    { readonly controller: AbortController; readonly promise: Promise<void> }
  >();
  const swept = new Set<string>();
  // Bumped by every version switch request, so an older queued switch never lands after a newer one.
  const switches = new Map<string, number>();
  function serial<T>(
    id: string,
    fn: () => Promise<T>,
    opts?: {
      readonly preemptOriginal?: boolean | undefined;
      readonly signal?: AbortSignal | undefined;
    },
  ): Promise<T> {
    if (opts?.preemptOriginal !== false) {
      const runningOriginal = originalInFlight.get(id);
      if (runningOriginal) {
        originalInFlight.delete(id);
        runningOriginal.controller.abort();
      }
    }
    const signal = opts?.signal;
    if (signal?.aborted) return Promise.reject(signal.reason);
    const prev = queues.get(id) ?? initialRepair(id);
    const sweep = !swept.has(id);
    swept.add(id);
    const next = prev
      .catch(() => undefined)
      .then(async () => {
        if (signal?.aborted) throw signal.reason;
        if (sweep) {
          try {
            await appManager(id).sweepLeftovers();
          } catch {
            // Leftovers only cost space. They never block the operation.
          }
        }
        if (signal?.aborted) throw signal.reason;
        return fn();
      });
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    const release = () => {
      if (queues.get(id) === settled) queues.delete(id);
    };
    queues.set(id, settled);
    void settled.then(release, release);
    if (!signal) return next;
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      next.then(
        (value) => {
          signal.removeEventListener("abort", onAbort);
          resolve(value);
        },
        (error) => {
          signal.removeEventListener("abort", onAbort);
          reject(error);
        },
      );
    });
  }

  return {
    // Waits for a cancelled build to finish stopping before measuring what it left.
    buildFiles: (id: string) => serial(id, () => appManager(id).buildFiles()),
    removeBuildFiles: (id: string) =>
      serial(id, async () => {
        await appManager(id).removeBuildFiles();
        lastBuilds.delete(id);
      }),
    remove: (id: string) =>
      serial(id, async () => {
        await appManager(id).remove();
        lastBuilds.delete(id);
        previewing.delete(id);
        showingOriginal.delete(id);
        verifiedAssets.delete(id);
        verifiedAssets.delete(id + ":plugins");
      }),
    supported: (id: string) => !!resolveSpec(id),
    building: (id: string) => activeJobs.has(id),
    blocked: (id: string) =>
      resolveSpec(id)?.kind === "npm-vite" && !skylineIdentityReady() ? "identity" : undefined,
    ensureTools: (
      id: string,
      confirm: (plan: EditorSetupPlan) => Promise<boolean>,
      signal?: AbortSignal,
    ) => serial(id, () => appManager(id).ensureTools(confirm, false, signal)),
    reviewNeedsTools: (id: string) => serial(id, () => appManager(id).reviewNeedsTools()),
    prepare: (id: string, signal?: AbortSignal) =>
      serial(id, () => appManager(id).prepare(signal), { signal }),
    ensureReviewed: (
      id: string,
      confirm: (plan: EditorSetupPlan) => Promise<boolean>,
      signal?: AbortSignal,
    ) => serial(id, () => appManager(id).ensureTools(confirm, true, signal), { signal }),
    adapt: (id: string, request: AdaptationRequest) =>
      serial(id, () => appManager(id).adapt(request)),
    // Listing reads only published state, so it never waits behind a queued build.
    batchPatch: (id: string, digest?: string, listed?: boolean, earlier?: readonly string[]) =>
      appManager(id)
        .batchPatch(digest, listed, earlier)
        .catch(() => serial(id, () => appManager(id).batchPatch(digest, listed, earlier))),
    applyReviewed: (id: string, change: ReviewedChange) =>
      serial(id, () => appManager(id).applyReviewed(change)),
    async reviewedIds() {
      const ids = await Promise.all(
        editorSourceSpecs
          .filter((spec) => spec.reviewedPatchSha256)
          .map(async ({ id }) => {
            const available =
              resolveSpec(id) &&
              (await appManager(id)
                .hasReviewedPatch()
                .catch(() => false));
            return available ? id : undefined;
          }),
      );
      return ids.filter((id) => id !== undefined);
    },
    stageReviewed: (id: string) => serial(id, () => appManager(id).stageReviewed()),
    diff: (id: string, expectedWorkspace?: string) =>
      serial(id, async () => (await appManager(id).draft(expectedWorkspace)).patch),
    draft: (id: string, workspace: string, thread: string) =>
      serial(id, () => appManager(id).draft(workspace, thread)),
    base: (id: string) => appManager(id).baseInfo(),
    shareDiff: (id: string) => serial(id, () => appManager(id).shareDiff()),
    stageImported: (
      id: string,
      text: string,
      base: string,
      team?: TeamUpdate,
      fit?: boolean,
      origin?: CommunityModOrigin,
    ) =>
      serial(id, async () => {
        const land = () => appManager(id).stageImported(text, base, team, fit);
        return (
          await (origin && options.community ? options.community.stage(id, origin, land) : land())
        ).patch;
      }),
    stageTeam: (
      id: string,
      text: string,
      base: string,
      team: TeamUpdate,
      origin?: CommunityModOrigin,
    ) =>
      serial(id, async () => {
        const land = () => appManager(id).stageImported(text, base, team);
        if (!origin || !options.community) return land();
        const result = await options.community.stage(id, origin, land);
        if (result.tag !== "Staged") await options.community.discard(id);
        return result;
      }),
    preview: (id: string, reviewedPatch: string) =>
      serial(id, () => appManager(id).preview(reviewedPatch)),
    /** Stops every running build, so none keeps writing unwatched after Desktop closes. */
    stopBuilds() {
      buildsStopped = true;
      for (const guard of buildGuards) guard.abort(new Error("Desktop closed during the build."));
    },
    applyDraft: (id: string, workspace: string, reviewedPatch: string, chatSave?: ChatSave) =>
      serial(id, () => appManager(id).preview(reviewedPatch, workspace, chatSave)),
    rebuild: (id: string) => serial(id, () => appManager(id).rebuild()),
    installBase: (id: string, signal?: AbortSignal, beforePublish?: () => void) =>
      serial(id, () => appManager(id).installBase(signal, beforePublish)),
    save: (id: string) => serial(id, () => appManager(id).save()),
    discardInactivePreview: (id: string, expectedId: string) =>
      serial(id, () => appManager(id).discardInactivePreview(expectedId)),
    discard: (id: string, reviewedPatch?: string, trialId?: string) =>
      serial(id, () => appManager(id).discard(reviewedPatch, trialId)),
    rollback: (id: string, failedUpgrade?: string) =>
      serial(id, () => appManager(id).rollback(failedUpgrade)),
    checkpoints: (id: string) => serial(id, () => appManager(id).checkpoints()),
    saveCheckpoint: (id: string) => serial(id, () => appManager(id).saveCheckpoint()),
    personalEdition: (id: string) =>
      serial(id, () => appManager(id).personalEdition(), { preemptOriginal: false }),
    restorePersonal: (id: string, edition: PersonalEdition, expectedPatch: string) =>
      serial(id, () => appManager(id).restoreCheckpoint({ edition, expectedPatch })),
    restoreCheckpoint: (id: string, checkpointId: string) =>
      serial(id, () => appManager(id).restoreCheckpoint(checkpointId)),
    upgrade: (id: string, automatic = false, signal?: AbortSignal) =>
      serial(id, () => appManager(id).upgrade(automatic, undefined, signal)),
    nativeBaseChanged: (id: string) => serial(id, () => appManager(id).nativeBaseChanged()),
    rollbackVersion: (id: string) => appManager(id).rollbackVersion(),
    inspectPackageStatus: (
      id: string,
      context: { readonly version: string; readonly previousVersion?: string },
    ) => appManager(id).inspectPackageStatus(context),
    preparePackageRollback: (
      id: string,
      context: { readonly fromVersion: string; readonly toVersion: string },
    ) => serial(id, () => appManager(id).preparePackageRollback(context)),
    reconcilePackageRollback: (
      id: string,
      context: { readonly fromVersion: string; readonly toVersion: string },
    ) => {
      // A switched editor no longer lists the old edition. Keep it until the package catches up.
      swept.add(id);
      return serial(id, () => appManager(id).reconcilePackageRollback(context));
    },
    status: (id: string) => appManager(id).status(),
    viewOriginal: (
      id: string,
      original: boolean,
      commit?: (flip: () => void) => void | Promise<void>,
    ) => {
      const request = (switches.get(id) ?? 0) + 1;
      switches.set(id, request);
      // Going back only stops showing the original: the saved version is already built, so it
      // never waits behind a queued build. The switch's own checks run inside `commit`.
      if (!original) return appManager(id).viewOriginal(false, commit);
      return serial(
        id,
        () =>
          switches.get(id) === request
            ? appManager(id).viewOriginal(true, commit)
            : appManager(id).status(),
        { preemptOriginal: false },
      );
    },
    ensureOriginal: (id: string) => {
      if (!resolveSpec(id)) return Promise.resolve();
      const existing = originalInFlight.get(id);
      if (existing && !existing.controller.signal.aborted) return existing.promise;
      const controller = new AbortController();
      const promise = serial(
        id,
        async () => {
          await appManager(id)
            .ensureOriginal(controller.signal)
            .catch((error: unknown) => {
              if (
                !controller.signal.aborted &&
                !buildsStopped &&
                !(error instanceof BuildDiskSpaceError)
              )
                throw error;
            });
        },
        { preemptOriginal: false },
      ).finally(() => {
        if (originalInFlight.get(id)?.controller === controller) originalInFlight.delete(id);
      });
      originalInFlight.set(id, { controller, promise });
      return promise;
    },
    modVersion: (id: string, previous = false, storedOnly = false) =>
      appManager(id).modVersion(previous, storedOnly),
    savedModVersion: (id: string) => appManager(id).savedModVersion(),
    phoneVersion: (id: string) => appManager(id).phoneVersion(),
    phoneAssets: (id: string, version: string) => appManager(id).phoneAssets(version),
    canLaunchNative: (id: string) => appManager(id).canLaunchNative(),
    previewActive: (id: string) => previewing.has(id),
    originalPlugins: (id: string) => appManager(id).originalPlugins(),
    activeDist: (id: string, passive = false) => appManager(id).activeDist(passive),
    runtimeContext: (id: string) => appManager(id).runtimeContext(),
  };
}
