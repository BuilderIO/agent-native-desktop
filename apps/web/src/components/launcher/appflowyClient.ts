import { useSyncExternalStore } from "react";
import { randomUUID } from "~/lib/utils";
import { source } from "./sourceClient";

export interface AppFlowyAssistant {
  readonly handle: string;
  readonly name: string;
}

/** One explicit question from a document: the selected text and the optional question only. */
export interface AppFlowyPendingMention {
  readonly deliveryId: string;
  readonly threadId: string;
  readonly handle: string;
  readonly assistantName: string;
  readonly text: string;
  readonly question: string;
}

export interface AppFlowyBridgeContext {
  readonly ok: boolean;
  readonly modVersion?: string;
  readonly appVersion?: string;
  readonly pendingMentionCount?: number;
  readonly assistants?: readonly AppFlowyAssistant[];
}

export interface AppFlowyStatus {
  readonly supported: boolean;
  readonly installed: boolean;
  readonly source: "managed" | "system" | "edition" | null;
  readonly appPath: string | null;
  readonly version: string | null;
  readonly verified: boolean;
  readonly teamId: string | null;
  /** An official copy an earlier version downloaded; it cannot be opened privately and can be removed. */
  readonly legacyManaged: boolean;
  readonly mentionsEnabled?: boolean;
  readonly markdownEnabled?: boolean;
  readonly assistantEnabled: boolean;
  readonly assistantAvailable: boolean;
  readonly workspaceDir: string;
  readonly running: boolean;
  readonly bridge: AppFlowyBridgeContext | null;
}

type AppFlowyTool = "xcode" | "flutter" | "rust" | "cargo-make" | "duckscript" | "cocoapods";

export interface AppFlowySourceStatus {
  readonly prepared: boolean;
  readonly workspace: string;
  readonly version: string;
  readonly commit: string;
  readonly changed: boolean;
  readonly hasSaved: boolean;
  readonly previewReady: boolean;
  readonly canRollback: boolean;
  readonly editableRoots: readonly string[];
  readonly missingTools: readonly AppFlowyTool[];
}

async function status(
  action:
    | "appflowyStatus"
    | "appflowyLaunch"
    | "appflowyLaunchPreview"
    | "appflowySetAssistant"
    | "appflowySetMentions"
    | "appflowySetMarkdown"
    | "appflowyRemoveLegacy",
  enabled?: boolean,
): Promise<AppFlowyStatus> {
  const reply = await source({ action, ...(enabled === undefined ? {} : { enabled }) });
  if (!reply.appflowy) throw new Error("Missing AppFlowy status.");
  return reply.appflowy;
}

export const appflowyStatus = () => status("appflowyStatus");
type AppFlowyMod = "export-markdown" | "agent-mentions";
let pending:
  | { mod: AppFlowyMod | undefined; requestId: string; result: Promise<string | null> }
  | undefined;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function useAppFlowyInstall() {
  return useSyncExternalStore(subscribe, () => pending?.requestId);
}
export function cancelAppFlowyInstall(requestId: string) {
  return source({ action: "cancelOpen", requestId });
}

export async function appflowyEditionVersion() {
  const state = await appflowyStatus();
  if (!state.installed || state.source !== "edition" || !state.version)
    throw new Error("Could not build AppFlowy.");
  return state.version;
}

// Different mod requests must build in sequence.
export function ensureAppFlowy(signal?: AbortSignal, mod?: AppFlowyMod): Promise<string | null> {
  if (pending) {
    if (!mod || pending.mod === mod) return pending.result;
    return pending.result.then((version) => version && ensureAppFlowy(signal, mod));
  }
  const requestId = randomUUID();
  signal?.throwIfAborted();
  const cancel = () => void cancelAppFlowyInstall(requestId).catch(() => undefined);
  signal?.addEventListener("abort", cancel, { once: true });
  const result = source({
    action: "open",
    id: "appflowy",
    background: true,
    requestId,
    ...(mod ? { appflowyAction: mod } : {}),
  })
    .then(async (reply) => {
      if (reply.setupIssue === "cancelled") return null;
      if (reply.setupIssue || !reply.version || reply.version !== (await appflowyEditionVersion()))
        throw new Error("Could not build AppFlowy.");
      return reply.version;
    })
    .finally(() => {
      signal?.removeEventListener("abort", cancel);
      pending = undefined;
      for (const listener of listeners) listener();
    });
  pending = { requestId, result, mod };
  for (const listener of listeners) listener();
  return result;
}

export const appflowyLaunch = (assistantEnabled?: boolean) =>
  status("appflowyLaunch", assistantEnabled);
export const appflowyLaunchPreview = () => status("appflowyLaunchPreview");
export const appflowyRemoveLegacy = () => status("appflowyRemoveLegacy");
export const appflowySetMentions = (enabled: boolean) => status("appflowySetMentions", enabled);
export const appflowySetMarkdown = (enabled: boolean) => status("appflowySetMarkdown", enabled);
export const appflowySetAssistant = (enabled: boolean) => status("appflowySetAssistant", enabled);

export async function appflowyAction(
  name: "sync_assistants" | "claim_pending_mentions" | "post_thread_reply",
  params?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const reply = await source({
    action: "appflowyAction",
    appflowyAction: name,
    ...(params ? { appflowyParams: params } : {}),
  });
  return reply.appflowyResult ?? {};
}

async function sourceStatus(
  action:
    | "appflowySourceStatus"
    | "appflowySourcePreview"
    | "appflowySourceSave"
    | "appflowySourceDiscard"
    | "appflowySourceRollback",
  reviewedPatch?: string,
) {
  const reply = await source({ action, ...(reviewedPatch === undefined ? {} : { reviewedPatch }) });
  return { status: reply.appflowySource, setupIssue: reply.setupIssue };
}

export const appflowySourceStatus = async () => {
  const { status: next } = await sourceStatus("appflowySourceStatus");
  if (!next) throw new Error("Missing AppFlowy source status.");
  return next;
};
export const appflowySourcePreview = (reviewedPatch: string) =>
  sourceStatus("appflowySourcePreview", reviewedPatch);
export const appflowySourceSave = () => sourceStatus("appflowySourceSave");
export const appflowySourceDiscard = (reviewedPatch?: string) =>
  sourceStatus("appflowySourceDiscard", reviewedPatch);

export async function appflowySourceReview(): Promise<string> {
  const reply = await source({ action: "appflowySourceReview" });
  return reply.patch ?? "";
}

/** The text highlighted in the AppFlowy window, or "" when nothing is selected or Accessibility is off. */
export const appflowySelectedText = async () =>
  (await source({ action: "nativeSelection", nativeProcess: "AppFlowy" })).nativeSelectedText ?? "";
