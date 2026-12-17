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
