import { gitDesktopPreview } from "./gitDesktopClient";
import { source } from "./sourceClient";

export interface GitDesktopSourceMod {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly applied: boolean;
}

export interface GitDesktopSourceStatus {
  readonly prepared: boolean;
  readonly workspace: string;
  readonly version: string;
  readonly commit: string;
  readonly changed: boolean;
  readonly hasSaved: boolean;
  readonly previewReady: boolean;
  readonly canRollback: boolean;
  readonly editableRoots: readonly string[];
  readonly mods: readonly GitDesktopSourceMod[];
}

/** Source editing exists only where the Agent Native Git preview does. */
export const gitSourceAvailable = gitDesktopPreview;

async function sourceStatus(
  action:
    | "gitSourceStatus"
    | "gitSourcePrepare"
    | "gitSourcePreview"
    | "gitSourceSave"
    | "gitSourceDiscard"
    | "gitSourceRollback",
  reviewedPatch?: string,
) {
  const reply = await source({ action, ...(reviewedPatch === undefined ? {} : { reviewedPatch }) });
  return { status: reply.gitSource, setupIssue: reply.setupIssue };
}

export const gitSourceStatus = async () => {
  const { status } = await sourceStatus("gitSourceStatus");
  if (!status) throw new Error("Missing Agent Native Git source status.");
  return status;
};
export const gitSourcePrepare = () => sourceStatus("gitSourcePrepare");
export const gitSourcePreview = (reviewedPatch: string) =>
  sourceStatus("gitSourcePreview", reviewedPatch);
export const gitSourceSave = () => sourceStatus("gitSourceSave");
export const gitSourceDiscard = () => sourceStatus("gitSourceDiscard");
export const gitSourceRollback = () => sourceStatus("gitSourceRollback");

export async function gitSourceReview(): Promise<string> {
  const reply = await source({ action: "gitSourceReview" });
  return reply.patch ?? "";
}

export async function gitSourceMod(modId: string, enabled: boolean) {
  const reply = await source({ action: "gitSourceMod", gitMod: modId, enabled });
  if (!reply.gitSource) throw new Error("Missing Agent Native Git source status.");
  return reply.gitSource;
}

export async function gitLaunchPreview(repo?: string) {
  const reply = await source({
    action: "gitLaunchPreview",
    ...(repo === undefined ? {} : { gitRepo: repo }),
  });
  return reply.git;
}
