import { source } from "./sourceClient";

export interface DBeaverAssistant {
  readonly handle: string;
  readonly name: string;
}

/** One explicit question from the SQL editor: the selected SQL and the optional question only. */
export interface DBeaverPendingMention {
  readonly deliveryId: string;
  readonly threadId: string;
  readonly handle: string;
  readonly assistantName: string;
  readonly sql: string;
  readonly dialect: string;
  readonly question: string;
}

export interface DBeaverBridgeContext {
  readonly ok: boolean;
  readonly modVersion?: string;
  readonly enabled?: boolean;
  readonly dbeaverVersion?: string;
  readonly pendingMentionCount?: number;
  readonly assistants?: readonly DBeaverAssistant[];
}

export interface DBeaverStatus {
  readonly supported: boolean;
  readonly installed: boolean;
  readonly source: "managed" | "system" | "edition" | null;
  readonly appPath: string | null;
  readonly version: string | null;
  readonly verified: boolean;
  readonly teamId: string | null;
  readonly assistantEnabled: boolean;
  readonly assistantId: string;
  readonly studioEnabled: boolean;
  readonly studioId: string;
  readonly mermaidEnabled: boolean;
  readonly compareEnabled: boolean;
  readonly studioRestartRequired: boolean;
  readonly running: boolean;
  readonly bridge: DBeaverBridgeContext | null;
}

export interface DBeaverSourceStatus {
  readonly prepared: boolean;
  readonly workspace: string;
  readonly version: string;
  readonly commit: string;
  readonly changed: boolean;
  readonly hasSaved: boolean;
  readonly previewReady: boolean;
  readonly canRollback: boolean;
  readonly editableRoots: readonly string[];
}

async function status(
  action:
    | "dbeaverStatus"
    | "dbeaverInstall"
    | "dbeaverLaunch"
    | "dbeaverLaunchPreview"
    | "dbeaverSetAssistant"
    | "dbeaverSetStudio"
    | "dbeaverSetMermaid"
    | "dbeaverSetCompare"
    | "dbeaverRemove",
  enabled?: boolean,
): Promise<DBeaverStatus> {
  const reply = await source({ action, ...(enabled === undefined ? {} : { enabled }) });
  if (!reply.dbeaver) throw new Error("Missing DBeaver status.");
  return reply.dbeaver;
}

export const dbeaverStatus = () => status("dbeaverStatus");
export const dbeaverInstall = () => status("dbeaverInstall");
export const dbeaverLaunch = (assistantEnabled?: boolean) =>
  status("dbeaverLaunch", assistantEnabled);
export const dbeaverLaunchPreview = () => status("dbeaverLaunchPreview");
export const dbeaverSetAssistant = (enabled: boolean) => status("dbeaverSetAssistant", enabled);
export const dbeaverSetCompare = (enabled: boolean) => status("dbeaverSetCompare", enabled);
export const dbeaverSetMermaid = (enabled: boolean) => status("dbeaverSetMermaid", enabled);
export const dbeaverSetStudio = (enabled: boolean) => status("dbeaverSetStudio", enabled);

export async function dbeaverAction(
  name: "sync_assistants" | "claim_pending_mentions" | "post_thread_reply" | "writeScript",
  params?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const reply = await source({
    action: "dbeaverAction",
    dbeaverAction: name,
    ...(params ? { dbeaverParams: params } : {}),
  });
  return reply.dbeaverResult ?? {};
}

/** Chat's out-of-box SQL path: saves the script in DBeaver's workspace and opens it, no screen control. */
export async function writeDBeaverScript(
  sql: string,
  name?: string,
): Promise<{ status: "opened" | "unavailable" | "failed"; detail?: string }> {
  try {
    const current = await dbeaverStatus();
    if (!current.supported || !current.installed) return { status: "unavailable" };
    const result = await dbeaverAction("writeScript", { sql, ...(name ? { name } : {}) });
    return {
      status: "opened",
      ...(typeof result.file === "string" ? { detail: result.file } : {}),
    };
  } catch (error) {
    return { status: "failed", ...(error instanceof Error ? { detail: error.message } : {}) };
  }
}

async function sourceStatus(
  action:
    | "dbeaverSourceStatus"
    | "dbeaverSourcePrepare"
    | "dbeaverSourcePreview"
    | "dbeaverSourceSave"
    | "dbeaverSourceDiscard"
    | "dbeaverSourceRollback",
  reviewedPatch?: string,
) {
  const reply = await source({ action, ...(reviewedPatch === undefined ? {} : { reviewedPatch }) });
  return { status: reply.dbeaverSource, setupIssue: reply.setupIssue };
}

export const dbeaverSourceStatus = async () => {
  const { status: next } = await sourceStatus("dbeaverSourceStatus");
  if (!next) throw new Error("Missing DBeaver source status.");
  return next;
};
export const dbeaverSourcePrepare = () => sourceStatus("dbeaverSourcePrepare");
export const dbeaverSourcePreview = (reviewedPatch: string) =>
  sourceStatus("dbeaverSourcePreview", reviewedPatch);
export const dbeaverSourceSave = () => sourceStatus("dbeaverSourceSave");
export const dbeaverSourceDiscard = (reviewedPatch?: string) =>
  sourceStatus("dbeaverSourceDiscard", reviewedPatch);
export const dbeaverSourceRollback = () => sourceStatus("dbeaverSourceRollback");

export async function dbeaverSourceReview(): Promise<string> {
  const reply = await source({ action: "dbeaverSourceReview" });
  return reply.patch ?? "";
}
