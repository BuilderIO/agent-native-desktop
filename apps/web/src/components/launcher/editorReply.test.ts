import { expect, it } from "vite-plus/test";
import { editorAnswer } from "./editorReply";
import type { ScopedThreadRef, OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts";

it("only returns the final answer for this document's exact mention", () => {
  const ref = { threadId: "pin", environmentId: "local" } as ScopedThreadRef;
  function row(item: object, sourceThreadId = "pin") {
    return {
      sourceThreadId,
      item: { runId: "a", status: "completed", streaming: false, ...item },
    } as OrchestrationV2ProjectedTurnItem;
  }
  const request = row({
    type: "user_message",
    messageId: "assistant-discussion-mention:pin:delivery",
  });
  const answer = { type: "assistant_message", text: "Use the blue frame.", phase: "final_answer" };
  const ignored = [
    row({ ...answer, runId: "b" }),
    row({ ...answer, streaming: true }),
    row({ ...answer, phase: "commentary" }),
    row(answer, "other"),
    row({ ...answer, status: "failed" }),
  ];
  expect(editorAnswer([request, ...ignored], ref, "delivery")).toBeNull();
  expect(editorAnswer([request, row(answer)], ref, "other")).toBeNull();
  expect(editorAnswer([request, row(answer), ...ignored], ref, "delivery")).toBe(answer.text);
});
