// Apps the launcher runs from a pinned release inside an isolated tab. Each id has a manifest in
// apps/desktop/src/electron/localWeb/. Adding an app adds one id here and one manifest there.
const STATIC_EDITOR_IDS = ["drawdb", "stackedit", "mermaid", "chartdb", "mazanoke"] as const;
export function isStaticEditor(id: string) {
  return STATIC_EDITOR_IDS.some((editor) => editor === id);
}

// These apps ship static web assets and need no macOS binary or on-device build.
export function isPortableWebEditor(id: string) {
  return isStaticEditor(id) || id === "svgedit" || id === "graphviz";
}

export const LOCAL_WEB_IDS = [
  ...STATIC_EDITOR_IDS,
  "memos",
  "code-server",
  "syncthing",
  "openclaw",
  "open-webui",
  "comfyui",
  "immich",
  "svgedit",
  "graphviz",
  "jsoncrack",
  "dbgate",
] as const;

export type LocalWebId = (typeof LOCAL_WEB_IDS)[number];

// Prompt-driven source editing stays off until an app can be changed and reverted safely.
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

export function supportsImmich(platform: string, arch: string) {
  return platform === "linux" && arch === "x64";
}
