import type { BlenderStatus } from "./blenderClient";

export type SourceMod = {
  version: 1;
  app: "t3";
  base: string;
  name: string;
  instructions: string;
  patch: string;
};
export type SourceStatus = {
  setupIssue?: "cancelled" | "failed";
  prepared: boolean;
  hasReviewedPatch?: boolean;
  saved: boolean;
  canRollback: boolean;
  rollbackUnavailableReason?: string;
  preview: boolean;
  previewing: boolean;
  building?: boolean;
  buildAction?: "prepare" | "preview" | "upgrade";
  buildStartedAt?: number;
  coldBuild?: boolean;
  lastBuild?: {
    outcome: "succeeded" | "failed";
    durationMs: number;
    message?: string;
  };
  updatePending?: boolean;
  activeVersion?: string;
  updating?: boolean;
  updateError?: string;
  hostCapabilities?: readonly string[];
};
type Request = {
  ids?: readonly string[];
  action:
    | "reviewedList"
    | "reviewedInstall"
    | "reviewedRemove"
    | "reviewedUndo"
    | "reviewedCancel"
    | "reviewedRetry"
    | "updates"
    | "localList"
    | "localWorkspace"
    | "localPreview"
    | "localOpen"
    | "localSave"
    | "localDiscard"
    | "localRollback"
    | "localRemove"
    | "localExport"
    | "localImport"
    | "styleStatus"
    | "styleDraftDigest"
    | "styleWorkspace"
    | "stylePreview"
    | "styleSave"
    | "styleDiscard"
    | "styleEnable"
    | "editorStatus"
    | "editorPrepare"
    | "editorReview"
    | "sourceDraft"
    | "editorStageReviewed"
    | "editorPreview"
    | "editorSave"
    | "editorDiscard"
    | "editorRollback"
    | "editorUpgrade"
    | "upgrade"
    | "create"
    | "open"
    | "close"
    | "prepare"
    | "status"
    | "review"
    | "preview"
    | "save"
    | "discard"
    | "rollback"
    | "apply"
    | "submit"
    | "sync"
    | "export"
    | "import"
    | "pop"
    | "dock"
    | "shortcut"
    | "desktopShortcut"
    | "standaloneStatus"
    | "standaloneInstall"
    | "standaloneOpen"
    | "catalog"
    | "bounds"
    | "studioRemove"
    | "reviewRemove"
    | "blenderStatus"
    | "blenderInstall"
    | "blenderLaunch"
    | "blenderSetMod"
    | "blenderAction"
    | "blenderRemove";
  frequency?: "daily" | "manual" | "weekly" | "now";
  page?: "next" | "previous";
  workspace?: string;
  retryStartup?: boolean;
  reviewedPatch?: string;
  reviewedUrl?: string;
  id?: string;
  version?: string;
  revision?: string;
  editionId?: string;
  enabled?: boolean;
  reviewedCss?: string;
  reviewedDigest?: string;
  blenderAction?: string;
  blenderParams?: Record<string, unknown>;
  mod?: SourceMod;
  theme?: "dark" | "light" | null;
  rect?: { x: number; y: number; width: number; height: number } | null;
};
type Reply = Partial<SourceStatus> & {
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
  apps?: Array<{
    id: string;
    name: string;
    updatedAt: number;
    canRollback: boolean;
    draft?: boolean;
  }>;
  url?: string;
  editionUrl?: string;
  css?: string;
  draftDigest?: string;
  styleDraft?: boolean;
  enabled?: boolean;
  needsReview?: boolean;
  patch?: string;
  matchesMod?: boolean;
  savedPatch?: string;
  mods?: SourceMod[];
  location?: string;
  proposal?: boolean;
  path?: string;
  item?: SourceMod;
  blender?: BlenderStatus;
  blenderResult?: Record<string, unknown>;
};
const bridge = (
  globalThis as typeof globalThis & {
    launcherPackages?: {
      t3Supported?: boolean;
      t3ShortcutSupported?: boolean;
      source?: (request: Request) => Promise<Reply>;
      onAppTabStopped?: (listener: (id: string, feedback?: string) => void) => () => void;
      onT3Update?: (listener: (phase: "running" | "succeeded" | "failed") => void) => () => void;
      onT3WindowChange?: (listener: (separate: boolean) => void) => () => void;
    };
  }
).launcherPackages;
export const hasSource = !!bridge?.source;
export const hasT3 = hasSource && bridge?.t3Supported !== false;
export const hasT3Shortcut = hasT3 && bridge?.t3ShortcutSupported === true;
export function subscribeToTabStop(listener: (id: string, feedback?: string) => void) {
  return bridge?.onAppTabStopped?.(listener);
}
export function subscribeToT3Update(listener: (phase: "running" | "succeeded" | "failed") => void) {
  return bridge?.onT3Update?.(listener);
}
export function subscribeToT3Window(listener: (separate: boolean) => void) {
  return bridge?.onT3WindowChange?.(listener);
}
export function source(request: Request) {
  if (!bridge?.source) throw new Error("Source editing requires the desktop launcher.");
  return bridge.source(request);
}
