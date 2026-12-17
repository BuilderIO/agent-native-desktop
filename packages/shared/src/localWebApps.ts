// Apps the launcher runs from a pinned release inside an isolated tab. Each id has a manifest in
// apps/desktop/src/electron/localWeb/. Adding an app adds one id here and one manifest there.
export const LOCAL_WEB_IDS = [
  "memos",
  "code-server",
  "syncthing",
  "openclaw",
  "open-webui",
  "comfyui",
] as const;

export type LocalWebId = (typeof LOCAL_WEB_IDS)[number];

// Get stays hidden until an app can be changed from a prompt as well as reverted.
// Adding an id here is the whole change that turns its Get on.
export const LOCAL_WEB_EDITABLE: readonly LocalWebId[] = [];

// Apps that run only on Apple silicon Macs, because an upstream dependency ships no Intel build.
const LOCAL_WEB_APPLE_SILICON_ONLY: readonly LocalWebId[] = ["comfyui"];

export function needsAppleSilicon(id: string) {
  return LOCAL_WEB_APPLE_SILICON_ONLY.includes(id as LocalWebId);
}

export function isLocalWebEditable(id: string) {
  return LOCAL_WEB_EDITABLE.includes(id as LocalWebId);
}

export function isLocalWebId(id: unknown): id is LocalWebId {
  return LOCAL_WEB_IDS.includes(id as LocalWebId);
}
