import { source } from "./sourceClient";

export interface LocalWebModState {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly enabled: boolean;
}

export async function localWebMods(id: string) {
  return (await source({ action: "localWebMods", id })).localWebMods ?? [];
}

export async function setLocalWebMod(id: string, modId: string, enabled: boolean) {
  return (await source({ action: "localWebSetMod", id, modId, enabled })).localWebMods ?? [];
}

export interface LocalWebEditState {
  readonly changed: boolean;
  readonly previewing: boolean;
  readonly canUndo: boolean;
  readonly hasSaved: boolean;
}

const idle: LocalWebEditState = {
  changed: false,
  previewing: false,
  canUndo: false,
  hasSaved: false,
};

export async function localWebEditWorkspace(id: string) {
  const { workspace, prompt } = await source({ action: "localWebEditWorkspace", id });
  if (!workspace) throw new Error("No workspace.");
  return { workspace, prompt: prompt ?? "" };
}

export async function localWebEdit(
  id: string,
  step: "Status" | "Preview" | "Keep" | "Discard" | "Rollback",
) {
  return (await source({ action: `localWebEdit${step}`, id })).localWebEdit ?? idle;
}
