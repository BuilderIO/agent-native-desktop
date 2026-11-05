import type { MacosPrivacyPane } from "./permission-status.ts";

// macOS already reports Screen Recording allowed, so a grant button would be a dead end; the
// source's static pane list cannot tell this apart from a missing permission. Only an explicit
// true counts, so a person whose permission really is missing still gets the fixing instruction.
export function screenAllowedButBlocked(
  permissionRecording: boolean,
  panes: readonly MacosPrivacyPane[],
  screenStatus: boolean | null,
): boolean {
  return permissionRecording && panes.includes("screen") && screenStatus === true;
}

/** Plain sentence shown instead of a grant instruction macOS would not honour. */
export const screenAllowedButBlockedMessage =
  "Screen recording is already allowed in macOS Settings. Quit and reopen Agent-Native to apply it, or try again.";

/** Panes the banner may still offer when Screen is already allowed: the others can be missing. */
export function panesWithoutScreen(panes: readonly MacosPrivacyPane[]): MacosPrivacyPane[] {
  return panes.filter((pane) => pane !== "screen");
}
