import { AppActionApprovalError } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { describe, expect, it, vi } from "vite-plus/test";
import type { AppActionApprovalDecisionInput } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { appReviewClearer, clearPreClearedAppReview } from "./appReviewClearer.ts";

type WorkspaceAppApprovalOutcome = NonNullable<AppActionApprovalDecisionInput["reviewOutcome"]>;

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
            appReviewClearer(owner, Date.now),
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
      expect(appReviewClearer(owner, Date.now).needsDecision(record.id)).toBe(true);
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
    const clearer = appReviewClearer({}, Date.now);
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
    const clearer = appReviewClearer({}, Date.now);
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

describe("pre-cleared app reviews", () => {
  it("shares in-flight and completed clears across consumers and remounts by record id", async () => {
    const owner = {};
    let resolve!: (outcome: WorkspaceAppApprovalOutcome) => void;
    const pending = new Promise<WorkspaceAppApprovalOutcome>((done) => {
      resolve = done;
    });
    const clear = vi.fn(() => pending);
    const report = vi.fn(async () => AsyncResult.success(undefined));
    const first = appReviewClearer(owner, Date.now)("env:thread:id", 10000, clear, report, 0);
    const second = appReviewClearer(owner, Date.now)("env:thread:id", 10000, clear, report, 0);
    expect(second).toBe(first);
    expect(appReviewClearer(owner, Date.now)("env:thread:id", 20000, clear, report, 10000)).toBe(
      first,
    );
    resolve("approved");
    expect(await first).toBe("approved");
    expect(await appReviewClearer(owner, Date.now)("env:thread:id", 10000, clear, report, 0)).toBe(
      "approved",
    );
    expect(clear).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledExactlyOnceWith("approved");
    await appReviewClearer(owner, Date.now)("env:thread:other", 10000, clear, report, 0);
    await appReviewClearer({}, Date.now)("env:thread:id", 10000, clear, report, 0);
    expect(clear).toHaveBeenCalledTimes(3);
    await appReviewClearer(owner, Date.now)("env:thread:id", 20000, clear, report, 10000);
    expect(clear).toHaveBeenCalledTimes(4);
  });

  it.each(["approved", "already_decided", "expired"] as const)(
    "accepts not_found only after a successful app clear (%s)",
    async (outcome) => {
      const error = new AppActionApprovalError({ reason: "not_found" });
      const result = appReviewClearer({}, Date.now)(
        "id",
        10000,
        async () => outcome,
        async () => AsyncResult.failure(Cause.fail(error)),
        0,
      );
      if (outcome === "expired") await expect(result).rejects.toBe(error);
      else expect(await result).toBe(outcome);
    },
  );

  it("keeps unavailable clears for manual fallback across refetches", async () => {
    const clearer = appReviewClearer({}, Date.now);
    const clear = vi.fn(async () => "unavailable" as const);
    const report = vi.fn(async () => AsyncResult.success(undefined));
    expect(await clearer("id", 10000, clear, report, 0)).toBe("unavailable");
    expect(await clearer("id", 10000, clear, report, 0, {})).toBe("unavailable");
    expect(clear).toHaveBeenCalledTimes(1);
    expect(report).not.toHaveBeenCalled();
    expect(clearer.needsDecision("id", 0)).toBe(true);
  });

  it("retains a rejected clear for manual fallback", async () => {
    const clearer = appReviewClearer({}, Date.now);
    const error = new Error("Could not reach the app.");
    const clear = vi.fn(async () => {
      throw error;
    });
    const report = vi.fn(async () => AsyncResult.success(undefined));
    for (let attempt = 0; attempt < 5; attempt++) {
      const result = clearer("id", 10000, clear, report, 0);
      expect(clearer("id", 10000, clear, report, 0)).toBe(result);
      await expect(result).rejects.toBe(error);
    }
    expect(clear).toHaveBeenCalledTimes(1);
    expect(report).not.toHaveBeenCalled();
    expect(clearer.needsDecision("id", 0)).toBe(true);
    expect(clearer.failure("id", 0)).toBe(error);
  });

  it("retries only a successful clear's rejected report", async () => {
    const clearer = appReviewClearer({}, Date.now);
    const clear = vi.fn(async () => "approved" as const);
    const report = vi
      .fn()
      .mockRejectedValueOnce(new Error("Disconnected"))
      .mockResolvedValue(AsyncResult.success(undefined));
    await expect(clearer("id", 10000, clear, report, 0)).rejects.toThrow("Disconnected");
    expect(clearer.needsDecision("id", 0)).toBe(true);
    await expect(clearer("id", 10000, clear, report, 0)).rejects.toThrow("Disconnected");
    expect(report).toHaveBeenCalledTimes(1);
    expect(await clearer("id", 10000, clear, report, 0, {})).toBe("approved");
    expect(clear).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledTimes(2);
  });
});
