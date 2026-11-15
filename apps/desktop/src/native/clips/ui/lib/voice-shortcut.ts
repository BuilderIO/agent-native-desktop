// Source app.tsx:863-888: the popover's Dictate hint names the configured voice shortcut.
// The port hardcoded "Fn" before this module existed, so a user who picked "both" or a
// custom shortcut saw the wrong label.
export type VoiceShortcutPreference =
  | "fn"
  | "cmd-shift-space"
  | "ctrl-shift-space"
  | "custom"
  | "both";

const GLYPHS: Record<string, string> = { Cmd: "⌘", Ctrl: "⌃", Alt: "⌥", Shift: "⇧" };

export function compactShortcutLabel(shortcut: string, isMac: boolean): string {
  const tokens = shortcut
    .split("+")
    .map((token) => token.trim())
    .filter(Boolean);
  return isMac ? tokens.map((token) => GLYPHS[token] ?? token).join("") : tokens.join(" ");
}

export function compactVoiceShortcutLabel(
  shortcut: VoiceShortcutPreference | string,
  customShortcut: string,
  isMac: boolean,
): string {
  switch (shortcut) {
    case "fn":
      return "Fn";
    case "cmd-shift-space":
      return compactShortcutLabel("Cmd+Shift+Space", isMac);
    case "ctrl-shift-space":
      return compactShortcutLabel("Ctrl+Shift+Space", isMac);
    case "custom":
      return customShortcut ? compactShortcutLabel(customShortcut, isMac) : "Custom";
    case "both":
      return `Fn / ${compactShortcutLabel("Cmd+Shift+Space", isMac)}`;
    default:
      return "Fn";
  }
}
