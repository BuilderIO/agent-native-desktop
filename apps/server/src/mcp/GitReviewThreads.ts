import type { ThreadId } from "@t3tools/contracts";

/** The Agent Native Git app id a mention names when it shares a diff review. */
export const GIT_REVIEW_APP_ID = "agent-native-git";

const MAX_BOUND_THREADS = 256;

/**
 * Discussion threads that were handed one Git review, keyed to the conversation id the desktop
 * shared it under. Tool listing reads this synchronously, so it is a plain map: a restart empties
 * it and the read tool then fails closed. It names no diff; the desktop holds the shared text.
 */
const bound = new Map<string, string>();

export const bindGitReviewThread = (threadId: ThreadId, conversationId: string): void => {
  bound.delete(threadId);
  bound.set(threadId, conversationId);
  for (const oldest of bound.keys()) {
    if (bound.size <= MAX_BOUND_THREADS) break;
    bound.delete(oldest);
  }
};

export const gitReviewConversation = (threadId: ThreadId): string | undefined =>
  bound.get(threadId);

export const releaseGitReviewThread = (threadId: ThreadId): void => {
  bound.delete(threadId);
};

export const clearGitReviewThreads = (): void => bound.clear();
