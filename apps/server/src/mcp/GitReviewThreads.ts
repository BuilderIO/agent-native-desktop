import type { ThreadId } from "@t3tools/contracts";

/** The Agent Native Git app id a mention names when it shares a diff review. */
export const GIT_REVIEW_APP_ID = "agent-native-git";

/**
 * The discussion thread that was handed the one Git diff the desktop shares, keyed to the
 * conversation id it was shared under. The desktop keeps a single share, so a newer one replaces
 * the older thread at once. Tool listing reads this synchronously, so it is a plain map: a restart
 * empties it and the read tool then fails closed. It names no diff; the desktop holds the text.
 */
const bound = new Map<string, string>();

export const bindGitReviewThread = (threadId: ThreadId, conversationId: string): void => {
  bound.clear();
  bound.set(threadId, conversationId);
};

export const gitReviewConversation = (threadId: ThreadId): string | undefined =>
  bound.get(threadId);

export const releaseGitReviewThread = (threadId: ThreadId): void => {
  bound.delete(threadId);
};

export const clearGitReviewThreads = (): void => bound.clear();
