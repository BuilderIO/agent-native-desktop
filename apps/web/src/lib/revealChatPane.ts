import { revealWorkspaceAppChat } from "@agent-native/shell";
import { dispatchSnapShotComposerFocus } from "./desktopSnapShot";

/**
 * A new thread must land in a visible composer. With an app filling the main area the chat pane is
 * hidden, so reveal the split layout first and only then move focus into the fresh composer (the
 * focus event is dispatched after the layout change has painted).
 */
export function revealChatPaneForNewThread(): void {
  const revealed = revealWorkspaceAppChat();
  if (!revealed) return;
  if (typeof window === "undefined") return;
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => dispatchSnapShotComposerFocus());
  });
}
