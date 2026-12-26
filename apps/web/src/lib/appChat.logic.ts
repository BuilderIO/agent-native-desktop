import type { DraftId } from "../composerDraftStore";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

/** The chat an app shows: a sent thread, or a draft that has not been sent yet. */
export type AppChatRef =
  | { readonly kind: "thread"; readonly environmentId: EnvironmentId; readonly threadId: ThreadId }
  | { readonly kind: "draft"; readonly draftId: DraftId };

export type AppChatChoice =
  | { readonly kind: "lookup"; readonly threadRef: ScopedThreadRef }
  | { readonly kind: "thread"; readonly threadRef: ScopedThreadRef }
  | { readonly kind: "draft"; readonly draftId: DraftId }
  | { readonly kind: "create" };

export type ReopenAppChatChoice = { readonly kind: "keep" } | AppChatChoice;

interface DraftLookup {
  readonly originApp?: string | null;
  readonly promotedTo?: ScopedThreadRef | null;
}

interface ThreadLookup {
  readonly originApp: string | null;
  readonly archivedAt: string | null;
  readonly deletedAt?: string | null;
  readonly settledOverride?: string | null;
}

export function isLiveAppChat(thread: ThreadLookup | null | undefined): thread is ThreadLookup {
  return (
    thread != null &&
    thread.settledOverride !== "settled" &&
    thread.archivedAt === null &&
    (thread.deletedAt ?? null) === null
  );
}

/**
 * Which chat to show when an app opens. The remembered chat wins while it still belongs to the app;
 * a deleted or archived thread, a discarded draft, or a draft that another app took over (an empty
 * draft follows the app it is shown beside) means the app gets a fresh chat instead.
 */
export function resolveAppChat(input: {
  readonly appKey: string;
  readonly remembered: AppChatRef | undefined;
  readonly readPromotedDraftRedirect?: (draftId: DraftId) => ScopedThreadRef | null;
  readonly readDraft: (draftId: DraftId) => DraftLookup | null;
  readonly readThread: (threadRef: ScopedThreadRef) => ThreadLookup | null | undefined;
}): AppChatChoice {
  const { appKey, remembered } = input;
  if (!remembered) return { kind: "create" };
  const threadChoice = (threadRef: ScopedThreadRef): AppChatChoice => {
    const thread = input.readThread(threadRef);
    if (thread === undefined) return { kind: "lookup", threadRef };
    return isLiveAppChat(thread) && thread.originApp === appKey
      ? { kind: "thread", threadRef }
      : { kind: "create" };
  };
  if (remembered.kind === "thread") {
    return threadChoice({
      environmentId: remembered.environmentId,
      threadId: remembered.threadId,
    });
  }
  const draft = input.readDraft(remembered.draftId);
  if (!draft) {
    const ref = input.readPromotedDraftRedirect?.(remembered.draftId);
    return ref ? threadChoice(ref) : { kind: "create" };
  }
  if (draft.promotedTo) return threadChoice(draft.promotedTo);
  return (draft.originApp ?? null) === appKey
    ? { kind: "draft", draftId: remembered.draftId }
    : { kind: "create" };
}

/**
 * Reopening the chat sidebar keeps whichever live chat was already active (Assistant, general,
 * cross-app, or draft). Only a missing, archived, deleted, or discarded chat falls back to the app.
 */
export function resolveReopenAppChat(input: {
  readonly appKey: string;
  readonly current: AppChatRef | null;
  readonly remembered: AppChatRef | undefined;
  readonly readDraft: (draftId: DraftId) => DraftLookup | null;
  readonly readPromotedDraftRedirect?: (draftId: DraftId) => ScopedThreadRef | null;
  readonly hasDraftForThread?: (threadRef: ScopedThreadRef) => boolean;
  readonly readThread: (threadRef: ScopedThreadRef) => ThreadLookup | null | undefined;
}): ReopenAppChatChoice {
  const { current } = input;
  if (current) {
    if (current.kind === "thread") {
      const threadRef: ScopedThreadRef = {
        environmentId: current.environmentId,
        threadId: current.threadId,
      };
      const thread = input.readThread(threadRef);
      if (
        thread === undefined ||
        isLiveAppChat(thread) ||
        (thread === null && input.hasDraftForThread?.(threadRef))
      ) {
        return { kind: "keep" };
      }
    } else {
      const draft = input.readDraft(current.draftId);
      if (draft) {
        if (!draft.promotedTo) return { kind: "keep" };
        if (isLiveAppChat(input.readThread(draft.promotedTo))) {
          return { kind: "thread", threadRef: draft.promotedTo };
        }
      } else {
        const redirect = input.readPromotedDraftRedirect?.(current.draftId) ?? null;
        if (redirect && isLiveAppChat(input.readThread(redirect))) {
          return { kind: "thread", threadRef: redirect };
        }
      }
    }
  }
  return resolveAppChat(input);
}
