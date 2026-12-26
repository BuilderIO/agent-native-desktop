import {
  AppActionApprovalId,
  type PendingAppActionApproval,
} from "@t3tools/contracts/agentNativeApps";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";
import { createAppReviewCoordinator } from "./appReviewCoordinator.ts";

const target = {
  environmentId: EnvironmentId.make("env"),
  threadId: ThreadId.make("background-thread"),
};
const review: PendingAppActionApproval = {
  kind: "app_review",
  id: AppActionApprovalId.make("review"),
  app: "tasks",
  tool: "manage-issue-trash",
  arguments: { issueId: "demo", operation: "trash" },
  url: "https://tasks.invalid/mcp/approvals/review",
  expiresAt: 10000,
  preCleared: true,
};

it("clears a background thread once across list changes and never clears an undecided call", async () => {
  using _now = vi.spyOn(Date, "now").mockReturnValue(1000);
  let resolve!: (outcome: "approved") => void;
  const promise = new Promise<"approved">((done) => {
    resolve = done;
  });
  const clear = vi.fn(() => promise);
  const report = vi.fn(async () => AsyncResult.success(undefined));
  const refresh = vi.fn();
  const coordinate = createAppReviewCoordinator({}, clear, report, Date.now);
  const first = coordinate(target, [review], {}, refresh);
  const second = coordinate(
    target,
    [review, { ...review, id: AppActionApprovalId.make("manual"), preCleared: false }],
    {},
    refresh,
  );
  resolve("approved");
  await Promise.all([first, second]);
  await coordinate(target, [{ ...review }], {}, refresh);
  expect(clear).toHaveBeenCalledExactlyOnceWith(
    review.kind === "app_review" ? review.url : "",
    target,
    review.app,
  );
  expect(report).toHaveBeenCalledExactlyOnceWith(review, target, "approved");
  expect(refresh).toHaveBeenCalledTimes(1);
});

it.each(["unavailable", "rejected", "receipt failure"])(
  "makes a failed background clear visible once: %s",
  async (failure) => {
    using _now = vi.spyOn(Date, "now").mockReturnValue(1000);
    const clear = vi.fn(async () => {
      if (failure === "rejected") throw new Error("App unavailable");
      return failure === "unavailable" ? ("unavailable" as const) : ("approved" as const);
    });
    const report = vi.fn(async (_request, _target, outcome) => {
      if (outcome === "approved") throw new Error("Receipt unavailable");
      return AsyncResult.success(undefined);
    });
    const refresh = vi.fn();
    const coordinate = createAppReviewCoordinator({}, clear, report, Date.now);
    await coordinate(target, [review], {}, refresh);
    await coordinate(target, [review], {}, refresh);
    expect(clear).toHaveBeenCalledTimes(1);
    expect(report.mock.calls.filter((call) => call[2] === "unavailable")).toHaveLength(1);
    expect(refresh).toHaveBeenCalledTimes(1);
  },
);

it("never approves allowlisted app reviews even when preCleared is true", async () => {
  const clear = vi.fn(async () => "approved" as const);
  const report = vi.fn(async () => AsyncResult.success(undefined));
  const refresh = vi.fn();
  const coordinate = createAppReviewCoordinator({}, clear, report, () => 1000);
  await coordinate(target, [{ ...review, app: "calendar", preCleared: true }], {}, refresh);
  expect(clear).not.toHaveBeenCalled();
  expect(report).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
});
