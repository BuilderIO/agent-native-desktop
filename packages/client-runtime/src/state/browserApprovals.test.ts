import {
  BrowserApprovalId,
  type BrowserApprovalState,
  type BrowserPendingApproval,
} from "@t3tools/contracts/browserApproval";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  markBrowserApprovalAnswered,
  pendingBrowserApproval,
  unmarkBrowserApprovalAnswered,
} from "./browserApprovals.ts";

const approval = (id: string, threadId = "thread-a"): BrowserPendingApproval => ({
  approvalId: BrowserApprovalId.make(id),
  threadId: ThreadId.make(threadId),
  kind: "action",
  site: "shop.example.com",
  summary: `Click "Place order" (${id})`,
  requestedAt: "2026-11-29T10:00:00.000Z",
});

const state = (...pending: BrowserPendingApproval[]): BrowserApprovalState => ({ pending });
const id = (value: string) => BrowserApprovalId.make(value);

describe("pendingBrowserApproval", () => {
  it("offers the oldest question of this thread only", () => {
    const current = state(approval("other", "thread-b"), approval("first"), approval("second"));

    expect(pendingBrowserApproval(current, ThreadId.make("thread-a"), [])?.approvalId).toBe(
      "first",
    );
    expect(pendingBrowserApproval(current, ThreadId.make("thread-c"), [])).toBeNull();
  });

  it("drops an answered question at once and moves to the next", () => {
    const current = state(approval("first"), approval("second"));

    expect(
      pendingBrowserApproval(current, ThreadId.make("thread-a"), [id("first")])?.approvalId,
    ).toBe("second");
    expect(
      pendingBrowserApproval(current, ThreadId.make("thread-a"), [id("first"), id("second")]),
    ).toBeNull();
  });

  it("brings the question back when its answer is taken back after a failure", () => {
    const current = state(approval("first"));
    const answered = markBrowserApprovalAnswered([], id("first"));

    expect(pendingBrowserApproval(current, ThreadId.make("thread-a"), answered)).toBeNull();
    expect(
      pendingBrowserApproval(
        current,
        ThreadId.make("thread-a"),
        unmarkBrowserApprovalAnswered(answered, id("first")),
      )?.approvalId,
    ).toBe("first");
  });

  it("shows nothing before the first state arrives", () => {
    expect(pendingBrowserApproval(null, ThreadId.make("thread-a"), [])).toBeNull();
  });
});

describe("markBrowserApprovalAnswered", () => {
  it("keeps the most recent answers and never lists one twice", () => {
    const many = Array.from({ length: 40 }, (_, index) => id(`approval-${index}`));
    const answered = many.reduce(
      (list, approvalId) => markBrowserApprovalAnswered(list, approvalId),
      [] as ReadonlyArray<BrowserApprovalId>,
    );

    expect(answered).toHaveLength(32);
    expect(answered.at(-1)).toBe("approval-39");
    expect(markBrowserApprovalAnswered(answered, id("approval-39"))).toEqual(answered);
  });
});
