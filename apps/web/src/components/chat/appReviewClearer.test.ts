import { describe, expect, it, vi } from "vite-plus/test";
import type { WorkspaceAppApprovalOutcome } from "@agent-native/shell";
import { AsyncResult } from "effect/reactivity";
import { appReviewClearer, clearPreClearedAppReview } from "./appReviewClearer";

describe("silent review list refreshes", () => {
  it.each(["unavailable", "clear rejection", "report rejection"])(
    "bounds attempts and never refetches on %s, including after remounts",
    async (failure) => {
      using _now = vi.spyOn(Date, "now").mockReturnValue(1000);
      const owner = {};
      const record = { id: "env:thread:review", expiresAt: 10000 };
      const list = vi.fn(async () => [{ ...record }]);
      const clear = vi
        .fn<() => Promise<WorkspaceAppApprovalOutcome>>()
        .mockResolvedValue(failure === "unavailable" ? "unavailable" : "approved");
      const error = new Error(failure);
      if (failure === "clear rejection") clear.mockRejectedValue(error);
      const report = vi.fn(async () => AsyncResult.success(undefined));
      if (failure === "report rejection") report.mockRejectedValue(error);
      const automaticRefetches: Array<() => Promise<void>> = [];
      const refresh = () => {
        automaticRefetches.push(refetch);
      };
      const refetch = async () => {
        for (const item of await list()) {
          // Each list consumer reacquires the guard, as a remounted card does.
          await clearPreClearedAppReview(
            appReviewClearer(owner),
            item.id,
            item.expiresAt,
            clear,
            report,
            refresh,
            item,
          )?.catch(() => {});
        }
      };
      const flushAutomaticRefetches = async () => {
        // Bound the feedback pump so a regression fails instead of starving Vitest.
        for (let event = 0; event < 8; event++) await automaticRefetches.shift()?.();
        expect(automaticRefetches).toHaveLength(0);
      };
      await refetch();
      await flushAutomaticRefetches();
      expect(list).toHaveBeenCalledTimes(1);
      await refetch();
      await refetch();
      await flushAutomaticRefetches();
      expect(list).toHaveBeenCalledTimes(3);
      expect(appReviewClearer(owner).needsDecision(record.id)).toBe(true);
      await refetch();
      await refetch();
      await flushAutomaticRefetches();
      expect(list).toHaveBeenCalledTimes(5);
      expect(clear).toHaveBeenCalledTimes(1);
      expect(report).toHaveBeenCalledTimes(failure === "report rejection" ? 2 : 0);
    },
  );

  it("refreshes once after a successful decision and ignores completed remounts", async () => {
    using _now = vi.spyOn(Date, "now").mockReturnValue(1000);
    const clearer = appReviewClearer({});
    const clear = vi.fn(async () => "approved" as const);
    const report = vi.fn(async () => AsyncResult.success(undefined));
    const refresh = vi.fn();
    await clearPreClearedAppReview(clearer, "id", 10000, clear, report, refresh);
    await clearPreClearedAppReview(clearer, "id", 10000, clear, report, refresh);
    expect(clear).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("bounds retained guards without evicting live attempt counts and prunes at expiry", async () => {
    using now = vi.spyOn(Date, "now").mockReturnValue(1000);
    const clearer = appReviewClearer({});
    const clear = vi.fn(async () => "unavailable" as const);
    const report = vi.fn(async () => AsyncResult.success(undefined));
    const refresh = vi.fn();
    for (let index = 0; index < 1000; index++) {
      await clearPreClearedAppReview(clearer, String(index), 10000, clear, report, refresh);
    }
    expect(clearer.needsDecision("overflow")).toBe(true);
    await clearPreClearedAppReview(clearer, "overflow", 10000, clear, report, refresh);
    expect(clear).toHaveBeenCalledTimes(1000);
    await clearPreClearedAppReview(clearer, "0", 10000, clear, report, refresh);
    await clearPreClearedAppReview(clearer, "0", 10000, clear, report, refresh);
    await clearPreClearedAppReview(clearer, "0", 10000, clear, report, refresh);
    expect(clear).toHaveBeenCalledTimes(1000);
    expect(clearer.needsDecision("0")).toBe(true);
    now.mockReturnValue(10000);
    expect(clearer.needsDecision("0")).toBe(false);
    await clearPreClearedAppReview(clearer, "0", 10000, clear, report, refresh);
    expect(clear).toHaveBeenCalledTimes(1000);
    await clearPreClearedAppReview(clearer, "overflow", 20000, clear, report, refresh);
    expect(clear).toHaveBeenCalledTimes(1001);
    expect(refresh).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  });
});
