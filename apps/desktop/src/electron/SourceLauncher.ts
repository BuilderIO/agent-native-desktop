// oxlint-disable effecttsgo/node-builtin-import -- managed editions live inside this launcher's isolated desktop profile.
import { fetchStoreDownload } from "./StoreDownload.ts";
import { ReviewedError } from "./ReviewedFailure.ts";
import { createGenOfficeApp } from "./GenOfficeApp.ts";
import { createMailCraftApp, readBrowserMailbox } from "./MailCraftApp.ts";
import { personalRequest } from "@t3tools/shared/personalApps";
import { personalApps } from "./PersonalApps.ts";
import { consumeGhosttyDraft } from "./GhosttyAgent.ts";
import type { GhosttyHudBackendBridge } from "./GhosttyHud.ts";
import {
  LAUNCHER_GET_STAGE_CHANNEL,
  LAUNCHER_SOURCE_PREPARING_CHANNEL,
  LAUNCHER_SETTING_TARGET_CHANNEL,
  LAUNCHER_T3_UPDATE_CHANNEL,
} from "../ipc/channels.ts";
import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import { ReplayCancelled } from "./EditorReplay.ts";
import type { LauncherPackageUpgrade, createLauncherPackages } from "./LauncherPackages.ts";
import { createPresentonRuntime, preparePresenton } from "./PresentonRuntime.ts";
import { createOpenDesignRuntime } from "./OpenDesignRuntime.ts";
import { withLocalModWork } from "./LocalModActivity.ts";
import { savedAppsChanged } from "./savedAppsChange.ts";
import {
  createStockDownloads,
  legacyStock,
  readBundledStock,
  type BundledStock,
} from "./EditorStock.ts";
import { storeAccount, reviewStatus, githubDestination } from "./StorePublication.ts";
import {
  PERSONAL_MODS_REPO,
  canonicalModBundle,
  declaredModHosts,
  exportModZip,
  publishModRepository,
} from "./ModRepository.ts";
import { privateAppDrafts } from "./PrivateAppDraft.ts";
import { readModProposal, modProposalFolder } from "./ModProposals.ts";
import {
  BlockedModError,
  ModCheckUnavailable,
  createCommunitySafety,
  patchSha,
  type CommunityModOrigin,
} from "./CommunitySafety.ts";
import { createModReview, proposalHash } from "./CommunityModReview.ts";
import { createDeveloperToolsApps, isDeveloperToolAppId } from "./DeveloperToolsApps.ts";
import { createAppTab } from "./AppTab.ts";
import { confirmCloseUnsavedViews, type UnsavedViewTarget } from "../window/UnsavedEditors.ts";
import { createLocalAppView } from "./LocalTab.ts";
import { verifyLocalApp } from "./LocalAppVerify.ts";
import { captureAppView } from "./AppViewCapture.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isPortableWebEditor } from "@t3tools/shared/localWebApps";
import { isIntelMac } from "./MacToolReleases.ts";
import { createBackgroundGets, type GetStage } from "./BackgroundGet.ts";
import { installStudioRuntime } from "./HyperFramesRuntime.ts";
import { installOpenCodeRuntime } from "./OpenCodeRuntime.ts";
import { createHyperFrames } from "./HyperFrames.ts";
import { createActualBudget } from "./ActualBudgetApp.ts";
import { createAffine } from "./AffineApp.ts";
import { createPireel } from "./PireelApp.ts";
import { createOpenDaw } from "./OpenDawApp.ts";
import { createOpenCode } from "./OpenCode.ts";
import { createLocalWebApps, isLocalWebEditAction } from "./localWeb/index.ts";
import { immichSupportedOnHost } from "./ImmichRuntime.ts";
import { createCodeServerProjectStore } from "./localWeb/codeServerProject.ts";
import { createPlannotator, installPlannotatorRuntime } from "./Plannotator.ts";
import { createBlenderApp } from "./BlenderApp.ts";
import { createAppFlowyApp, defaultAppFlowyRunner } from "./AppFlowyApp.ts";
import { appFlowyTools } from "./AppFlowyTools.ts";
import { createAppFlowySource } from "./AppFlowySource.ts";
import { createMailspringApp, defaultMailspringRunner } from "./MailspringApp.ts";
import { readModPackage } from "../../../../agent-native/upstream/packages/mods/desktop/modPackage.ts";
import sourcePins from "../../../../agent-native/upstream/mods/source-lock.json" with { type: "json" };
import { T3_APP_NAME } from "@agent-native/shell/appNames";
import { packageForPatch } from "@agent-native/shell/sourcePackages";
import { createDBeaverApp, defaultDBeaverRunner } from "./DBeaverApp.ts";
import { createDBeaverSource } from "./DBeaverSource.ts";
import { createNativeSelectedTextReader } from "./NativeSelectedText.ts";
import {
  createNativeWindowTiler,
  defaultNativeWindowMode,
  type NativeWindowMode,
  type TileOptions,
  type TileWindow,
} from "./NativeWindowTiler.ts";
import { isMltEditor } from "./MltEditors.ts";
import {
  createNativeExternalApps,
  MeetilyModelsRequired,
  defaultNativeExternalRunner,
  isCatalogNativeExternalAppId,
  isNativeExternalAppId,
  NATIVE_EXTERNAL_APP_MANIFESTS,
  type NativeExternalAppId,
} from "./NativeExternalApp.ts";
import { copyMeetilyRecording } from "./MeetilyRecording.ts";
import { createNativeAppReload, type NativeReloadAdapter } from "./NativeAppReload.ts";
import { installAppleTools } from "./AppleTools.ts";
import {
  appleToolsNeeded,
  createEditorBuildTools,
  EditorPrerequisiteError,
} from "./EditorBuildTools.ts";
import { verifyPublicGitHubRevision } from "./GitHubProvenance.ts";
import { createCommunityAppCli } from "./CommunityAppCli.ts";
import { cliEnvironment, createCliApps } from "./CliApps.ts";
import { createAppUsage } from "./AppUsage.ts";
import {
  checkListing,
  createGitHubApps,
  type GitHubRevocationOptions,
  type GitHubRevocationSkipContext,
} from "./GitHubApps.ts";
import { createLiveSourceMods, sourceModRows } from "./LiveSourceMods.ts";
import {
  communityAppListingPrompt,
  communityCaps,
  createCommunityApps,
  slugify,
  type CommunityTransport,
} from "./CommunityApps.ts";
import { createProductionBuilds } from "./ProductionBuild.ts";
import { createPhoneApps } from "./PhoneApps.ts";
import { createLocalApps } from "./LocalApps.ts";
import { createEditorStyles } from "./EditorStyles.ts";
import type { AdaptationRequest } from "./ModAdaptation.ts";
import { isReviewedConflict, type ReviewedChange } from "./ReviewedTransaction.ts";
import { createReviewedJobStore, ReviewedDiagnosisThread } from "./ReviewedJobStore.ts";
import { installRevision } from "./InstallRevision.ts";
import { createReviewedInstaller, type ReviewedItem } from "./ReviewedInstaller.ts";
import {
  appFlowyMentionsSha256,
  appFlowyMarkdownSha256,
  editorPatchIntents,
  editorSourceById,
  nativeAppSpec,
  editorSourceSpecs,
  isolatedSourceTabs as isolatedEditions,
} from "@agent-native/shell/editorSources";
import {
  BuildDiskSpaceError,
  createEditorSourceEditions,
  editorModsName,
  setupFreeGB,
  type EditorSetupPlan,
  type EditorSourceEditionsOptions,
} from "./EditorSourceEditions.ts";
import * as NodeFS from "node:fs";
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import { installMacApp, macAppStatus, pinMacApp, removeMacApp } from "./MacAppShortcuts.ts";
import {
  buildT3Standalone,
  hostElectronApp,
  isT3Standalone,
  standaloneUpdatePending,
  standaloneKeychainPrompt,
  writeT3StandaloneConfig,
} from "./T3Standalone.ts";
import { createT3Updates } from "./T3Updates.ts";
import { describeT3UpdateFailure, logT3UpdateFailure } from "./T3UpdateFailure.ts";
import { createT3Host, guestWorkActive, type T3OpenOptions, version } from "./T3Host.ts";
import { createT3View } from "./T3View.ts";
import { bindSidebarUpdate, sidebarUpdateScript } from "./T3SidebarUpdate.ts";
import { hostCapabilities } from "./T3GuestPreview.ts";
import { createT3AppearanceStore } from "./T3AppearanceStore.ts";
import { createSourceEditions, type T3SetupPlan } from "./SourceEditions.ts";
import { reviewedT3Mods, reviewedRevisions, reviewedRevision } from "./ReviewedT3Mods.ts";
import { createModCatalog } from "./ModCatalog.ts";
import {
  previewGitHubMod,
  previewModZip,
  UnsupportedModError,
  type GitHubModPreview,
} from "./ModGitHubSource.ts";
import { createFullSourceImports, NotFullSourceError } from "./FullSourceImport.ts";
import {
  createPreviewTeamService,
  TeamModError,
  type TeamListing,
  type TeamEntry,
  type TeamModService,
  type TeamTransport,
} from "./TeamModClient.ts";
import {
  extractPatchFiles,
  sourceModKey,
  validateSourceModPackage,
  type SourceModAppId,
  type SourceModPackage,
} from "./SourceModPackage.ts";
import {
  createEditorModFile,
  createSourceModStore,
  validate,
  type SourceMod,
} from "./SourceModStore.ts";
import {
  standaloneAppPath,
  standaloneDataRoot,
  addT3DesktopShortcut,
  hasT3DesktopShortcut,
  installT3Shortcut,
  listenForT3Shortcut,
  removeT3DesktopShortcut,
  setT3ShortcutPreference,
} from "./T3Shortcut.ts";
import * as Schema from "effect/Schema";
import { AppSetting } from "@t3tools/contracts/agentNativeApps";
import { reviewedCommands } from "@t3tools/contracts/reviewedMods";
import { plannotatorTextSizeScript } from "../../../../agent-native/upstream/packages/mods/desktop/localWeb/plannotatorMods.ts";
import { msg } from "gt-i18n";
import { CheckpointConflictError, CheckpointUnverifiedError } from "./Checkpoints.ts";

const isReviewedCommand = Schema.is(Schema.Literals(reviewedCommands));
const isMeetilyModelsRequired = Schema.is(MeetilyModelsRequired);

// A version that no longer fits is an answer the History list shows, not a failure.
const isBlockedMod = Schema.is(BlockedModError);
const isModCheckUnavailable = Schema.is(ModCheckUnavailable);
const isUnverified = Schema.is(CheckpointUnverifiedError);
const isCheckpointConflict = Schema.is(CheckpointConflictError);
const isReplayCancelled = Schema.is(ReplayCancelled);
function conflictReply(
  error: unknown,
): { conflict: true } | { restoreBlocked: true } | { restoreIssue: "unverified" | "offline" } {
  if (isModCheckUnavailable(error)) return { restoreIssue: "offline" };
  if (isUnverified(error)) return { restoreIssue: "unverified" };
  if (isBlockedMod(error)) return { restoreBlocked: true };
  if (isCheckpointConflict(error)) return { conflict: true };
  throw error;
}

// Leading files identify a proposal. Watch its artwork and metadata without reading their contents.
async function proposalStamp(folder: string, names: readonly string[], identifiers = 1) {
  const files = await Promise.all(
    names.map((name) =>
      NodeFS.promises.lstat(NodePath.join(folder, name)).then(
        (info) => (info.isFile() ? [info.size, info.mtimeMs, info.ino] : null),
        () => null,
      ),
    ),
  );
  const stamp = files.slice(0, identifiers).some(Boolean)
    ? NodeCrypto.hash("sha256", JSON.stringify(files))
    : "";
  // listing.json and the artwork are required. Other identifiers (mod.json) are optional.
  return {
    stamp,
    complete: !!files[0]?.[0] && files.slice(identifiers).every((file) => !!file?.[0]),
  };
}

function modListingStamp(workspace: string) {
  return proposalStamp(
    NodePath.join(workspace, modProposalFolder),
    ["listing.json", "mod.json", "tile-1.png", "tile-2.png"],
    2,
  );
}

async function chooseFolder(
  title: string,
  buttonLabel: string,
  owner?: Electron.WebContents,
  createDirectory = false,
) {
  const { BrowserWindow, dialog } = await import("electron");
  const parent = owner && BrowserWindow.fromWebContents(owner);
  const options: Electron.OpenDialogOptions = {
    title,
    buttonLabel,
    properties: [
      "openDirectory",
      "noResolveAliases",
      ...(createDirectory ? (["createDirectory"] as const) : []),
    ],
  };
  const result = await (parent
    ? dialog.showOpenDialog(parent, options)
    : dialog.showOpenDialog(options));
  return result.canceled ? undefined : result.filePaths[0];
}

// A window the user hid (Cmd+H) keeps the request waiting rather than declining it; the sheet
// opens when the window is next shown. Closing the window or cancelling the request ends the wait.
function waitUntilShown(parent: Electron.BrowserWindow, signal?: AbortSignal) {
  return new Promise<boolean>((resolve) => {
    const finish = (shown: boolean) => {
      parent.off("show", onShow);
      parent.off("closed", onClosed);
      signal?.removeEventListener("abort", onAbort);
      resolve(shown);
    };
    const onShow = () => finish(!parent.isDestroyed() && parent.isFocusable());
    const onClosed = () => finish(false);
    const onAbort = () => finish(false);
    parent.on("show", onShow);
    parent.on("closed", onClosed);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

async function showSetupDialog(
  options: Electron.MessageBoxOptions,
  owner?: Electron.WebContents,
  signal?: AbortSignal,
) {
  const { BrowserWindow, dialog } = await import("electron");
  if (owner?.isDestroyed()) return false;
  const parent = owner && BrowserWindow.fromWebContents(owner);
  if (parent && !parent.isDestroyed()) {
    // A window that cannot take focus is kept out of reach on purpose, so decline: nothing is
    // installed without the user seeing and approving this prompt.
    if (!parent.isFocusable()) return false;
    // A hidden window is not brought to the front for the sheet; wait until the user shows it.
    if (!parent.isVisible() && !parent.isMinimized() && !(await waitUntilShown(parent, signal)))
      return false;
    // A sheet on a minimized or background window is never seen, so bring its window forward first.
    if (parent.isMinimized()) parent.restore();
    parent.show();
    parent.focus();
  }
  if (signal?.aborted) return false;
  const aborted = new Promise<false>((resolve) =>
    signal?.addEventListener("abort", () => resolve(false), { once: true }),
  );
  const shown = (
    parent
      ? dialog.showMessageBox(parent, { ...options, ...(signal ? { signal } : {}) })
      : dialog.showMessageBox(options)
  ).then((result) => result.response === 0 && !owner?.isDestroyed());
  // The native box can outlive the request where it does not honour the signal.
  return Promise.race([shown, aborted]);
}

async function confirmSetup(plan: T3SetupPlan, owner?: Electron.WebContents, signal?: AbortSignal) {
  const { m } = await import("../i18n/messages.ts");
  if (owner?.isDestroyed()) return false;
  const tools = plan.tools.length
    ? m(
        msg`Download ${{ tools: plan.tools.join(", ") }} (${{ size: String(Math.ceil(plan.downloadBytes / 1_000_000)) }} MB) for this app only.`,
      )
    : "";
  const options: Electron.MessageBoxOptions = {
    type: "question",
    message: m(msg("Set up T3 for editing?")),
    detail: [
      tools,
      plan.dependencies
        ? m(msg("The source and build files need about 6 GB of free space during setup."))
        : "",
      m(msg("Your current version stays available if setup fails.")),
    ]
      .filter(Boolean)
      .join(" "),
    buttons: [m(msg("Set up")), m(msg("Cancel"))],
    defaultId: 0,
    cancelId: 1,
  };
  return showSetupDialog(options, owner, signal);
}

async function confirmEditorSetup(
  plan: EditorSetupPlan,
  owner?: Electron.WebContents,
  signal?: AbortSignal,
) {
  const { m } = await import("../i18n/messages.ts");
  if (owner?.isDestroyed()) return false;
  const tools = plan.tools.length
    ? m(
        msg`Download ${{ tools: plan.tools.join(", ") }} (${{ size: String(Math.ceil(plan.downloadBytes / 1_000_000)) }} MB) for this app only.`,
      )
    : "";
  const options: Electron.MessageBoxOptions = {
    type: "question",
    message: m(msg`Set up ${{ name: plan.appName }} for source editing?`),
    detail: [
      tools,
      plan.checkout
        ? m(
            msg`The source checkout and build cache need about ${{ size: String(setupFreeGB(editorSourceById(plan.appId)!)) }} GB of free space during setup.`,
          )
        : "",
      editorSourceById(plan.appId)?.macApp
        ? ""
        : m(msg("Your installed editor stays available if setup fails.")),
    ]
      .filter(Boolean)
      .join(" "),
    buttons: [m(msg("Set up")), m(msg("Cancel"))],
    defaultId: 0,
    cancelId: 1,
  };
  return showSetupDialog(options, owner, signal);
}

/** Settles before any download, so macOS never opens its own install prompt during a build. */
async function appleToolsReady(
  appId: string,
  owner: Electron.WebContents | undefined,
  signal: AbortSignal,
  whileAsking: <T>(run: (asking: () => void) => Promise<T>) => Promise<T>,
) {
  const spec = editorSourceById(appId);
  if (
    HostProcess.Platform.defaultValue() !== "darwin" ||
    (spec?.kind !== "rust-trunk" && spec?.kind !== "npm-electron") ||
    !spec.needsAppleTools
  )
    return true;
  const { m } = await import("../i18n/messages.ts");
  // Apple's installer needs the person too, so this lasts until its tools are ready.
  return whileAsking((asking) =>
    installAppleTools(
      async () => {
        if (!owner) return false;
        asking();
        return showSetupDialog(
          {
            type: "question",
            message: m(msg`${{ name: spec.name }} needs Apple’s developer tools`),
            detail: m(
              msg(
                "They’re free, and Apple’s installer downloads them. Setup continues by itself when they’re ready.",
              ),
            ),
            buttons: [m(msg("Open Apple’s installer")), m(msg("Cancel"))],
            defaultId: 0,
            cancelId: 1,
          },
          owner,
          signal,
        );
      },
      process.env,
      signal,
    ),
  );
}

export function resolveBundledEditorDir(
  kind: "editor-mods" | "editor-defaults",
  id: string,
  moduleDir = import.meta.dirname,
): string | undefined {
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const desktopDir = NodePath.resolve(
    moduleDir,
    NodePath.basename(moduleDir) === "dist-electron" ? ".." : "../..",
  );
  const candidates = [
    ...(resources ? [NodePath.join(resources, kind, id)] : []),
    kind === "editor-mods"
      ? NodePath.resolve(desktopDir, "../../agent-native/upstream/mods", id)
      : NodePath.join(desktopDir, "prod-resources", kind, id),
  ];
  return candidates.find((dir) => {
    try {
      return NodeFS.statSync(dir).isDirectory();
    } catch {
      return false;
    }
  });
}

// A release stock build (see EditorStock.ts) when one ships for this app. null means a
// stock.json for another release: serve nothing rather than unchecked files.
function bundledStock(id: string): (BundledStock & { readonly id: string }) | null | undefined {
  const dir = resolveBundledEditorDir("editor-defaults", id);
  const spec = editorSourceById(id);
  if (!dir || !spec) return undefined;
  const stock = readBundledStock(dir, spec);
  return stock && { ...stock, id: "default" };
}

const text = Schema.String.check(Schema.isMaxLength(4194304));
export const sourceRequest = Schema.Struct({
  waitForCommit: Schema.optional(Schema.Boolean),
  background: Schema.optional(Schema.Boolean),
  /** The user already authorized this source setup: a Get, or a chat edit in Auto mode. */
  authorized: Schema.optional(Schema.Boolean),
  requestId: Schema.optional(Schema.NonEmptyString.check(Schema.isMaxLength(128))),
  attemptId: Schema.optional(Schema.NonEmptyString.check(Schema.isMaxLength(128))),
  diagnosisThread: Schema.optional(ReviewedDiagnosisThread),
  repo: Schema.optional(Schema.String.check(Schema.isMaxLength(256))),
  revision: Schema.optional(Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/))),
  slug: Schema.optional(Schema.String.check(Schema.isMaxLength(100))),
  ids: Schema.optional(
    Schema.Array(Schema.String.check(Schema.isMaxLength(120))).check(Schema.isMaxLength(32)),
  ),
  command: Schema.optional(Schema.Literals(["status", "pause", "resume", "rebuild"])),
  installed: Schema.optional(
    Schema.Array(Schema.String.check(Schema.isMaxLength(120))).check(Schema.isMaxLength(512)),
  ),
  action: Schema.Literals([
    "productionBuild",
    "cancelOpen",
    "cancelApproval",
    "reviewedAdapt",
    "reviewedResume",
    "reviewedApply",
    "reviewedInspect",
    "reviewedDiscard",
    "reviewedClaimDiagnosis",
    "installRevision",
    ...reviewedCommands,
    "personalApps",
    "teamList",
    "teamSubmit",
    "teamInstall",
    "teamWithdraw",
    "verifyT3Stable",
    "updates",
    "localList",
    "cliOpen",
    "cliRemoveMod",
    "appOpened",
    "localWorkspace",
    "localDraftState",
    "localCheckImport",
    "localOpenPreview",
    "localPreview",
    "localOpen",
    "localSave",
    "localDiscard",
    "localRollback",
    "localRemove",
    "localExport",
    "localStartBuild",
    "localRename",
    "localViewOpen",
    "localViewBounds",
    "localViewClose",
    "localVerify",
    "modProposal",
    "modExportZip",
    "modSubmit",
    "modPublish",
    "modWithdraw",
    "modDirectory",
    "modRefresh",
    "modDownload",
    "modUrlPreview",
    "modFilePreview",
    "modFullSourceRun",
    "modCheck",
    "modFitSource",
    "modReport",
    "modRevoked",
    "modTrialBlocked",
    "githubImport",
    "githubStatus",
    "githubUpdate",
    "communityList",
    "communityReport",
    "communityPreview",
    "communityDraft",
    "communityStamp",
    "communityPublish",
    "communityGenerate",
    "localImport",
    "styleStatus",
    "styleDraftDigest",
    "styleWorkspace",
    "stylePreview",
    "styleSave",
    "styleDiscard",
    "styleEnable",
    "editorStatus",
    "editorStock",
    "editorPrepare",
    "editorInstall",
    "editorReview",
    "sourceDraft",
    "editorApplyDraft",
    "applyDraft",
    "editorPreview",
    "editorSave",
    "editorDiscard",
    "editorRollback",
    "editorCheckpoints",
    "editorCheckpointSave",
    "editorCheckpointRestore",
    "editorEnsureOriginal",
    "editorViewOriginal",
    "editorUpgrade",
    "editorShare",
    "editorExport",
    "editorImport",
    "editorStageTeam",
    "editorStageCommunity",
    "editorStageUrl",
    "upgrade",
    "create",
    "open",
    "reopenT3",
    "close",
    "checkUnsaved",
    "prepare",
    "status",
    "review",
    "preview",
    "save",
    "discard",
    "rollback",
    "checkpoints",
    "checkpointSave",
    "checkpointRestore",
    "apply",
    "submit",
    "sync",
    "export",
    "import",
    "pop",
    "dock",
    "nativeWindow",
    "nativeSelection",
    "meetilyMeeting",
    "meetilyCopyRecording",
    "windowWidth",
    "shortcut",
    "macAppPin",
    "installedApps",
    "macAppStatus",
    "macAppInstall",
    "macAppRemove",
    "shortcutPreference",
    "desktopShortcut",
    "standaloneStatus",
    "standaloneInstall",
    "standaloneOpen",
    "catalog",
    "bounds",
    "studioRemove",
    "t3Remove",
    "reviewRemove",
    "opencodeRemove",
    "developerToolRemove",
    "localWebMods",
    "localWebHealth",
    "localWebSetMod",
    "setAppSetting",
    "localWebRemove",
    "localWebEditWorkspace",
    "localWebEditStatus",
    "codeServerStatus",
    "codeServerReview",
    "codeServerPickProject",
    "codeServerClearProject",
    "blenderStatus",
    "blenderInstall",
    "blenderLaunch",
    "blenderSetMod",
    "blenderAction",
    "blenderRemove",
    "appflowyStatus",
    "genofficeLaunch",
    "genofficeBuildFiles",
    "genofficeDeleteBuildFiles",
    "mailcraftLaunch",
    "mailcraftChooseMailbox",
    "mailcraftBringMail",
    "mailcraftPreviousMailbox",
    "appflowyLaunch",
    "appflowyLaunchPreview",
    "appflowySetAssistant",
    "appflowySetMentions",
    "appflowySetMarkdown",
    "appflowyAction",
    "appflowyRemove",
    "appflowyRemoveLegacy",
    "appflowySourceStatus",
    "appflowySourcePrepare",
    "appflowySourceReview",
    "appflowySourcePreview",
    "appflowySourceSave",
    "appflowySourceDiscard",
    "appflowySourceRollback",
    "mailspringStatus",
    "mailspringInstall",
    "mailspringLaunch",
    "mailspringSetMod",
    "mailspringSetAgents",
    "mailspringRevertSource",
    "mailspringRevealSource",
    "mailspringRemove",
    "dbeaverStatus",
    "dbeaverInstall",
    "dbeaverLaunch",
    "dbeaverLaunchPreview",
    "dbeaverSetAssistant",
    "dbeaverSetStudio",
    "dbeaverSetMermaid",
    "dbeaverSetCompare",
    "dbeaverAction",
    "dbeaverRemove",
    "dbeaverSourceStatus",
    "dbeaverSourcePrepare",
    "dbeaverSourceReview",
    "dbeaverSourcePreview",
    "dbeaverSourceSave",
    "dbeaverSourceDiscard",
    "dbeaverSourceRollback",
    "nativeExternalConsumeGhosttyDraft",
    "nativeExternalStatus",
    "nativeExternalInstall",
    "nativeExternalLaunch",
    "nativeExternalSetMod",
    "nativeExternalPrepareEdit",
    "nativeExternalRollbackEdit",
    "nativeExternalRemove",
    "nativeExternalHandySnippets",
    "nativeReloadStatus",
    "nativeReload",
    "nativeReloadAuto",
    "captureView",
  ]),
  change: Schema.optional(AppSetting),
  captureKind: Schema.optional(
    Schema.Literals(["editor-frame", "app-tab", "t3-view", "workspace-webview"]),
  ),
  guestWebContentsId: Schema.optional(Schema.Finite),
  frequency: Schema.optional(Schema.Literals(["weekly", "daily", "manual", "now"])),
  page: Schema.optional(Schema.Literals(["next", "previous"])),
  workspace: Schema.optional(Schema.String.check(Schema.isMaxLength(4096))),
  waitMs: Schema.optional(Schema.Finite),
  retryStartup: Schema.optional(Schema.Boolean),
  reviewedPatch: Schema.optional(text),
  trialId: Schema.optional(Schema.String.check(Schema.isMaxLength(128))),
  inactivePreviewId: Schema.optional(text),
  chatSave: Schema.optional(
    Schema.Struct({
      thread: Schema.NonEmptyString.check(Schema.isMaxLength(2048)),
      resume: Schema.optional(Schema.Boolean),
    }),
  ),
  reviewedUrl: Schema.optional(Schema.String.check(Schema.isMaxLength(256))),
  mailboxId: Schema.optional(Schema.String.check(Schema.isMaxLength(36))),
  id: Schema.optional(Schema.String.check(Schema.isMaxLength(120))),
  force: Schema.optional(Schema.Boolean),
  reload: Schema.optional(Schema.Boolean),
  modId: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
  version: Schema.optional(Schema.String.check(Schema.isMaxLength(128))),
  deferMacAgents: Schema.optional(Schema.Boolean),
  enabled: Schema.optional(Schema.Boolean),
  frames: Schema.optional(Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/))),
  consented: Schema.optional(Schema.Boolean),
  repairOnly: Schema.optional(Schema.Boolean),
  front: Schema.optional(Schema.Boolean),
  switchId: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
  expiresAt: Schema.optional(Schema.Finite),
  cancel: Schema.optional(Schema.Boolean),
  hold: Schema.optional(Schema.Boolean),
  macApp: Schema.optional(
    Schema.Struct({
      name: Schema.String.check(Schema.isMaxLength(120)),
      url: Schema.String.check(Schema.isMaxLength(2048)),
      icon: Schema.optional(Schema.String.check(Schema.isMaxLength(800_000))),
    }),
  ),
  draftOnly: Schema.optional(Schema.Boolean),
  buildThread: Schema.optional(Schema.String.check(Schema.isMaxLength(512))),
  displayName: Schema.optional(Schema.String.check(Schema.isMaxLength(100))),
  reviewedCss: Schema.optional(text),
  selectedChange: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
  includeDestination: Schema.optional(Schema.Boolean),
  account: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
  modPath: Schema.optional(Schema.String.check(Schema.isMaxLength(120))),
  reviewedDigest: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
  modUrl: Schema.optional(Schema.String.check(Schema.isMaxLength(400))),
  // Community mods made for another version. Git or the adapted diff must still apply.
  fit: Schema.optional(Schema.Boolean),
  fitPatch: Schema.optional(text),
  reason: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
  listingEdit: Schema.optional(
    Schema.Struct({
      title: Schema.String.check(Schema.isMaxLength(80)),
      summary: Schema.String.check(Schema.isMaxLength(500)),
      icon: Schema.String.check(Schema.isMaxLength(16)),
    }),
  ),
  receiptId: Schema.optional(Schema.String.check(Schema.isMaxLength(communityCaps.listingId))),
  profileEditId: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
  snippets: Schema.optional(
    Schema.Array(
      Schema.Struct({
        phrase: Schema.String.check(Schema.isMaxLength(2000)),
        value: Schema.String.check(Schema.isMaxLength(2000)),
      }),
    ).check(Schema.isMaxLength(1000)),
  ),
  checkpointId: Schema.optional(
    Schema.String.check(Schema.isPattern(/^(?:original|[a-f0-9]{40})$/)),
  ),
  // Team mods: the listing is sanitized and capped by the team client, never trusted here.
  teamKey: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
  teamBase: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
  personal: Schema.optionalKey(personalRequest),
  teamEnv: Schema.optional(Schema.String.check(Schema.isMaxLength(128))),
  listing: Schema.optional(Schema.Unknown),
  blenderAction: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
  blenderParams: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  appflowyAction: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
  appflowyParams: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  dbeaverAction: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
  dbeaverParams: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  nativeWindowMode: Schema.optional(Schema.Literals(["side-by-side", "off"])),
  meetingTitle: Schema.optional(Schema.String.check(Schema.isMaxLength(100))),
  meetingToken: Schema.optional(Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/))),
  nativeProcess: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
  windowWidth: Schema.optional(Schema.Finite),
  theme: Schema.optional(Schema.NullOr(Schema.Literals(["light", "dark"]))),
  // bounds: answer a picture of the placed app view instead of moving it.
  still: Schema.optional(Schema.Literal(true)),
  separate: Schema.optional(Schema.Literal(true)),
  rect: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        x: Schema.Finite,
        y: Schema.Finite,
        width: Schema.Finite,
        height: Schema.Finite,
      }),
    ),
  ),
  mod: Schema.optional(
    // The portable package travels whole. Decoding only the required fields here would drop the
    // author's intent on its way to the file, so the optional ones are carried and then checked
    // by the package validator, which owns their limits.
    Schema.Struct({
      version: Schema.Literal(1),
      app: Schema.String,
      base: Schema.String,
      name: Schema.String,
      instructions: text,
      patch: text,
      id: Schema.optional(Schema.String),
      appVersion: Schema.optional(Schema.String),
      intent: Schema.optional(Schema.String),
      goal: Schema.optional(Schema.String),
      context: Schema.optional(Schema.String),
      examples: Schema.optional(Schema.Unknown),
      preservedBehaviors: Schema.optional(Schema.Unknown),
      surfaces: Schema.optional(Schema.Unknown),
      changes: Schema.optional(Schema.Unknown),
      acceptanceChecks: Schema.optional(Schema.Unknown),
      author: Schema.optional(Schema.Unknown),
      sharedAt: Schema.optional(Schema.String),
      screenshots: Schema.optional(Schema.Unknown),
      files: Schema.optional(Schema.Unknown),
      behaviors: Schema.optional(Schema.Unknown),
      compatibility: Schema.optional(Schema.Unknown),
      validation: Schema.optional(Schema.Unknown),
      rollback: Schema.optional(Schema.Unknown),
    }),
  ),
});

// A guarded Commit must still hold the agreed frames when the edition flips.
export function decodeEditionSwitch(request: typeof sourceRequest.Type) {
  if (request.action !== "editorViewOriginal") return;
  if (request.cancel) return { tag: "Cancel", switchId: request.switchId } as const;
  if (!request.id) throw new Error("Choose an editor.");
  const { id, switchId, expiresAt, frames, consented, enabled } = request;
  if (request.hold) return { tag: "Hold", id, switchId, expiresAt } as const;
  return { tag: "Commit", id, switchId, expiresAt, frames, consented, enabled } as const;
}

export function createSourceLauncher(
  root: string,
  origin = "t3code://app",
  installedVersion: (id: string) => string | undefined = () => undefined,
  t3Supported = true,
  openExternal: (url: string) => Promise<void> = async (url) => {
    const { shell } = await import("electron");
    await shell.openExternal(url);
  },
  packages?: Pick<
    ReturnType<typeof createLauncherPackages>,
    "ensure" | "rollback" | "installedVersion" | "holdPage" | "servingEdition"
  >,
  transport?: CommunityTransport,
  teamServiceFor?: (environmentId: string | undefined) => TeamModService | undefined,
  editorEditionsOptions?: EditorSourceEditionsOptions,
  ghosttyHudBackend?: GhosttyHudBackendBridge,
  personalTransport?: (env: string) => TeamTransport | undefined,
  posthogPhone?: (request: Request) => Promise<Response>,
  appleSiliconSupported = t3Supported,
) {
  const builds = createProductionBuilds(root);
  const apps = createLocalApps(NodePath.join(root, "projects"), origin);
  const checkRevoked = (sha: string, options?: GitHubRevocationOptions) =>
    community.checkRevoked(sha, options);
  const checkRevokedStrict = async (sha: string): Promise<void> => {
    await community.checkRevoked(sha);
  };
  const github = createGitHubApps(NodePath.join(root, "projects"), apps, { checkRevoked });
  const communityAppCli = createCommunityAppCli({
    checkRevoked: checkRevokedStrict,
    env: cliEnvironment,
  });
  const modReview = createModReview(NodePath.join(root, "review-receipts"), transport);
  const safety = createCommunitySafety(root, transport, async (id) => {
    if (id === "t3") return editions.savedModVersion();
    if (id === "mailcraft-browser") return browserMail?.savedModVersion("mailcraft");
    return editorEditions.savedModVersion(id);
  });
  const fullSource = createFullSourceImports({
    checkRevoked: safety.checkRevoked,
    checkAppRevoked: checkRevokedStrict,
    trash: async (dir) => (await import("electron")).shell.trashItem(dir),
  });
  const drafts = privateAppDrafts(NodePath.join(root, "app-review-receipts"), apps, transport);
  const community = createCommunityApps(apps, github, {
    ...(transport ? { transport } : {}),
    cacheDir: root,
  });
  const cli = createCliApps(undefined, safety);
  const usage = createAppUsage(root);
  const check = () => void github.checkUpdates(usage.recent).catch(() => {});
  // oxlint-disable-next-line effecttsgo/global-timers -- The polling timer belongs to the launcher and stops on disposal.
  const appUpdates = setInterval(check, 24 * 60 * 60 * 1000);
  appUpdates.unref();
  check();
  const reviewApp = createPlannotator(NodePath.join(root, "plannotator"));
  const review = reviewApp.tab;
  const blender = createBlenderApp(NodePath.join(root, "blender"), appleSiliconSupported);
  const appflowyRoot = NodePath.join(root, "appflowy");
  const appflowyTools = createEditorBuildTools(
    NodePath.join(appflowyRoot, "tool-git"),
    process.env,
  );
  const buildTools = appFlowyTools(appflowyRoot);
  const appflowySource = createAppFlowySource({
    root: NodePath.join(appflowyRoot, "source"),
    env: buildTools.env,
    toolDirs: [],
    prepareTools: buildTools.prepare,
    findGit: () => appflowyTools.gitCommand(),
    installGit: async () => {
      await NodeFS.promises.mkdir(NodePath.join(appflowyRoot, "tool-git"), {
        recursive: true,
        mode: 0o700,
      });
      await appflowyTools.installGit();
    },
    gitDownload: appflowyTools.gitDownload,
    patchesDir: () => resolveBundledEditorDir("editor-mods", "appflowy"),
  });
  const appflowy = createAppFlowyApp(
    appflowyRoot,
    appleSiliconSupported,
    defaultAppFlowyRunner(appflowySource.edition, appflowySource.previewEdition),
  );
  const dbeaverRoot = NodePath.join(root, "dbeaver");
  const dbeaverTools = createEditorBuildTools(NodePath.join(dbeaverRoot, "tool-git"), process.env);
  const dbeaverSource = createDBeaverSource({
    root: NodePath.join(dbeaverRoot, "source"),
    env: process.env,
    findGit: () => dbeaverTools.gitCommand(),
    installGit: async () => {
      await NodeFS.promises.mkdir(NodePath.join(dbeaverRoot, "tool-git"), {
        recursive: true,
        mode: 0o700,
      });
      await dbeaverTools.installGit();
    },
    gitDownload: dbeaverTools.gitDownload,
  });
  const dbeaver = createDBeaverApp(
    dbeaverRoot,
    appleSiliconSupported,
    defaultDBeaverRunner(
      () => resolveBundledEditorDir("editor-mods", "dbeaver"),
      dbeaverSource.edition,
      dbeaverSource.previewEdition,
    ),
  );
  const mailspring = createMailspringApp(
    root,
    appleSiliconSupported,
    defaultMailspringRunner(() => resolveBundledEditorDir("editor-mods", "mailspring")),
  );
  const nativeExternalApps = createNativeExternalApps(
    NodePath.join(root, "native-apps"),
    appleSiliconSupported,
    defaultNativeExternalRunner((appId, stage) => {
      // oxlint-disable-next-line effecttsgo/global-date -- Store stage events carry the wall time at the start of the download.
      reportGetStage(appId, stage, Date.now());
    }, ghosttyHudBackend),
  );
  const reloadAdapters = new Map<string, NativeReloadAdapter>([
    [
      "appflowy",
      {
        runningPid: appflowy.runningPid,
        fingerprint: appflowy.reloadFingerprint,
        launch: async (owner) => {
          await appflowy.launch();
          tileNativeApp(owner as Electron.WebContents | undefined, "AppFlowy");
        },
      },
    ],
    [
      "dbeaver",
      {
        runningPid: dbeaver.runningPid,
        fingerprint: dbeaver.reloadFingerprint,
        launch: async (owner) => {
          await dbeaver.launch();
          tileNativeApp(owner as Electron.WebContents | undefined, "DBeaver");
        },
      },
    ],
    [
      "blender",
      {
        runningPid: blender.runningPid,
        fingerprint: blender.reloadFingerprint,
        launch: () => blender.launch(),
      },
    ],
    ...Object.keys(NATIVE_EXTERNAL_APP_MANIFESTS)
      .filter(isNativeExternalAppId)
      .map((id): [string, NativeReloadAdapter] => [
        id,
        {
          // Leave terminals and recording apps running until the user quits them.
          canQuit:
            id !== "ghostty" &&
            id !== "handy" &&
            id !== "meetily" &&
            id !== "openwhispr" &&
            id !== "anarlog" &&
            !isMltEditor(id) &&
            !isCatalogNativeExternalAppId(id),
          runningPid: () => nativeExternalApps.runningPid(id),
          fingerprint: () => nativeExternalApps.reloadFingerprint(id),
          launch: async (owner) => {
            await nativeExternalApps.launch(id);
            const pid = await nativeExternalApps.runningPid(id);
            // Placing a window asks to control System Events; these stay where they open.
            if (pid && !isMltEditor(id) && !isCatalogNativeExternalAppId(id))
              tileNativeApp(owner as Electron.WebContents | undefined, pid, nativeExternalTile);
          },
        },
      ]),
  ]);
  const nativeAppReload = createNativeAppReload({
    filePath: NodePath.join(root, "native-reload.json"),
    adapters: reloadAdapters,
  });
  const styles = createEditorStyles(NodePath.join(root, "editor-styles"));
  const photoDefault = resolveBundledEditorDir("editor-defaults", "photocraft");
  const warned = new Set<string>();
  const warnings = new AbortController();
  function reportFallback(name: string) {
    if (warned.has(name)) return;
    warned.add(name);
    void Promise.all([import("electron"), import("../i18n/messages.ts")])
      .then(([{ BrowserWindow, dialog }, { m }]) => {
        // A parentless message box runs synchronously on macOS and cannot
        // be cancelled during quit. Keep the launcher free to serve assets.
        if (warnings.signal.aborted) return;
        const parent =
          BrowserWindow.getFocusedWindow() ??
          BrowserWindow.getAllWindows().find((window) => window.isVisible());
        if (!parent || parent.isDestroyed()) return;
        return dialog.showMessageBox(parent, {
          signal: warnings.signal,
          type: "warning",
          message: m(msg`Could not load the selected build of ${{ name }}.`),
          detail: m(
            msg(
              "The launcher will try an earlier build or the original app. Check your changes in Mods before continuing.",
            ),
          ),
        });
      })
      .catch(() => {
        // The shell can close before the native warning is presented.
      })
      .finally(() => warned.delete(name));
  }
  const stockDownloads = createStockDownloads(NodePath.join(root, "editor-stock"));
  // Keep previously installed copies usable offline without downloading an app on Get.
  function releaseStock(id: string) {
    const spec = editorSourceById(id);
    const legacy = spec && legacyStock(spec);
    const fetched = legacy && stockDownloads.resolve(legacy);
    return fetched ? { ...fetched, id: "stock" } : bundledStock(id);
  }
  const presentonRoot = NodePath.join(root, "presenton");
  const presenton = createPresentonRuntime(presentonRoot);
  const editorModsDir =
    editorEditionsOptions?.basePatchesDir ??
    ((id: string) => resolveBundledEditorDir("editor-mods", editorModsName(id)));
  const liveMods = createLiveSourceMods(NodePath.join(root, "live-mods"), {
    bundledDir: editorModsDir,
  });
  const mailcraft =
    HostProcess.Platform.defaultValue() === "darwin"
      ? createMailCraftApp(NodePath.join(root, "mailcraft"), defaultAppFlowyRunner())
      : undefined;
  // Apps built from source into their own Mac app. Each closes before its bundle changes.
  const genoffice =
    HostProcess.Platform.defaultValue() === "darwin"
      ? createGenOfficeApp(NodePath.join(root, "genoffice"), defaultAppFlowyRunner())
      : undefined;
  const nativeApps: Readonly<Record<string, { requireClosed: () => Promise<void> }>> = {
    ...(genoffice && { genoffice }),
    ...(mailcraft && { mailcraft }),
  };
  const isNative = (id: string) => Object.hasOwn(nativeApps, id);
  // Serve saved browser mods from their original checkout, even during a Mac build.
  const browserMail = mailcraft
    ? createEditorSourceEditions(NodePath.join(root, "editor-source"), {
        basePatchesDir: editorModsDir,
        servingEdition: packages?.servingEdition,
        keepUnfinishedOnRemove: true,
        community: safety,
        beforeMailRepair: splitMail,
        browserMail: true,
      })
    : undefined;
  const editorEditions = createEditorSourceEditions(NodePath.join(root, "editor-source"), {
    community: safety,
    beforeMailRepair: splitMail,
    resolveSpec(id) {
      const spec = editorSourceById(id);
      return spec && isNative(id) ? nativeAppSpec(spec) : spec;
    },
    async beforeEditionSwitch(id) {
      if (id === "mailcraft") await splitMail();
      await nativeApps[id]?.requireClosed();
    },
    async confirmReplay(spec, files, signal) {
      const owner = requesters.get(spec.id) ?? shellWindow;
      if (!owner || disposed) return false;
      const { m } = await import("../i18n/messages.ts");
      return showSetupDialog(
        {
          type: "question",
          message: m(
            msg`Keep your edits where they conflict with the ${{ name: spec.name }} update?`,
          ),
          detail: [
            m(
              msg(
                "Your edits will replace the conflicting parts of the update. Your current version stays active until the new build passes its checks.",
              ),
            ),
            files.join("\n"),
          ].join("\n\n"),
          buttons: [m(msg("Keep my edits and update")), m(msg("Cancel"))],
          defaultId: 1,
          cancelId: 1,
        },
        owner,
        signal,
      );
    },
    livePatch: liveMods.patch,
    preparePresenton: (workspace, node) => preparePresenton(workspace, presentonRoot, node),
    basePatchesDir: editorModsDir,
    bundledStock: (id) => {
      if (isNative(id)) return;
      const stock = releaseStock(id);
      if (stock !== undefined) return stock ?? undefined;
      const dir = resolveBundledEditorDir("editor-defaults", id);
      return dir && NodeFS.existsSync(NodePath.join(dir, "index.html")) ? { dir } : undefined;
    },
    onFallback: reportFallback,
    servingEdition: packages?.servingEdition,
    onStage: reportGetStage,
    ...editorEditionsOptions,
  });
  const packageEditions = (id: string) =>
    id === "mailcraft" && browserMail ? browserMail : editorEditions;
  // Only launch paths use this gate. Status, rollback and the verified original stay available.
  const stockSessions = new Map<string, symbol>();
  const blockedSessions = new Map<string, symbol>();
  // A missing dirty-probe reply never proves that the pane is empty. Once the
  // protocol has resolved any edition (including stock), always ask before replacing it.
  const firstDocument = new Map<string, "blocked" | "resolved">();
  const placements = new Map<string, symbol>();
  async function confirmBlockedClose(id: string, owner?: Electron.WebContents) {
    if (id !== "opencode" && id !== "actual-budget") return true;
    const { m } = await import("../i18n/messages.ts");
    return showSetupDialog(
      {
        type: "warning",
        message:
          id === "opencode"
            ? m(msg("Close OpenCode? Running agents may be interrupted."))
            : m(msg("Close Actual Budget? Unsaved changes may be lost.")),
        buttons: [m(msg("Continue")), m(msg("Cancel"))],
        defaultId: 1,
        cancelId: 1,
      },
      owner,
    );
  }
  // A restore replaces the saved origin list. Quarantine a withdrawn session
  // before losing that evidence, without closing unsaved work or a replacement tab.
  async function protectRunningTab(app: string) {
    const running = tabs.get(app);
    const token = running?.sessionToken?.();
    if (
      !running ||
      !token ||
      stockSessions.get(app) === token ||
      blockedSessions.get(app) === token
    )
      return;
    try {
      await safety.assertAllowed(app, false, editorEditions.previewActive(app));
    } catch (error) {
      if (!isBlockedMod(error) || running.sessionToken?.() !== token) return;
      blockedSessions.set(app, token);
      placements.delete(app);
      running.hideSession?.(token);
    }
  }
  async function splitMail() {
    const browser = await browserMail?.modVersion("mailcraft", false, true);
    if (browser)
      await safety.separateBrowserMail(
        browser,
        await editorEditions.modVersion("mailcraft", false, true),
        await browserMail?.modVersion("mailcraft", true, true),
        await editorEditions.modVersion("mailcraft", true, true),
      );
  }
  async function currentEdition(app: string) {
    if (app === "t3") return editions.phoneVersion();
    if (app === "mailcraft-browser") return browserMail?.modVersion("mailcraft");
    if (app === "mailcraft") await splitMail();
    return editorEditions.modVersion(app);
  }
  async function revokedMods(id?: string) {
    if (!id || id === "mailcraft") await splitMail();
    const blocked = await safety.revokedInstalls(
      currentEdition,
      id === "mailcraft" ? undefined : id,
    );
    return blocked.filter(
      (item) => !id || item.app === id || (id === "mailcraft" && item.app === "mailcraft-browser"),
    );
  }
  async function checkSavedMods(app: string) {
    if (await currentEdition(app)) await safety.assertAllowed(app);
  }
  async function afterRollback(app: string, before: string | undefined) {
    const after = await currentEdition(app);
    if (!after) await safety.removed(app);
    else if (before && before !== after) await safety.rolledBack(app, before);
  }
  async function launchEdition(id: string, editions = editorEditions) {
    const active = await editions.activeDist(id);
    if (active && !active.original) {
      if (id === "mailcraft") await splitMail();
      await safety.assertAllowed(
        editions === browserMail ? "mailcraft-browser" : id,
        false,
        active.preview,
      );
    }
    return active;
  }
  // A separate request for the original's assets says nothing about the running tab.
  async function launchTabEdition(id: string) {
    const session = tabs.get(id)?.sessionToken?.();
    const active = await launchEdition(id);
    if (session && (!active || active.original)) stockSessions.set(id, session);
    return active;
  }
  const openDesign = createOpenDesignRuntime(NodePath.join(root, "opendesign"));
  function runtimeHandler(id: string, dist: string) {
    if (id !== "opendesign" && id !== "presenton") return undefined;
    const guestOrigin = new URL(origin).protocol + "//" + id + ".artcraft.invalid";
    return async (request: Request) => {
      const context = await editorEditions.runtimeContext(id);
      if (disposed || !context) return new Response(null, { status: 503 });
      return id === "opendesign"
        ? openDesign.handle(request, { ...context, origin: guestOrigin })
        : presenton.handle(request, { ...context, origin: guestOrigin, dist });
    };
  }
  const studio = createHyperFrames(NodePath.join(root, "hyperframes"), {
    onFallback: () => reportFallback("HyperFrames"),
    activeFrontendDist: () => launchTabEdition("hyperframes"),
  });
  const opencode = createOpenCode(NodePath.join(root, "opencode"), {
    onFallback: () => reportFallback("OpenCode"),
    activeFrontendDist: () => launchTabEdition("opencode"),
  });
  const codeServerProjects = createCodeServerProjectStore<Electron.WebContents>(
    NodePath.join(root, "code-server"),
    (target) => chooseFolder("Choose a project folder for VS Code (OSS)", "Open Folder", target),
  );
  const immichSupported = immichSupportedOnHost();
  const localWeb = createLocalWebApps(
    (id) => NodePath.join(root, id),
    { "code-server": { project: () => codeServerProjects.current() } },
    immichSupported ? { modsRoot: resolveBundledEditorDir("editor-mods", "immich") } : undefined,
  );
  let t3GuestOrigin = "";
  const developerTools = createDeveloperToolsApps(NodePath.join(root, "developer-tools"), {
    blockedOrigins: () => [origin, t3GuestOrigin],
  });
  const tabs = new Map<
    string,
    Pick<ReturnType<typeof createAppTab>, "open" | "remove" | "bounds" | "capture"> & {
      close(options?: {
        readonly confirm?: boolean;
        readonly flush?: boolean;
        readonly action?: "close" | "reload";
        readonly expectedSession?: symbol;
      }): Promise<boolean | void>;
      sessionToken?(): symbol | undefined;
      hideSession?(token: symbol): void;
      unsavedTarget?(): UnsavedViewTarget | undefined;
      checkUnsaved?(): Promise<boolean | undefined>;
    }
  >([
    ["worldmonitor", createAppTab({ id: "worldmonitor" })],
    ["drawdb", createAppTab({ id: "drawdb", profile: NodePath.join(root, "drawdb") })],
  ]);
  const macToolsSupported = appleSiliconSupported || isIntelMac();
  const windows = HostProcess.Platform.defaultValue() === "win32";
  const developerToolsSupported = macToolsSupported || windows;
  const supportsRuntime = (id: string) =>
    id === "immich" ? immichSupported : macToolsSupported || (windows && isPortableWebEditor(id));
  if (macToolsSupported) {
    tabs.set("hyperframes", studio);
    tabs.set("plannotator", review);
    tabs.set("opencode", opencode);
    tabs.set(
      "actual-budget",
      createActualBudget(NodePath.join(root, "actual-budget"), () =>
        launchTabEdition("actual-budget"),
      ),
    );
    tabs.set(
      "affine",
      createAffine(NodePath.join(root, "affine"), () => launchTabEdition("affine")),
    );
    tabs.set(
      "pireel",
      createPireel(NodePath.join(root, "pireel"), () => launchTabEdition("pireel")),
    );
    tabs.set(
      "opendaw",
      createOpenDaw({
        root: NodePath.join(root, "opendaw"),
        activeDist: () => launchTabEdition("opendaw"),
      }),
    );
  }
  if (developerToolsSupported) {
    for (const [id, tab] of developerTools.tabs) tabs.set(id, tab);
  }
  for (const [id, tab] of localWeb.tabs) {
    if (supportsRuntime(id)) tabs.set(id, tab);
  }
  const updates = createT3Updates(NodePath.join(root, "t3-host"));
  let t3DownloadStartedAt = 0;
  const host = createT3Host(NodePath.join(root, "t3-host"), undefined, undefined, (active) => {
    // oxlint-disable-next-line effecttsgo/global-date -- The elapsed timer shows wall time since the download began.
    if (active) t3DownloadStartedAt = Date.now();
    reportGetStage("t3", active ? "downloading" : null, t3DownloadStartedAt);
  });
  const gets = createBackgroundGets(reportGetStage);
  const appInstalls = new Map([
    ["hyperframes", installStudioRuntime],
    ["opencode", installOpenCodeRuntime],
    ["plannotator", installPlannotatorRuntime],
    ...localWeb.installs,
  ]);
  const appearance = createT3AppearanceStore(NodePath.join(root, "t3-host"));
  let t3WaitingSince = 0;
  const editions = createSourceEditions(
    NodePath.join(root, "t3-source"),
    undefined,
    (waiting) => {
      if (!waiting && !t3WaitingSince) return;
      // oxlint-disable-next-line effecttsgo/global-date -- The elapsed timer shows wall time since the wait began.
      t3WaitingSince = waiting ? Date.now() : 0;
      reportGetStage("t3", waiting ? "waiting" : null, t3WaitingSince);
    },
    safety,
  );
  const phoneEditors = ["excalidraw", "jspaint", ...(posthogPhone ? ["posthog"] : [])];
  // The Store's installed apps live in the window, which reports them here.
  let installedOnMac: ReadonlyArray<string> = [];
  const installedPhoneApps = () =>
    [...(t3Supported ? ["t3"] : []), ...phoneEditors]
      .filter((id) => installedOnMac.includes(id))
      .map((id) => ({
        id,
        name: id === "t3" ? T3_APP_NAME : (editorSourceById(id)?.name ?? id),
      }));
  const phoneApps = createPhoneApps(
    async (onReadError) => {
      const local = await apps.list(true, onReadError);
      const result = local.flatMap((entry) =>
        "version" in entry && entry.version
          ? [{ id: entry.id, name: entry.name, version: entry.version, needsMac: false }]
          : [],
      );
      for (const id of phoneEditors) {
        const version = await editorEditions
          .phoneVersion(id)
          .catch((error) => onReadError(id, error));
        const spec = editorSourceById(id);
        // PostHog's queries run through the Mac's signed-in session.
        if (spec && version)
          result.unshift({ id, name: spec.name, version, needsMac: id === "posthog" });
      }
      const version =
        t3Supported && (await editions.phoneVersion().catch((error) => onReadError("t3", error)));
      // T3's page talks to a server on the Mac.
      if (version) result.unshift({ id: "t3", name: T3_APP_NAME, version, needsMac: true });
      return result;
    },
    async ({ id, version }) => {
      if (id === "t3" || phoneEditors.includes(id)) await checkSavedMods(id);
      if (id === "t3" && t3Supported) {
        const { files, clientDir } = await editions.phoneAssets(version);
        return { files, guest: await host.phoneSession(clientDir) };
      }
      if (id === "posthog" && posthogPhone)
        return { files: await editorEditions.phoneAssets(id, version), posthog: posthogPhone };
      if (phoneEditors.includes(id))
        return { files: await editorEditions.phoneAssets(id, version) };
      await github.assertAllowed(id, false);
      return apps.phoneAssets(id, version);
    },
  );
  const standaloneRoot = standaloneDataRoot();
  const signalPath = standaloneRoot && NodePath.join(standaloneRoot, "launched");
  let standaloneRetry: NodeJS.Timeout | undefined;
  const standaloneSyncError =
    "Could not sync your Mac app. Quit T3 (Custom) and reopen it from Agent Native.";
  // An idle retry can overlap another commit. Stage one bundle at a time
  // and resolve the saved edition only when this request reaches the front.
  let standaloneSync = Promise.resolve();
  function whenIdle(): boolean {
    if (disposed || !standaloneRoot) return false;
    if (!guestWorkActive(standaloneRoot)) return true;
    if (!standaloneRetry) {
      // oxlint-disable-next-line effecttsgo/global-timers -- A newer publication or launcher shutdown cancels this check.
      standaloneRetry = setTimeout(() => {
        standaloneRetry = undefined;
        if (whenIdle()) void withLocalModWork(() => refreshStandalone(true));
      }, 2000);
      standaloneRetry.unref();
    }
    return false;
  }
  const syncStandalone = (relaunch = false) => {
    let relaunched = false;
    const next = standaloneSync.then(async () => {
      if (disposed) return;
      if (!standaloneRoot) throw new Error("Install Agent Native in Applications first.");
      const clientDir = await editions.current();
      if (clientDir) await safety.assertAllowed("t3");
      if ((await editions.status({ clientDir })).reopenRequired)
        throw new Error("The saved T3 edition is unavailable.");
      const result = await buildT3Standalone({
        appPath: standaloneAppPath(),
        root: standaloneRoot,
        electronApp: hostElectronApp(),
        runtimeDir: NodePath.join(root, "t3-host", "runtime", version),
        editionsRoot: NodePath.join(root, "t3-source"),
        native: { clientDir, ...(relaunch && { canRelaunch: whenIdle }) },
      });
      relaunched = "relaunched" in result && result.relaunched === true;
      await writeT3StandaloneConfig(standaloneRoot, { clientDir });
      if (updateError === standaloneSyncError) updateError = undefined;
      clearTimeout(standaloneRetry);
      standaloneRetry = undefined;
    });
    standaloneSync = next.catch(() => {});
    return next.then(() => relaunched);
  };
  async function standaloneStatus(): Promise<{
    enabled: boolean;
    updatePending?: boolean;
    reopenBlocked?: boolean;
    keychainNotice?: string;
  }> {
    const enabled = !!standaloneRoot && t3Supported && (await isT3Standalone(standaloneAppPath()));
    if (!enabled) return { enabled };
    const clientDir = await editions.current().catch((error: unknown) => {
      if (isBlockedMod(error) || isModCheckUnavailable(error)) return null;
      throw error;
    });
    if (clientDir === null) return { enabled, updatePending: false, reopenBlocked: true };
    const updatePending = await standaloneUpdatePending(standaloneAppPath(), clientDir);
    let keychainNotice: string | undefined;
    if (clientDir && (await standaloneKeychainPrompt())) {
      const { m } = await import("../i18n/messages.ts");
      keychainNotice = m(
        msg(
          "After a rebuild with mods, macOS may ask for your keychain password, usually your Mac login password. Enter it only in the macOS window.",
        ),
      );
    }
    return {
      enabled,
      updatePending,
      reopenBlocked: !!standaloneRetry,
      ...(keychainNotice && { keychainNotice }),
    };
  }
  const refreshStandalone = async (relaunch = false): Promise<void> => {
    // The installed native bundle owns its edition marker. The launcher sidecar
    // can be missing after an interrupted write and is recreated by a good sync.
    if (disposed || !t3Supported || !standaloneRoot) return;
    clearTimeout(standaloneRetry);
    standaloneRetry = undefined;
    try {
      if (!(await isT3Standalone(standaloneAppPath()))) return;
      await syncStandalone(relaunch);
    } catch {
      if (standaloneRetry || disposed) return;
      updateError = standaloneSyncError;
      reportReplay("failed");
    }
  };
  let scheduledReplay: Electron.WebContents | undefined;
  async function checkOnOpen() {
    await updates.onOpen(async () => {
      const owner = shellWindow;
      if (!owner || owner.isDestroyed() || disposed || (await builds.paused("t3"))) return false;
      const current = await editions.status();
      if (current.preview || current.skipAutomatic) return false;
      if (!current.updatePending && (!current.saved || !(await standaloneStatus()).updatePending))
        return true;
      if (owner !== shellWindow || owner.isDestroyed()) return false;
      scheduledReplay = owner;
      owner.send(LAUNCHER_T3_UPDATE_CHANNEL, "automatic");
      // Keep the scheduler's retry deadline until a tool has actually committed the update.
      return false;
    });
    refreshSidebar?.();
  }
  const launched = (current: NodeFS.Stats, previous: NodeFS.Stats) => {
    if (current.mtimeMs > previous.mtimeMs && shellWindow && !disposed) void checkOnOpen();
  };
  const store = createSourceModStore();
  const editorFiles = createEditorModFile();
  const gitDir = process.env.AGENT_NATIVE_MOD_CATALOG_GIT_DIR;
  const team = createModCatalog(
    NodePath.join(root, "team-catalog"),
    gitDir,
    fetchStoreDownload,
    hostCapabilities,
  );
  const base = store.list()[0]!.base;
  let reviewed: SourceMod[] | undefined;
  let installing: { item: SourceMod; patch: string } | undefined;
  let shellWindow: Electron.WebContents | undefined;
  let meetingOwner: { window: Electron.WebContents; frame: Electron.WebFrameMain } | undefined;
  let copyingRecording = false;
  function reportReplay(phase: "running" | "succeeded" | "failed") {
    if (!shellWindow || shellWindow.isDestroyed()) return;
    shellWindow.send(LAUNCHER_T3_UPDATE_CHANNEL, phase);
  }
  // A Get reports to the window that asked for it, whether or not that window ever turned on
  // the T3 shortcut, so a first Get from a fresh session still shows its stages.
  const requesters = new Map<string, Electron.WebContents>();
  function reportGetStage(
    app: string,
    stage: GetStage | "approval" | null,
    startedAt: number,
    explicitOwner?: Electron.WebContents,
  ) {
    const target = explicitOwner ?? gets.ownerOf(app) ?? requesters.get(app) ?? shellWindow;
    if (!target || target.isDestroyed()) return;
    try {
      target.send(LAUNCHER_GET_STAGE_CHANNEL, { app, stage, startedAt });
    } catch {
      // The window can close between the check and the send. The Get itself carries on.
    }
  }
  // Only the person can move these steps on, so the card says it is waiting and stops its clock.
  async function whileAsking<T>(
    app: string,
    owner: Electron.WebContents | undefined,
    run: (asking: () => void) => Promise<T>,
  ) {
    let startedAt: number | undefined;
    try {
      return await run(() => {
        if (startedAt !== undefined) return;
        // oxlint-disable-next-line effecttsgo/global-date -- Store stage events carry the wall time at the start of the prompt.
        startedAt = Date.now();
        reportGetStage(app, "approval", startedAt, owner);
      });
    } finally {
      if (startedAt !== undefined) reportGetStage(app, null, startedAt, owner);
    }
  }
  let updating = false;
  let buildStartedAt: number | undefined;
  let updateError: string | undefined;
  let disposed = false;
  // The pending setup approval per app, so the card can cancel a prompt nobody can see.
  const approvals = new Map<string, AbortController>();
  let view: ReturnType<typeof createT3View> | undefined;
  let previewing = false;
  // The installer describes the saved edition. Keep the open guest's original
  // membership across successive builds so undoing a change cancels its notice.
  let pendingClient:
    | { clientDir: string | undefined; running: ReadonlySet<string> | undefined }
    | undefined;
  let loaded: { clientDir: string | undefined } | undefined;
  let publishedClient: typeof loaded;
  let busy: (typeof sourceRequest.Type)["action"] | undefined;
  let closeRequested = false;
  let pendingWindow: (() => boolean) | undefined;
  async function close() {
    loaded = undefined;
    publishedClient = undefined;
    pendingClient = undefined;
    clearTimeout(activationTimer);
    activationTimer = undefined;
    refreshSidebar = undefined;
    const closing = view?.dispose();
    view = undefined;
    previewing = false;
    await Promise.all([host.stop(), closing]);
    await appearance.drain();
  }
  let refreshSidebar: (() => void) | undefined;
  let openingCustomClient = false;
  async function load(
    path?: string,
    { preview = false, ...options }: T3OpenOptions & { preview?: boolean } = {},
    onClientFailure?: (error: unknown) => Promise<void>,
  ) {
    if (closeRequested) return;
    if (path) await safety.assertAllowed("t3", false, preview);
    refreshSidebar = undefined;
    openingCustomClient = !!path;
    view ??= createT3View(
      {
        async bind(contents, guestOrigin) {
          await appearance.bind(contents, guestOrigin);
          if (!openingCustomClient || contents.isDestroyed()) return;
          refreshSidebar = bindSidebarUpdate(
            contents,
            guestOrigin,
            async () => {
              const available = await Promise.all([editions.status(loaded), updates.status()]).then(
                ([status, release]) =>
                  !!status.updatePending || !!status.reopenRequired || !!release.available,
                () => false,
              );
              return sidebarUpdateScript(available);
            },
            () =>
              requestT3Update(
                () => !contents.isDestroyed() && contents.getURL().startsWith(guestOrigin + "/"),
              ),
          );
        },
      },
      NodePath.join(root, "t3-host", "electron"),
    );
    loaded = undefined;
    // A download or server failure happens before the client runs. Switching editions cannot fix it.
    const url = await host.open(path, options).catch(async (error: unknown) => {
      await host.stop();
      throw error;
    });
    t3GuestOrigin = URL.parse(url)?.origin ?? "";
    if (closeRequested) return;
    try {
      if (preview) await view.load(url, undefined, { preview: true });
      else if (path && pendingClient?.clientDir === path) await view.load(url, path);
      else await view.load(url);
      if (closeRequested || disposed) return;
      loaded = { clientDir: path };
      if (pendingClient && pendingClient.clientDir === path) pendingClient = undefined;
    } catch (error) {
      await host.stop();
      if (onClientFailure) return onClientFailure(error);
      throw error;
    }
  }
  async function production(options: T3OpenOptions = {}) {
    const path = await editions.current();
    previewing = false;
    await load(path, options, async (error) => {
      if (!path || closeRequested || disposed) throw error;
      // Only an unmodified replay with a verified predecessor may move the pointer back.
      const previous = await editions.rollback(path).catch(() => undefined);
      await load(previous, { deferMacAgents: options.deferMacAgents === true });
      if (previous) await refreshStandalone(true);
      if (loaded && !previous) pendingClient = { clientDir: path, running: new Set() };
      updateError = "Could not open the saved edition.";
    });
  }
  async function details() {
    // The mod build owns the edition queue. A status read must not wait behind that same build.
    if (installer.applying("t3")) return { building: true, previewing, hostCapabilities };
    if (updating || busy === "productionBuild")
      return {
        ...(updating ? { updating, updatePending: true } : { building: true }),
        buildStartedAt,
        previewing,
        hostCapabilities,
      };
    return {
      ...(await editions.status(previewing ? undefined : loaded)),
      previewing,
      updating,
      updateError,
      hostCapabilities,
    };
  }
  let verifiedPatches = new Set<string>();
  async function t3Catalog(
    selected?: SourceMod,
    active?: ReadonlyMap<string, boolean>,
    changed?: Set<string>,
  ) {
    if (!reviewed) {
      const cached = await team.cached();
      reviewed ??= cached;
    }
    const mods = store.list();
    const seen = new Set(mods.map((item) => item.patch));
    // One card per reviewed family. Keep the exact installed patch for Remove and
    // bind Update to its digest, including when a cached page predates this app.
    const revisions = new Map<number, (typeof reviewedRevisions)[number]>();
    for (const item of reviewed) {
      if (item.base === mods[0]!.base && !seen.has(item.patch)) {
        const revision = reviewedRevision(item.patch);
        if (revision) {
          revisions.set(mods.length, revision);
          seen.add(revision.current.patch);
          for (const { payload } of revision.previous) seen.add(payload.patch);
        }
        mods.push(item);
        seen.add(item.patch);
      }
    }
    // A private import may never appear on a reviewed page. Check the saved edition without
    // adding the imported recipe to the catalog or its offline cache.
    if (selected?.base === base) seen.add(validate(selected).patch);
    // A browsing request must not queue behind applyReviewed on the same checkout.
    // Preserve the last verified manual patches and overlay committed reviewed rows.
    // Imports and the installer's own validation always read the saved edition.
    const installedPatches = updating
      ? []
      : active
        ? [...seen].filter((patch) => active.get(patch) ?? verifiedPatches.has(patch))
        : changed
          ? await editions.installedPatches([...seen], changed)
          : await editions.installedPatches([...seen]);
    if (!updating && !active && !selected) verifiedPatches = new Set(installedPatches);
    for (const [index, { current, previous }] of revisions) {
      const prior = previous.find(({ payload }) => installedPatches.includes(payload.patch));
      mods[index] = validate(
        installedPatches.includes(current.patch) ? current : (prior?.payload ?? current),
      );
    }
    return { mods, installedPatches, base, ...team.navigation() };
  }
  async function catalog(selected?: SourceMod, active?: ReadonlyMap<string, boolean>) {
    const [t3, editorPatches] = await Promise.all([
      t3Catalog(selected, active),
      editorEditions.reviewedIds(),
    ]);
    return { ...t3, editorPatches };
  }
  // Public cache names and instructions are editable. Only these reviewed payloads and the
  // bundled starters can cross the one-click boundary. Imports continue through manual review.
  const candidates = new Map<
    string,
    {
      copy: NonNullable<AdaptationRequest["candidate"]>;
      ids: string[];
      attempts?: string[];
      inspected?: string;
      updateAttempt?: string;
      requestId?: string | undefined;
      prompt?: string | undefined;
      owner: Electron.WebContents;
    }
  >();
  const adapting = new Set<string>();
  async function trustedMods(appId?: string) {
    const result: ReviewedItem[] = [];
    if (t3Supported && (appId === undefined || appId === "t3")) {
      const changed = new Set<string>();
      const { mods, installedPatches } = await t3Catalog(undefined, undefined, changed);
      const stock = store.list();
      const undo = await editions.reviewedUndo();
      const status = await editions.status();
      for (const mod of mods) {
        const hash = NodeCrypto.hash("sha256", base + mod.patch);
        const installed = installedPatches.includes(mod.patch);
        const revision = reviewedRevision(mod.patch);
        const prior =
          installed && revision?.previous.some((p) => p.id === hash) ? revision : undefined;
        const approved = reviewedT3Mods.get(prior?.id ?? hash);
        const name = stock.find((s) => s.patch === mod.patch)?.name ?? approved?.name;
        if (
          !name ||
          mod.base !== base ||
          (approved?.capability && !hostCapabilities.some((c) => c === approved.capability))
        )
          continue;
        const id = "t3:" + hash;
        const blocked = status.updatePending
          ? "Update T3 before installing."
          : status.preview
            ? "Keep or discard your T3 preview first."
            : undefined;
        result.push({
          appId: "t3",
          id,
          name,
          description: changed.has(mod.patch)
            ? "This mod is installed. Your saved changes overlap it. Ask for help in chat to remove it."
            : (mod.intent ?? mod.instructions),
          drift: !!status.updatePending && !status.preview && !updating,
          patch: requireMod(mod).patch,
          installed,
          ...(prior &&
          prior.current.base === base &&
          NodeCrypto.hash("sha256", base + prior.current.patch) === prior.id
            ? { replacement: { id: "t3:" + prior.id, patch: validate(prior.current).patch } }
            : {}),
          canUndo:
            !!undo?.includes(id) ||
            (revision?.id === hash &&
              revision.previous.some((entry) => undo?.includes("t3:" + entry.id))),
          ...(!status.prepared ? { setupGB: 6 } : {}),
          ...(blocked ? { disabledReason: blocked } : {}),
        });
      }
    }
    await Promise.all(
      editorSourceSpecs.map(async (spec) => {
        if (windows || (appId !== undefined && appId !== spec.id)) return;
        if (!macToolsSupported && (spec.id === "hyperframes" || spec.id === "opencode")) return;
        const pinned = spec.reviewedPatchSha256
          ? [{ name: spec.name, description: "", sha256: spec.reviewedPatchSha256 }]
          : [];
        const builtIn = [
          ...pinned,
          ...(spec.additionalReviewedPatches ?? []),
          ...(spec.retiredReviewedPatches ?? []).map((patch) => ({
            ...patch,
            retired: true as const,
          })),
        ];
        const live = (await liveMods.list(spec).catch(() => [])).filter(
          (mod) => !builtIn.some((patch) => patch.sha256 === mod.sha256),
        );
        const rows = await sourceModRows(
          builtIn.map((patch) => ({
            ...patch,
            mod: packageForPatch(spec.id, patch.sha256)?.manifest,
          })),
          live,
          (sha, listed, earlier) => editorEditions.batchPatch(spec.id, sha, listed, earlier),
        );
        for (const { patch, entry, isLive, removeToUpdate, undoCard } of rows) {
          const id = spec.id + ":" + patch.sha256;
          const packageId = "id" in patch ? patch.id : patch.mod?.id;
          result.push({
            appId: spec.id,
            id,
            ...(packageId && { packageId }),
            name: patch.name,
            description: patch.description,
            patch: entry.text,
            ...(entry.replacement ? { replacement: entry.replacement } : {}),
            drift: entry.drift,
            installed: entry.installed,
            canUndo: !!entry.undo?.includes(id),
            ...(isLive ? { live: true as const } : {}),
            ...("retired" in patch && patch.retired ? { retired: true as const } : {}),
            ...(removeToUpdate ? { removeToUpdate } : {}),
            ...(undoCard ? { undoCard: spec.id + ":" + undoCard } : {}),
            // Excalidraw (examples excluded) needs about 3.1 GB plus staging headroom.
            // Rust editors reserve their 10 GiB cold build start (8 GiB budget over the
            // 6,063 MiB measured peak, plus the 2 GiB floor) as 11 decimal GB.
            ...(!entry.prepared
              ? { setupGB: spec.id === "excalidraw" ? 4 : setupFreeGB(spec) }
              : {}),
            ...(entry.blocked ? { disabledReason: entry.blocked } : {}),
          });
        }
      }),
    );
    return result.sort((a, b) => a.id.localeCompare(b.id));
  }
  let editorSetup = Promise.resolve();
  async function confirmFirstNativeBuild(
    appId: string,
    owner: Electron.WebContents | undefined,
    signal: AbortSignal,
  ) {
    const native = editorSourceById(appId)?.macApp;
    const guest = nativeApps[appId];
    if (!native || !guest) return true;
    await guest.requireClosed();
    if ((await editorEditions.status(appId)).saved) return true;
    const { m } = await import("../i18n/messages.ts");
    const { downloadGB, freeGB, minutes } = native.notice;
    const notes: Record<string, string> = {
      mailcraft: m(
        msg("After an update or mod, macOS may ask again to use your saved mail passwords."),
      ),
    };
    if (!owner) return false;
    return whileAsking(appId, owner, (asking) => {
      asking();
      return showSetupDialog(
        {
          type: "question",
          message: m(msg`Build ${{ app: native.name }} for Mac?`),
          detail: [
            m(
              msg`The first build downloads the source, dependencies and any missing tools. Allow about ${{ download: String(downloadGB) }} GB of downloads, ${{ free: String(freeGB) }} GB of free space and up to ${{ minutes: String(minutes) }} minutes.`,
            ),
            notes[appId],
          ]
            .filter(Boolean)
            .join(" "),
          buttons: [m(msg("Build")), m(msg("Cancel"))],
          defaultId: 0,
          cancelId: 1,
        },
        owner,
        signal,
      );
    });
  }

  async function prepareReviewed(
    appId: string,
    signal: AbortSignal,
    operation: ReviewedChange["operation"],
  ) {
    // Add authorizes only the built-in, checksum-pinned, profile-local dependency plan.
    const localOnly = async () => !disposed && !signal.aborted;
    if (appId === "t3") {
      // Opening reads the published edition. A first Get may prepare the next one in parallel.
      if ((busy && busy !== "open") || updating || previewing)
        throw new Error("Finish the current T3 change first.");
      await editions.ensureTools(localOnly);
      signal.throwIfAborted();
      await editions.prepare();
      return;
    }
    const spec = editorSourceById(appId);
    if (!spec) throw new Error("Unknown editor.");
    // Apple's installer can take many minutes. Wait here so that other apps' setups don't.
    const owner = gets.ownerOf(appId) ?? requesters.get(appId) ?? shellWindow;
    if (!(await confirmFirstNativeBuild(appId, owner, signal)))
      throw new DOMException("Cancelled", "AbortError");
    if (!(await appleToolsReady(appId, owner, signal, (run) => whileAsking(appId, owner, run))))
      throw new EditorPrerequisiteError(appleToolsNeeded);
    signal.throwIfAborted();
    // Editor toolchains share a cache. Source downloads are independent.
    const setup = new Promise<void>((resolve, reject) => {
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }
      const onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      const chained = editorSetup.then(async () => {
        signal.throwIfAborted();
        await editorEditions.ensureReviewed(appId, localOnly, signal);
      });
      editorSetup = chained.catch(() => undefined);
      chained.then(
        () => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        },
        (error) => {
          signal.removeEventListener("abort", onAbort);
          reject(error);
        },
      );
    });
    const packageCheck = async () => {
      if (isNative(appId) || spec.kind !== "rust-trunk" || !packages) return;
      const installed = await packages.ensure(appId, "manual", { signal });
      if (operation !== "remove" && operation !== "undo" && installed.version !== spec.version)
        throw new ReviewedError(
          "app-update-required",
          "Update this editor before installing mods.",
        );
    };
    const results = await Promise.allSettled([
      packageCheck(),
      setup.then(() => {
        signal.throwIfAborted();
        return editorEditions.prepare(appId, signal);
      }),
    ]);
    for (const result of results) if (result.status === "rejected") throw result.reason;
  }
  // A saved edition is already committed. Failure to activate it must not turn
  // the install into a failure or discard the working client.
  let activationTimer: NodeJS.Timeout | undefined;
  async function activatePending(): Promise<void> {
    const target = pendingClient;
    if (
      !target ||
      disposed ||
      closeRequested ||
      previewing ||
      !shellWindow ||
      shellWindow.isDestroyed()
    )
      return;
    if (!busy && !updating && view && loaded) {
      const result = await dispatch({ action: "reopenT3" }, shellWindow, target).catch(
        () => undefined,
      );
      if (!result || !("reopenBlocked" in result)) return;
    }
    if (activationTimer || pendingClient !== target || (!loaded && busy !== "open")) return;
    // oxlint-disable-next-line effecttsgo/global-timers -- Retry only while the same tab has an unapplied edition.
    activationTimer = setTimeout(() => {
      activationTimer = undefined;
      void withLocalModWork(activatePending);
    }, 2000);
    activationTimer.unref();
  }
  async function publishT3Client(clientDir: string | undefined, runningBefore?: Set<string>) {
    clearTimeout(activationTimer);
    activationTimer = undefined;
    publishedClient = { clientDir };
    if (loaded && loaded.clientDir === clientDir) pendingClient = undefined;
    else if (loaded || busy === "open") {
      // Capture the pre-commit IDs only once. An update can replace one
      // installed ID with another while both rows have installed=true.
      pendingClient = { clientDir, running: pendingClient?.running ?? runningBefore };
    }
    if (busy !== "applyDraft") await activatePending();
    await refreshStandalone(true);
    installing = undefined;
  }
  async function freeBytes() {
    await NodeFS.promises.mkdir(root, { recursive: true, mode: 0o700 });
    const info = await NodeFS.promises.statfs(root);
    return info.bavail * info.bsize;
  }
  const installer = createReviewedInstaller({
    jobs: createReviewedJobStore(root),
    catalog: trustedMods,
    freeBytes,
    prepare: prepareReviewed,
    download(item, signal) {
      const spec = editorSourceById(item.appId);
      if (!spec) throw new Error("Unknown editor.");
      return liveMods.get(spec, item.id.slice(spec.id.length + 1), signal);
    },
    async apply(appId, change) {
      if (appId === "t3") {
        const clientDir = await editions.applyReviewed(change);
        await publishT3Client(
          clientDir,
          new Set(
            [...(installer.activePatches("t3") ?? [])].flatMap(([patch, installed]) =>
              installed ? ["t3:" + NodeCrypto.hash("sha256", base + patch)] : [],
            ),
          ),
        );
      } else {
        if (change.operation === "undo") await protectRunningTab(appId);
        await editorEditions.applyReviewed(appId, change);
      }
    },
  });
  function requireMod(mod: unknown) {
    if (!mod || (mod as { base?: unknown }).base !== base)
      throw new Error("This mod targets another version of T3.");
    return validate(mod);
  }
  // Team mods come from verified teammates, not from review. They never carry a reviewed mark and
  // always continue through the same manual review a private import does.
  // Boot strips unsupported fixture settings. Never fall back to Labs in an isolated profile
  // or when only part of the directory preview was configured.
  const localTeamOnly =
    process.env.AGENT_NATIVE_ISOLATED === "1" ||
    process.env.AGENT_NATIVE_TEAM_MODS_DIR !== undefined ||
    process.env.AGENT_NATIVE_TEAM_MODS_AS !== undefined;
  const previewTeam = createPreviewTeamService(process.env);
  const teamFor = (environmentId: string | undefined) => ({
    service: localTeamOnly ? previewTeam : teamServiceFor?.(environmentId),
    preview: !!previewTeam,
  });
  // What the person chose to try on this run, by app and patch.
  const trying = new Set<string>();
  /**
   * Untested code is the person's own choice. The host asks in a native prompt, so no page or
   * agent can answer for them. It never replaces the safety checks.
   */
  async function allowUntested(
    app: string,
    origin: CommunityModOrigin,
    owner?: Electron.WebContents,
  ) {
    const key = app + ":" + origin.sha;
    if (trying.has(key)) return true;
    if (!owner || owner.isDestroyed()) return false;
    const { m } = await import("../i18n/messages.ts");
    const approved = await showSetupDialog(
      {
        type: "warning",
        message: m(msg`Try “${{ title: origin.title }}” in your app?`),
        detail: m(
          msg`This mod has not been tested with your version. Its code can use the app’s access to your files and data. You check the change before keeping it.`,
        ),
        buttons: [m(msg("Try in app")), m(msg("Cancel"))],
        defaultId: 1,
        cancelId: 1,
      },
      owner,
    );
    if (approved) trying.add(key);
    return approved;
  }
  // Opened ZIPs stay in memory, so what the person previewed is exactly what gets staged.
  const openedMods = new Map<string, GitHubModPreview>();
  async function unavailableOnWindows(): Promise<never> {
    const { m } = await import("../i18n/messages.ts");
    throw new Error(
      m(msg("Installing full apps and mods from source isn’t available on Windows yet.")),
    );
  }
  // An app or a file the in-editor route cannot take goes to the full-source route instead.
  async function previewOrFullSource<T extends GitHubModPreview>(
    inEditor: () => Promise<T>,
    full: () => Promise<Awaited<ReturnType<typeof fullSource.fromLink>>>,
  ) {
    try {
      return { modUrl: await inEditor() };
    } catch (error) {
      if (!(error instanceof UnsupportedModError)) throw error;
      if (windows) return unavailableOnWindows();
      // A package the full-source route cannot read either keeps the first, more specific, answer.
      return {
        fullSource: await full().catch((reason) => {
          throw reason instanceof NotFullSourceError ? error : reason;
        }),
      };
    }
  }
  const linkedMod = async (link: string) => {
    if (!link.startsWith("file:")) return previewGitHubMod(link);
    const opened = openedMods.get(link.slice(5));
    if (!opened) throw new Error("Choose the ZIP again.");
    return opened;
  };
  async function submitTeam(
    service: TeamModService,
    preview: boolean,
    app: SourceModAppId,
    pkg: SourceModPackage,
    listing: TeamListing,
  ) {
    // The service chains revisions by package id and refuses another author's id. Reuse the id of
    // the author's own active entry with this name so an update supersedes it. Otherwise mint a
    // unique id, so a new mod never collides with a teammate's.

    const scope = { app, base: pkg.base };
    const own = pkg.id
      ? undefined
      : (await service.list(scope)).find(
          (entry) => entry.isAuthor && entry.packageSummary.name === pkg.name,
        );
    const lineage =
      pkg.id ??
      own?.id ??
      `${
        pkg.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 40) || "mod"
      }-${NodeCrypto.randomBytes(3).toString("hex")}`;
    if (disposed) throw new Error("Launcher closed.");
    const submitted = await service.submit({
      package: { ...pkg, id: lineage },
      listing,
    });
    if (disposed) throw new Error("Launcher closed.");
    if (submitted.key !== sourceModKey(pkg) || submitted.id !== lineage)
      throw new TeamModError("invalid", ["Submission does not match the reviewed mod."]);
    // A delayed acknowledgement can arrive after another session replaced or withdrew the mod.
    const current = (await service.list(scope)).find((entry) => entry.key === submitted.key);
    if (disposed) throw new Error("Launcher closed.");
    if (
      !current?.isAuthor ||
      current.id !== lineage ||
      current.revision !== submitted.revision ||
      current.visibleAt !== submitted.visibleAt
    )
      throw new TeamModError("not-found");
    return { team: { available: true as const, preview, submitted } };
  }
  const teamUpdate = (entry: TeamEntry) => ({
    lineage: `${entry.author.email}\n${entry.id}`,
    supersedesKey: entry.supersedesKey,
  });
  async function handleTeam(
    action: "teamList" | "teamSubmit" | "teamInstall" | "teamWithdraw",
    input: {
      id: string;
      mod: unknown;
      listing: unknown;
      key?: string | undefined;
      base?: string | undefined;
      environmentId?: string | undefined;
    },
  ) {
    const { service, preview } = teamFor(input.environmentId);
    if (!service) return { team: { available: false as const } };
    const app = input.id as SourceModAppId;
    const editor = app !== "t3";
    if (editor && !editorEditions.supported(app)) {
      throw new Error("Source editing is not available for this editor.");
    }
    if (action === "teamList") {
      const appBase = editor ? (await editorEditions.base(app)).base : base;
      if (!appBase) return { team: { available: true as const, preview, items: [] } };
      const items = await service.list({ app, base: appBase });
      return { team: { available: true as const, preview, items } };
    }
    if (action === "teamWithdraw") {
      await service.withdraw(input.key ?? "");
      return { team: { available: true as const, preview } };
    }
    if (action === "teamSubmit") {
      const item = input.mod as { patch?: string; base?: string } | undefined;
      if (!editor) requireMod(item);
      else validateSourceModPackage(item, { expectedApp: app });
      const editorBase = editor ? await editorEditions.base(app) : undefined;
      const saved = editor ? await editorEditions.shareDiff(app) : await editions.shareDiff();
      const savedPatch = typeof saved === "string" ? saved : saved?.patch;
      if (
        !item ||
        !savedPatch ||
        item.patch !== savedPatch ||
        (editor
          ? !editorBase?.hasSavedEdition ||
            !editorBase.matchesSpec ||
            (saved as { base: string }).base !== editorBase.base ||
            item.base !== editorBase.base
          : base !== item.base || (await editions.status()).updatePending)
      )
        throw new Error("The saved mod changed. Open Share mod again.");
      return submitTeam(
        service,
        preview,
        app,
        item as SourceModPackage,
        input.listing as TeamListing,
      );
    }
    // Managed editors stage a team mod through editorStageTeam, inside their own setup flow.
    if (editor) throw new Error("Use the editor install action.");
    // Install exactly the revision the service lists as current. A key the author has since
    // updated or withdrawn is refused, so a stale card can never install an older version.
    const key = input.key ?? "";
    const current = await service.list({ app, base });
    if (!current.some((entry) => entry.key === key)) throw new TeamModError("not-found");
    const { package: pkg, entry } = await service.get(key);
    let item = requireMod(pkg);
    const patch = await editions.teamUpdatePatch(item.patch, teamUpdate(entry));
    if (patch !== item.patch)
      item = requireMod({ ...item, patch, files: extractPatchFiles("t3", patch) });
    return { item, source: "team" as const, ...(await catalog(item)) };
  }
  async function upgrade(automatic: boolean) {
    if (automatic && (await builds.paused("t3"))) return false;
    if (disposed || previewing || updating || installer.active("t3") || (automatic && busy))
      return false;
    updating = true;
    // oxlint-disable-next-line effecttsgo/global-date -- The launcher shows elapsed time across renderer reloads.
    buildStartedAt = Date.now();
    updateError = undefined;
    try {
      const current = automatic ? await editions.status() : undefined;
      if (!automatic || (current?.updatePending && !current.preview && !current.skipAutomatic)) {
        if (automatic) reportReplay("running");
        try {
          await checkSavedMods("t3");
          const outcome = await editions.upgrade(automatic);
          if (outcome === "skipped") return false;
        } catch (error) {
          if (automatic) reportReplay("failed");
          throw error;
        }
        // Only an explicit request restarts the embedded guest. Work can start during the build.
        if (!automatic && loaded && view && !disposed && !closeRequested) {
          if (host.workActive()) {
            const clientDir = await editions.current();
            pendingClient = { clientDir, running: pendingClient?.running };
          } else if (await view.closeForReopen()) {
            await appearance.drain();
            await production({ deferMacAgents: true });
          } else {
            updateError = "Reopen T3 to use your updated edition.";
          }
        }
        // A failed first load may already have restored the verified predecessor.
        if (!updateError) await refreshStandalone(true);
        if (automatic && !updateError) reportReplay("succeeded");
      } else if (current?.saved && !current.preview && !current.updatePending) {
        // An interrupted Mac app replacement can outlive a successful source update.
        await refreshStandalone(true);
      }
      return !automatic || !updateError;
    } catch (error) {
      logT3UpdateFailure(error);
      updateError = "Could not update the saved edition.";
      if (!automatic) throw error;
      return false;
    } finally {
      updating = false;
    }
  }
  // A stock app, or one rolled back to stock, has nothing saved to republish.
  async function buildOptions(id: string) {
    if (id === "t3") return { rebuildable: !!(await editions.status()).saved };
    const status = await editorEditions.status(id);
    return {
      rebuildable: !!status.rebuildable && !status.preview && !status.updatePending,
      ...(status.updatePending && { updatePending: true }),
    };
  }
  async function productionBuild(
    id: string,
    command: NonNullable<typeof sourceRequest.Type.command>,
    owner?: Electron.WebContents,
  ) {
    if (command === "pause" || command === "resume") {
      await builds.setPaused(id, command === "pause");
    } else if (command === "rebuild" && (await buildOptions(id)).rebuildable) {
      await builds.rebuild(id, () =>
        withLocalModWork(async () => {
          if (installer.active(id)) throw new Error("Finish installing mods before rebuilding.");
          const reply = await dispatch({ action: "productionBuild", id, command }, owner);
          if (!reply || !("applied" in reply) || !reply.applied)
            throw new Error("The rebuild did not finish.");
        }),
      );
    }
    const status = await builds.status(id);
    return {
      ...status,
      ...(await buildOptions(id)),
      building:
        status.building ||
        installer.active(id) ||
        (id === "t3" ? busy === "applyDraft" || updating : editorEditions.building(id)),
    };
  }
  // `commit` decides, inside the serialized work, whether a version switch still applies.
  function handle(
    request: typeof sourceRequest.Type,
    owner?: Electron.WebContents,
    commit?: (flip: () => void) => void | Promise<void>,
  ) {
    if (request.action === "personalApps") {
      const input = request.personal;
      if (disposed || !input) return Promise.reject(new Error("Missing personal app request."));
      const sync = () =>
        personalApps(
          input,
          personalTransport?.(input.environment),
          async (app) => {
            if (app === "t3" && t3Supported) return editions.personalEdition();
            if (editorEditions.supported(app)) return editorEditions.personalEdition(app);
            return { base: "runtime", patch: "" };
          },
          async (app, source, before) => {
            if (disposed || !owner || owner.isDestroyed() || installer.active(app)) return false;
            const t3 = app === "t3";
            const prepared = t3
              ? (await editions.status()).prepared
              : (await editorEditions.status(app)).prepared;
            if (!prepared) {
              const ready = await dispatch(
                t3 ? { action: "prepare" } : { action: "editorPrepare", id: app },
                owner,
              );
              if (!ready || !("workspace" in ready) || !ready.workspace) return false;
            }
            if (disposed || owner.isDestroyed() || installer.active(app)) return false;
            if (t3) {
              if (busy || updating || previewing || closeRequested) return false;
              busy = "personalApps";
              try {
                const client = await editions.restorePersonal(source, before);
                await publishT3Client(client);
              } finally {
                busy = undefined;
                void activatePending();
              }
            } else {
              await protectRunningTab(app);
              await editorEditions.restorePersonal(app, source, before);
            }
            return true;
          },
          safety,
        ).then((personal) => ({ personal }));
      return input.operation === "restore" ? withLocalModWork(sync) : sync();
    }
    if (request.action === "installedApps") {
      installedOnMac = request.installed ?? [];
      savedAppsChanged();
      return Promise.resolve({ recorded: true });
    }
    if (request.action === "appOpened" && request.id && !disposed) {
      return usage.opened(request.id).then(() => ({ recorded: true }));
    }
    if (request.action === "productionBuild") {
      const { id, command } = request;
      if (
        disposed ||
        !command ||
        !id ||
        !(id === "t3" ? t3Supported : editorEditions.supported(id))
      )
        return Promise.reject(new Error("Choose a supported app to rebuild."));
      return productionBuild(id, command, owner);
    }
    const requestApp = request.id ?? "t3";
    const isBackgroundOpen =
      request.action === "open" && (request.background || request.requestId !== undefined);
    // A reviewed request names mods, not an app. It binds each mod's own app below, so it never
    // claims T3's progress for the window that asked.
    const namesMods = request.id === undefined && request.action.startsWith("reviewed");
    if (
      owner &&
      !namesMods &&
      !owner.isDestroyed() &&
      request.action !== "cancelOpen" &&
      !isBackgroundOpen &&
      !approvals.has(requestApp) &&
      !gets.has(requestApp)
    ) {
      requesters.set(requestApp, owner);
    }
    if (request.action === "cancelOpen") return gets.cancel(request.requestId, owner);
    if (request.action === "cancelApproval") {
      const pending = request.id ? approvals.get(request.id) : undefined;
      pending?.abort();
      return Promise.resolve({ cancelled: !!pending });
    }
    if (request.action === "modFullSourceRun" || request.action === "githubImport") {
      if (disposed || !owner || owner.isDestroyed() || !request.requestId)
        return Promise.reject(new Error("Review this mod again."));
      return gets.run(
        request.action + ":" + request.requestId,
        request.requestId,
        owner,
        (signal) => withLocalModWork(() => dispatch(request, owner, undefined, commit, signal)),
      );
    }
    if (isBackgroundOpen) {
      const { id, requestId } = request;
      if (disposed || !request.background || !requestId || !owner)
        return Promise.reject(new Error("Invalid background Get request."));
      if (id === undefined && busy === "t3Remove")
        return Promise.reject(new Error("Another T3 operation is in progress."));
      if (id === undefined && t3Supported)
        return withLocalModWork(() => gets.start("t3", requestId, owner, host.install));
      if (id && !isNative(id) && editorSourceById(id)?.kind === "rust-trunk" && packages) {
        return withLocalModWork(() =>
          gets.start(id, requestId, owner, async (signal, publish) => {
            const installed = await packages.ensure(id, "manual", {
              signal,
              beforeApply: async () => publish(),
            });
            return installed.version;
          }),
        );
      }
      if (id === "appflowy" && appleSiliconSupported)
        return withLocalModWork(() =>
          gets.start(id, requestId, owner, (signal, publish, report) =>
            appflowySource.install(
              signal,
              publish,
              report,
              request.appflowyAction === "export-markdown" ? appFlowyMarkdownSha256 : undefined,
              request.appflowyAction === "agent-mentions" ? appFlowyMentionsSha256 : undefined,
            ),
          ),
        );
      const install = id && supportsRuntime(id) && appInstalls.get(id);
      if (!id || !install) return Promise.reject(new Error("Unsupported background Get."));
      return withLocalModWork(() =>
        gets.start(id, requestId, owner, (signal, beforePublish, report) =>
          install(NodePath.join(root, id), signal, beforePublish, report),
        ),
      );
    }
    // Read-only polling continues even while an open preview is idle.
    switch (request.action) {
      case "status":
      case "bounds":
      case "catalog":
      case "localWebMods":
      case "localWebHealth":
      case "codeServerStatus":
      case "sourceDraft":
      case "editorStatus":
      case "styleStatus":
      case "styleDraftDigest":
      case "reviewedList":
      case "installRevision":
      case "localList":
      case "githubStatus":
      case "communityReport":
      case "communityList":
      case "communityStamp":
      case "teamList":
      case "modDirectory":
      case "modReport":
      case "modTrialBlocked":
      case "modRevoked":
      case "modRefresh":
      case "blenderStatus":
      case "appflowyStatus":
      case "appflowySourceStatus":
      case "mailspringStatus":
      case "dbeaverStatus":
      case "dbeaverSourceStatus":
      case "nativeExternalConsumeGhosttyDraft":
      case "nativeExternalStatus":
      case "nativeReloadStatus":
        return dispatch(request, owner);
      default:
        return withLocalModWork(() => dispatch(request, owner, undefined, commit));
    }
  }
  // The mode lives for the app session; AGENT_NATIVE_NATIVE_WINDOW_MODE sets the starting value.
  let nativeWindowMode: NativeWindowMode | undefined;
  // Set when electron loads on the first placement.
  let screenFor: (bounds: Electron.Rectangle) => Electron.Rectangle = (bounds) => bounds;
  const nativeTiler = createNativeWindowTiler({
    mode: () => nativeWindowMode ?? defaultNativeWindowMode(),
    workAreaFor: (bounds) => screenFor(bounds),
  });
  const readNativeSelection = createNativeSelectedTextReader();
  // Chat plus the install picker need this much shell; the app keeps at least a usable window.
  const nativeExternalTile: TileOptions = { shellWidth: 880, nativeMinimumWidth: 480 };
  // Runs beside the launch so a slow or refused placement never delays or fails it.
  function tileNativeApp(
    owner: Electron.WebContents | undefined,
    target: string | number,
    tileOptions?: TileOptions,
  ) {
    if (!owner || owner.isDestroyed()) return;
    return import("electron")
      .then(async ({ BrowserWindow, screen }) => {
        screenFor = (bounds) => screen.getDisplayMatching(bounds).workArea;
        const shell = BrowserWindow.fromWebContents(owner);
        if (!shell) return;
        const window = shell as unknown as TileWindow;
        await (typeof target === "number"
          ? nativeTiler.tileProcess(window, target, tileOptions)
          : nativeTiler.tile(window, target));
      })
      .catch(() => {});
  }
  /** Runs beside an Open. It raises nothing once the person has left Agent-Native. */
  function showOpenedApp(
    owner: Electron.WebContents | undefined,
    id: NativeExternalAppId,
    placed: Promise<void> | undefined,
  ) {
    if (!owner || owner.isDestroyed()) return;
    void import("electron")
      .then(async ({ BrowserWindow }) => {
        // Placement needs Agent-Native in front, but may sit behind a permission question.
        if (placed) {
          const timeout = new Promise((resolve) => {
            // oxlint-disable-next-line effecttsgo/global-timers -- Bounds one wait; placement keeps running.
            setTimeout(resolve, 2_000);
          });
          await Promise.race([placed, timeout]);
        }
        await nativeExternalApps.bringToFront(id, () => {
          const shell = owner.isDestroyed() ? null : BrowserWindow.fromWebContents(owner);
          return !!shell?.isFocused();
        });
      })
      .catch(() => {});
  }

  const localAppViews = new Map<
    string,
    {
      owner: Electron.WebContents;
      url: string;
      tab: ReturnType<typeof createLocalAppView>;
      rect?: Electron.Rectangle | null;
      loaded?: boolean;
      cleanup: () => void;
    }
  >();

  // Keep the live saved window while the person tries an update. Closing a
  // preview must never close a document open in the saved edition.
  const localViewKey = (id: string, url: string) =>
    URL.parse(url)?.hostname === id + "-saved.localapp.invalid" ? id : id + ":preview";
  function closeLocalAppView(appId: string) {
    const entry = localAppViews.get(appId);
    if (!entry) return;
    localAppViews.delete(appId);
    entry.cleanup();
    entry.tab.detach();
    const contents = entry.tab.view.webContents;
    if (!contents.isDestroyed()) contents.close();
  }

  function captureLocalAppView(tabId: string, targetOwner: Electron.WebContents) {
    const localId = tabId.startsWith("local:") ? tabId.slice("local:".length) : tabId;
    const preview = localAppViews.get(localId + ":preview");
    const entry = preview?.rect ? preview : localAppViews.get(localId);
    if (!entry || entry.owner !== targetOwner || !entry.loaded) return undefined;
    const window =
      !targetOwner.isDestroyed() && Electron.BrowserWindow.fromWebContents(targetOwner);
    if (!window || !entry.tab.isVisible(window)) return undefined;
    const contents = entry.tab.view.webContents;
    return contents.isDestroyed() ? undefined : contents;
  }

  // A shell menu or dialog cannot draw over a native app view, so the view steps aside for it.
  // The renderer shows this picture in its place, so the app does not blank out.
  async function pictureOf(contents: Electron.WebContents | undefined) {
    if (!contents) return undefined;
    const picture = await Promise.race([
      contents.capturePage(),
      new Promise<undefined>((resolve) => {
        // oxlint-disable-next-line effecttsgo/global-timers -- Bounds one capture; a stalled guest gives way.
        setTimeout(resolve, 500);
      }),
    ]).catch(() => undefined);
    return picture && !picture.isEmpty() ? picture.toDataURL() : undefined;
  }

  async function dispatch(
    {
      action,
      change,
      authorized,
      background,
      requestId,
      attemptId,
      waitForCommit,
      diagnosisThread,
      repo,
      revision,
      slug,
      ids,
      rect,
      still,
      separate,
      theme,
      nativeWindowMode: requestedNativeMode,
      nativeProcess,
      meetingTitle,
      meetingToken,
      consented,
      repairOnly,
      front,
      windowWidth,
      mod,
      page,
      retryStartup,
      reviewedPatch,
      inactivePreviewId,
      trialId,
      chatSave,
      reviewedUrl,
      draftOnly,
      buildThread,
      displayName,
      frequency,
      id,
      force,
      reload,
      modId,
      version: release,
      workspace: expectedWorkspace,
      waitMs,
      enabled,
      macApp,
      deferMacAgents,
      reviewedCss,
      reviewedDigest,
      includeDestination,
      selectedChange,
      account,
      modPath,
      modUrl,
      fit,
      fitPatch,
      reason,
      listingEdit,
      receiptId,
      profileEditId,
      snippets,
      checkpointId,
      teamKey,
      teamBase,
      teamEnv,
      listing,
      blenderAction,
      mailboxId,
      blenderParams,
      appflowyAction,
      appflowyParams,
      dbeaverAction,
      dbeaverParams,
      captureKind,
      guestWebContentsId,
    }: typeof sourceRequest.Type,
    owner?: Electron.WebContents,
    target?: typeof pendingClient,
    commit?: (flip: () => void) => void | Promise<void>,
    transferSignal?: AbortSignal,
  ) {
    transferSignal?.throwIfAborted();
    if (disposed) throw new Error("Launcher closed.");
    // Only the initiating window and request should show progress, and only after consent.
    let notified = false;
    function reportPreparing() {
      if (
        notified ||
        !requestId ||
        (action !== "editorPrepare" && action !== "prepare") ||
        !owner ||
        owner.isDestroyed()
      )
        return;
      notified = true;
      try {
        owner.send(LAUNCHER_SOURCE_PREPARING_CHANNEL, requestId);
      } catch {
        // The window can close while tools are being prepared.
      }
    }
    const originOf = (
      mod: SourceModPackage,
      source: { repo?: string; revision?: string } = {},
    ): CommunityModOrigin => {
      const hosts = declaredModHosts(mod);
      return {
        sha: patchSha(mod.patch),
        title: mod.name,
        ...(source.repo && { repo: source.repo }),
        ...(source.revision && { revision: source.revision }),
        ...(hosts.length ? { hosts } : {}),
      };
    };
    /** The listed or linked mod the person chose, re-read so the bytes cannot change. */
    async function chosenCommunityMod(app: string) {
      if (modUrl) {
        const preview = await linkedMod(modUrl);
        if (preview.digest !== reviewedDigest || preview.mod.app !== app)
          throw new Error(
            modUrl.startsWith("file:")
              ? "This ZIP changed. Choose it again."
              : "This mod changed on GitHub. Review it again.",
          );
        const origin = originOf(preview.mod, preview.source.repo ? preview.source : {});
        return {
          mod: preview.mod,
          origin: preview.hosts ? { ...origin, hosts: preview.hosts } : origin,
          proven: false,
        };
      }
      const entry = await currentStoreEntry(app);
      // Only the Store can call a combination proven. Anything it does not say is not.
      const proven = (entry as { installable?: unknown }).installable === true;
      return { mod: entry.mod, origin: originOf(entry.mod, entry), proven };
    }
    /** An adapted diff may only touch the files the published mod touches. */
    async function communityInput(mod: SourceModPackage, origin: CommunityModOrigin) {
      await safety.check(mod.patch, origin);
      if (fitPatch === undefined) return mod.patch;
      const allowed = extractPatchFiles(mod.app, mod.patch);
      const files = extractPatchFiles(mod.app, fitPatch);
      if (!fit || !files || !allowed || files.some((file) => !allowed.includes(file)))
        throw new Error("The adapted change edits other files. Your app is unchanged.");
      await safety.check(fitPatch, origin);
      return fitPatch;
    }
    /** The final diff is what runs. It passes the fixed checks again right before that. */
    async function recheckCommunity(app: string, patch: () => Promise<string> | string) {
      const origin = await safety.pending(app);
      await checkSavedMods(app);
      if (origin) {
        const finalPatch = await patch();
        await safety.check(finalPatch, origin);
        await safety.checked(app, origin, finalPatch);
      }
      return !!origin;
    }
    async function currentStoreEntry(app: string) {
      if (!owner || owner.isDestroyed() || !reviewedDigest) throw new Error("Refresh Apps & Mods.");
      const entry = (await modReview.list()).find(
        (row) => row.mod.app === app && proposalHash(row) === reviewedDigest,
      );
      if (!entry || disposed || owner.isDestroyed()) throw new Error("Refresh Apps & Mods.");
      return entry;
    }
    if (action === "captureView") {
      if (!captureKind) {
        return {
          capture: {
            ok: false as const,
            code: "unsupported" as const,
            message: "Choose a supported app view to capture.",
          },
        };
      }
      return {
        capture: await captureAppView(
          owner,
          { kind: captureKind, id, rect, guestWebContentsId },
          {
            appTab: (tabId, targetOwner) =>
              tabs.get(tabId)?.capture(targetOwner) ?? captureLocalAppView(tabId, targetOwner),
            t3View: (targetOwner) => view?.capture?.(targetOwner),
          },
        ),
      };
    }
    if (
      action === "reviewedAdapt" ||
      action === "reviewedResume" ||
      action === "reviewedApply" ||
      action === "reviewedInspect" ||
      action === "reviewedDiscard"
    ) {
      if (!owner || owner.isDestroyed() || !id || adapting.has(id))
        throw new Error("Open Apps & Mods and try again.");
      adapting.add(id);
      try {
        const previous = candidates.get(id);
        // A renderer reload doesn't stop a writer. Recover the exact copy without
        // accepting a path from storage or carrying a previous inspection across reload.
        if (action === "reviewedResume") {
          if (!previous) return {};
          if (
            !requestId ||
            previous.requestId !== requestId ||
            previous.owner !== owner ||
            previous.ids.length !== (ids?.length ?? 1) ||
            previous.ids.some((key, i) => key !== (ids?.[i] ?? id))
          )
            throw new Error("This suggestion is no longer available.");
          delete previous.inspected;
          return { workspace: previous.copy.workspace, prompt: previous.prompt };
        }
        if (
          action !== "reviewedAdapt" &&
          (!previous || previous.owner !== owner || previous.copy.workspace !== expectedWorkspace)
        )
          throw new Error("This suggestion is no longer available.");
        if (action === "reviewedDiscard") {
          if (previous)
            await NodeFS.promises.rm(previous.copy.workspace, { recursive: true, force: true });
          candidates.delete(id);
          return {};
        }
        if (action === "reviewedAdapt" && previous)
          throw new Error("Review or discard the existing suggestion.");
        // Only inspect this app's catalog. The complete trusted id below authorizes the request.
        const appId = id.split(":")[0]!;
        if (
          action === "reviewedAdapt" ||
          action === "reviewedInspect" ||
          action === "reviewedApply"
        ) {
          // Wait for successful siblings before taking a copy of the saved edition.
          await installer.idle(appId);
          if (disposed || owner.isDestroyed()) throw new Error("Open Apps & Mods and try again.");
        }
        if (action === "reviewedInspect" && previous) delete previous.inspected;
        const conflict = installer.adaptationIds(id);
        const selected = previous?.ids ?? (ids?.length ? [...ids] : [id]);

        if (
          selected[0] !== id ||
          (selected.length > 1 &&
            (!conflict ||
              new Set(selected).size !== selected.length ||
              selected.some((key) => !conflict.includes(key))))
        )
          throw new Error("The mod selection changed.");
        const rows = await trustedMods(appId);
        const current = rows.find((row) => row.id === id);
        const updateAttempt = previous?.updateAttempt ?? attemptId;
        const updating =
          current?.installed &&
          updateAttempt &&
          installer.canAdaptUpdate(id, updateAttempt, current);
        const attempts =
          !updating && (selected.length > 1 || attemptId || previous?.attempts)
            ? installer.installAttempts(selected)
            : undefined;
        if (
          attempts &&
          ((attemptId && attempts[0] !== attemptId) ||
            (previous?.attempts && previous.attempts.some((value, i) => attempts[i] !== value)))
        )
          throw new Error("The mod selection changed.");
        const target =
          updating && current.replacement
            ? { ...current, patch: current.replacement.patch }
            : current;
        if (
          disposed ||
          owner.isDestroyed() ||
          !target ||
          (target.installed && !updating) ||
          (previous?.updateAttempt && !updating) ||
          installer.active(target.appId) ||
          (target.disabledReason && !target.drift)
        )
          throw new Error("The app changed. Refresh the catalog.");
        if (
          action === "reviewedApply" &&
          (!previous?.inspected ||
            !reviewedPatch ||
            NodeCrypto.hash("sha256", reviewedPatch) !== previous.inspected)
        )
          throw new Error("The suggestion changed. Start a fresh adaptation.");
        if (action === "reviewedApply" && (await freeBytes()) < 512_000_000)
          throw new Error("Not enough free space to build. Free space and retry.");
        if (
          action === "reviewedAdapt" &&
          !target.drift &&
          !updating &&
          (!conflict || target.setupGB || authorized)
        ) {
          if ((await freeBytes()) < (target.setupGB ?? 1) * 1_000_000_000)
            throw new Error("Not enough free space. Free space and retry this install.");
          await prepareReviewed(target.appId, new AbortController().signal, "install");
          if (disposed || owner.isDestroyed() || installer.active(target.appId))
            throw new Error("The app changed. Refresh the catalog.");
        }
        const spec = editorSourceById(target.appId);
        const app = spec?.id ?? "t3";
        const members = selected.slice(1).map((key) => {
          const member = rows.find((row) => row.appId === app && row.id === key);
          if (!member || member.installed || (member.disabledReason && !member.drift))
            throw new Error("The mod selection changed.");
          return member;
        });
        const mods = [
          target,
          ...members,
          ...rows.filter((row) => row.appId === app && row !== current && row.installed),
        ];
        if (selected.some((key) => !mods.some((m) => m.id === key)))
          throw new Error("The mod selection changed.");
        const request: AdaptationRequest = {
          action,
          requested: selected.length,
          ...(updating && { previousPatch: current.patch }),
          candidate: previous?.copy,
          expected: reviewedPatch,
          mods: mods.map((row) => {
            const packaged =
              app === "t3"
                ? reviewed?.find((m) => m.base === base && m.patch === row.patch)
                : undefined;
            const editor = spec && packageForPatch(spec.id, NodeCrypto.hash("sha256", row.patch));
            const dir =
              spec && editor && resolveBundledEditorDir("editor-mods", editorModsName(spec.id));
            let guide: string | undefined;
            let intent: string | undefined;
            if (dir && editor && editor.manifest.base === spec?.revision) {
              const pkg = readModPackage(NodePath.join(dir, editor.id));
              const pins: Record<string, string> = sourcePins;
              if (
                pkg.digest !== pins[editor.manifest.app + "/" + editor.id] ||
                pkg.patch !== row.patch
              )
                throw new Error(
                  "The mod package changed. Reinstall the reviewed version before adapting it.",
                );
              guide = pkg.readme;
              if (typeof pkg.manifest.metadata?.intent === "string")
                intent = pkg.manifest.metadata.intent;
            }
            return {
              ...packaged,
              ...(editor && { id: editor.id }),
              ...(guide ? { context: guide } : {}),
              version: 1,
              app,
              base: spec?.revision ?? base,
              name: row.name,
              instructions:
                intent ??
                (spec && row.id === spec.id + ":" + spec.reviewedPatchSha256
                  ? editorPatchIntents[spec.id as keyof typeof editorPatchIntents]
                  : row.description || row.name),
              patch: row.patch,
            };
          }),
        };
        const result =
          app === "t3" ? await editions.adapt(request) : await editorEditions.adapt(app, request);
        if (result.candidate) {
          candidates.set(id, {
            copy: result.candidate,
            ...(updating && updateAttempt && { updateAttempt }),
            ids: selected,
            ...(attempts && { attempts }),
            owner,
            requestId,
            prompt: result.prompt,
          });
          return { workspace: result.candidate.workspace, prompt: result.prompt };
        }
        if (action === "reviewedInspect" && result.patch && previous)
          previous.inspected = NodeCrypto.hash("sha256", result.patch);
        if (result.applied && app === "t3") {
          await publishT3Client(
            result.clientDir,
            new Set(rows.filter((row) => row.appId === "t3" && row.installed).map((row) => row.id)),
          );
        }
        if (result.applied && previous) {
          installer.clearFailure(selected, target);
          candidates.delete(id);
          await NodeFS.promises
            .rm(previous.copy.workspace, { recursive: true, force: true })
            .catch(() => undefined);
        }
        if (result.applied) return { applied: true };
        return { patch: result.patch, ...("repair" in result && { repair: result.repair }) };
      } catch (error) {
        if (action === "reviewedApply" && isReviewedConflict(error) && error.sourceBuild) {
          const candidate = candidates.get(id);
          if (candidate) delete candidate.inspected;
          return { applied: false, repair: error.message };
        }
        throw error;
      } finally {
        adapting.delete(id);
      }
    }
    if (
      action === "teamList" ||
      (action === "teamSubmit" && expectedWorkspace === undefined) ||
      action === "teamInstall" ||
      action === "teamWithdraw"
    ) {
      return handleTeam(action, {
        id: id ?? "t3",
        mod,
        listing,
        key: teamKey,
        base: teamBase,
        environmentId: teamEnv,
      });
    }
    if (action === "reviewedClaimDiagnosis") {
      if (!owner || owner.isDestroyed() || ids?.length !== 1 || !attemptId || !diagnosisThread)
        return { claimed: false };
      return { claimed: await installer.claimDiagnosis(ids[0]!, attemptId, diagnosisThread) };
    }
    if (action === "installRevision") {
      if (!id) return {};
      const [selected] = ids ?? [];
      // Like the list below: a running build keeps the checkout, so use the last read then.
      const patchDigest =
        selected &&
        (await installer.patchDigest(id, selected, !updating && busy !== "productionBuild"));
      return {
        installRevision: installRevision(id, selected, {
          patchDigest: patchDigest || undefined,
          t3Base: base,
        }),
      };
    }
    if (isReviewedCommand(action)) {
      if (!owner || owner.isDestroyed())
        throw new Error("Open Apps & Mods to change reviewed mods.");
      if (
        action === "reviewedInstall" ||
        action === "reviewedUpdate" ||
        action === "reviewedRetry"
      ) {
        // Each app's progress goes to the window that asked for it. A job already running for the
        // app keeps its own window.
        for (const appId of await installer.appIds(ids ?? [])) {
          if (!gets.has(appId) && !installer.active(appId)) requesters.set(appId, owner);
        }
      }
      // The private source checkout is locked during compilation. Serve the last catalog
      // with live job receipts instead of blocking app state behind the compiler.
      let { reviewedStatus } =
        action === "reviewedList" && (updating || busy === "productionBuild")
          ? installer.status()
          : await installer.handle(action, ids, attemptId, authorized);
      if (action === "reviewedUpdate" && waitForCommit) {
        const row = reviewedStatus.items.find((item) => item.id === ids?.[0]);
        if (row) {
          await installer.idle(row.appId);
          ({ reviewedStatus } = await installer.handle("reviewedList"));
        }
      }
      // Report successful activation even while a later build holds the edition lock.
      // Missing pending metadata alone cannot prove the requested client loaded.
      const t3Current =
        loaded &&
        publishedClient &&
        !pendingClient &&
        !previewing &&
        loaded.clientDir === publishedClient.clientDir;
      const running = pendingClient?.running;
      return {
        reviewedStatus: {
          ...reviewedStatus,
          ...(t3Current && { t3Current: true }),
          items: reviewedStatus.items.map((item) => {
            if (item.appId !== "t3") return item;
            if (running && running.has(item.id) !== item.installed)
              return { ...item, reopenRequired: true };
            if (t3Current && item.attempt?.phase === "committed")
              return { ...item, attempt: { ...item.attempt, phase: "activated" as const } };
            return item;
          }),
        },
      };
    }
    // A chat turn's prepare waits for the app's in-flight mod install instead of failing, then
    // passes every check below again; the renderer revalidates its visible target afterwards.
    if (action === "editorPrepare" && id && installer.active(id)) {
      await installer.idle(id);
      if (disposed) throw new Error("Launcher closed.");
    }
    if (
      installer.active(id ?? "t3") &&
      ((action.startsWith("editor") && action !== "editorStatus") ||
        [
          "apply",
          "upgrade",
          "prepare",
          "preview",
          "save",
          "discard",
          "rollback",
          "checkpointSave",
          "checkpointRestore",
          "studioRemove",
          "opencodeRemove",
          "localWebSetMod",
          "localWebRemove",
        ].includes(action))
    )
      throw new Error("A mod is being installed for this app.");
    if (action === "shortcutPreference") {
      if (owner && t3Supported) {
        shellWindow = enabled ? owner : undefined;
        setT3ShortcutPreference(owner, enabled === true);
        if (signalPath) NodeFS.unwatchFile(signalPath, launched);
        if (signalPath && enabled)
          NodeFS.watchFile(signalPath, { persistent: false, interval: 5000 }, launched);
      }
      return {};
    }
    if (action === "standaloneStatus") {
      return standaloneStatus();
    }
    if (action === "macAppPin") {
      if (!id) throw new Error("Choose an installed app.");
      if (isNativeExternalAppId(id)) {
        const current = await nativeExternalApps.status(id);
        if (!current.installed || !current.verified)
          throw new Error("Get the app before pinning it.");
      }
      return pinMacApp(id, macApp);
    }
    if (action === "macAppStatus" || action === "macAppInstall" || action === "macAppRemove") {
      if (!macApp) throw new Error("Choose an app.");
      const result =
        action === "macAppStatus"
          ? await macAppStatus(macApp.name, macApp.url)
          : action === "macAppInstall"
            ? await installMacApp(macApp)
            : await removeMacApp(macApp.name);
      return { macApp: result };
    }
    if (action === "desktopShortcut") {
      const standalone =
        t3Supported && (await isT3Standalone(standaloneAppPath(), undefined, "include-legacy"));
      if (enabled === true) await addT3DesktopShortcut(standalone);
      else if (enabled === false) await removeT3DesktopShortcut(standalone);
      return { enabled: await hasT3DesktopShortcut(standalone) };
    }
    if (action === "blenderStatus") return { blender: await blender.status() };
    if (action === "blenderInstall") return { blender: await blender.install() };
    if (action === "blenderLaunch")
      return {
        blender: await blender.launch(enabled === undefined ? undefined : { modEnabled: enabled }),
      };
    if (action === "blenderSetMod") return { blender: await blender.setMod(enabled === true) };
    if (action === "blenderAction") {
      if (!blenderAction) throw new Error("Choose a Blender action.");
      return { blenderResult: await blender.action(blenderAction, blenderParams) };
    }
    if (action === "blenderRemove") return { blender: await blender.remove() };
    type SetupResult<Value> =
      | { tag: "Ready"; value: Value }
      | { tag: "Declined" }
      | { tag: "Disposed" }
      | { tag: "Failed"; kind: "prepare" | "status" };

    async function localSetup<Plan, Value>(
      prepare: (
        confirm: (plan: Plan) => Promise<boolean>,
      ) => Promise<{ readonly setupIssue?: string }>,
      ask: (plan: Plan) => Promise<boolean>,
      status: () => Promise<Value>,
    ): Promise<SetupResult<Value>> {
      let declined = false;
      const closed = () => disposed || owner?.isDestroyed();
      const stopped = (): SetupResult<Value> | undefined =>
        closed() ? { tag: "Disposed" } : declined ? { tag: "Declined" } : undefined;
      let kind: "prepare" | "status" = "prepare";
      if (closed()) return { tag: "Disposed" };
      try {
        const ready = await prepare(async (plan) => {
          if (closed()) return false;
          declined = !(await ask(plan));
          return !stopped();
        });
        const issue = stopped();
        if (issue) return issue;
        if (ready.setupIssue) return { tag: "Failed", kind };
        kind = "status";
        const value = await status();
        return stopped() ?? { tag: "Ready", value };
      } catch {
        return stopped() ?? { tag: "Failed", kind };
      }
    }
    function setupResult<Value>(result: SetupResult<Value>) {
      if (result.tag === "Ready") return result.value;
      return { setupIssue: result.tag === "Failed" ? "failed" : "cancelled" } as const;
    }
    if (action === "appflowyStatus") return { appflowy: await appflowy.status() };
    if (action === "genofficeBuildFiles")
      return { genofficeBuildFiles: await editorEditions.buildFiles("genoffice") };
    if (action === "genofficeDeleteBuildFiles")
      return withLocalModWork(async () => {
        await editorEditions.removeBuildFiles("genoffice");
        return { genofficeBuildFiles: await editorEditions.buildFiles("genoffice") };
      });
    if (action === "genofficeLaunch") {
      const { m } = await import("../i18n/messages.ts");
      if (!genoffice || !owner) throw new Error(m(msg("GenOffice for Mac requires a Mac window.")));
      const active = await launchEdition("genoffice");
      if (!active) throw new Error(m(msg("Install GenOffice first.")));
      if (active.preview)
        throw new Error(m(msg("Keep or discard your GenOffice changes before opening the app.")));
      tileNativeApp(owner, await genoffice.launch(active.dir), nativeExternalTile);
      return {};
    }
    if (
      action === "mailcraftLaunch" ||
      action === "mailcraftChooseMailbox" ||
      action === "mailcraftBringMail" ||
      action === "mailcraftPreviousMailbox"
    ) {
      const { m } = await import("../i18n/messages.ts");
      if (!mailcraft || !owner) throw new Error(m(msg("MailCraft for Mac requires a Mac window.")));
      if (action === "mailcraftPreviousMailbox" && !mailboxId)
        return { mailcraftCopies: await mailcraft.listMailboxes() };
      const active = await launchEdition("mailcraft");
      if (!active) throw new Error(m(msg("Install MailCraft first.")));
      if (active.preview)
        throw new Error(m(msg("Keep or discard your MailCraft changes before opening the app.")));
      const choose = async () => {
        const { BrowserWindow, dialog } = await import("electron");
        const parent = BrowserWindow.fromWebContents(owner);
        if (!parent) return;
        const result = await dialog.showOpenDialog(parent, {
          properties: ["openFile"],
          filters: [{ name: "MailCraft", extensions: ["mailcraft"] }],
        });
        return result.canceled ? undefined : result.filePaths[0];
      };
      const pid = await mailcraft.launch(
        active.dir,
        action === "mailcraftBringMail"
          ? {
              readBrowser: async () => {
                const { webContents } = await import("electron");
                return readBrowserMailbox(owner.mainFrame.frames, origin, () =>
                  webContents
                    .getAllWebContents()
                    .filter(
                      (contents) => !contents.isDestroyed() && contents.session === owner.session,
                    )
                    .flatMap((contents) => contents.mainFrame.framesInSubtree),
                );
              },
            }
          : action === "mailcraftChooseMailbox"
            ? choose
            : action === "mailcraftPreviousMailbox"
              ? mailboxId
              : undefined,
        () =>
          showSetupDialog(
            {
              type: "question",
              message: m(msg("Use a copy of this mailbox instead?")),
              detail: m(msg("Your current mailbox will be kept on this Mac.")),
              buttons: [m(msg("Use copy")), m(msg("Cancel"))],
              defaultId: 1,
              cancelId: 1,
            },
            owner,
          ),
      );
      if (pid) tileNativeApp(owner, pid, nativeExternalTile);
      return {
        mailcraftRunning: !!pid,
        ...(await mailcraft.mailboxStatus()),
      };
    }
    if (action === "appflowyLaunch") {
      const launched = await appflowy.launch(
        enabled === undefined ? undefined : { assistantEnabled: enabled },
      );
      tileNativeApp(owner, "AppFlowy");
      return { appflowy: launched };
    }
    if (action === "appflowyLaunchPreview")
      return { appflowy: await appflowy.launch({ preview: true }) };
    if (action === "appflowySetMentions")
      return { appflowy: await appflowy.setMentions(enabled === true) };
    if (action === "appflowySetMarkdown")
      return { appflowy: await appflowy.setMarkdown(enabled === true) };
    if (action === "appflowySetAssistant")
      return { appflowy: await appflowy.setAssistant(enabled === true) };
    if (action === "appflowyAction") {
      if (!appflowyAction) throw new Error("Choose an AppFlowy action.");
      return { appflowyResult: await appflowy.action(appflowyAction, appflowyParams) };
    }
    if (action === "appflowyRemoveLegacy")
      return withLocalModWork(async () => ({ appflowy: await appflowy.removeLegacy() }));
    if (action === "appflowyRemove") {
      return withLocalModWork(async () => {
        await appflowy.remove();
        await appflowySource.remove();
        return { appflowy: await appflowy.status() };
      });
    }
    if (action === "appflowySourceStatus") return { appflowySource: await appflowySource.status() };
    if (action === "appflowySourcePrepare")
      return localSetup(
        appflowySource.prepare,
        (plan) => confirmEditorSetup(plan, owner, warnings.signal),
        async () => ({ appflowySource: await appflowySource.status() }),
      ).then(setupResult);
    if (action === "appflowySourceReview") return { patch: await appflowySource.diff() };
    if (action === "appflowySourcePreview") {
      // An empty reviewed patch is a build of the pinned source with no edits.
      if (reviewedPatch === undefined) throw new Error("Review the changes before building.");
      await appflowySource.preview(reviewedPatch);
      return { appflowySource: await appflowySource.status() };
    }
    if (action === "appflowySourceSave") {
      await appflowySource.save();
      return { appflowySource: await appflowySource.status() };
    }
    if (action === "appflowySourceDiscard") {
      await appflowySource.discard(reviewedPatch);
      return { appflowySource: await appflowySource.status() };
    }
    if (action === "appflowySourceRollback") {
      await appflowySource.rollback();
      return { appflowySource: await appflowySource.status() };
    }
    if (action === "mailspringStatus") return { mailspring: await mailspring.status() };
    if (action === "mailspringInstall") return { mailspring: await mailspring.install() };
    if (action === "mailspringLaunch")
      return {
        mailspring: await mailspring.launch(enabled === undefined ? {} : { modEnabled: enabled }),
      };
    if (action === "mailspringSetMod")
      return {
        mailspring: await mailspring.setMod(
          enabled === true,
          modId === "mailspring-split-inbox" ||
            modId === "mailspring-smart-followups" ||
            modId === "mailspring-check-recipients"
            ? modId
            : "keyboard-triage",
        ),
      };
    if (action === "mailspringSetAgents")
      return { mailspring: await mailspring.setAgents(enabled === true) };
    if (action === "mailspringRevertSource") return { mailspring: await mailspring.revertSource() };
    if (action === "mailspringRevealSource") {
      const { shell } = await import("electron");
      if (await shell.openPath(mailspring.sourceDir))
        throw new Error("Could not open the source folder.");
      return { mailspring: await mailspring.status() };
    }
    if (action === "mailspringRemove")
      return { mailspring: await mailspring.remove({ deleteData: enabled === true }) };
    if (action === "dbeaverStatus") return { dbeaver: await dbeaver.status() };
    if (action === "dbeaverInstall") return { dbeaver: await dbeaver.install() };
    if (action === "dbeaverLaunch") {
      const launched = await dbeaver.launch(
        enabled === undefined ? undefined : { assistantEnabled: enabled },
      );
      tileNativeApp(owner, "DBeaver");
      return { dbeaver: launched };
    }
    if (action === "dbeaverLaunchPreview")
      return { dbeaver: await dbeaver.launch({ preview: true }) };
    if (action === "dbeaverSetAssistant")
      return { dbeaver: await dbeaver.setAssistant(enabled === true) };
    if (action === "dbeaverSetCompare")
      return { dbeaver: await dbeaver.setCompare(enabled === true) };
    if (action === "dbeaverSetMermaid")
      return { dbeaver: await dbeaver.setMermaid(enabled === true) };
    if (action === "dbeaverSetStudio")
      return { dbeaver: await dbeaver.setStudio(enabled === true) };
    if (action === "dbeaverAction") {
      if (!dbeaverAction) throw new Error("Choose a DBeaver action.");
      return { dbeaverResult: await dbeaver.action(dbeaverAction, dbeaverParams) };
    }
    if (action === "dbeaverRemove") {
      return withLocalModWork(async () => {
        await dbeaver.remove();
        await dbeaverSource.remove();
        return { dbeaver: await dbeaver.status() };
      });
    }
    if (action === "dbeaverSourceStatus") return { dbeaverSource: await dbeaverSource.status() };
    if (action === "dbeaverSourcePrepare")
      return localSetup(
        dbeaverSource.prepare,
        (plan) => confirmEditorSetup(plan, owner, warnings.signal),
        async () => ({ dbeaverSource: await dbeaverSource.status() }),
      ).then(setupResult);
    if (action === "dbeaverSourceReview") return { patch: await dbeaverSource.diff() };
    if (action === "dbeaverSourcePreview") {
      if (!reviewedPatch) throw new Error("Review the changes before building.");
      await dbeaverSource.preview(reviewedPatch);
      return { dbeaverSource: await dbeaverSource.status() };
    }
    if (action === "dbeaverSourceSave") {
      await dbeaverSource.save();
      return { dbeaverSource: await dbeaverSource.status() };
    }
    if (action === "dbeaverSourceDiscard") {
      await dbeaverSource.discard(reviewedPatch);
      return { dbeaverSource: await dbeaverSource.status() };
    }
    if (action === "dbeaverSourceRollback") {
      await dbeaverSource.rollback();
      return { dbeaverSource: await dbeaverSource.status() };
    }
    if (
      action === "nativeReloadStatus" ||
      action === "nativeReload" ||
      action === "nativeReloadAuto"
    ) {
      if (!id) throw new Error("Choose a supported native app.");
      if (action === "nativeReloadStatus")
        return { nativeReload: await nativeAppReload.status(id) };
      if (action === "nativeReloadAuto") {
        return { nativeReload: await nativeAppReload.setAutoReload(id, enabled === true) };
      }
      return {
        nativeReload: await nativeAppReload.reload(id, owner, { background: background === true }),
      };
    }
    if (action === "nativeExternalConsumeGhosttyDraft") {
      if (
        !owner ||
        owner.isDestroyed() ||
        owner.getType() !== "window" ||
        !slug ||
        id !== "ghostty"
      )
        throw new Error("Invalid terminal draft request.");
      const result = await consumeGhosttyDraft(nativeExternalApps.profileDir("ghostty"), slug);
      return { ghosttyPrompt: result.ok ? result.draft.prompt : null };
    }
    if (action === "nativeExternalHandySnippets") {
      return {
        liveSnippets: await nativeExternalApps.handyLiveSnippets({ snippets, on: enabled }),
      };
    }
    if (
      action === "nativeExternalStatus" ||
      action === "nativeExternalInstall" ||
      action === "nativeExternalLaunch" ||
      action === "nativeExternalSetMod" ||
      action === "nativeExternalPrepareEdit" ||
      action === "nativeExternalRollbackEdit" ||
      action === "nativeExternalRemove"
    ) {
      if (!id || !isNativeExternalAppId(id)) throw new Error("Choose a supported native app.");
      if (action === "nativeExternalStatus") {
        return { nativeExternal: await nativeExternalApps.status(id) };
      }
      if (action === "nativeExternalInstall") {
        if (owner && !owner.isDestroyed()) requesters.set(id, owner);
        try {
          if (
            id === "meetily" &&
            (!owner || owner.isDestroyed() || owner.getType() !== "window" || consented !== true)
          )
            throw new Error("Confirm the local model download in the Meetily Get window.");
          if (id === "meetily" || id === "openwhispr") {
            if (disposed || !owner || !requestId) throw new Error("Missing app download request.");
            return await gets.run(id, requestId, owner, async (signal, publish) => ({
              nativeExternal: await nativeExternalApps.install(
                id,
                id === "meetily",
                signal,
                publish,
                repairOnly === true,
              ),
            }));
          }
          if (id === "compositor" && consented === true) {
            if (!owner || owner.isDestroyed() || owner.getType() !== "window")
              throw new Error("Confirm the update in the Compositor window.");
            return { nativeExternal: await nativeExternalApps.updateCompositor() };
          }
          return { nativeExternal: await nativeExternalApps.install(id) };
        } finally {
          requesters.delete(id);
        }
      }
      if (action === "nativeExternalLaunch") {
        const sender =
          id === "meetily" && owner && !owner.isDestroyed() && owner.getType() === "window"
            ? { window: owner, frame: owner.mainFrame }
            : undefined;
        if (id === "meetily" && !sender) throw new Error("Reopen Meetily from this window.");
        let nativeExternal;
        try {
          nativeExternal = await nativeExternalApps.launch(id);
        } catch (error) {
          if (id === "meetily" && isMeetilyModelsRequired(error))
            return { meetilyRepairRequired: true };
          throw error;
        }
        if (sender) {
          if (
            disposed ||
            sender.window.isDestroyed() ||
            sender.window.mainFrame !== sender.frame ||
            !nativeExternal.running ||
            !nativeExternal.verified ||
            nativeExternal.source !== "managed"
          )
            throw new Error("Meetily did not open in its private profile.");
          meetingOwner = sender;
        }
        // Records the fingerprint of what just launched, so later edits read as changes to reload.
        await nativeAppReload.status(id).catch(() => undefined);
        const pid = await nativeExternalApps.runningPid(id);
        const placed =
          pid && !isMltEditor(id) && !isCatalogNativeExternalAppId(id)
            ? tileNativeApp(owner, pid, nativeExternalTile)
            : undefined;
        if (front === true) showOpenedApp(owner, id, placed);
        return { nativeExternal };
      }
      if (action === "nativeExternalSetMod") {
        if (!slug) throw new Error("Choose a mod to update.");
        return { nativeExternal: await nativeExternalApps.setMod(id, slug, enabled === true) };
      }
      if (action === "nativeExternalPrepareEdit") {
        const session = await nativeExternalApps.prepareEdit(id);
        return {
          nativeExternal: session.status,
          workspace: session.workspace,
          prompt: session.prompt,
        };
      }
      if (action === "nativeExternalRollbackEdit") {
        return {
          nativeExternal: await nativeExternalApps.rollbackEdit(id, profileEditId ?? "legacy"),
        };
      }
      if (id === "meetily") meetingOwner = undefined;
      return { nativeExternal: await nativeExternalApps.remove(id) };
    }
    if (action === "modWithdraw") {
      if (!owner || owner.isDestroyed() || !reviewedDigest || !receiptId)
        throw new Error("Review the current submission before withdrawing.");
      return { receipt: await modReview.withdraw(reviewedDigest, receiptId) };
    }
    if (action === "modDirectory") {
      const { managed, linkedMods } = await modReview.directory();
      return {
        publicMods: managed.map((row) => ({ ...row, digest: proposalHash(row) })),
        linkedMods,
      };
    }
    if (action === "modRefresh") return { modsChanged: await liveMods.refresh() };
    if (action === "modCheck") {
      if (!id || reviewedPatch === undefined)
        throw new Error("Review the changes before building.");
      const origin = await safety.pending(id);
      if (!origin) throw new Error("Add this mod again.");
      const found = await safety.check(reviewedPatch, origin);
      return { safety: { warnings: found.warnings, hosts: found.hosts, files: found.files } };
    }
    if (action === "modFitSource") {
      if (!id || !owner || owner.isDestroyed() || !reviewedDigest)
        throw new Error("Refresh Apps & Mods.");
      const { mod, origin } = await chosenCommunityMod(id);
      await safety.check(mod.patch, origin);
      const paths = extractPatchFiles(mod.app, mod.patch);
      if (!paths) throw new Error("This mod changes files outside the app's source folders.");
      // The failed clean apply already prepared this source.
      const workspace = await NodeFS.promises.realpath(
        id === "t3" ? await editions.prepare() : await editorEditions.prepare(id),
      );
      const files: { path: string; content: string }[] = [];
      let size = mod.patch.length;
      for (const path of paths) {
        const file = NodePath.join(workspace, path);
        const real = await NodeFS.promises.realpath(file).catch(() => undefined);
        // A new file has no current content. A link could point at something private.
        if (real === undefined) continue;
        if (real !== file) throw new Error("This mod can’t be adapted to your copy.");
        const content = await NodeFS.promises.readFile(file, "utf8");
        size += content.length;
        if (size > 180_000) throw new Error("This mod is too large to adapt to your version.");
        files.push({ path, content });
      }
      return { fitSource: { patch: mod.patch, files } };
    }
    if (action === "modTrialBlocked") {
      if (!id) throw new Error("Choose an app.");
      const pending = await safety.pending(id);
      if (!pending || (trialId && !editorEditions.previewActive(id)))
        return { blocked: false, ...(trialId && { trialEnded: true }) };
      try {
        await safety.assertInstalledAllowed([pending]);
        return { blocked: false };
      } catch (error) {
        if (isBlockedMod(error)) return { blocked: true };
        throw error;
      }
    }
    if (action === "modRevoked")
      return {
        revoked: (await revokedMods(id)).map((item) =>
          item.app === "mailcraft-browser" ? { ...item, app: "mailcraft", browser: true } : item,
        ),
      };
    if (
      action === "productionBuild" ||
      action === "standaloneOpen" ||
      action === "standaloneInstall" ||
      action === "reopenT3" ||
      action === "editorUpgrade" ||
      action === "editorInstall"
    )
      await checkSavedMods(id ?? "t3");
    if ((action === "editorRollback" || action === "rollback") && reviewedDigest) {
      const app = action === "rollback" ? "t3" : id;
      const blocked = await revokedMods(app);
      if (app === "mailcraft" && browserMail && checkpointId === "original") {
        if (
          !blocked.some((item) => item.app === "mailcraft-browser" && item.sha === reviewedDigest)
        )
          throw new Error("The saved version changed. Refresh Apps & Mods.");
        await browserMail.ensureTools(app, (plan) => confirmEditorSetup(plan, owner));
        const restored = await browserMail.restoreCheckpoint(app, "original");
        return firstDocument.get(app) === "blocked"
          ? { ...restored, blockedBeforeOpen: true }
          : restored;
      }
      if (
        app === "mailcraft" &&
        browserMail &&
        blocked.some(
          (item) => item.app === "mailcraft-browser" && item.latest && item.sha === reviewedDigest,
        )
      ) {
        const before = await currentEdition("mailcraft-browser");
        const result = await browserMail.rollback(app);
        await afterRollback("mailcraft-browser", before);
        return result;
      }
      if (!blocked.some((item) => item.app === app && item.latest && item.sha === reviewedDigest))
        throw new Error("The saved version changed. Refresh Apps & Mods.");
    }
    if (action === "modReport") {
      if (!repo || !revision || !reason?.trim())
        throw new Error("Say what is wrong with this mod.");
      await safety.report(repo, revision, reason.trim(), receiptId);
      return {};
    }
    if (action === "modUrlPreview") {
      if (!modUrl) throw new Error("Paste a GitHub link to a mod.");
      return await previewOrFullSource(
        async () => {
          const preview = await previewGitHubMod(modUrl);
          await safety.checkRevoked(preview.mod.patch, originOf(preview.mod, preview.source));
          return preview;
        },
        () => fullSource.fromLink(modUrl),
      );
    }
    if (action === "modFilePreview") {
      if (!owner || owner.isDestroyed()) throw new Error("Open Apps & Mods and try again.");
      const { dialog } = await import("electron");
      const picked = await dialog.showOpenDialog({
        properties: ["openFile", "noResolveAliases"],
        filters: [{ name: "Mod ZIP", extensions: ["zip"] }],
      });
      const file = picked.canceled ? undefined : picked.filePaths[0];
      if (!file) return {};
      const stat = await NodeFS.promises.lstat(file);
      if (!stat.isFile() || stat.size > 4 * 1024 * 1024)
        throw new Error("Choose a mod ZIP made by an-mod share.");
      const bytes = await NodeFS.promises.readFile(file);
      return await previewOrFullSource(
        async () => {
          const preview = previewModZip(bytes);
          openedMods.set(preview.digest, preview);
          return preview;
        },
        () => fullSource.fromZip(bytes),
      );
    }
    if (action === "modFullSourceRun") {
      if (windows) return unavailableOnWindows();
      if (!owner || owner.isDestroyed() || !reviewedDigest)
        throw new Error("Review this mod again.");
      const result = await fullSource.run(
        reviewedDigest,
        async (review) => {
          const { m } = await import("../i18n/messages.ts");
          transferSignal?.throwIfAborted();
          const account = review.source.repo.split("/")[0];
          return showSetupDialog(
            {
              type: "warning",
              message: m(msg`Install and open “${{ title: review.title }}”?`),
              detail: [
                account
                  ? m(
                      msg`Only install if you trust @${{ account }}. This code hasn’t been independently reviewed. Community code can change any part of the app. It could read your files, run commands or send data over the internet.`,
                    )
                  : m(
                      msg`Only install if you trust the person who shared this file. This code hasn’t been independently reviewed. It could read your files, run commands or send data over the internet.`,
                    ),
                m(
                  msg`The app comes from ${{ repo: review.repo + "@" + review.appRevision.slice(0, 12) }}. Continue only if you trust the app and the mod. Setup can install packages and run the app on your computer.`,
                ),
              ].join("\n\n"),
              buttons: [m(msg("Continue")), m(msg("Cancel"))],
              defaultId: 1,
              cancelId: 1,
            },
            owner,
            transferSignal,
          ).then(
            (approved) => approved && !disposed && !owner.isDestroyed() && !transferSignal?.aborted,
          );
        },
        transferSignal ? { signal: transferSignal } : undefined,
      );
      transferSignal?.throwIfAborted();
      // An app with nothing to run is shown as the folder it really is, never as installed.
      if (result.outcome === "source") {
        const { shell } = await import("electron");
        shell.showItemInFolder(result.folder);
      }
      return { fullSourceRun: result };
    }
    if (action === "modDownload") {
      const entry = (await modReview.list()).find((row) => proposalHash(row) === reviewedDigest);
      if (!entry || !owner || owner.isDestroyed())
        throw new Error("Refresh Apps & Mods before downloading.");
      return { downloaded: await editorFiles.exportFile(entry.mod.app, entry.mod) };
    }
    if (
      action === "teamSubmit" ||
      action === "modProposal" ||
      action === "modExportZip" ||
      action === "modSubmit" ||
      action === "modPublish"
    ) {
      if (!id || !expectedWorkspace || !(id === "t3" ? t3Supported : editorEditions.supported(id)))
        throw new Error("Open the app's source chat.");
      if (id === "t3") await editions.diff(expectedWorkspace);
      else await editorEditions.diff(id, expectedWorkspace);
      const editorBase = id === "t3" ? undefined : await editorEditions.base(id);
      // An app can change its bundled patches without changing its version number.
      // Keep edits, exports and submissions subject to the original verification.
      if (action === "modProposal" && !listingEdit && editorBase?.matchesSpec === false)
        return { updatePending: true };
      const pin = id === "t3" ? base : editorBase?.specRevision;
      if (!pin) throw new Error("Open a supported version.");
      if (
        listingEdit &&
        (action !== "modProposal" || !owner || owner.isDestroyed() || !reviewedDigest)
      )
        throw new Error("Open the listing before editing.");
      // Taken before the read, so a change made during it still counts as newer.
      const read =
        action === "modProposal" && !listingEdit
          ? await modListingStamp(expectedWorkspace)
          : undefined;
      const checked = await readModProposal(
        expectedWorkspace,
        id,
        pin,
        listingEdit && reviewedDigest ? { ...listingEdit, reviewedDigest } : undefined,
        selectedChange,
        action === "modProposal" && !listingEdit ? "preview" : "complete",
        reviewedDigest,
      );
      if (!checked) throw new Error("Ask your agent to prepare the change as a mod first.");
      const { includedChanges, ...proposal } = checked;
      if (proposal.missingScreenshots)
        return {
          ...(read?.stamp && { proposalStamp: read.stamp }),
          incompleteMod: {
            listing: proposal.listing,
            missingScreenshots: proposal.missingScreenshots,
          },
        };
      const digest = proposalHash(proposal);
      if (action === "modProposal") {
        const { stamp } = read ?? (await modListingStamp(expectedWorkspace));
        const status = await reviewStatus(
          transport,
          () => modReview.status(proposal),
          includeDestination,
          root,
          PERSONAL_MODS_REPO,
          undefined,
          true,
        );
        const ownerLogin = status.destination?.repo?.split("/")[0];
        const bundle = canonicalModBundle(
          proposal,
          digest,
          ownerLogin ? { author: ownerLogin } : {},
        );
        return {
          modDraft: proposal,
          ...(includedChanges && { includedChanges }),
          ...(stamp && { proposalStamp: stamp }),
          proposalDigest: digest,
          modBundle: { id: bundle.id, path: bundle.path, files: bundle.files },
          // The draft is local. A review status that cannot be read must not hide it.
          ...status,
          ...(status.destination
            ? { destination: { ...status.destination, path: bundle.path } }
            : {}),
        };
      }
      if (!owner || owner.isDestroyed() || !reviewedDigest)
        throw new Error(
          action === "modExportZip"
            ? "Review the mod before exporting."
            : "Review the mod before publishing.",
        );
      if (action === "modExportZip") {
        const ownerLogin = repo?.split("/")[0];
        const result = await exportModZip(
          proposal,
          reviewedDigest,
          undefined,
          ownerLogin ? { author: ownerLogin } : undefined,
        );
        return { exported: result.exported, ...(result.file ? { path: result.file } : {}) };
      }
      if (action === "teamSubmit") {
        const readyToShare =
          id === "t3"
            ? !(await editions.status()).updatePending
            : Boolean(editorBase?.hasSavedEdition && editorBase.matchesSpec);
        if (!readyToShare || digest !== reviewedDigest)
          throw new Error("The saved mod changed. Open Share mod again.");
        const { service, preview } = teamFor(teamEnv);
        if (!service) throw new TeamModError("unavailable");
        return submitTeam(service, preview, id as SourceModAppId, proposal.mod, proposal.listing);
      }
      if (!account || digest !== reviewedDigest)
        throw new Error("Review the mod and account again.");
      await storeAccount(transport, account);
      if (action === "modPublish") {
        if (!repo) throw new Error("Review the GitHub destination again.");
        const target = {
          account,
          repo,
          ...(receiptId ? { receiptId } : {}),
          ...(modPath ? { path: modPath } : {}),
        };
        return {
          receipt: await modReview.publish(
            proposal,
            reviewedDigest,
            () =>
              publishModRepository(proposal, reviewedDigest, undefined, {
                repo,
                ...(modPath ? { path: modPath } : {}),
              }),
            target,
          ),
        };
      }
      return { receipt: await modReview.submit(proposal, reviewedDigest, account) };
    }
    if (action === "communityReport") {
      if (!id || !revision || !reason?.trim()) throw new Error("Say what is wrong with this app.");
      await community.report(id, revision, reason.trim());
      return {};
    }
    if (action === "communityList") return { listings: await community.list() };
    async function confirmSkippedRevocationCheck(context: GitHubRevocationSkipContext) {
      const { m } = await import("../i18n/messages.ts");
      if (disposed || !owner || owner.isDestroyed() || transferSignal?.aborted) return false;
      const approved = await showSetupDialog(
        {
          type: "warning",
          message: m(msg("Continue without the latest safety check?")),
          detail: [
            context.repo + "@" + context.revision.slice(0, 12),
            context.usedCache
              ? m(
                  msg(
                    "We checked a saved list of blocked apps. Recent removals may be missing. Continue only if you trust this source.",
                  ),
                )
              : m(
                  msg(
                    "We couldn’t check whether this app has been blocked. Continue only if you trust this source.",
                  ),
                ),
          ].join("\n\n"),
          buttons: [m(msg("Continue")), m(msg("Cancel"))],
          defaultId: 1,
          cancelId: 1,
        },
        owner,
        transferSignal,
      );
      return approved && !disposed && !owner.isDestroyed() && !transferSignal?.aborted;
    }
    if (action === "githubImport") {
      if (!repo) throw new Error("Choose a GitHub repository.");
      async function confirmInstall(target: {
        repo: string;
        owner: string;
        name: string;
        revision: string;
      }) {
        const { m } = await import("../i18n/messages.ts");
        if (!owner || disposed || owner.isDestroyed() || transferSignal?.aborted) return false;
        const approved = await showSetupDialog(
          {
            type: "warning",
            message: m(msg`Install “${{ name: target.name }}” from GitHub?`),
            detail: [
              target.repo + "@" + target.revision.slice(0, 12),
              m(
                msg`Only install if you trust @${{ account: target.owner }}. This code hasn’t been independently reviewed. Community code can change any part of the app. It could read your files, run commands or send data over the internet.`,
              ),
              m(msg`Setup can install packages and run the app on your computer.`),
            ].join("\n\n"),
            buttons: [m(msg("Continue")), m(msg("Cancel"))],
            defaultId: 1,
            cancelId: 1,
          },
          owner,
          transferSignal,
        );
        return approved && !disposed && !owner.isDestroyed() && !transferSignal?.aborted;
      }
      try {
        const imported = await github.importRepo(repo, revision, {
          ...(buildThread && { installThread: buildThread }),
          confirmInstall: async (target) => {
            if (revision && !target.isPrivate)
              await verifyPublicGitHubRevision(
                fetchStoreDownload,
                target.owner,
                target.name,
                target.revision,
                transferSignal ? { signal: transferSignal } : undefined,
              );
            return confirmInstall(target);
          },
          confirmSkippedRevocationCheck,
        });
        transferSignal?.throwIfAborted();
        return imported;
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError")
          return { cancelled: true };
        if (
          !(error instanceof Error) ||
          !("code" in error) ||
          error.code !== "native-app" ||
          !("revision" in error) ||
          typeof error.revision !== "string" ||
          !owner ||
          owner.isDestroyed()
        )
          throw error;
        transferSignal?.throwIfAborted();
        if (windows) return unavailableOnWindows();
        const result = await communityAppCli.install(repo, {
          ...(transferSignal && { signal: transferSignal }),
          revision: error.revision,
          confirm: confirmInstall,
        });
        transferSignal?.throwIfAborted();
        if (result.outcome === "source") {
          const { shell } = await import("electron");
          shell.showItemInFolder(result.folder);
        }
        return { communityAppCliRun: result };
      }
    }
    if (action === "githubUpdate" || action === "githubStatus" || action.startsWith("community")) {
      if (!id) throw new Error("Choose a saved app.");
      if (action === "githubStatus") return { github: await github.metadata(id) };
      if (action === "githubUpdate")
        return github
          .prepareUpdate(id, { confirmSkippedRevocationCheck })
          .catch((error: unknown) => {
            if (error instanceof DOMException && error.name === "AbortError")
              return { cancelled: true };
            throw error;
          });
      await apps.open(id);
      const imported = await github.metadata(id);
      if (imported?.isPrivate) throw new Error("Private apps cannot be listed.");
      if (action === "communityStamp") {
        // Imported builds can rewrite listing assets during ordinary edits.
        // Keep their listing behind the explicit Publish action.
        if (imported) return { proposalStamp: "" };
        const dir = await apps.workspace(id);
        return {
          proposalStamp: (
            await proposalStamp(dir, [
              "listing.json",
              "app.yaml",
              "icon.png",
              "tile-1.png",
              "tile-2.png",
            ])
          ).stamp,
        };
      }
      if (action === "communityPreview") {
        await checkListing(await apps.workspace(id));
        const listing = await community.preview(id);
        const { digest: proposalDigest, body } = await drafts.snapshot(id, listing);
        return {
          listing,
          proposalDigest,
          files: body?.files.map((file) => file.path),
          ...(await reviewStatus(
            transport,
            () => drafts.status(proposalDigest),
            includeDestination,
            root,
            slugify(listing.name),
            listing.repo,
          )),
        };
      }
      if (action === "communityPublish" || action === "communityDraft") {
        if (!owner || owner.isDestroyed()) throw new Error("Open the app to publish.");
        if (!reviewedDigest) throw new Error("Review the listing before submitting.");
        const listing = await community.preview(id);
        if (!account) throw new Error("Review your Apps & Mods account again.");
        await storeAccount(transport, account);
        if (action === "communityDraft")
          return { receipt: await drafts.submit(id, listing, reviewedDigest, account) };
        if (!repo || (!listing.repo && !receiptId))
          throw new Error("Review the GitHub destination again.");
        await drafts.verify(id, listing, reviewedDigest, receiptId);
        const destination = listing.repo ?? (await githubDestination(slugify(listing.name), root));
        if (repo !== destination)
          throw new Error("The GitHub account changed. Review the listing again.");
        const submission = await community.publish(id, undefined, { account, repo });
        await drafts.published(
          reviewedDigest,
          submission.repo,
          !!listing.repo,
          submission.status,
          submission.revision,
        );
        return { submission };
      }
      if (action === "communityGenerate")
        return {
          workspace: await apps.workspace(id),
          prompt: communityAppListingPrompt,
        };
    }
    if (
      action === "localWebMods" ||
      action === "localWebHealth" ||
      action === "localWebSetMod" ||
      action === "localWebRemove"
    ) {
      if (macToolsSupported && id === "plannotator") {
        if (action === "localWebMods") return { localWebMods: await reviewApp.mods() };
        if (action === "localWebSetMod") {
          if (!modId || typeof enabled !== "boolean")
            throw new Error("Choose a mod and an enabled state.");
          await reviewApp.setMod(modId, enabled);
          return { localWebMods: await reviewApp.mods() };
        }
        if (action === "localWebHealth") return { localWebHealth: await review.health() };
        if (action !== "localWebRemove") throw new Error("Unsupported request.");
        await review.close();
        await review.remove();
        return {};
      }
      if (developerToolsSupported && isDeveloperToolAppId(id)) {
        if (action === "localWebMods") return { localWebMods: await developerTools.mods(id) };
        if (action === "localWebSetMod") {
          if (!modId || typeof enabled !== "boolean")
            throw new Error("Choose a mod and an enabled state.");
          return { localWebMods: await developerTools.setMod(id, modId, enabled) };
        }
        // Reads never reach the removal below.
        if (action === "localWebHealth") return { localWebHealth: "unknown" as const };
        if (action !== "localWebRemove") throw new Error("Unsupported request.");
        const tool = developerTools.tabs.get(id)!;
        await tool.close();
        await tool.remove();
        return {};
      }
      return localWeb.handle(action, id, modId, enabled);
    }
    if (action === "developerToolRemove" && developerToolsSupported && isDeveloperToolAppId(id)) {
      const tool = developerTools.tabs.get(id)!;
      await tool.close();
      await tool.remove();
      return {};
    }
    if (isLocalWebEditAction(id, action))
      return localWeb.edit(action, id, { workspace: expectedWorkspace, reviewedPatch });
    if (action === "localVerify") {
      if (!expectedWorkspace) throw new Error("Missing local app workspace.");
      const localId = await apps.findByWorkspace(expectedWorkspace);
      if (!localId || (background && id !== localId))
        throw new Error("No local app matches this workspace.");
      await github.assertAllowed(localId, true);
      const verification = await verifyLocalApp({ apps, id: localId, waitMs, background });
      const caps =
        background &&
        verification.previewUrl &&
        (await apps.capabilities(localId, verification.previewUrl));
      return { verification, ...(caps && caps.downloads ? { downloads: true } : {}) };
    }
    if (action === "create") return apps.create();
    if (action === "localList") {
      const [projects, installed] = await Promise.all([apps.list(), cli.list().catch(() => [])]);
      return { apps: [...projects, ...installed] };
    }
    if (action === "cliOpen" || action === "cliRemoveMod") {
      if (!id || !owner || owner.isDestroyed()) throw new Error("Choose an installed app.");
      const remove = action === "cliRemoveMod";
      const confirm = async (name: string, folder: string) => {
        const { m } = await import("../i18n/messages.ts");
        const detail = remove
          ? m(
              msg(
                "This changes the mod stack and may run project code. Only continue if you trust this folder.",
              ),
            )
          : m(msg("This runs project code on your Mac. Only open it if you trust this folder."));
        const approved = await showSetupDialog(
          {
            type: "question",
            message: remove
              ? m(msg`Remove ${{ mods: ids?.join(", ") ?? "" }} from ${{ name }} with an-mod?`)
              : m(msg`Open ${{ name }} with an-mod?`),
            detail: detail + "\n\n" + folder,
            buttons: [remove ? m(msg("Remove")) : m(msg("Open")), m(msg("Cancel"))],
            defaultId: 1,
            cancelId: 1,
          },
          owner,
        );
        return approved && !disposed && !owner.isDestroyed();
      };
      return remove
        ? { applied: await cli.remove(id, ids ?? [], confirm) }
        : { opened: await cli.open(id, confirm) };
    }
    if (action === "localImport") {
      const folder = await chooseFolder("Import app", "Import", owner);
      return folder ? apps.create(folder) : {};
    }
    if (action.startsWith("local")) {
      if (!id) throw new Error("Choose a local app.");
      switch (action) {
        case "localDraftState":
          return apps.draftState(id);
        case "localStartBuild":
          if (!buildThread) throw new Error("Missing app conversation.");
          await apps.startBuild(id, buildThread);
          break;
        case "localRename":
          await apps.rename(id, displayName ?? "");
          break;
        case "localExport": {
          const parent = await chooseFolder("Export app", "Export here", owner, true);
          return parent ? { path: await apps.export(id, parent) } : {};
        }
        case "localWorkspace":
          return { workspace: await apps.workspace(id) };
        case "localOpen": {
          await github.assertAllowed(id, false);
          const url = await apps.open(id);
          const caps = await apps.capabilities(id, "saved");
          await usage.opened(id).catch(() => {});
          return {
            url,
            ...(caps?.crossOriginIsolated ? { crossOriginIsolated: true } : {}),
            ...(caps?.downloads ? { downloads: true } : {}),
          };
        }
        case "localCheckImport":
          await github.assertAllowed(id, true);
          return {};
        case "localOpenPreview":
        case "localPreview": {
          await github.assertAllowed(id, true);
          const url =
            action === "localOpenPreview" ? await apps.openPreview(id) : await apps.preview(id);
          const caps = await apps.capabilities(id, "preview");
          return {
            url,
            ...(caps?.crossOriginIsolated ? { crossOriginIsolated: true } : {}),
            ...(caps?.downloads ? { downloads: true } : {}),
          };
        }
        case "localViewOpen": {
          if (!owner || owner.isDestroyed()) throw new Error("App window closed.");
          if (!reviewedUrl) throw new Error("Missing local app URL.");
          const parsedUrl = URL.parse(reviewedUrl);
          if (!parsedUrl || !parsedUrl.hostname.startsWith(`${id}-`)) {
            throw new Error("Invalid local app URL.");
          }
          const key = localViewKey(id, reviewedUrl);
          const isSaved = key === id;
          await github.assertDocumentAllowed(id, !isSaved);
          const head = await apps.serve(new Request(reviewedUrl, { method: "HEAD" }));
          if (!head.ok) throw new Error("Local app edition is unavailable.");
          const caps = await apps.capabilities(id, reviewedUrl);
          closeLocalAppView(key);
          const tab = createLocalAppView({
            url: reviewedUrl,
            serve: (request) => apps.serve(request, github.assertDocumentAllowed),
            capabilities: caps,
            ...(isSaved ? { storage: NodePath.join(root, "local-app-storage", id) } : {}),
          });
          const onGone = () => closeLocalAppView(key);
          owner.once("destroyed", onGone);
          owner.once("render-process-gone", onGone);
          owner.once("did-navigate", onGone);
          const entry: {
            owner: Electron.WebContents;
            url: string;
            tab: ReturnType<typeof createLocalAppView>;
            rect?: Electron.Rectangle | null;
            loaded?: boolean;
            cleanup: () => void;
          } = {
            owner,
            url: reviewedUrl,
            tab,
            cleanup: () => {
              owner.removeListener("destroyed", onGone);
              owner.removeListener("render-process-gone", onGone);
              owner.removeListener("did-navigate", onGone);
            },
          };
          localAppViews.set(key, entry);
          try {
            await tab.ready;
            if (localAppViews.get(key) !== entry) return {};
            await tab.view.webContents.loadURL(reviewedUrl);
            if (localAppViews.get(key) !== entry) return {};
            entry.loaded = true;
            if (entry.rect && !owner.isDestroyed()) {
              const window = Electron.BrowserWindow.fromWebContents(owner);
              if (window) tab.place(window, entry.rect);
            }
            return {
              url: reviewedUrl,
              ...(caps?.crossOriginIsolated ? { crossOriginIsolated: true } : {}),
            };
          } catch (error) {
            if (localAppViews.get(key) === entry) closeLocalAppView(key);
            throw error;
          }
        }
        case "localViewBounds": {
          if (!owner || owner.isDestroyed()) return {};
          const entry = localAppViews.get(reviewedUrl ? localViewKey(id, reviewedUrl) : id);
          if (!entry || entry.owner !== owner || (reviewedUrl && entry.url !== reviewedUrl)) {
            if (still) return {};
            if (rect) throw new Error("App is closed.");
            return {};
          }
          if (still) return { still: await pictureOf(captureLocalAppView(id, owner)) };
          entry.rect = rect ?? null;
          if (entry.loaded) {
            const window = entry.rect && Electron.BrowserWindow.fromWebContents(owner);
            if (window) entry.tab.place(window, entry.rect);
            else entry.tab.detach();
          }
          return {};
        }
        case "localViewClose": {
          if (reviewedUrl) {
            const key = localViewKey(id, reviewedUrl);
            if (localAppViews.get(key)?.url === reviewedUrl) closeLocalAppView(key);
          } else {
            closeLocalAppView(id + ":preview");
            closeLocalAppView(id);
          }
          break;
        }
        case "localSave":
          if (!reviewedUrl) throw new Error("Preview the app before saving.");
          return { changed: await github.save(id, reviewedUrl) };
        case "localDiscard":
          await github.discard(id);
          closeLocalAppView(id + ":preview");
          break;
        case "localRollback":
          closeLocalAppView(id + ":preview");
          closeLocalAppView(id);
          await github.rollback(id);
          break;
        case "localRemove":
          await apps.remove(id, draftOnly, buildThread, reviewedUrl);
          closeLocalAppView(id + ":preview");
          closeLocalAppView(id);
          break;
        default:
          throw new Error("Unknown app action.");
      }
      return {};
    }
    if (action.startsWith("style")) {
      if (!id || !release || installedVersion(id) !== release)
        throw new Error("Reopen the installed editor.");
      switch (action) {
        case "styleWorkspace":
          return { workspace: await styles.workspace(id, release) };
        case "stylePreview":
          return { css: await styles.preview(id, release) };
        case "styleSave":
          if (reviewedCss === undefined) throw new Error("Preview styles before saving.");
          await styles.save(id, release, reviewedCss);
          break;
        case "styleDraftDigest":
          return { draftDigest: await styles.draftDigest(id, release) };
        case "styleDiscard":
          if (reviewedCss === undefined && !reviewedDigest)
            throw new Error("Check the draft before discarding.");
          await styles.discard(id, release, reviewedCss, reviewedDigest);
          break;
        case "styleEnable":
          if (enabled === undefined) throw new Error("Choose a style setting.");
          await styles.enable(id, release, enabled);
          break;
        case "styleStatus":
          break;
        default:
          throw new Error("Unknown style action.");
      }
      return styles.status(id, release);
    }
    // A passive turn check must never enter Review's tool setup or approval flow.
    // The supplied path is only a guard against a stale chat, never a checkout to open.
    if (action === "sourceDraft") {
      if (!expectedWorkspace || !id || !(id === "t3" ? t3Supported : editorEditions.supported(id)))
        throw new Error("Source workspace unavailable.");
      const { patch, interruptedSave } =
        chatSave && id !== "t3"
          ? await editorEditions.draft(id, expectedWorkspace, chatSave.thread)
          : {
              patch:
                id === "t3"
                  ? await editions.diff(expectedWorkspace)
                  : await editorEditions.diff(id, expectedWorkspace),
              interruptedSave: false,
            };
      const { stamp, complete } = await modListingStamp(expectedWorkspace);
      return {
        ...(interruptedSave && { interruptedSave }),
        draftDigest: patch ? NodeCrypto.hash("sha256", patch) : "",
        ...(stamp
          ? {
              hasProposal: true,
              proposalStamp: stamp,
              ...(!complete && { proposalIncomplete: true }),
            }
          : {}),
      };
    }
    if (action.startsWith("editor") || (action === "productionBuild" && id !== "t3")) {
      if (!id || !editorEditions.supported(id))
        throw new Error("Source editing is not available for this editor.");
      let identityBlocked = false;
      // A refusal the user can act on, such as too little free space, reaches the UI as is.
      let setupError: string | undefined;
      const actionable = (error: unknown) => {
        if (
          error instanceof BuildDiskSpaceError ||
          error instanceof EditorPrerequisiteError ||
          (error instanceof ReviewedError && error.failure.kind === "mailcraft-running")
        )
          setupError = error.message;
        // GenOffice's tools are its first download, so say when the network is what failed.
        if (
          id === "genoffice" &&
          error instanceof Error &&
          /^(?:fetch failed|Could not download build tool \(\d{3}\)\.?)$/.test(error.message)
        )
          setupError = error.message;
      };
      const setupReply = (setupIssue: "cancelled" | "failed") => ({
        setupIssue,
        ...(setupError ? { setupError } : {}),
        blocked: identityBlocked ? ("identity" as const) : undefined,
        workspace: undefined,
      });
      async function setupEditor(
        cancel?: AbortSignal,
      ): Promise<"cancelled" | "failed" | undefined> {
        if (editorEditions.blocked(id!)) {
          identityBlocked = true;
          return "failed";
        }
        let cancelled = false;
        const setup = new AbortController();
        const signal = cancel ? AbortSignal.any([cancel, setup.signal]) : setup.signal;
        // Background checks cannot ask for approval or take over a pending question.
        const quiet = background && (action === "editorReview" || action === "editorPreview");
        if (!quiet) {
          if (approvals.has(id!)) return "cancelled";
          approvals.set(id!, setup);
        }
        try {
          if (
            isNative(id!) &&
            (action === "editorInstall" || action === "editorPreview" || action === "editorUpgrade")
          ) {
            if (quiet && !(await editorEditions.status(id!)).saved) return "cancelled";
            if (!quiet && !(await confirmFirstNativeBuild(id!, owner ?? shellWindow, signal)))
              return "cancelled";
          }
          const asked = owner ?? shellWindow;
          if (
            !quiet &&
            !(await appleToolsReady(id!, asked, signal, (run) => whileAsking(id!, asked, run)))
          )
            return "cancelled";
          await editorEditions.ensureTools(
            id!,
            async (plan) => {
              if (quiet) return false;
              // A Get, or a chat edit in Auto mode, already authorized it, so a built-in editor's
              // pinned, profile-local setup runs without asking, as a reviewed Get does.
              // Background installs and preparation still require confirmation.
              if (
                authorized &&
                !background &&
                (action === "editorInstall" || action === "editorPrepare") &&
                editorSourceById(plan.appId)
              ) {
                if (disposed || signal.aborted) return false;
                reportPreparing();
                return true;
              }
              const showApproval =
                !disposed &&
                owner &&
                (action === "editorInstall" || (action === "editorPrepare" && !requestId));
              await whileAsking(plan.appId, owner, async (asking) => {
                if (showApproval) asking();
                const approved = !disposed && (await confirmEditorSetup(plan, owner, signal));
                cancelled = !approved || disposed;
              });
              if (!cancelled) reportPreparing();
              return !cancelled;
            },
            signal,
          );
          return disposed ? "cancelled" : undefined;
        } catch (error) {
          actionable(error);
          return cancelled || signal.aborted ? "cancelled" : "failed";
        } finally {
          if (approvals.get(id!) === setup) approvals.delete(id!);
        }
      }
      async function prepareEditorSource() {
        const setupIssue = await setupEditor();
        if (setupIssue) return setupReply(setupIssue);
        reportPreparing();
        try {
          const workspace = await editorEditions.prepare(id!);
          return disposed ? { setupIssue: "cancelled" as const } : { workspace };
        } catch (error) {
          actionable(error);
          return { setupIssue: "failed" as const, ...(setupError ? { setupError } : {}) };
        }
      }
      const web = isNative(id!) ? undefined : artcraftCatalog.find((app) => app.id === id)?.web;
      const editionScheme = new URL(origin).protocol;
      async function withEditionUrl<T extends object>(reply: T) {
        // A blocked backup cannot run, but the person still needs status and recovery actions.
        if (action === "editorStatus")
          return editionUrl(reply).catch((error: unknown) => {
            if (isBlockedMod(error) || isModCheckUnavailable(error)) return reply;
            throw error;
          });
        return editionUrl(reply);
      }
      async function editionUrl<T extends object>(reply: T) {
        if (isNative(id!))
          return {
            ...reply,
            ...(id === "mailcraft" ? await mailcraft?.mailboxStatus() : {}),
            // Open can restore a missing Dock bundle. A status probe must not replace it.
            nativeReady:
              action === "editorStatus"
                ? await editorEditions.canLaunchNative(id!)
                : !!(await editorEditions.activeDist(id!)),
          };
        if (id === "hyperframes" || id === "opencode" || isolatedEditions.has(id!)) return reply;
        const active =
          (await editorEditions.activeDist(id!, action === "editorStatus")) ?? releaseStock(id!);
        return {
          ...reply,
          ...(active ? { editionUrl: `${editionScheme}//${id}.artcraft.invalid/` } : {}),
        };
      }
      switch (action) {
        case "editorStatus": {
          const edition = await editorEditions.status(id);
          // The draft name is optional. Install and launch still enforce the safety record.
          const pending = edition.preview
            ? await safety.pending(id).catch(() => undefined)
            : undefined;
          const status = {
            ...edition,
            ...(pending?.title && { communityDraftTitle: pending.title }),
          };
          // An earlier Desktop could publish the edition without updating its package.
          if (
            web &&
            packages &&
            status.saved &&
            !status.updatePending &&
            status.activeVersion === web.version
          ) {
            const installed = await packages.installedVersion(id);
            if (installed && installed !== web.version)
              return withEditionUrl({ ...status, updatePending: true });
          }
          return withEditionUrl(status);
        }
        case "editorStock":
          // Probe only. A missing edition goes through editorInstall and the same builder as mods.
          return withEditionUrl(await editorEditions.status(id));
        case "editorPrepare":
          return prepareEditorSource();
        case "editorInstall": {
          const install = async (signal?: AbortSignal, beforePublish?: () => void) => {
            // Restoring the committed bundle needs neither a download nor build tools.
            if (!(isNative(id!) && (await editorEditions.canLaunchNative(id!)))) {
              const issue = await setupEditor(signal);
              if (issue) return setupReply(issue);
            }
            // installBase prepares its own checkout. Keep it in the same cancellable job
            // as dependency installation, and wait for all child processes to exit.
            return withEditionUrl(await editorEditions.installBase(id, signal, beforePublish));
          };
          if (!requestId) return install();
          if (!owner) throw new Error("Missing app window.");
          return gets.run(id, requestId, owner, install);
        }
        case "editorReview": {
          if (await editorEditions.reviewNeedsTools(id)) {
            const ready = await prepareEditorSource();
            if (ready.setupIssue) return ready;
          }
          return { patch: await editorEditions.diff(id, expectedWorkspace) };
        }
        case "productionBuild": {
          const status = await editorEditions.status(id);
          if (!status.saved || status.preview || status.updatePending)
            throw new Error("Finish reviewing or updating the app before rebuilding.");
          const setupIssue = await setupEditor();
          if (setupIssue) return setupReply(setupIssue);
          await editorEditions.rebuild(id);
          return { applied: true };
        }
        case "editorApplyDraft": {
          if (!expectedWorkspace || !reviewedPatch || installer.active(id))
            throw new Error("Review the changes before building.");
          await recheckCommunity(id, () => reviewedPatch);
          const setupIssue = await setupEditor();
          if (setupIssue) return setupReply(setupIssue);
          await editorEditions.applyDraft(id, expectedWorkspace, reviewedPatch, chatSave);
          return { applied: true };
        }
        case "editorPreview": {
          if (!reviewedPatch) throw new Error("Review the changes before building.");
          const community = await recheckCommunity(id, () => reviewedPatch);
          const setupIssue = await setupEditor();
          if (setupIssue) return setupReply(setupIssue);
          const built = await editorEditions.preview(id, reviewedPatch);
          return withEditionUrl({
            ...(await editorEditions.status(id)),
            editionId: built.editionId,
            ...(community && { trialId: built.editionId }),
          });
        }
        case "editorSave": {
          await recheckCommunity(id, () => editorEditions.diff(id));
          const saved = await editorEditions.save(id);
          return withEditionUrl(saved);
        }
        case "editorDiscard": {
          const activeTrial = editorEditions.previewActive(id) && !!(await safety.pending(id));
          if (activeTrial) await protectRunningTab(id);
          const discarded =
            inactivePreviewId !== undefined
              ? await editorEditions.discardInactivePreview(id, inactivePreviewId)
              : await editorEditions.discard(id, reviewedPatch, trialId);
          return withEditionUrl({ ...discarded, ...(activeTrial && { trialEnded: true }) });
        }
        case "editorRollback": {
          await protectRunningTab(id);
          const before = await currentEdition(id);
          let restoredPackage = false;
          if (web && packages) {
            packages.holdPage(id);
            const previous = await editorEditions.rollbackVersion(id);
            if (previous && previous !== (await packages.installedVersion(id))) {
              await packages.rollback(id, previous);
              restoredPackage = true;
            }
          }
          const result = restoredPackage
            ? await editorEditions.status(id)
            : await editorEditions.rollback(id);
          await afterRollback(id, before);
          const reply = await withEditionUrl(result);
          return reviewedDigest && web && firstDocument.get(id) === "blocked"
            ? { ...reply, blockedBeforeOpen: true }
            : reply;
        }
        case "editorEnsureOriginal":
          await editorEditions.ensureOriginal(id);
          return {};
        case "editorViewOriginal":
          return withEditionUrl(await editorEditions.viewOriginal(id!, enabled === true, commit));
        case "editorCheckpoints":
          return await editorEditions.checkpoints(id);
        case "editorCheckpointSave":
          await editorEditions.saveCheckpoint(id);
          return await editorEditions.checkpoints(id);
        case "editorCheckpointRestore": {
          if (!checkpointId) throw new Error("Choose a version to restore.");
          const setupIssue = await setupEditor();
          if (setupIssue) return setupReply(setupIssue);
          await protectRunningTab(id);
          const blank = web && firstDocument.get(id) === "blocked";
          const reply = await editorEditions
            .restoreCheckpoint(id, checkpointId)
            .then(withEditionUrl, conflictReply);
          return blank && firstDocument.get(id) === "blocked"
            ? { ...reply, blockedBeforeOpen: true }
            : reply;
        }
        case "editorShare":
          // Only the saved edition is ever offered, never the live draft.
          return { share: (await editorEditions.shareDiff(id)) ?? null };
        case "editorExport": {
          const share = await editorEditions.shareDiff(id);
          const item = mod as { patch?: string; base?: string } | undefined;
          if (!share || !item || item.patch !== share.patch || item.base !== share.base)
            throw new Error("The saved mod changed. Open Share mod again.");
          const saved = await editorFiles.exportFile(id, item);
          return { saved };
        }
        case "editorImport": {
          const item = await editorFiles.importFile(id);
          if (!item) return {};
          // Imports only ever land in the draft for review. They carry no review status.
          const ready = await prepareEditorSource();
          if (ready.setupIssue) return ready;
          const origin = originOf(item as SourceModPackage);
          await safety.check(item.patch, origin);
          if (!(await allowUntested(id, origin, owner))) return setupReply("cancelled");
          const patch = await editorEditions.stageImported(
            id,
            item.patch,
            item.base,
            undefined,
            false,
            origin,
          );
          return { item, patch };
        }
        case "editorStageCommunity":
        case "editorStageUrl": {
          if (
            !owner ||
            owner.isDestroyed() ||
            !reviewedDigest ||
            (action === "editorStageUrl") !== !!modUrl
          )
            throw new Error(
              action === "editorStageUrl"
                ? "Review the mod before installing it."
                : "Refresh Apps & Mods.",
            );
          // Reject stale or blocked requests before setup, then recheck the same bytes after it.
          const first = await chosenCommunityMod(id);
          await communityInput(first.mod, first.origin);
          if ((!first.proven || fit) && !(await allowUntested(id, first.origin, owner)))
            return setupReply("cancelled");
          const ready = await prepareEditorSource();
          if (ready.setupIssue) return ready;
          if (owner.isDestroyed()) return setupReply("cancelled");
          const { mod: item, origin } = await chosenCommunityMod(id);
          const input = await communityInput(item, origin);
          const patch = await editorEditions.stageImported(
            id,
            input,
            item.base,
            undefined,
            fit,
            origin,
          );
          return { item, patch };
        }
        case "editorStageTeam": {
          const service = teamFor(teamEnv).service;
          if (!service) throw new Error("Team mods are not available.");
          const editorBase = await editorEditions.base(id);
          const key = teamKey ?? "";
          const requireCurrent = async () => {
            const current = await service.list({
              app: id as SourceModAppId,
              base: editorBase.base,
            });
            if (!current.some((entry) => entry.key === key)) throw new TeamModError("not-found");
          };
          await requireCurrent();
          const { package: pkg, entry } = await service.get(key);
          validateSourceModPackage(pkg, { expectedApp: id as SourceModAppId });
          if (pkg.base !== editorBase.base) throw new Error("This mod targets another version.");
          // Team mods only ever land in the draft for review. They carry no review status.
          if (disposed || owner?.isDestroyed()) return setupReply("cancelled");
          const ready = await prepareEditorSource();
          if (ready.setupIssue) return ready;
          if (disposed || owner?.isDestroyed()) return setupReply("cancelled");
          // Setup waits on the person for minutes. The author may have withdrawn or replaced it.
          await requireCurrent();
          if (disposed || owner?.isDestroyed()) return setupReply("cancelled");
          const origin = originOf(pkg);
          await safety.check(pkg.patch, origin);
          if (!(await allowUntested(id, origin, owner))) return setupReply("cancelled");
          await requireCurrent();
          const result = await editorEditions.stageTeam(
            id,
            pkg.patch,
            pkg.base,
            teamUpdate(entry),
            origin,
          );
          return {
            item: pkg,
            patch: result.patch,
            source: "team" as const,
            ...(result.tag === "Staged" ? { recordPending: result.recordPending } : {}),
          };
        }
        case "editorUpgrade": {
          const setupIssue = await setupEditor();
          if (setupIssue) return setupReply(setupIssue);
          try {
            if (web && packages) {
              const installed = await packages.ensure(id, "now");
              const status = await editorEditions.status(id);
              if (
                status.updatePending ||
                status.activeVersion !== installed.version ||
                status.viewingOriginal ||
                (status.saved &&
                  (await editorEditions.activeDist(id))?.version !== installed.version)
              )
                throw new Error("Could not verify the updated edition.");
              return withEditionUrl(status);
            }
            await editorEditions.upgrade(id, false);
            return withEditionUrl(await editorEditions.status(id));
          } catch (error) {
            if (isReplayCancelled(error)) return setupReply("cancelled");
            throw error;
          }
        }
        default:
          throw new Error("Unknown editor source action.");
      }
    }
    if (action === "codeServerReview") {
      if (
        !owner ||
        !requestId ||
        reviewedPatch === undefined ||
        reviewedPatch.length > 8000 ||
        !localWeb.tabs.get("code-server")?.reviewReply(owner, requestId, reviewedPatch)
      )
        throw new Error("The code review has expired. Run Quick Fix again.");
      return {};
    }
    if (action === "codeServerStatus") {
      return { path: await codeServerProjects.current() };
    }
    if (action === "codeServerPickProject") {
      const picked = await codeServerProjects.pick(owner);
      return { cancelled: picked.cancelled, path: picked.project };
    }
    if (action === "codeServerClearProject") {
      await codeServerProjects.clear();
      return {};
    }
    if (action === "setAppSetting") {
      if (change?.app === "hex") {
        if (
          id !== "hex" ||
          change.setting !== "soundEffects" ||
          typeof change.value !== "boolean" ||
          !requestId ||
          !owner ||
          owner.isDestroyed() ||
          owner.getType() !== "window"
        )
          return { applied: false };
        const frame = owner.mainFrame;
        const current = () => !disposed && !owner.isDestroyed() && owner.mainFrame === frame;
        const verifyTurn = async () => {
          if (!current()) return false;
          const { MessageChannelMain } = await import("electron");
          if (!current()) return false;
          const { port1, port2 } = new MessageChannelMain();
          const timeout = AbortSignal.timeout(1500);
          return new Promise<boolean>((resolve) => {
            const stop = () => resolve(false);
            timeout.addEventListener("abort", stop, { once: true });
            port1.once("close", stop);
            port1.once("message", ({ data }) => resolve(data === true && current()));
            port1.start();
            frame.postMessage(LAUNCHER_SETTING_TARGET_CHANNEL, requestId, [port2]);
          }).finally(() => port1.close());
        };
        return { applied: await nativeExternalApps.setHexSounds(change.value, verifyTurn) };
      }
      if (
        !owner ||
        change?.app !== "plannotator" ||
        change.setting !== "textSize" ||
        typeof change.value !== "number"
      )
        return { applied: false };
      const contents = review.capture(owner);
      if (!contents) return { applied: false };
      const code = plannotatorTextSizeScript(change.value);
      const applied: unknown = await contents.executeJavaScriptInIsolatedWorld(1005, [{ code }]);
      return { applied: applied === true && review.capture(owner) === contents };
    }
    if (action === "checkUnsaved") {
      const target = id ? tabs.get(id) : undefined;
      return { unsaved: target?.checkUnsaved ? await target.checkUnsaved() : false };
    }
    if (action === "close" && ids?.length) {
      const captured = ids
        .map((tabId) => tabs.get(tabId))
        .filter((entry): entry is NonNullable<typeof entry> => !!entry)
        .map((entry) => ({
          entry,
          token: entry.sessionToken?.(),
          target: entry.unsavedTarget?.(),
        }));
      if (!force && owner && !owner.isDestroyed()) {
        for (const [app, token] of blockedSessions) {
          if (
            ids.includes(app) &&
            tabs.get(app)?.sessionToken?.() === token &&
            !(await confirmBlockedClose(app, owner))
          )
            return { closed: false };
        }
        const { BrowserWindow } = await import("electron");
        const host = BrowserWindow.fromWebContents(owner);
        const targets = captured
          .map((item) => item.target)
          .filter((item): item is UnsavedViewTarget => !!item);
        if (host && targets.length > 0) {
          const confirmed = await confirmCloseUnsavedViews(
            host,
            targets,
            reload ? "reload" : "close",
          );
          if (!confirmed) return { closed: false };
        }
      }
      const results = await Promise.all(
        captured.map(({ entry, token }) =>
          entry.close({
            confirm: false,
            flush: Boolean(force),
            ...(token && { expectedSession: token }),
          }),
        ),
      );
      return { closed: results.every((result) => result !== false) };
    }
    if (id && (action === "pop" || action === "dock")) {
      const editor = id === "code-server" && macToolsSupported && localWeb.tabs.get(id);
      if (!owner || !editor) throw new Error("Invalid app window request.");
      editor.setSeparate(owner, action === "pop");
      return {};
    }
    const tab = id && tabs.get(id);
    if (tab) {
      if (action === "close") {
        const token = tab.sessionToken?.();
        if (
          !force &&
          token &&
          blockedSessions.get(id) === token &&
          (!(await confirmBlockedClose(id, owner)) || tab.sessionToken?.() !== token)
        )
          return { closed: false };
        const closed =
          (await tab.close(
            force
              ? { confirm: false, flush: true }
              : { confirm: true, action: reload ? "reload" : "close" },
          )) !== false;
        return { closed };
      } else if (action === "open" && owner) {
        // An already running tab returns its current session without resolving its edition.
        const token = tab.sessionToken?.();
        if (token && stockSessions.get(id) !== token && editorEditions.supported(id)) {
          try {
            await safety.assertAllowed(id, false, editorEditions.previewActive(id));
          } catch (error) {
            if (!isBlockedMod(error) || tab.sessionToken?.() !== token) throw error;
            blockedSessions.set(id, token);
            placements.delete(id);
            tab.hideSession?.(token);
            if (id === "opencode" || id === "actual-budget") throw error;
            // Don't leave a withdrawn guest visible or close a replacement tab. Respect unsaved work.
            if (await tab.close({ confirm: true, expectedSession: token })) {
              await launchEdition(id);
              return tab.open(owner);
            }
            throw error;
          }
          if (blockedSessions.get(id) === token) {
            // The saved edition is clean again. The hidden process still runs
            // the withdrawn code, so never return it as the newly opened app.
            if (
              tab.sessionToken?.() !== token ||
              !(await confirmBlockedClose(id, owner)) ||
              tab.sessionToken?.() !== token ||
              !(await tab.close({ confirm: true, expectedSession: token }))
            )
              return { cancelled: true };
            await launchEdition(id);
          }
        }
        return tab.open(owner);
      } else if (action === "bounds" && owner) {
        if (still) return { still: await pictureOf(tab.capture(owner)) };
        const token = tab.sessionToken?.();
        // An old answer must never bring back a tab hidden or replaced during the check.
        if (!rect) placements.delete(id);
        else if (token && stockSessions.get(id) !== token && editorEditions.supported(id)) {
          const placement = Symbol(id);
          placements.set(id, placement);
          if (blockedSessions.get(id) === token) return { blocked: true };
          try {
            await safety.assertAllowed(id, true, editorEditions.previewActive(id));
          } catch (error) {
            if (placements.get(id) !== placement || tab.sessionToken?.() !== token) return {};
            if (isBlockedMod(error)) {
              blockedSessions.set(id, token);
              tab.hideSession?.(token);
              return { blocked: true };
            }
            // Keep the existing view usable through a temporary failure. This moves
            // only this live session. New sessions still go through launchEdition.
          }
          if (placements.get(id) !== placement || tab.sessionToken?.() !== token) return {};
        }
        if (separate && id === "code-server") tab.bounds(owner, rect ?? null, true);
        else tab.bounds(owner, rect ?? null);
      } else throw new Error("Invalid app tab request.");
      return {};
    }
    if (id && id !== "t3" && (action === "open" || action === "close" || action === "bounds")) {
      throw new Error("This app is not supported on this platform.");
    }
    if (action === "studioRemove" || action === "reviewRemove" || action === "opencodeRemove") {
      if (!macToolsSupported) throw new Error("This app requires macOS.");
      await (
        action === "studioRemove" ? studio : action === "reviewRemove" ? review : opencode
      ).remove();
      return {};
    }
    if (
      action === "nativeWindow" ||
      action === "meetilyCopyRecording" ||
      action === "meetilyMeeting" ||
      action === "nativeSelection" ||
      action === "windowWidth"
    ) {
      if (!appleSiliconSupported) throw new Error("This app requires an Apple silicon Mac.");
    }
    if (!t3Supported) throw new Error("T3 requires macOS or Linux.");
    if (action === "bounds") {
      if (still) return { still: owner && (await pictureOf(view?.capture(owner))) };
      if (owner) view?.bounds(owner, rect ?? null, theme);
      return {};
    }
    if (action === "nativeWindow") {
      if (requestedNativeMode) nativeWindowMode = requestedNativeMode;
      return { nativeWindowMode: nativeWindowMode ?? defaultNativeWindowMode() };
    }
    if (action === "meetilyCopyRecording") {
      const sender = meetingOwner;
      if (copyingRecording || id !== "meetily" || !sender || !owner || sender.window !== owner)
        return { applied: false };
      const focused = () =>
        !disposed &&
        meetingOwner === sender &&
        !owner.isDestroyed() &&
        owner.getType() === "window" &&
        owner.mainFrame === sender.frame &&
        owner.isFocused();
      if (!focused()) return { applied: false };
      copyingRecording = true;
      try {
        const { BrowserWindow, dialog, shell } = await import("electron");
        const parent = BrowserWindow.fromWebContents(owner);
        const pid = await nativeExternalApps.runningPid("meetily");
        if (!parent || !pid || !focused()) return { applied: false };
        return await copyMeetilyRecording({
          profile: nativeExternalApps.profileDir("meetily"),
          current: async () => {
            if (!focused() || parent.isDestroyed()) return false;
            const state = await nativeExternalApps.status("meetily");
            return (
              state.installed &&
              state.running &&
              state.verified &&
              state.source === "managed" &&
              (await nativeExternalApps.runningPid("meetily")) === pid &&
              focused() &&
              !parent.isDestroyed() &&
              BrowserWindow.fromWebContents(owner) === parent
            );
          },
          pick: async (extensions) => {
            const result = await dialog.showOpenDialog(parent, {
              properties: ["openFile", "noResolveAliases"],
              filters: [{ name: "Meetily", extensions }],
            });
            if (result.canceled) return;
            if (result.filePaths.length !== 1) throw new Error("Choose one recording.");
            return result.filePaths[0];
          },
          reveal: (path) => shell.showItemInFolder(path),
        });
      } finally {
        copyingRecording = false;
      }
    }
    if (action === "meetilyMeeting" || (action === "nativeSelection" && id === "meetily")) {
      const sender = meetingOwner;
      if (
        id !== "meetily" ||
        !sender ||
        !owner ||
        owner !== sender.window ||
        owner.isDestroyed() ||
        owner.getType() !== "window" ||
        owner.mainFrame !== sender.frame ||
        !owner.isFocused() ||
        (meetingToken === undefined) !== (meetingTitle === undefined)
      )
        throw new Error("Reopen Meetily from this window.");
      const result = await nativeExternalApps.meeting(
        action === "nativeSelection"
          ? { action: "selection" }
          : meetingToken && meetingTitle !== undefined
            ? { action: "rename", token: meetingToken, title: meetingTitle }
            : { action: "inspect" },
      );
      // Reading or changing the title requires bringing the guest to the front.
      if (
        disposed ||
        sender !== meetingOwner ||
        owner.isDestroyed() ||
        owner.mainFrame !== sender.frame ||
        (action === "nativeSelection" && !owner.isFocused())
      )
        throw new Error("The window changed.");
      return action === "nativeSelection"
        ? { nativeSelectedText: result.selection ?? "" }
        : { meeting: { token: result.token, title: result.title, count: result.count } };
    }
    if (action === "nativeSelection") {
      if (id === "openwhispr" || id === "anarlog") return { nativeSelectedText: "" };
      if (id === "hex") {
        const focused = () =>
          !!owner && !owner.isDestroyed() && owner.getType() === "window" && owner.isFocused();
        const selection = focused() ? await nativeExternalApps.hexSelection() : null;
        return selection && focused()
          ? { nativeSelectedText: selection.text, nativeSelectionPid: selection.pid }
          : { nativeSelectedText: "" };
      }
      if (id === "ghostty") {
        if (!owner || owner.isDestroyed() || owner.getType() !== "window" || !owner.isFocused())
          return { nativeSelectedText: "" };
        const nativeSelectedText = await nativeExternalApps.ghosttySelection();
        return {
          nativeSelectedText: !owner.isDestroyed() && owner.isFocused() ? nativeSelectedText : "",
        };
      }
      return { nativeSelectedText: nativeProcess ? await readNativeSelection(nativeProcess) : "" };
    }
    if (action === "windowWidth") {
      const { BrowserWindow } = await import("electron");
      const shell = owner && BrowserWindow.fromWebContents(owner);
      if (!shell || windowWidth === undefined || shell.isFullScreen() || shell.isMaximized())
        return {};
      const bounds = shell.getBounds();
      const [minimum] = shell.getMinimumSize();
      shell.setBounds({ ...bounds, width: Math.max(Math.round(windowWidth), minimum ?? 0) }, true);
      return { windowWidth: bounds.width };
    }
    if (action === "dock") {
      view?.dock();
      return {};
    }
    if (action === "verifyT3Stable") return { version: await updates.verifyStable() };
    if (action === "updates") {
      const result =
        frequency === "now"
          ? await updates.check()
          : frequency
            ? await updates.setSchedule(frequency)
            : await updates.status();
      if (frequency === "now") refreshSidebar?.();
      return { ...result, version: host.activeVersion?.() ?? version };
    }
    if (action === "status") return details();
    if (action === "upgrade" && background) {
      if (!owner || owner !== scheduledReplay || owner !== shellWindow || owner.isDestroyed())
        return { applied: false };
      scheduledReplay = undefined;
      if ((await updates.status()).schedule === "manual") return { applied: false };
      const applied = await withLocalModWork(() => upgrade(true));
      return { ...(await details()), applied };
    }
    if (action === "catalog")
      return mod ? catalog(validate(mod)) : catalog(undefined, installer.activePatches("t3"));
    if (busy && action === "close") {
      closeRequested = true;
      const closing = view?.dispose();
      view = undefined;
      await closing;
      return {};
    }
    if (busy || (updating && action !== "close" && action !== "pop" && action !== "open"))
      throw new Error("Another T3 operation is in progress.");
    busy = action;
    let appliedDraft = false;
    async function setup(): Promise<"cancelled" | "failed" | undefined> {
      let cancelled = false;
      try {
        await editions.ensureTools(async (plan) => {
          const approved =
            !closeRequested &&
            !disposed &&
            (await whileAsking("t3", owner, (asking) => {
              asking();
              return confirmSetup(plan, owner, warnings.signal);
            }));
          cancelled = !approved || closeRequested || disposed;
          if (!cancelled) reportPreparing();
          return !cancelled;
        });
        return closeRequested || disposed ? "cancelled" : undefined;
      } catch {
        return cancelled ? "cancelled" : "failed";
      }
    }
    async function prepareEditor() {
      const setupIssue = await setup();
      if (setupIssue) return { setupIssue };
      reportPreparing();
      try {
        const workspace = await editions.prepare();
        return closeRequested || disposed ? { setupIssue: "cancelled" as const } : { workspace };
      } catch {
        // A connection or space failure can happen during checkout or installation, too.
        return { setupIssue: "failed" as const };
      }
    }
    try {
      switch (action) {
        case "standaloneInstall":
        case "standaloneOpen": {
          if (!standaloneRoot || !t3Supported || previewing || installer.active("t3"))
            throw new Error("Finish setting up T3 first.");
          const appPath = standaloneAppPath();
          if (action === "standaloneOpen" && !(await isT3Standalone(appPath)))
            throw new Error("Install the Mac app first.");
          const open = action === "standaloneOpen";
          const relaunched = await syncStandalone(open).catch((error: unknown) => {
            if (open && standaloneRetry) return false;
            throw error;
          });
          if (open && standaloneRetry) return { enabled: true, reopenBlocked: true };
          if (open && !background && !relaunched && !disposed) {
            const { shell } = await import("electron");
            if (await shell.openPath(appPath)) throw new Error("Could not open the Mac app.");
          }
          return { enabled: true };
        }
        case "upgrade": {
          if (previewing) throw new Error("Finish your changes before updating.");
          const status = await editions.status();
          if (status.preview) throw new Error("Finish your changes before updating.");
          if (!status.updatePending) break;
          const setupIssue = await setup();
          if (setupIssue) return { setupIssue };
          appliedDraft = await upgrade(false);
          return { ...(await details()), applied: appliedDraft };
        }
        case "reopenT3": {
          if (
            !owner ||
            owner.isDestroyed() ||
            (shellWindow && shellWindow !== owner) ||
            !view ||
            !loaded ||
            previewing
          )
            throw new Error("T3 cannot reopen right now.");
          if (!target && installer.active("t3")) return { reopenBlocked: true };
          const prior = loaded;
          const clientDir = await editions.current();
          // current() may have recovered a previous build. Never acknowledge
          // that fallback as the requested edition or close the working tab.
          if (
            (await editions.status({ clientDir })).reopenRequired ||
            (target && (pendingClient !== target || target.clientDir !== clientDir)) ||
            closeRequested ||
            disposed ||
            !view ||
            owner.isDestroyed()
          )
            throw new Error("The saved T3 edition is unavailable.");
          if (prior.clientDir === clientDir) {
            pendingClient = undefined;
            return { reopened: true };
          }
          if (host.workActive()) return { reopenBlocked: true };
          if (!(await view.closeForReopen())) return { reopened: false };
          try {
            await appearance.drain();
            await load(clientDir, { deferMacAgents: true });
          } catch (error) {
            // Keep the saved build for retry. Restore the old guest without
            // rolling back the user's checkout, mods or unsent composer.
            if (!disposed && !closeRequested) await load(prior.clientDir, { deferMacAgents: true });
            throw error;
          }
          if (!loaded || loaded.clientDir !== clientDir || disposed || closeRequested)
            throw new Error("T3 was closed.");
          pendingClient = undefined;
          return { reopened: true };
        }
        case "open":
          if (owner) shellWindow = owner;
          await production({
            retryStartup: retryStartup === true,
            deferMacAgents: deferMacAgents === true,
          });
          void checkOnOpen();
          return { version: host.activeVersion?.() ?? version };
        case "t3Remove":
          if (loaded || view || gets.has("t3") || installer.active("t3"))
            throw new Error("Another T3 operation is in progress.");
          // Older standalone shells start their server directly from the embedded runtime.
          if (
            !standaloneRoot ||
            !(await isT3Standalone(standaloneAppPath(), undefined, "include-legacy"))
          )
            await host.removeRuntime();
          return {};
        case "close":
          await close();
          return {};
        case "prepare":
          return await prepareEditor();
        case "review": {
          if (await editions.reviewNeedsTools()) {
            const ready = await prepareEditor();
            if (ready.setupIssue) return ready;
          }
          return {
            patch: await editions.diff(expectedWorkspace),
            savedPatch: await editions.shareDiff(),
            base,
          };
        }
        case "apply": {
          const chosen = reviewedDigest !== undefined ? await chosenCommunityMod("t3") : undefined;
          const item = chosen && fit ? validate(chosen.mod) : requireMod(chosen?.mod ?? mod);
          if (chosen) {
            await communityInput(chosen.mod, chosen.origin);
            if ((!chosen.proven || fit) && !(await allowUntested("t3", chosen.origin, owner)))
              return { setupIssue: "cancelled" as const };
          }
          if (previewing || (await editions.status()).updatePending)
            throw new Error("Finish your current changes before applying another mod.");
          const ready = await prepareEditor();
          if (ready.setupIssue) return ready;
          if (await editions.diff()) throw new Error("Save or discard your existing draft first.");
          // A background install can commit after the card opened. Return the
          // exact saved revision, including its removal patch, without reapplying it.
          const revision = reviewedRevision(item.patch);
          const versions = revision
            ? [revision.current, ...revision.previous.map(({ payload }) => payload)]
            : [item];
          const installedPatches = await editions.installedPatches(versions.map((v) => v.patch));
          const saved = versions.find((v) => installedPatches.includes(v.patch));
          if (saved)
            return { item: saved.patch === item.patch ? item : validate(saved), installedPatches };
          // Setup and installed-patch checks may outlive this public listing.
          const current = chosen && (await chosenCommunityMod("t3"));
          const known =
            revision ||
            store.list().some((entry) => entry.patch === item.patch && entry.base === item.base) ||
            (gitDir &&
              reviewed?.some((entry) => entry.patch === item.patch && entry.base === item.base));
          const unlisted = !current && !known ? originOf(item) : undefined;
          if (unlisted) {
            await safety.check(item.patch, unlisted);
            if (!(await allowUntested("t3", unlisted, owner)))
              return { setupIssue: "cancelled" as const };
          }
          const input = current ? await communityInput(current.mod, current.origin) : item.patch;
          installing = undefined;
          const origin = current?.origin ?? unlisted;
          const expected = origin
            ? await editions.apply(input, true, !!(current && fit), origin)
            : await editions.apply(input, true);
          const patch = await editions.diff();
          if (gitDir && patch === expected && reviewed?.some((entry) => entry.patch === item.patch))
            installing = { item, patch };
          return { patch, matchesMod: patch === expected };
        }
        case "productionBuild": {
          // oxlint-disable-next-line effecttsgo/global-date -- The launcher shows elapsed time across renderer reloads.
          buildStartedAt = Date.now();
          if (previewing || !(await editions.status()).saved)
            throw new Error("Finish reviewing T3 before rebuilding.");
          const setupIssue = await setup();
          if (setupIssue) return { setupIssue };
          updateError = undefined;
          await publishT3Client(await editions.rebuild());
          appliedDraft = true;
          return { applied: true };
        }
        case "applyDraft": {
          if (
            id !== "t3" ||
            !expectedWorkspace ||
            !reviewedPatch ||
            previewing ||
            installer.active("t3")
          )
            throw new Error("Review the changes before building.");
          await recheckCommunity("t3", () => reviewedPatch);
          const setupIssue = await setup();
          if (setupIssue) return { setupIssue };
          const clientDir = await editions.applyDraft(expectedWorkspace, reviewedPatch);
          await publishT3Client(clientDir);
          appliedDraft = true;
          return { applied: true };
        }
        case "preview": {
          if (!reviewedPatch) throw new Error("Review the changes before building.");
          await recheckCommunity("t3", () => reviewedPatch);
          const setupIssue = await setup();
          if (setupIssue) return { setupIssue };
          if (previewing) await production();
          if (installing?.patch !== reviewedPatch) installing = undefined;
          const candidate = await editions.preview(reviewedPatch);
          try {
            await load(candidate, { preview: true });
            previewing = true;
          } catch (error) {
            await production();
            throw error;
          }
          break;
        }
        case "save":
          if (!previewing) throw new Error("Preview this change before saving.");
          await recheckCommunity("t3", () => editions.diff());
          await editions.save();
          await refreshStandalone(true);
          if (installing) await team.installed(installing.item);
          installing = undefined;
          // Keep promotes the running preview in place. Preserve its live thread and scroll position.
          previewing = false;
          break;
        case "rollback": {
          if (reviewedDigest && (host.workActive() || previewing || installer.active("t3")))
            return { reopenBlocked: true };
          const before = await currentEdition("t3");
          await editions.rollback();
          await afterRollback("t3", before);
          if (reviewedDigest) {
            if (!(await safety.revokedInstalls(currentEdition, "t3")).length)
              await publishT3Client(await editions.current());
            return {};
          }
          await refreshStandalone(true);
          installing = undefined;
          await production();
          break;
        }
        case "checkpoints":
          return await editions.checkpoints();
        case "checkpointSave":
          await editions.saveCheckpoint();
          return await editions.checkpoints();
        case "checkpointRestore": {
          if (!checkpointId || previewing) throw new Error("Keep or discard the preview first.");
          const setupIssue = await setup();
          if (setupIssue) return { setupIssue };
          const restored = await editions
            .restoreCheckpoint(checkpointId)
            .then((clientDir) => ({ clientDir }), conflictReply);
          if (!("clientDir" in restored)) return restored;
          await publishT3Client(restored.clientDir);
          appliedDraft = true;
          return { applied: true };
        }
        case "discard": {
          const discarded = await editions.discard(reviewedPatch);
          installing = undefined;
          if (previewing) await production();
          if (discarded?.dirty) return { ...(await details()), dirty: true };
          break;
        }
        case "pop":
          view?.popOut();
          break;
        case "shortcut":
          return { path: await installT3Shortcut() };
        case "sync":
          reviewed = await team.list(page);
          return catalog();
        case "export":
        case "submit": {
          const item = requireMod(mod);
          if (
            (await editions.status()).updatePending ||
            item.patch !== (await editions.shareDiff())
          )
            throw new Error("The saved mod changed. Open Share mod again.");
          if (action === "export") {
            await store.exportFile(item);
            return {};
          }
          if (team.proposalOnly) {
            // Public contributors send the saved file from their own GitHub account.
            if (!(await store.exportFile(item))) return {};
            const location = await team.submit(item);
            await openExternal(location);
            return { location, proposal: true };
          }
          return { location: await team.submit(item) };
        }
        case "import": {
          const item = await store.importFile();
          return item ? { item, ...(await catalog(item)) } : {};
        }
      }
      return details();
    } finally {
      try {
        if (closeRequested) await close();
      } finally {
        const request = pendingWindow;
        pendingWindow = undefined;
        const cancelled = disposed || closeRequested || action === "close";
        closeRequested = false;
        busy = undefined;
        if (!cancelled && appliedDraft && pendingClient) await activatePending();
        if (!cancelled && request?.()) {
          if (view && loaded) view.popOut();
          else if (action !== "open") openWindow(request);
        }
      }
    }
  }
  function openWindow(stillEnabled: () => boolean) {
    if (disposed || closeRequested) return;
    if (!busy && view && loaded) {
      view.popOut();
      return;
    }
    // Coalesce Dock clicks during startup or a build. Only the latest request
    // from the same opted-in window can show the finished guest.
    pendingWindow = stillEnabled;
    if (busy) return;
    void handle({ action: "open" }).catch(() => {
      if (disposed || !stillEnabled()) return;
      void import("electron").then(({ dialog }) =>
        dialog.showErrorBox("T3", "Could not open standalone T3."),
      );
    });
  }
  let checkingUpdate = false;
  async function requestT3Update(stillEnabled: () => boolean) {
    const owner = shellWindow;
    if (
      !t3Supported ||
      checkingUpdate ||
      !owner ||
      owner.isDestroyed() ||
      disposed ||
      !stillEnabled()
    )
      return;
    checkingUpdate = true;
    const current = () =>
      !disposed &&
      !closeRequested &&
      !owner.isDestroyed() &&
      shellWindow === owner &&
      stillEnabled();
    try {
      const { BrowserWindow, dialog } = await import("electron");
      const parent = BrowserWindow.fromWebContents(owner);
      if (!parent || parent.isDestroyed()) return;
      const ask = async (message: string, detail: string, confirm = false) => {
        if (!current() || parent.isDestroyed()) return false;
        const options: Electron.MessageBoxOptions = {
          message,
          detail,
          buttons: confirm ? ["Update with mods", "Cancel"] : ["OK"],
          defaultId: 0,
          cancelId: confirm ? 1 : 0,
        };
        const result = await dialog.showMessageBox(parent, options);
        return current() && !parent.isDestroyed() && result.response === 0;
      };
      const blocked = () =>
        busy || updating || previewing || installer.active("t3") || host.workActive();
      try {
        const status = await editions.status(loaded);
        if (!current()) return;
        if (blocked() || status.preview) {
          await ask("T3 is busy", "Finish your current task or changes before updating.");
          return;
        }
        const installed = await standaloneStatus();
        const notice = installed.keychainNotice ? "\n\n" + installed.keychainNotice : "";
        if (!status.updatePending) {
          if (installed.reopenBlocked) {
            await ask("Update queued", "T3 (Custom) will restart when its work finishes.");
            return;
          }
          if (installed.updatePending) {
            if (
              !(await ask(
                "Update T3 (Custom)?",
                "Use your latest saved edition. The Mac app will restart when idle." + notice,
                true,
              )) ||
              blocked()
            )
              return;
            owner.send(LAUNCHER_T3_UPDATE_CHANNEL, "mac");
            return;
          }
          if (status.reopenRequired && loaded) {
            if (
              (await ask(
                "Reopen T3?",
                "Your updated version is ready. Reopen T3 to use it with your mods.",
                true,
              )) &&
              !blocked()
            )
              await handle({ action: "reopenT3" }, owner);
            return;
          }
          const release = await updates.check().catch(() => undefined);
          if (!release) {
            await ask(
              "Could not check for T3 updates",
              "Check your connection and try again. Your current version and mods are unchanged.",
            );
            return;
          }
          const { available } = release;
          await ask(
            available ? `T3 ${available} has been released` : "T3 is up to date",
            available
              ? "You can rebuild with your mods when Agent-Native includes this version."
              : "You have the latest version available in Agent-Native.",
          );
          return;
        }
        if (
          !(await ask(
            "Update T3 with your mods?",
            "Download the latest available version and rebuild with your mods. T3 will restart when idle." +
              notice,
            true,
          ))
        )
          return;
        if (blocked()) return;
        owner.send(LAUNCHER_T3_UPDATE_CHANNEL, "confirmed");
      } catch (error) {
        logT3UpdateFailure(error);
        if (updateError) reportReplay("failed");
        await ask("Could not update T3", describeT3UpdateFailure(error, updateError));
      }
    } finally {
      checkingUpdate = false;
    }
  }
  const unsubscribe = listenForT3Shortcut(openWindow, (enabled) => {
    void requestT3Update(enabled).catch(() => {});
  });
  return {
    handle,
    phoneApps,
    installedPhoneApps,
    serve: (request: Request) => apps.serve(request, github.assertDocumentAllowed),
    async beforeEditorRemove(id: string) {
      if (!editorEditions.supported(id)) {
        await styles.remove(id);
        return;
      }
      await installer.removeApp(id, async () => {
        const spec = editorSourceById(id);
        // A refused Mac uninstall must leave the browser build and its mods intact.
        if (id === "mailcraft" && browserMail) await editorEditions.remove(id);
        if (spec) await stockDownloads.remove(spec);
        await packageEditions(id).remove(id);
        await safety.removed(id);
        if (id === "mailcraft" && browserMail) await safety.removed("mailcraft-browser");
        await styles.remove(id);
      });
    },
    async beforeEditorUpgrade(context: LauncherPackageUpgrade) {
      if (isNative(context.id)) return;
      if (installer.active(context.id)) throw new Error("A mod is being installed for this app.");
      if (!editorEditions.supported(context.id)) return;
      const current = await editorEditions.status(context.id);
      if (!current.prepared && !current.saved) return;
      if (current.previewing) {
        throw new Error("Keep or discard your active source preview before updating this editor.");
      }
      if (
        context.from.version === context.to.version &&
        (context.automatic || !current.updatePending)
      )
        return;
      if (current.version !== context.to.version) {
        throw new Error(
          `Source editing is pinned to ${current.version}; wait for matching source metadata before upgrading to ${context.to.version}.`,
        );
      }
      // Do not advance the package past an edition whose automatic replay is paused.
      if (
        context.automatic &&
        current.saved &&
        current.updatePending &&
        (await builds.paused(context.id))
      )
        throw new Error("Resume automatic builds or update the saved edition in Mods first.");
      if (current.saved) await checkSavedMods(context.id);
      await editorEditions.upgrade(context.id, context.automatic);
    },
    async beforeEditorRollback(context: {
      readonly id: string;
      readonly from: { readonly version: string; readonly sha256: string };
      readonly to: { readonly version: string; readonly sha256: string };
    }) {
      if (isNative(context.id)) return;
      if (installer.active(context.id)) throw new Error("A mod is being installed for this app.");
      if (!editorEditions.supported(context.id)) return undefined;
      return editorEditions.preparePackageRollback(context.id, {
        fromVersion: context.from.version,
        toVersion: context.to.version,
      });
    },
    async reconcileEditorRollback(context: {
      readonly id: string;
      readonly from: { readonly version: string; readonly sha256: string };
      readonly to: { readonly version: string; readonly sha256: string };
    }): Promise<"completed" | "reverted"> {
      const editions = packageEditions(context.id);
      if (!editions.supported(context.id))
        throw new Error("This editor is unavailable. Try restoring it again later.");
      return editions.reconcilePackageRollback(context.id, {
        fromVersion: context.from.version,
        toVersion: context.to.version,
      });
    },
    async inspectEditorStatus(context: {
      readonly id: string;
      readonly version: string;
      readonly previousVersion?: string;
    }) {
      const editions = packageEditions(context.id);
      if (!editions.supported(context.id)) return undefined;
      return editions.inspectPackageStatus(context.id, {
        version: context.version,
        ...(context.previousVersion ? { previousVersion: context.previousVersion } : {}),
      });
    },
    async editorEdition(id: string, packageVersion?: string) {
      if (isolatedEditions.has(id)) return undefined;
      const editions = packageEditions(id);
      const spec = editorSourceById(id);
      if (editions.supported(id)) {
        const active = await launchEdition(id, editions).catch((error: unknown) => {
          if (isBlockedMod(error) && !firstDocument.has(id)) firstDocument.set(id, "blocked");
          throw error;
        });
        firstDocument.set(id, "resolved");
        if (active) {
          if (packageVersion && active.version && active.version !== packageVersion) {
            reportFallback(editorSourceById(id)?.name ?? id);
            return undefined;
          }
          const legacy = spec && active.version === spec.version && legacyStock(spec);
          return {
            dir: active.dir,
            id: active.id,
            ...(active.original && { original: true }),
            verifyAsset: active.verifyAsset,
            // Mods and Undo use the original's plugins, never ignored files from the draft.
            ...(spec?.kind === "node-angular" && active.version === spec.version
              ? {
                  bundledPlugins: async () =>
                    (await editions.originalPlugins(id)) ??
                    (legacy ? stockDownloads.ensure(legacy) : undefined),
                }
              : {}),
            handleRuntime: runtimeHandler(id, active.dir),
            bundledFonts:
              id === "photocraft" && photoDefault
                ? NodePath.join(photoDefault, "fonts")
                : undefined,
          };
        }
      }
      if (packageVersion && spec && packageVersion !== spec.version) {
        return undefined;
      }
      const stock = releaseStock(id);
      if (stock !== undefined) return stock ? { ...stock, original: true } : undefined;
      const fallback = resolveBundledEditorDir("editor-defaults", id);
      if (fallback && NodeFS.existsSync(NodePath.join(fallback, "index.html"))) {
        return { dir: fallback, id: "default", original: true };
      }
      return undefined;
    },
    captureSources: {
      appTab: (tabId: string, targetOwner: Electron.WebContents) =>
        tabs.get(tabId)?.capture(targetOwner) ?? captureLocalAppView(tabId, targetOwner),
      t3View: (targetOwner: Electron.WebContents) => view?.capture?.(targetOwner),
    },
    async dispose() {
      disposed = true;
      fullSource.dispose();
      communityAppCli.dispose();
      phoneApps.dispose();
      for (const localId of localAppViews.keys()) closeLocalAppView(localId);
      warnings.abort();
      for (const pending of approvals.values()) pending.abort();
      const draining = gets.dispose();
      clearInterval(appUpdates);
      clearTimeout(standaloneRetry);
      // Queued builds first, or stopping the running one would start the next.
      editions.stopQueuedBuilds();
      appflowySource.stopQueuedBuilds();
      dbeaverSource.stopQueuedBuilds();
      // Closing a tab also cancels the runtime build it may be waiting for.
      const closingTabs = Promise.all(Array.from(tabs.values(), (tab) => tab.close()));
      // Reported by the final await. Until then a failure must not count as unhandled.
      closingTabs.catch(() => {});
      editorEditions.stopBuilds();
      await installer.close();
      if (signalPath) NodeFS.unwatchFile(signalPath, launched);
      await Promise.allSettled(
        [...candidates.values()].map(({ copy }) =>
          NodeFS.promises.rm(copy.workspace, { recursive: true, force: true }),
        ),
      );
      unsubscribe();
      closeRequested = true;
      await Promise.all([
        draining,
        close(),
        developerTools.dispose(),
        openDesign.stop(),
        presenton.stop(),
        closingTabs,
      ]);
    },
  };
}
