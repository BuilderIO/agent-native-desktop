import type { DraftId } from "../composerDraftStore";
import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";

/** The chat an app shows: a sent thread, or a draft that has not been sent yet. */
export type AppChatRef =
  | { readonly kind: "thread"; readonly environmentId: EnvironmentId; readonly threadId: ThreadId }
  | { readonly kind: "draft"; readonly draftId: DraftId };

export type AppChatChoice =
  | { readonly kind: "thread"; readonly threadRef: ScopedThreadRef }
  | { readonly kind: "draft"; readonly draftId: DraftId }
  | { readonly kind: "create" };

interface DraftLookup {
  readonly originApp?: string | null;
  readonly promotedTo?: ScopedThreadRef | null;
}

interface ThreadLookup {
  readonly originApp: string | null;
  readonly archivedAt: string | null;
}

/**
 * Which chat to show when an app opens. The remembered chat wins while it still belongs to the app;
 * a deleted or archived thread, a discarded draft, or a draft that another app took over (an empty
 * draft follows the app it is shown beside) means the app gets a fresh chat instead.
 */
export function resolveAppChat(input: {
  readonly appKey: string;
  readonly remembered: AppChatRef | undefined;
  readonly readDraft: (draftId: DraftId) => DraftLookup | null;
  readonly readThread: (threadRef: ScopedThreadRef) => ThreadLookup | null;
}): AppChatChoice {
  const { appKey, remembered } = input;
  if (!remembered) return { kind: "create" };
  const threadChoice = (threadRef: ScopedThreadRef): AppChatChoice => {
    const thread = input.readThread(threadRef);
    return thread && thread.archivedAt === null && thread.originApp === appKey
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
  if (!draft) return { kind: "create" };
  if (draft.promotedTo) return threadChoice(draft.promotedTo);
  return (draft.originApp ?? null) === appKey
    ? { kind: "draft", draftId: remembered.draftId }
    : { kind: "create" };
}
