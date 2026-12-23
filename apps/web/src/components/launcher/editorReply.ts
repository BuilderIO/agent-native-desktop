import { Atom } from "effect/reactivity";
import type {
  OrchestrationV2Run,
  ScopedThreadRef,
  OrchestrationV2ProjectedTurnItem,
} from "@t3tools/contracts";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadDetails } from "~/state/threads";

// Never send an unrelated chat, an intermediate tool update, or a later run back to a document.
export function editorAnswer(
  rows: readonly OrchestrationV2ProjectedTurnItem[],
  ref: ScopedThreadRef,
  deliveryId: string,
  runs: readonly OrchestrationV2Run[] = [],
) {
  const messageId = "assistant-discussion-mention:" + ref.threadId + ":" + deliveryId;
  const request = rows.find(
    (row) =>
      row.sourceThreadId === ref.threadId &&
      row.item.threadId === ref.threadId &&
      row.item.type === "user_message" &&
      row.item.messageId === messageId,
  );
  const run = request?.item.runId;
  if (!run) return null;
  const addressed = (row: OrchestrationV2ProjectedTurnItem) =>
    row.sourceThreadId === ref.threadId &&
    row.item.threadId === ref.threadId &&
    row.item.runId === run;
  const explicit = rows.findLast(
    (row) =>
      addressed(row) &&
      row.item.type === "assistant_message" &&
      row.item.phase === "final_answer" &&
      row.item.status === "completed" &&
      !row.item.streaming &&
      !row.item.delivery &&
      !row.item.parentItemId,
  );
  if (explicit?.item.type === "assistant_message") return explicit.item.text.trim().slice(0, 8000);

  // Pi can complete an assistant message before it runs a tool. Only accept an
  // unphased answer at the end of a successfully finished, matching turn.
  if (
    !runs.some(
      (r) =>
        r.id === run &&
        r.threadId === ref.threadId &&
        r.userMessageId === messageId &&
        r.status === "completed",
    )
  )
    return null;
  // A sign-in or status notice can trail the reply in the same run; it is not further work.
  const last = rows.findLast((row) => addressed(row) && !TRAILING_NOISE.has(row.item.type))?.item;
  if (
    last?.type !== "assistant_message" ||
    last.phase !== undefined ||
    last.delivery ||
    last.parentItemId ||
    last.status !== "completed" ||
    last.streaming
  )
    return null;
  return last.text.trim().slice(0, 8000);
}

const TRAILING_NOISE = new Set(["checkpoint", "system_notice", "notification"]);

const NO_FINAL_REPLY = "No final reply received. Check the assistant conversation.";
export const REPLY_FAILED =
  "The assistant stopped before replying. Check the assistant conversation.";

const ENDED_WITHOUT_ANSWER = new Set(["failed", "interrupted", "cancelled", "rolled_back"]);

// A run that ended without a final answer must not leave the document waiting for ten minutes.
export function editorFailure(
  rows: readonly OrchestrationV2ProjectedTurnItem[],
  ref: ScopedThreadRef,
  deliveryId: string,
  runs: readonly OrchestrationV2Run[] = [],
) {
  const messageId = "assistant-discussion-mention:" + ref.threadId + ":" + deliveryId;
  return runs.some(
    (r) =>
      r.threadId === ref.threadId &&
      r.userMessageId === messageId &&
      ENDED_WITHOUT_ANSWER.has(r.status),
  );
}

export function watchEditorAnswer(
  ref: ScopedThreadRef,
  deliveryId: string,
  signal: AbortSignal,
  send: (text: string) => void,
  cancellation?: {
    signal: AbortSignal;
    interrupt: (runId: OrchestrationV2Run["id"]) => Promise<boolean>;
  },
) {
  if (signal.aborted) return;
  // Run completion can arrive without any new visible messages.
  const rows = environmentThreadDetails.visibleTurnItemsAtom(ref);
  const thread = environmentThreadDetails.threadAtom(ref);
  const atom = Atom.make((get) => {
    const runs = get(thread)?.projection.runs;
    return (
      editorAnswer(get(rows), ref, deliveryId, runs) ??
      (editorFailure(get(rows), ref, deliveryId, runs) ? REPLY_FAILED : null)
    );
  });
  function stop() {
    clearTimeout(timeout);
    unsubscribe();
    unwatchStop?.();
    signal.removeEventListener("abort", stop);
    cancellation?.signal.removeEventListener("abort", requestStop);
  }
  const timeout = setTimeout(() => {
    stop();
    if (!cancellation?.signal.aborted) send(NO_FINAL_REPLY);
  }, 10 * 60_000);
  // Never fall back to a thread-wide stop. The projection may lag behind the post.
  let attempts = 0;
  let interrupting = false;
  function requestStop() {
    if (!cancellation || interrupting) return;
    const messageId = "assistant-discussion-mention:" + ref.threadId + ":" + deliveryId;
    const run = appAtomRegistry
      .get(thread)
      ?.projection.runs.find(
        (entry) => entry.threadId === ref.threadId && entry.userMessageId === messageId,
      );
    // A queued run has no provider turn yet. Keep watching until it can be interrupted.
    if (!run || run.status === "queued") return;
    if (run.status === "completed" || ENDED_WITHOUT_ANSWER.has(run.status)) return stop();
    interrupting = true;
    attempts++;
    const settle = (ok: boolean) => {
      interrupting = false;
      if (ok || attempts >= 2) stop();
    };
    // One retry on the next projection update, always for this exact delivery.
    void cancellation.interrupt(run.id).then(settle, () => settle(false));
  }
  function update(answer: string | null) {
    if (answer && !cancellation?.signal.aborted) {
      stop();
      send(answer);
    }
  }
  const unsubscribe = appAtomRegistry.subscribe(atom, update);
  const unwatchStop = cancellation
    ? appAtomRegistry.subscribe(thread, () => {
        if (cancellation.signal.aborted) requestStop();
      })
    : undefined;
  signal.addEventListener("abort", stop, { once: true });
  cancellation?.signal.addEventListener("abort", requestStop, { once: true });
  if (cancellation?.signal.aborted) return requestStop();
  update(appAtomRegistry.get(atom));
}

// FigCraft pin comments are plain text, so literal markdown marks would show up as typed.
export function plainTextReply(markdown: string) {
  return markdown
    .replace(/```[^\n]*\n([\s\S]*?)```/g, "$1")
    .replace(/^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/gm, "$1")
    .replace(/!?\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, (_, label: string, url: string) =>
      label && label !== url ? `${label} (${url})` : url,
    )
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, "$2")
    .replace(/(?<![\w*])\*(?=\S)([^*\n]*?\S)\*(?![\w*])/g, "$1")
    .replace(/(?<![\w_])_(?=\S)([^_\n]*?\S)_(?![\w_])/g, "$1")
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/^ {0,3}>[ \t]?/gm, "")
    .replace(/^([ \t]*)[*+][ \t]+/gm, "$1- ")
    .trim();
}
