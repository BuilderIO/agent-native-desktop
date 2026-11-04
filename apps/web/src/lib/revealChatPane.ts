import { revealWorkspaceAppChat } from "@agent-native/shell";
import { dispatchSnapShotComposerFocus } from "./desktopSnapShot";

/** How many times to re-ask the chat for composer focus, and how far apart. Revealing the pane is a
 * store update, so the first attempts can land before the composer is visible enough to take focus. */
const FOCUS_ATTEMPTS = 8;
const FOCUS_RETRY_MS = 60;

function composerHasFocus(): boolean {
  if (typeof document === "undefined") return false;
  const active = document.activeElement;
  return active instanceof Element && active.closest(".chat-composer-lane") !== null;
}

/**
 * A new thread must land in a visible composer. With an app filling the main area the chat pane is
 * hidden, so reveal the split layout first and then keep asking for composer focus until it takes it:
 * a single dispatch fired before the pane is visible is dropped, and nothing else asks again
 * (measured on the installed build: focus stayed on body).
 */
export function revealChatPaneForNewThread(): void {
  if (!revealWorkspaceAppChat()) return;
  if (typeof window === "undefined") return;
  let attempts = 0;
  const askForFocus = () => {
    attempts += 1;
    dispatchSnapShotComposerFocus();
    if (composerHasFocus() || attempts >= FOCUS_ATTEMPTS) return;
    window.setTimeout(askForFocus, FOCUS_RETRY_MS);
  };
  window.setTimeout(askForFocus, FOCUS_RETRY_MS);
}
