import { describe, expect, it } from "@effect/vitest";

import { toolOutcome } from "./ProviderDimensions.ts";
import { taskOutcome } from "./TaskOutcome.ts";

const ok = { outcome: "ok" } as const;
const call = (tool: string, args: unknown, structuredContent: unknown) =>
  taskOutcome(tool, args, { structuredContent }, ok);

describe("taskOutcome", () => {
  it("separates an unsupported edit and an empty search from a failure", () => {
    for (const tool of ["agent_native_prepare_source", "app_switch_to_dev_mode"]) {
      expect(call(tool, {}, { prepared: false, reason: "unsupported", message: "x" })).toEqual({
        taskIntent: "source_edit",
        taskResult: "unsupported",
      });
      // Other refusals and a prepared editor are not results of their own.
      expect(call(tool, {}, { prepared: false, message: "x" })).toBeUndefined();
      expect(call(tool, {}, { prepared: true, message: "x" })).toBeUndefined();
      expect(taskOutcome(tool, {}, undefined, { outcome: "error", errorCode: "x" })).toEqual({
        taskIntent: "source_edit",
        taskResult: "failed",
      });
    }
    expect(call("store_find_apps", { query: "q" }, { apps: [] })).toEqual({
      taskIntent: "store_search",
      taskResult: "no_match",
    });
    expect(call("store_find_apps", { query: "q" }, { apps: [{ id: "a" }] })).toEqual({
      taskIntent: "store_search",
      taskResult: "matched",
    });
    expect(
      call("store_find_apps", { query: "query" }, { apps: [{ id: "a" }], relatedMods: true }),
    ).toEqual({ taskIntent: "store_search", taskResult: "suggested" });
    expect(call("store_find_apps", { query: " " }, { apps: [] })).toBeUndefined();
    expect(call("store_find_apps", { category: "Design" }, { apps: [] })).toBeUndefined();
    expect(taskOutcome("store_find_apps", { query: "q" }, undefined, { outcome: "error" })).toEqual(
      { taskIntent: "store_search", taskResult: "failed" },
    );
  });

  it("never counts a generic ok from an app action or a pane read as a result", () => {
    expect(call("agent_native_app_call", {}, { status: "ok", text: "done" })).toBeUndefined();
    expect(call("agent_native_app_open", {}, { app: "mail", screen: "x" })).toBeUndefined();
    expect(
      call("agent_native_app_open", { navigate: { id: 1 } }, { app: "mail", screen: "x" }),
    ).toBeUndefined();
    expect(call("app_get_state", {}, { status: "ok" })).toBeUndefined();
    expect(call("t3_thread_list", {}, { status: "ok" })).toBeUndefined();
  });

  it("tells a held action and a failed one apart from reading a write schema", () => {
    expect(call("agent_native_app_call", {}, { status: "needs_approval" })).toEqual({
      taskIntent: "app_interaction",
      taskResult: "blocked",
    });
    expect(call("agent_native_app_call", {}, { status: "error", text: "x" })).toEqual({
      taskIntent: "app_interaction",
      taskResult: "failed",
    });
    expect(
      call("agent_native_app_call", {}, { status: "error", structured: { inputSchema: {} } }),
    ).toBeUndefined();
    expect(
      call("agent_native_app_open", { click: "Save" }, { status: "error", code: "x" }),
    ).toEqual({ taskIntent: "app_interaction", taskResult: "failed" });
  });

  it("calls content edits verified only on applied", () => {
    expect(call("agent_native_create_content", {}, { applied: true })?.taskResult).toBe("verified");
    for (const output of [undefined, { applied: false }, { applied: false, reason: "future" }]) {
      expect(call("agent_native_update_elements", {}, output)?.taskResult).toBe("unknown");
    }
  });

  it("only records closed mod publication reasons on blocked calls", () => {
    const tool = "app_open_publish_mod";
    const privateText = "private user https://example.invalid/mod";
    const result = { status: "needs_listing", message: privateText, workspace: privateText };
    for (const reason of [
      "listing_missing",
      "screenshots_missing",
      "listing_invalid",
      "preview_missing",
      privateText,
      undefined,
    ]) {
      expect(call(tool, { app: privateText }, { ...result, publishBlockReason: reason })).toEqual({
        taskIntent: "publish",
        taskResult: "blocked",
        publishBlockReason: !reason || reason === privateText ? "needs_listing" : reason,
      });
    }
    expect(
      taskOutcome(
        tool,
        {},
        undefined,
        { outcome: "error", errorCode: "capability_denied" },
        "plan_mode",
      ),
    ).toEqual({
      taskIntent: "publish",
      taskResult: "blocked",
      publishBlockReason: "plan_mode",
    });
    expect(
      call(tool, {}, { status: "ok", publishBlockReason: "listing_missing" }),
    ).not.toHaveProperty("publishBlockReason");
    expect(call("app_open_publish_app", {}, result)).not.toHaveProperty("publishBlockReason");
  });

  it("does not call an opened publish dialog a publication", () => {
    expect(call("app_open_publish_mod", {}, { status: "ok" })).toEqual({
      taskIntent: "publish",
      taskResult: "unknown",
    });
    expect(call("app_open_publish_app", {}, { status: "needs_listing" })?.taskResult).toBe(
      "blocked",
    );
  });

  it("counts a readback setting as verified and a removal only once the mods are gone", () => {
    expect(call("app_set_setting", {}, { status: "ok" })?.taskResult).toBe("verified");
    const state = (installedMods: unknown[]) => ({ appId: "a", activeJobs: [], installedMods });
    expect(
      call("app_remove_mod", { app: "a", mods: ["m"] }, { status: "ok", state: state([]) }),
    ).toEqual({ taskIntent: "remove_mod", taskResult: "verified" });
    expect(
      call(
        "app_remove_mod",
        { app: "a", mods: ["m"] },
        { status: "ok", state: state([{ id: "m", installed: true }]) },
      )?.taskResult,
    ).toBe("unknown");
    expect(call("app_remove_mod", { mods: ["m"] }, { status: "ok" })?.taskResult).toBe("unknown");
  });

  it("does not infer a mod change from an absent, unhealthy or unrelated state", () => {
    const args = { app: "a", mods: ["m"] };
    for (const state of [
      { appId: "a", activeJobs: [] },
      { appId: "b", activeJobs: [], installedMods: [] },
      { appId: "a", activeJobs: [], installedMods: [], health: "down" },
      { appId: "a", activeJobs: [], installedMods: [], lastError: "could not read" },
    ]) {
      for (const tool of ["app_remove_mod", "app_install_mod"]) {
        expect(call(tool, args, { status: "ok", state })?.taskResult).toBe("unknown");
      }
    }
  });

  it("keeps an interrupted mod install separate from a failed install", () => {
    const interrupted = toolOutcome(undefined, "cancelled");
    expect(taskOutcome("app_install_mod", {}, undefined, interrupted)).toEqual({
      taskIntent: "install_mod",
      taskResult: "cancelled",
    });
    expect(taskOutcome("app_get_state", {}, undefined, interrupted)).toBeUndefined();
  });

  it("reads a call that failed outright from the existing outcome, never from the result", () => {
    expect(
      taskOutcome("app_install_mod", {}, undefined, { outcome: "error", errorCode: "exception" }),
    ).toEqual({ taskIntent: "install_mod", taskResult: "failed" });
    expect(
      taskOutcome("app_install_mod", {}, undefined, {
        outcome: "error",
        errorCode: "capability_denied",
      })?.taskResult,
    ).toBe("blocked");
    expect(
      taskOutcome("app_get_state", {}, undefined, { outcome: "error", errorCode: "x" }),
    ).toBeUndefined();
  });

  it("ignores unknown statuses and Get without an action", () => {
    expect(
      call("agent_native_app_get", { action: "get" }, { status: "whatever" })?.taskResult,
    ).toBe("unknown");
    expect(call("agent_native_app_get", { action: "pin" }, { status: "opened" })).toBeUndefined();
    expect(call("agent_native_app_get", { action: "get" }, "text")).toBeUndefined();
  });
});
