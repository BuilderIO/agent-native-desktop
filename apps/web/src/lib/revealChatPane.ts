import {
  hideWorkspaceApp,
  revealWorkspaceAppChat,
  toggleWorkspaceAppChat,
} from "@agent-native/shell";
import { focusComposerOnceVisible } from "./focusComposerOnceVisible";

/**
 * A new thread must land in a visible composer. With an app filling the main area the chat pane is
 * hidden, so reveal the split layout first and then focus the composer.
 */
export function revealChatPaneForNewThread(): void {
  if (!revealWorkspaceAppChat()) return;
  focusComposerOnceVisible();
}

export function revealPlainChat(): void {
  hideWorkspaceApp();
  focusComposerOnceVisible();
}

/** The dock shortcut: the open app's chat with a focused composer, or the app at full width again.
 * False when no app is open, so the key falls through to whatever else is bound to it. */
export function toggleChatBesideApp(): boolean {
  const mode = toggleWorkspaceAppChat();
  if (mode === "panel") focusComposerOnceVisible();
  return mode !== null;
}
