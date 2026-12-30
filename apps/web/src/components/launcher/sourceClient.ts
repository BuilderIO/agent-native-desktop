import type { AppSetting, AppVerifyImportResult } from "@t3tools/contracts/agentNativeApps";
import type { ReviewedCommand } from "@t3tools/contracts/reviewedMods";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { editorSourceById } from "@agent-native/shell/editorSources";
import type { LocalWebId } from "@t3tools/shared/localWebApps";
import type { ModListing } from "./submitListing";
import type { AppFlowySourceStatus, AppFlowyStatus } from "./appflowyClient";
import type { BlenderStatus } from "./blenderClient";
import type { LocalWebEditState, LocalWebModState } from "./localWebClient";
import type { MailspringStatus } from "./mailspringClient";
import type { DBeaverSourceStatus, DBeaverStatus } from "./dbeaverClient";
import type { NativeExternalAppStatus } from "./nativeExternalClient";
import type { NativeReloadStatus } from "./nativeReloadClient";

export type AppViewCaptureKind = "editor-frame" | "app-tab" | "t3-view" | "workspace-webview";

export type AppViewCaptureErrorCode =
  | "unsupported"
  | "unavailable"
  | "minimized"
  | "hidden"
  | "invalid-rect"
  | "empty"
  | "oversized"
  | "failed";

export type AppViewCaptureReply =
  | {
      readonly ok: true;
      readonly dataUrl: string;
      readonly mimeType: "image/png";
      readonly width: number;
      readonly height: number;
      readonly byteLength: number;
      readonly capturedAt: number;
    }
  | {
      readonly ok: false;
      readonly code: AppViewCaptureErrorCode;
      readonly message: string;
    };

export type SourceMod = {
  version: 1;
  /** "t3" or the id of a managed editor. */
  app: string;
  base: string;
  name: string;
  instructions: string;
  patch: string;
  /** Author intent travels with the package. Every field is optional and self-declared. */
  intent?: string;
  goal?: string;
  context?: string;
  examples?: readonly string[];
  preservedBehaviors?: readonly string[];
  surfaces?: readonly string[];
  changes?: readonly string[];
  acceptanceChecks?: readonly string[];
  author?: string;
  sharedAt?: string;
  screenshots?: readonly string[];
};
export type TeamListing = {
  title: string;
  summary: string;
  tags?: readonly string[];
  /** Author-approved data URLs (png, jpeg or webp). */
  screenshots?: readonly string[];
  /** Optional fields such as icon, whatsChanged and howToTry. */
  extras?: Readonly<Record<string, string>>;
};
export type TeamEntry = {
  key: string;
  id: string;
  app: string;
  base: string;
  revision: number;
  visibleAt: string;
  updatedAt: string;
  author: { email: string; name: string };
  isAuthor: boolean;
  listing: TeamListing;
  packageSummary: { name: string; intent?: string; files: readonly string[] };
};
export type TeamReply =
  | { available: false }
  | {
      available: true;
      /** True when a local directory stands in for the team service. */
      preview: boolean;
      items?: TeamEntry[];
      submitted?: { key: string; revision: number; visibleAt: string; warnings: readonly string[] };
    };
export type SourceStatus = {
  setupIssue?: "cancelled" | "failed";
  /** Why setup stopped, when the user can act on it, such as freeing disk space. */
  setupError?: string;
  /** Skyline can only be edited and rebuilt with its own Telegram API identity. */
  blocked?: "identity";
  prepared: boolean;
  hasReviewedPatch?: boolean;
  saved: boolean;
  canRollback: boolean;
  rollbackUnavailableReason?: string;
  preview: boolean;
  previewing: boolean;
  inactivePreviewId?: string;
  communityDraftTitle?: string;
  reopenRequired?: boolean;
  building?: boolean;
  buildAction?: "prepare" | "preview" | "upgrade";
  buildStartedAt?: number;
  coldBuild?: boolean;
  lastBuild?: {
    outcome: "succeeded" | "failed" | "cancelled";
    durationMs: number;
    message?: string;
  };
  updatePending?: boolean;
  activeVersion?: string;
  updating?: boolean;
  updateError?: string;
  hostCapabilities?: readonly string[];
};
type BuildCommand = "status" | "pause" | "resume" | "rebuild";
export type ChatSave = { thread: string; resume?: boolean };

type Request = {
  personal?: import("@t3tools/shared/personalApps").PersonalRequest;
  command?: BuildCommand;
  waitForCommit?: boolean;
  /** A prerequisite Get stages the runtime without opening an app. */
  background?: boolean;
  /** A Get, or a chat edit in Auto mode, prepares an editor's source without a setup prompt. */
  authorized?: boolean;
  requestId?: string;
  attemptId?: string;
  diagnosisThread?: ScopedThreadRef;
  deferMacAgents?: boolean;
  ids?: readonly string[];
  installed?: readonly string[];
  action:
    | "productionBuild"
    | "nativeWindow"
    | "nativeSelection"
    | "meetilyMeeting"
    | "meetilyCopyRecording"
    | "windowWidth"
    | "cancelOpen"
    | "cancelApproval"
    | "reviewedAdapt"
    | "reviewedResume"
    | "reviewedClaimDiagnosis"
    | "installRevision"
    | "reviewedInspect"
    | "reviewedDiscard"
    | ReviewedCommand
    | "reviewedApply"
    | "verifyT3Stable"
    | "updates"
    | "localList"
    | "cliOpen"
    | "cliRemoveMod"
    | "localWorkspace"
    | "localDraftState"
    | "localCheckImport"
    | "localOpenPreview"
    | "localPreview"
    | "localOpen"
    | "localSave"
    | "localStartBuild"
    | "localRename"
    | "localDiscard"
    | "localRollback"
    | "localRemove"
    | "localExport"
    | "localViewOpen"
    | "localViewBounds"
    | "localViewClose"
    | "localVerify"
    | "modProposal"
    | "modExportZip"
    | "modSubmit"
    | "modPublish"
    | "modWithdraw"
    | "modDirectory"
    | "modRefresh"
    | "modDownload"
    | "modUrlPreview"
    | "modFilePreview"
    | "modFullSourceRun"
    | "modCheck"
    | "modFitSource"
    | "modReport"
    | "modRevoked"
    | "modTrialBlocked"
    | "githubImport"
    | "githubStatus"
    | "githubUpdate"
    | "communityList"
    | "communityReport"
    | "communityPreview"
    | "communityDraft"
    | "communityStamp"
    | "communityPublish"
    | "communityGenerate"
    | "localImport"
    | "styleStatus"
    | "styleDraftDigest"
    | "styleWorkspace"
    | "stylePreview"
    | "styleSave"
    | "styleDiscard"
    | "styleEnable"
    | "editorStatus"
    | "editorStock"
    | "editorPrepare"
    | "editorInstall"
    | "editorReview"
    | "sourceDraft"
    | "editorApplyDraft"
    | "applyDraft"
    | "editorPreview"
    | "editorSave"
    | "editorDiscard"
    | "editorRollback"
    | "editorCheckpoints"
    | "editorCheckpointSave"
    | "editorCheckpointRestore"
    | "editorEnsureOriginal"
    | "editorViewOriginal"
    | "editorUpgrade"
    | "editorShare"
    | "editorExport"
    | "editorImport"
    | "editorStageTeam"
    | "editorStageCommunity"
    | "editorStageUrl"
    | "personalApps"
    | "teamList"
    | "teamSubmit"
    | "teamInstall"
    | "teamWithdraw"
    | "upgrade"
    | "create"
    | "open"
    | "reopenT3"
    | "close"
    | "checkUnsaved"
    | "prepare"
    | "status"
    | "review"
    | "preview"
    | "save"
    | "discard"
    | "rollback"
    | "checkpoints"
    | "checkpointSave"
    | "checkpointRestore"
    | "apply"
    | "submit"
    | "sync"
    | "export"
    | "import"
    | "pop"
    | "dock"
    | "shortcut"
    | "desktopShortcut"
    | "macAppPin"
    | "installedApps"
    | "macAppStatus"
    | "macAppInstall"
    | "macAppRemove"
    | "standaloneStatus"
    | "standaloneInstall"
    | "standaloneOpen"
    | "catalog"
    | "bounds"
    | "studioRemove"
    | "t3Remove"
    | "reviewRemove"
    | "opencodeRemove"
    | "developerToolRemove"
    | "localWebMods"
    | "localWebHealth"
    | "localWebSetMod"
    | "setAppSetting"
    | "localWebRemove"
    | "localWebEditWorkspace"
    | "localWebEditStatus"
    | "codeServerStatus"
    | "codeServerReview"
    | "codeServerPickProject"
    | "codeServerClearProject"
    | "blenderStatus"
    | "blenderInstall"
    | "blenderLaunch"
    | "blenderSetMod"
    | "blenderAction"
    | "blenderRemove"
    | "appflowyStatus"
    | "genofficeLaunch"
    | "genofficeBuildFiles"
    | "genofficeDeleteBuildFiles"
    | "mailcraftLaunch"
    | "mailcraftChooseMailbox"
    | "mailcraftBringMail"
    | "mailcraftPreviousMailbox"
    | "appflowyLaunch"
    | "appflowyLaunchPreview"
    | "appflowySetAssistant"
    | "appflowySetMentions"
    | "appflowySetMarkdown"
    | "appflowyAction"
    | "appflowyRemove"
    | "appflowyRemoveLegacy"
    | "appflowySourceStatus"
    | "appflowySourcePrepare"
    | "appflowySourceReview"
    | "appflowySourcePreview"
    | "appflowySourceSave"
    | "appflowySourceDiscard"
    | "appflowySourceRollback"
    | "mailspringStatus"
    | "mailspringInstall"
    | "mailspringLaunch"
    | "mailspringSetMod"
    | "mailspringSetAgents"
    | "mailspringRevertSource"
    | "mailspringRevealSource"
    | "mailspringRemove"
    | "dbeaverStatus"
    | "dbeaverInstall"
    | "dbeaverLaunch"
    | "dbeaverLaunchPreview"
    | "dbeaverSetAssistant"
    | "dbeaverSetStudio"
    | "dbeaverSetMermaid"
    | "dbeaverSetCompare"
    | "dbeaverAction"
    | "dbeaverRemove"
    | "dbeaverSourceStatus"
    | "dbeaverSourcePrepare"
    | "dbeaverSourceReview"
    | "dbeaverSourcePreview"
    | "dbeaverSourceSave"
    | "dbeaverSourceDiscard"
    | "dbeaverSourceRollback"
    | "nativeExternalConsumeGhosttyDraft"
    | "nativeExternalStatus"
    | "nativeExternalInstall"
    | "nativeExternalLaunch"
    | "nativeReloadStatus"
    | "nativeReload"
    | "nativeReloadAuto"
    | "nativeExternalSetMod"
    | "nativeExternalPrepareEdit"
    | "nativeExternalRollbackEdit"
    | "nativeExternalHandySnippets"
    | "nativeExternalRemove"
    | "captureView";
  change?: AppSetting;
  captureKind?: AppViewCaptureKind;
  guestWebContentsId?: number;
  frequency?: "daily" | "manual" | "weekly" | "now";
  page?: "next" | "previous";
  workspace?: string;
  waitMs?: number;
  retryStartup?: boolean;
  trialId?: string;
  reviewedPatch?: string;
  inactivePreviewId?: string;
  chatSave?: ChatSave;
  reviewedUrl?: string;
  mailboxId?: string;
  id?: string;
  force?: boolean;
  reload?: boolean;
  modId?: string;
  version?: string;
  repo?: string;
  slug?: string;
  revision?: string;
  editionId?: string;
  enabled?: boolean;
  frames?: string;
  consented?: boolean;
  repairOnly?: boolean;
  /** Someone pressed Open: bring the app's window in front of Agent-Native. */
  front?: boolean;
  switchId?: string;
  expiresAt?: number;
  cancel?: boolean;
  hold?: boolean;
  draftOnly?: boolean;
  buildThread?: string;
  displayName?: string;
  macApp?: { name: string; url: string; icon?: string };
  reviewedCss?: string;
  reviewedDigest?: string;
  account?: string;
  modPath?: string;
  includeDestination?: boolean;
  selectedChange?: string;
  modUrl?: string;
  fit?: boolean;
  fitPatch?: string;
  reason?: string;
  listingEdit?: { title: string; summary: string; icon: string };
  receiptId?: string;
  profileEditId?: string;
  snippets?: readonly { phrase: string; value: string }[];
  checkpointId?: string;
  blenderAction?: string;
  blenderParams?: Record<string, unknown>;
  nativeWindowMode?: "side-by-side" | "off";
  nativeProcess?: string;
  meetingTitle?: string;
  meetingToken?: string;
  windowWidth?: number;
  appflowyAction?: string;
  appflowyParams?: Record<string, unknown>;
  dbeaverAction?: string;
  dbeaverParams?: Record<string, unknown>;
  mod?: SourceMod;
  teamKey?: string;
  teamBase?: string;
  teamEnv?: string;
  listing?: TeamListing;
  theme?: "dark" | "light" | null;
  rect?: { x: number; y: number; width: number; height: number } | null;
  /** bounds: answer a picture of the placed app view instead of moving it. */
  still?: true;
  separate?: true;
};
export type AppListing = {
  name: string;
  description: string;
  icon: string;
  tiles: [string, string];
  recipe: string;
  repo?: string;
  revision?: string;
};
export type CommunityListing = Omit<AppListing, "tiles"> & {
  tiles: string[];
  id: string;
  repo: string;
  revision: string;
  stars: number;
  featured?: boolean;
};
export type ProposedMod = {
  mod: SourceMod;
  listing: Pick<ModListing, "title" | "summary"> & {
    tags: string[];
    screenshots: string[];
    extras: Record<string, string>;
  };
};
export type IncompleteMod = Pick<ProposedMod, "listing"> & { missingScreenshots: number[] };
export type GitHubModPreview = {
  digest: string;
  mod: SourceMod;
  title: string;
  summary: string;
  files: string[];
  icon?: string;
  author?: string;
  source: { repo: string; url: string; revision?: string };
};
/** A mod that changes an app's own files beyond what the editor edits. Desktop hands it to an-mod. */
export type FullSourceReview = {
  reviewId: string;
  appRevision: string;
  repo: string;
  app: string;
  title: string;
  summary: string;
  author?: string;
  files: string[];
  notes: string[];
  source: { repo: string; url: string };
};
export type FullSourceOutcome =
  | { outcome: "opened" | "source"; folder: string }
  | { outcome: "cancelled" };
export type PublishedMod = ProposedMod & {
  id?: string;
  digest: string;
  repo: string;
  revision: string;
  path?: string;
  /** The Store has proven this combination. Missing means it has not. */
  installable?: boolean;
};
export type CanonicalModBundlePreview = {
  id: string;
  path: string;
  files: {
    "mod.json": string;
    "README.md": string;
    "changes.patch": string;
  };
};
export type ReviewReceipt = {
  repo?: string;
  revision?: string;
  path?: string;
  id: string;
  status: "pending" | "approved" | "rejected" | "blocked" | "withdrawn";
  reason?: string;
};
type Reply = Partial<SourceStatus> & {
  /** bounds with `still`: the app view as a PNG data URL, when it is on screen. */
  still?: string;
  blocked?: boolean;
  paused?: boolean;
  rebuildable?: boolean;
  cancelled?: boolean;
  hasProposal?: boolean;
  proposalStamp?: string;
  proposalIncomplete?: boolean;
  incompleteMod?: IncompleteMod;
  /** localSave kept a new version rather than the one already saved. */
  changed?: boolean;
  modDraft?: ProposedMod;
  includedChanges?: { id: string; savedAt: string; files: string[] }[];
  modBundle?: CanonicalModBundlePreview;
  exported?: boolean;
  proposalDigest?: string;
  savedDigest?: string;
  destination?: { account: string; name?: string; repo?: string; path?: string };
  files?: string[];
  receipt?: ReviewReceipt;
  signInRequired?: "store" | "github";
  /** A submitted draft whose review status could not be read. */
  receiptError?: string;
  publicMods?: PublishedMod[];
  linkedMods?: (Pick<PublishedMod, "id" | "repo" | "revision" | "digest"> & {
    linked: true;
    path: string;
    mod: { app: string };
    listing: Pick<PublishedMod["listing"], "title" | "summary" | "screenshots">;
  })[];
  modsChanged?: boolean;
  modUrl?: GitHubModPreview;
  fullSource?: FullSourceReview;
  fullSourceRun?: FullSourceOutcome;
  safety?: { warnings: string[]; hosts: string[]; files: string[] };
  fitSource?: { patch: string; files: { path: string; content: string }[] };
  revoked?: { app: string; sha: string; title: string; latest: boolean; browser?: boolean }[];
  downloaded?: boolean;
  macApp?: { supported: boolean; installed: boolean };
  github?: {
    repo: string;
    revision: string;
    isPrivate: boolean;
    update?: string;
    retryUpdate?: boolean;
    pending?: string;
  };
  listings?: CommunityListing[];
  listing?: AppListing;
  submission?: { repo: string; revision?: string; status: "approved" | "pending" };
  communityAppCliRun?: FullSourceOutcome & { revision: string };
  prompt?: string;
  applied?: boolean;
  claimed?: boolean;
  /** Exactly what a Get would install now. Missing when the desktop cannot tell. */
  installRevision?: string;
  repair?: string;
  reviewedStatus?: import("./useReviewedMods").ReviewedStatus;
  version?: string;
  available?: string | null;
  schedule?: "daily" | "manual" | "weekly";
  checkedAt?: number;
  workspace?: string;
  base?: string;
  installedPatches?: string[];
  editorPatches?: string[];
  previousPage?: boolean;
  nextPage?: boolean;
  id?: string;
  name?: string;
  opened?: boolean;
  closed?: boolean;
  buildThread?: string;
  reviewedUrl?: string;
  apps?: Array<{
    isPrivate?: boolean;
    cliMods?: readonly { id: string; name: string }[];
    id: string;
    name: string;
    updatedAt: number;
    canRollback: boolean;
    draft?: boolean;
    hasPreview?: boolean;
    githubImport?: boolean;
    installChat?: boolean;
    buildThread?: string;
  }>;
  url?: string;
  crossOriginIsolated?: boolean;
  downloads?: boolean;
  verification?: AppVerifyImportResult;
  editionId?: string;
  nativeReady?: boolean;
  mailcraftRunning?: boolean;
  mailcraftPrevious?: boolean;
  mailcraftHasMail?: boolean;
  mailcraftCopies?: readonly { id: string; date: number }[];
  editionUrl?: string;
  css?: string;
  draftDigest?: string;
  interruptedSave?: boolean;
  styleDraft?: boolean;
  enabled?: boolean;
  reopened?: boolean;
  reopenBlocked?: boolean;
  keychainNotice?: string;
  needsReview?: boolean;
  patch?: string;
  matchesMod?: boolean;
  savedPatch?: string;
  mods?: SourceMod[];
  location?: string;
  proposal?: boolean;
  path?: string;
  item?: SourceMod;
  share?: { patch: string; base: string } | null;
  blender?: BlenderStatus;
  localWebMods?: readonly LocalWebModState[];
  /** The guest's own server answered ("up"), did not ("down"), or cannot be asked ("unknown"). */
  localWebHealth?: "up" | "down" | "unknown";
  localWebEdit?: LocalWebEditState;
  mailspring?: MailspringStatus;
  blenderResult?: Record<string, unknown>;
  appflowy?: AppFlowyStatus;
  appflowySource?: AppFlowySourceStatus;
  appflowyResult?: Record<string, unknown>;
  nativeWindowMode?: "side-by-side" | "off";
  nativeSelectedText?: string;
  nativeSelectionPid?: number;
  meeting?: MeetingPreview;
  windowWidth?: number;
  dbeaver?: DBeaverStatus;
  genofficeBuildFiles?: number;
  dbeaverSource?: DBeaverSourceStatus;
  dbeaverResult?: Record<string, unknown>;
  ghosttyPrompt?: string | null;
  meetilyRepairRequired?: boolean;
  nativeExternal?: NativeExternalAppStatus;
  liveSnippets?: {
    state: string;
    problem?: string;
    snippets: readonly { phrase: string; value: string }[] | null;
  };
  nativeReload?: NativeReloadStatus;
  capture?: AppViewCaptureReply;
  personal?: import("@t3tools/shared/personalApps").PersonalReply;
  team?: TeamReply;
  source?: "team";
  recordPending?: boolean;
  checkpoints?: import("./CheckpointPopover").CheckpointEntry[];
  dirty?: boolean;
  /** The chosen version no longer fits the current app. */
  conflict?: boolean;
  trialId?: string;
  trialEnded?: boolean;
  restoreIssue?: "unverified" | "offline";
  restoreBlocked?: boolean;
  blockedBeforeOpen?: boolean;
  /** The unmodified build and the kept edition are both on this computer. */
  canViewOriginal?: boolean;
  viewingOriginal?: boolean;
  /** editorStatus: every open frame of this editor, in every window. */
  frames?: { views: number; elsewhere: number; key: string };
  /** editorViewOriginal: FigCraft had unsaved work when it would have switched, so nothing did. */
  unsaved?: boolean;
  /** editorViewOriginal: the switch was cancelled or ran out of time before it could happen. */
  expired?: boolean;
  /** editorViewOriginal with `hold`: every other window answered that it holds its views. */
  held?: boolean;
};
const bridge = (
  globalThis as typeof globalThis & {
    launcherPackages?: {
      appleSiliconSupported?: boolean;
      t3Supported?: boolean;
      t3ShortcutSupported?: boolean;
      source?: (
        request: Request,
        onPreparing?: () => void,
        verifyTarget?: () => boolean,
      ) => Promise<Reply>;
      onAppTabStopped?: (listener: (id: string, feedback?: string) => void) => () => void;
      onLocalWebSelection?: (
        listener: (event: { id: LocalWebId; action: string; selection: string }) => void,
      ) => () => void;
      onT3Update?: (
        listener: (
          phase: "running" | "succeeded" | "failed" | "automatic" | "confirmed" | "mac",
        ) => void,
      ) => () => void;
      onT3WindowChange?: (listener: (separate: boolean) => void, appId?: string) => () => void;
    };
  }
).launcherPackages;
export const hasSource = !!bridge?.source;
export const hasT3 = hasSource && bridge?.t3Supported !== false;
export const hasAppleSilicon =
  hasSource && (bridge?.appleSiliconSupported ?? bridge?.t3Supported !== false);
export const hasT3Shortcut = hasT3 && bridge?.t3ShortcutSupported === true;
export function subscribeToTabStop(listener: (id: string, feedback?: string) => void) {
  return bridge?.onAppTabStopped?.(listener);
}
export function onLocalWebSelection(
  listener: (event: { id: LocalWebId; action: string; selection: string }) => void,
) {
  return bridge?.onLocalWebSelection?.(listener);
}
export function subscribeToT3Update(
  listener: (phase: "running" | "succeeded" | "failed" | "automatic" | "confirmed" | "mac") => void,
) {
  return bridge?.onT3Update?.(listener);
}
export function subscribeToT3Window(listener: (separate: boolean) => void, appId = "t3") {
  return bridge?.onT3WindowChange?.(listener, appId);
}
// One port per window. The initiating window already handles its own reopen.
let trials: BroadcastChannel | undefined;
export function subscribeTrialEnds(listener: (id: string) => void) {
  const channel = new BroadcastChannel("launcher-trial-ended");
  trials = channel;
  channel.onmessage = ({ data }) => {
    if (typeof data === "string") listener(data);
  };
  return () => {
    channel.close();
    if (trials === channel) trials = undefined;
  };
}
export function source(request: Request, onPreparing?: () => void, verifyTarget?: () => boolean) {
  if (!bridge?.source) throw new Error("Source editing requires the desktop launcher.");
  if (request.action === "editorDiscard" && request.id) {
    const id = request.id;
    return bridge.source(request).then((reply) => {
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel only supports same-origin messages.
      if (reply.trialEnded) trials?.postMessage(id);
      return reply;
    });
  }
  if (verifyTarget) return bridge.source(request, onPreparing, verifyTarget);
  return onPreparing ? bridge.source(request, onPreparing) : bridge.source(request);
}

/** Exactly what a Get of this app, or of a mod in it, would install now. */
export async function pinnedInstall(id: string, modId: string | undefined) {
  const reply = await source({ action: "installRevision", id, ...(modId && { ids: [modId] }) });
  return reply.installRevision;
}

export function supportsProductionBuild(id: string) {
  return id === "t3" ? hasT3 : hasSource && !!editorSourceById(id);
}

export async function productionBuild(id: string, command: BuildCommand) {
  const { paused, building, rebuildable, updatePending } = await source({
    action: "productionBuild",
    id,
    command,
  });
  if (
    typeof paused !== "boolean" ||
    typeof building !== "boolean" ||
    typeof rebuildable !== "boolean"
  )
    throw new Error("App build controls are unavailable.");
  // The host refuses a rebuild with nothing saved and says so here instead of failing.
  if (command === "rebuild" && !rebuildable) throw new Error("Nothing is saved to rebuild.");
  if (command === "rebuild") window.dispatchEvent(new Event("launcher-source-updated"));
  return { paused, building, rebuildable, ...(updatePending && { updatePending }) };
}

export type MeetingPreview = { token: string; title: string; count: number };
