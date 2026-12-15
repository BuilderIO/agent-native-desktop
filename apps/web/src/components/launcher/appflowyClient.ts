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
  readonly assistantEnabled: boolean;
  readonly assistantAvailable: boolean;
  readonly workspaceDir: string;
  readonly running: boolean;
  readonly bridge: AppFlowyBridgeContext | null;
}

export type AppFlowyTool = "xcode" | "flutter" | "rust" | "cargo-make" | "duckscript" | "cocoapods";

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
    | "appflowyRemove",
  enabled?: boolean,
): Promise<AppFlowyStatus> {
  const reply = await source({ action, ...(enabled === undefined ? {} : { enabled }) });
  if (!reply.appflowy) throw new Error("Missing AppFlowy status.");
  return reply.appflowy;
}

export const appflowyStatus = () => status("appflowyStatus");
export const appflowyLaunch = (assistantEnabled?: boolean) =>
  status("appflowyLaunch", assistantEnabled);
export const appflowyLaunchPreview = () => status("appflowyLaunchPreview");
export const appflowyRemove = () => status("appflowyRemove");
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
    | "appflowySourcePrepare"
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
export const appflowySourcePrepare = () => sourceStatus("appflowySourcePrepare");
export const appflowySourcePreview = (reviewedPatch: string) =>
  sourceStatus("appflowySourcePreview", reviewedPatch);
export const appflowySourceSave = () => sourceStatus("appflowySourceSave");
export const appflowySourceDiscard = () => sourceStatus("appflowySourceDiscard");
export const appflowySourceRollback = () => sourceStatus("appflowySourceRollback");

export async function appflowySourceReview(): Promise<string> {
  const reply = await source({ action: "appflowySourceReview" });
  return reply.patch ?? "";
}
