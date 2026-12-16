/** Argument a Mac app shortcut passes to Agent-Native to open one installed app. */
const APP_SHORTCUT_FLAG = "--launcher-open-app=";

const LINK_PREFIX = "agent-native-shortcut:open?href=";

const isWebUrl = (value: string) => {
  if (!URL.canParse(value)) return false;
  const { protocol } = new URL(value);
  return protocol === "http:" || protocol === "https:";
};

export function appShortcutArgument(href: string): string {
  return APP_SHORTCUT_FLAG + href;
}

/** The app URL a shortcut launch carries, or null when the argument is not ours. */
export function readAppShortcutArgument(value: string): string | null {
  if (!value.startsWith(APP_SHORTCUT_FLAG)) return null;
  const href = value.slice(APP_SHORTCUT_FLAG.length);
  return isWebUrl(href) ? href : null;
}

/** The in-process link the desktop sends to the renderer. It never leaves the app. */
export function appShortcutLink(href: string): string {
  return LINK_PREFIX + encodeURIComponent(href);
}

export function readAppShortcutLink(value: string): string | null {
  if (!value.startsWith(LINK_PREFIX)) return null;
  const href = decodeURIComponent(value.slice(LINK_PREFIX.length));
  return isWebUrl(href) ? href : null;
}
