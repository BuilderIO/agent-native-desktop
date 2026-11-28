import { companionKey, useCompanion, usePendingApp } from "../workspace-apps/companionStore";
import { AGENT_NATIVE_ENVIRONMENT_ID } from "./chatBackend";

/**
 * True while the chat has nothing to show: no messages and no app open (or about to open) in it.
 * The new-chat screen and the bottom bar's chat slot both follow this, so they never disagree.
 */
export function useEmptyChat(chat: {
  readonly threadId: string;
  readonly feed: readonly unknown[];
  readonly pendingApprovals?: readonly unknown[];
}): boolean {
  const hasApp = useCompanion(companionKey(AGENT_NATIVE_ENVIRONMENT_ID, chat.threadId)) !== null;
  const appPending = usePendingApp();
  return (
    chat.feed.length === 0 && (chat.pendingApprovals?.length ?? 0) === 0 && !hasApp && !appPending
  );
}
