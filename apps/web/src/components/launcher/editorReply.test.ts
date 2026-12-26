import { expect, it, vi } from "vite-plus/test";
import {
  REPLY_FAILED,
  editorAnswer,
  editorFailure,
  plainTextReply,
  watchEditorAnswer,
} from "./editorReply";
import * as Atom from "effect/reactivity/Atom";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import type {
  OrchestrationV2Run,
  OrchestrationV2ProjectedTurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

const ref = { threadId: "pin", environmentId: "local" } as ScopedThreadRef;
function row(item: object, sourceThreadId = "pin") {
  return {
    sourceThreadId,
    item: {
      threadId: sourceThreadId,
      parentItemId: null,
      runId: "a",
      status: "completed",
      streaming: false,
      ...item,
    },
  } as OrchestrationV2ProjectedTurnItem;
}
const request = row({
  type: "user_message",
  messageId: "assistant-discussion-mention:pin:delivery",
});
it("only returns the final answer for this document's exact mention", () => {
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

const messageId = "assistant-discussion-mention:pin:delivery";
const run = {
  threadId: "pin",
  id: "a",
  userMessageId: messageId,
  status: "completed",
} as OrchestrationV2Run;
const plain = row({ type: "assistant_message", text: " Violet " });
const rows = [request, plain, row({ type: "checkpoint" })];
const visible = Atom.make(rows);
const thread = Atom.make({ projection: { runs: [run] } });
vi.mock("~/state/threads", () => ({
  environmentThreadDetails: { visibleTurnItemsAtom: () => visible, threadAtom: () => thread },
}));

it("requires successful completion of the exact addressed run for an unphased answer", () => {
  expect(editorAnswer(rows, ref, "delivery", [run])).toBe("Violet");
  for (const wrong of [
    { status: "running" },
    { status: "failed" },
    { status: "interrupted" },
    { threadId: "other" },
    { id: "b" },
    { userMessageId: "other" },
  ]) {
    expect(
      editorAnswer(rows, ref, "delivery", [{ ...run, ...wrong } as OrchestrationV2Run]),
    ).toBeNull();
  }
  expect(
    editorAnswer([request, row({ ...plain.item, runId: "b" })], ref, "delivery", [run]),
  ).toBeNull();
  expect(
    editorAnswer([request, row({ ...plain.item }, "other")], ref, "delivery", [run]),
  ).toBeNull();
});

it("still delivers an unphased answer followed by a sign-in notice in the same run", () => {
  const notice = row({ type: "system_notice", message: "posthog tools need a sign-in" });
  expect(
    editorAnswer([request, plain, notice, row({ type: "checkpoint" })], ref, "delivery", [run]),
  ).toBe("Violet");
  expect(
    editorAnswer([request, plain, row({ type: "command_execution" }), notice], ref, "delivery", [
      run,
    ]),
  ).toBeNull();
});

it("never falls back to commentary, tool progress, nested or unfinished messages", () => {
  for (const item of [
    { phase: "commentary" },
    { phase: "partial_answer" },
    { delivery: "async" },
    { parentItemId: "tool" },
    { streaming: true },
    { status: "failed" },
    { type: "command_execution" },
    { type: "tool_call" },
  ]) {
    expect(
      editorAnswer([request, plain, row({ ...plain.item, ...item })], ref, "delivery", [run]),
    ).toBeNull();
  }
  expect(
    editorAnswer(
      [
        request,
        plain,
        row({ type: "command_execution" }),
        row({ ...plain.item, text: "Finished" }),
      ],
      ref,
      "delivery",
      [run],
    ),
  ).toBe("Finished");
});

it.each(["already completed", "run completes last", "answer arrives last", "aborted"])(
  "handles %s without a second delivery",
  (order) => {
    const update = (done: boolean) =>
      appAtomRegistry.set(thread, {
        projection: { runs: [{ ...run, status: done ? "completed" : "running" }] },
      });
    appAtomRegistry.set(visible, order === "answer arrives last" ? [request] : rows);
    update(order === "already completed" || order === "answer arrives last");
    const send = vi.fn();
    const controller = new AbortController();
    try {
      watchEditorAnswer(ref, "delivery", controller.signal, send);
      if (order !== "already completed") expect(send).not.toHaveBeenCalled();
      if (order === "aborted") controller.abort();
      if (order === "answer arrives last") appAtomRegistry.set(visible, rows);
      else update(true);
      // A subsequent projection should not deliver twice, even if the answer changes.
      appAtomRegistry.set(visible, [request, row({ ...plain.item, text: "Later update" })]);
      update(true);
      if (order === "aborted") expect(send).not.toHaveBeenCalled();
      else expect(send).toHaveBeenCalledExactlyOnceWith("Violet");
    } finally {
      controller.abort();
    }
  },
);

it.each(["failed", "interrupted", "cancelled", "rolled_back"])(
  "replies once when the addressed run ends %s without an answer",
  (status) => {
    expect(
      editorFailure([request], ref, "delivery", [{ ...run, status } as OrchestrationV2Run]),
    ).toBe(true);
    expect(editorFailure([request], ref, "delivery", [run])).toBe(false);
    expect(editorFailure([request], ref, "other", [{ ...run, status } as OrchestrationV2Run])).toBe(
      false,
    );
    appAtomRegistry.set(visible, [request]);
    appAtomRegistry.set(thread, {
      projection: { runs: [{ ...run, status } as OrchestrationV2Run] },
    });
    const send = vi.fn();
    watchEditorAnswer(ref, "delivery", new AbortController().signal, send);
    expect(send).toHaveBeenCalledExactlyOnceWith(REPLY_FAILED);
    appAtomRegistry.set(thread, {
      projection: { runs: [{ ...run, status } as OrchestrationV2Run] },
    });
    expect(send).toHaveBeenCalledTimes(1);
  },
);

it("removes literal markdown marks from a FigCraft pin reply", () => {
  expect(plainTextReply("The frame is **Juniper** at `309x192`.")).toBe(
    "The frame is Juniper at 309x192.",
  );
  expect(plainTextReply("## Summary\n\n*Italic* and __bold__ and ~~gone~~\n* one\n> quote")).toBe(
    "Summary\n\nItalic and bold and gone\n- one\nquote",
  );
  expect(plainTextReply("See [docs](https://x.dev/a) and 2 * 3 * 4, snake_case_name")).toBe(
    "See docs (https://x.dev/a) and 2 * 3 * 4, snake_case_name",
  );
});

it("stops only this pin delivery even when its run arrives late", () => {
  const controller = new AbortController();
  const requestStop = new AbortController();
  const interrupt = vi.fn(async () => true);
  const send = vi.fn();
  const other = {
    ...run,
    id: "b",
    userMessageId: "different",
    status: "running",
  } as OrchestrationV2Run;
  appAtomRegistry.set(thread, { projection: { runs: [other] } });
  appAtomRegistry.set(visible, [request]);
  try {
    watchEditorAnswer(ref, "delivery", controller.signal, send, {
      signal: requestStop.signal,
      interrupt,
    });
    requestStop.abort();
    expect(interrupt).not.toHaveBeenCalled();
    appAtomRegistry.set(thread, { projection: { runs: [{ ...run, status: "running" }] } });
    appAtomRegistry.set(thread, { projection: { runs: [run] } });
    appAtomRegistry.set(visible, rows);
    expect(interrupt).toHaveBeenCalledExactlyOnceWith(run.id, false);
    expect(send).not.toHaveBeenCalled();
  } finally {
    controller.abort();
  }
});

it("cancels a queued pin, or interrupts it when it started first", async () => {
  const lifetime = new AbortController();
  const cancel = new AbortController();
  const interrupt = vi.fn(async (_runId: unknown, queued: boolean) => !queued);
  const send = vi.fn();
  appAtomRegistry.set(visible, [request]);
  appAtomRegistry.set(thread, { projection: { runs: [{ ...run, status: "queued" }] } });
  try {
    watchEditorAnswer(ref, "delivery", lifetime.signal, send, {
      signal: cancel.signal,
      interrupt,
    });
    cancel.abort();
    await Promise.resolve();
    appAtomRegistry.set(thread, { projection: { runs: [{ ...run, status: "running" }] } });
    expect(interrupt.mock.calls).toEqual([
      [run.id, true],
      [run.id, false],
    ]);
    expect(send).not.toHaveBeenCalled();
  } finally {
    lifetime.abort();
  }
});

it("interrupts a pin that started while its queued cancel was pending", async () => {
  const lifetime = new AbortController();
  const cancel = new AbortController();
  let refuse = () => {};
  const refused = new Promise<boolean>((resolve) => {
    refuse = () => resolve(false);
  });
  const interrupt = vi.fn((_runId: unknown, queued: boolean) =>
    queued ? refused : Promise.resolve(true),
  );
  appAtomRegistry.set(visible, [request]);
  appAtomRegistry.set(thread, { projection: { runs: [{ ...run, status: "queued" }] } });
  try {
    watchEditorAnswer(ref, "delivery", lifetime.signal, vi.fn(), {
      signal: cancel.signal,
      interrupt,
    });
    cancel.abort();
    appAtomRegistry.set(thread, { projection: { runs: [{ ...run, status: "running" }] } });
    expect(interrupt).toHaveBeenCalledTimes(1);
    refuse();
    await vi.waitFor(() => expect(interrupt).toHaveBeenLastCalledWith(run.id, false));
    expect(interrupt).toHaveBeenCalledTimes(2);
  } finally {
    lifetime.abort();
  }
});

it("ends a pin when another request steers the same run without changing its first message", () => {
  const steer = row({ type: "user_message", messageId: "chat" });
  const final = row({ ...plain.item, phase: "final_answer", text: "Unrelated" });
  const steered = [request, steer, final];
  expect(editorAnswer(steered, ref, "delivery", [run])).toBeNull();
  expect(editorFailure(steered, ref, "delivery", [run])).toBe(true);
  expect(editorAnswer([request, row(steer.item, "other"), final], ref, "delivery", [run])).toBe(
    "Unrelated",
  );
  const controller = new AbortController();
  const cancel = new AbortController();
  const interrupt = vi.fn(async () => true);
  const send = vi.fn();
  appAtomRegistry.set(thread, { projection: { runs: [{ ...run, status: "running" }] } });
  appAtomRegistry.set(visible, [request]);
  try {
    watchEditorAnswer(ref, "delivery", controller.signal, send, {
      signal: cancel.signal,
      interrupt,
    });
    appAtomRegistry.set(visible, [request, steer]);
    cancel.abort();
    expect(interrupt).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledExactlyOnceWith(REPLY_FAILED);
  } finally {
    controller.abort();
  }
});

it("never sends the answer of a restarted run back to the pin", () => {
  const final = row({ ...plain.item, phase: "final_answer", text: "Unrelated" });
  const restarted = { ...run, userMessageId: "chat" } as OrchestrationV2Run;
  expect(editorAnswer([request, final], ref, "delivery", [run])).toBe("Unrelated");
  expect(editorAnswer([request, final], ref, "delivery", [restarted])).toBeNull();
  expect(editorFailure([request, final], ref, "delivery", [restarted])).toBe(true);
});

it("retries a failed pin interrupt on the next update only once", async () => {
  const lifetime = new AbortController();
  const cancel = new AbortController();
  const interrupt = vi.fn(async () => false);
  const running = { ...run, status: "running" } as const;
  appAtomRegistry.set(visible, [request]);
  appAtomRegistry.set(thread, { projection: { runs: [running] } });
  try {
    watchEditorAnswer(ref, "delivery", lifetime.signal, vi.fn(), {
      signal: cancel.signal,
      interrupt,
    });
    cancel.abort();
    await Promise.resolve();
    appAtomRegistry.set(thread, { projection: { runs: [running] } });
    await Promise.resolve();
    appAtomRegistry.set(thread, { projection: { runs: [running] } });
    expect(interrupt.mock.calls).toEqual([
      [run.id, false],
      [run.id, false],
    ]);
  } finally {
    lifetime.abort();
  }
});
