import { source } from "./sourceClient";

export interface LocalWebModState {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly enabled: boolean;
  /** Saved choice and the revision running in an open guest can differ. */
  readonly active?: boolean;
  readonly reopenRequired?: boolean;
}

export async function localWebMods(id: string) {
  return (await source({ action: "localWebMods", id })).localWebMods ?? [];
}

export async function localWebHealth(id: string) {
  return (await source({ action: "localWebHealth", id })).localWebHealth ?? "unknown";
}

export async function setLocalWebMod(id: string, modId: string, enabled: boolean) {
  return (await source({ action: "localWebSetMod", id, modId, enabled })).localWebMods ?? [];
}

export interface LocalWebEditState {
  readonly changed: boolean;
  readonly canUndo: boolean;
  readonly hasSaved: boolean;
}

const idle: LocalWebEditState = { changed: false, canUndo: false, hasSaved: false };

export async function localWebEditWorkspace(id: string) {
  const { workspace, prompt } = await source({ action: "localWebEditWorkspace", id });
  if (!workspace) throw new Error("No workspace.");
  return { workspace, prompt: prompt ?? "" };
}

const actions = {
  Status: "localWebEditStatus",
  Discard: "editorDiscard",
  Rollback: "editorRollback",
} as const;

export async function localWebEdit(id: string, step: keyof typeof actions) {
  return (await source({ action: actions[step], id })).localWebEdit ?? idle;
}
