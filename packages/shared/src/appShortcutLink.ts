/** Argument a Mac app shortcut passes to Agent-Native to open one installed app. */
const APP_SHORTCUT_FLAG = "--launcher-open-app=";

const LINK_PREFIX = "agent-native-shortcut:open?href=";

const EDITOR_PREFIX = "agentnative-app://open/";
const editorId = /^[a-z0-9][a-z0-9-]{0,79}$/;

const isWebUrl = (value: string) => {
  if (!URL.canParse(value)) return false;
  const { protocol } = new URL(value);
  return protocol === "http:" || protocol === "https:";
};

/** A Store app that opens locally has no web address, so its shortcut carries its catalog ID. */
export function editorShortcutHref(id: string): string {
  return EDITOR_PREFIX + id;
}

/** The catalog ID an editor shortcut opens, or null when the href is a web URL or anything else. */
export function readEditorShortcutHref(href: string): string | null {
  if (!href.startsWith(EDITOR_PREFIX)) return null;
  const id = href.slice(EDITOR_PREFIX.length);
  return editorId.test(id) ? id : null;
}

/** True for the two destinations a shortcut may open: a web app URL or a local Store app. */
const isShortcutHref = (value: string) => isWebUrl(value) || readEditorShortcutHref(value) !== null;

export function appShortcutArgument(href: string): string {
  return APP_SHORTCUT_FLAG + href;
}

/** The app URL or editor href a shortcut launch carries, or null when the argument is not ours. */
export function readAppShortcutArgument(value: string): string | null {
  if (!value.startsWith(APP_SHORTCUT_FLAG)) return null;
  const href = value.slice(APP_SHORTCUT_FLAG.length);
  return isShortcutHref(href) ? href : null;
}

/** The in-process link the desktop sends to the renderer. It never leaves the app. */
export function appShortcutLink(href: string): string {
  return LINK_PREFIX + encodeURIComponent(href);
}

export function readAppShortcutLink(value: string): string | null {
  if (!value.startsWith(LINK_PREFIX)) return null;
  const href = decodeURIComponent(value.slice(LINK_PREFIX.length));
  return isShortcutHref(href) ? href : null;
}
