import {
  AppActionApprovalId,
  type PendingAppActionApproval,
} from "@t3tools/contracts/agentNativeApps";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Option from "effect/Option";
import { expect, it, vi } from "vite-plus/test";
import { createAppReviewCoordinator } from "./appReviewCoordinator.ts";
import { startAppReviewSubscriptions } from "./appReviewSubscriptions.ts";
import { EMPTY_SHELL_STATE, type EnvironmentShellState } from "./shell.ts";
import { v2ShellSnapshot, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";

it("a phone alone exposes a background review once and preserves its visible summary across updates", async () => {
  const registry = AtomRegistry.make({
    scheduleTask: (task) => {
      task();
      return () => {};
    },
  });
  const environmentId = EnvironmentId.make("phone-only");
  const review: PendingAppActionApproval = {
    kind: "app_review",
    id: AppActionApprovalId.make("held"),
    app: "tasks",
    tool: "manage-issue-trash",
    arguments: { issueId: "test", operation: "trash" },
    url: "https://tasks.invalid/mcp/approvals/held",
    expiresAt: 10000,
    preCleared: true,
  };
  const shell = (preCleared: boolean): EnvironmentShellState => ({
    ...EMPTY_SHELL_STATE,
    status: "live",
    snapshot: Option.some({
      ...v2ShellSnapshot,
      threads: [
        {
          ...v2ThreadShell,
          pendingAppActionApprovals: [{ id: review.id, headline: "Trash item", preCleared }],
        },
      ],
    }),
  });
  const shellAtom = Atom.make(shell(true));
  const listAtom = Atom.make<
    AsyncResult.AsyncResult<ReadonlyArray<PendingAppActionApproval>, unknown>
  >(AsyncResult.success([review]));
  const clear = vi.fn(async () => "unavailable" as const);
  const report = vi.fn(async () => {
    registry.set(
      listAtom,
      AsyncResult.success([{ ...review, preCleared: false, clearanceFailed: true }]),
    );
    registry.set(shellAtom, shell(false));
    return AsyncResult.success(undefined);
  });
  const coordinate = createAppReviewCoordinator(registry, clear, report, () => 1000);
  const pending: Promise<void>[] = [];
  const dispose = startAppReviewSubscriptions(registry, {
    environmentIdsAtom: Atom.make([environmentId]),
    shellStateAtom: () => shellAtom,
    approvalsAtom: () => listAtom,
    permissionAtom: () => Atom.make(true),
    coordinate: (...args) => {
      const work = coordinate(...args);
      pending.push(work);
      return work;
    },
  });
  try {
    await Promise.all(pending);
    registry.set(shellAtom, shell(false));
    registry.set(
      listAtom,
      AsyncResult.success([{ ...review, preCleared: false, clearanceFailed: true }]),
    );
    await Promise.all(pending);
    expect(clear).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledExactlyOnceWith(
      review,
      { environmentId, threadId: v2ThreadShell.id },
      "unavailable",
    );
    expect(AsyncResult.getOrElse(registry.get(listAtom), () => [])).toEqual([
      { ...review, preCleared: false, clearanceFailed: true },
    ]);
  } finally {
    dispose();
    registry.dispose();
  }
});
