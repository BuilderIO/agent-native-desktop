import type { ScopedThreadRef, OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadDetails } from "~/state/threads";

// Never send an unrelated chat, an intermediate tool update, or a later run back to a document.
export function editorAnswer(
  rows: readonly OrchestrationV2ProjectedTurnItem[],
  ref: ScopedThreadRef,
  deliveryId: string,
) {
  const messageId = "assistant-discussion-mention:" + ref.threadId + ":" + deliveryId;
  const request = rows.find(
    (row) =>
      row.sourceThreadId === ref.threadId &&
      row.item.type === "user_message" &&
      row.item.messageId === messageId,
  );
  const run = request?.item.runId;
  if (!run) return null;
  const reply = rows.findLast(
    (row) =>
      row.sourceThreadId === ref.threadId &&
      row.item.runId === run &&
      row.item.type === "assistant_message" &&
      row.item.phase === "final_answer" &&
      row.item.status === "completed" &&
      !row.item.streaming,
  )?.item;
  return reply?.type === "assistant_message" ? reply.text.trim().slice(0, 8000) : null;
}

export function watchEditorAnswer(
  ref: ScopedThreadRef,
  deliveryId: string,
  signal: AbortSignal,
  send: (text: string) => void,
) {
  if (signal.aborted) return;
  const atom = environmentThreadDetails.visibleTurnItemsAtom(ref);
  function stop() {
    clearTimeout(timeout);
    unsubscribe();
    signal.removeEventListener("abort", stop);
  }
  const timeout = setTimeout(() => {
    stop();
    send("No final reply received. Check the assistant conversation.");
  }, 10 * 60_000);
  function update(rows: readonly OrchestrationV2ProjectedTurnItem[]) {
    const answer = editorAnswer(rows, ref, deliveryId);
    if (answer) {
      stop();
      send(answer);
    }
  }
  const unsubscribe = appAtomRegistry.subscribe(atom, update);
  signal.addEventListener("abort", stop, { once: true });
  update(appAtomRegistry.get(atom));
}
