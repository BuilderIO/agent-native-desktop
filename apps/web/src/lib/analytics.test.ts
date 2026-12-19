import { EnvironmentId, type TelemetryTrackInput } from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import * as sessionRecording from "./sessionRecording";
import {
  classifyErrorCategory,
  routeTemplate,
  safeErrorName,
  setDesktopEventTransportForTest,
  trackDesktopError,
  trackDesktopEvent,
  trackScreenView,
} from "./analytics";

const ENV_ID = EnvironmentId.make("env-test-analytics");

describe("desktop client analytics", () => {
  afterEach(() => {
    setDesktopEventTransportForTest(null);
    vi.restoreAllMocks();
  });

  it("queues events before an environment id is available and flushes once one arrives", () => {
    const sent: Array<{ environmentId: EnvironmentId; input: TelemetryTrackInput }> = [];
    setDesktopEventTransportForTest((environmentId, input) => {
      sent.push({ environmentId, input });
    });

    trackDesktopEvent("onboarding.started", { stage: "plan" }, null);
    expect(sent).toHaveLength(0);

    trackDesktopEvent("onboarding.plan_selected", { plan: "claude" }, ENV_ID);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toEqual({
      environmentId: ENV_ID,
      input: {
        event: "onboarding.started",
        properties: { stage: "plan" },
      },
    });
    expect(sent[1]).toEqual({
      environmentId: ENV_ID,
      input: {
        event: "onboarding.plan_selected",
        properties: { plan: "claude" },
      },
    });
  });

  it("only allows known onboarding sources", () => {
    const sent: TelemetryTrackInput[] = [];
    setDesktopEventTransportForTest((_, input) => sent.push(input));
    trackDesktopEvent("onboarding.started", { source: "private document" }, ENV_ID);
    expect(sent).toEqual([{ event: "onboarding.started" }]);
  });

  it("sanitizes properties by trimming strings and dropping empty/invalid values", () => {
    const sent: Array<TelemetryTrackInput> = [];
    setDesktopEventTransportForTest((_environmentId, input) => {
      sent.push(input);
    });

    trackDesktopEvent(
      "desktop.app.installed",
      {
        appId: "  excalidraw  ",
        version: "   ",
        durationMs: 123.7,
        modCount: Number.NaN,
      },
      ENV_ID,
    );

    expect(sent).toEqual([
      {
        event: "desktop.app.installed",
        properties: {
          appId: "excalidraw",
          durationMs: 124,
        },
      },
    ]);
  });

  it("classifies errors into safe categories and deduplicates bursts", () => {
    const sent: Array<TelemetryTrackInput> = [];
    setDesktopEventTransportForTest((_environmentId, input) => {
      sent.push(input);
    });

    expect(classifyErrorCategory(new Error("Request timed out after 10s"))).toBe("timeout");
    expect(classifyErrorCategory(new Error("Failed to fetch resource"))).toBe("network");
    expect(classifyErrorCategory(new Error("User cancelled setup"))).toBe("cancelled");
    expect(classifyErrorCategory(new Error("401 unauthorized"))).toBe("auth");
    expect(safeErrorName(new TypeError("bad value"))).toBe("TypeError");

    trackDesktopError("window_error", new TypeError("boom"), { appId: "excalidraw" }, ENV_ID);
    trackDesktopError("window_error", new TypeError("boom again"), { appId: "excalidraw" }, ENV_ID);

    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({
      event: "desktop.error",
      properties: {
        appId: "excalidraw",
        source: "window_error",
        errorCategory: "unknown",
        errorName: "TypeError",
      },
    });
  });

  it("keeps custom error names and rejection tags out of queued and immediate reports", () => {
    const sent: TelemetryTrackInput[] = [];
    setDesktopEventTransportForTest((_, input) => sent.push(input));
    const error = new Error("private message");
    error.name = "PrivateCustomerNote";
    trackDesktopError("window_error", error);
    trackDesktopError("unhandled_rejection", { _tag: "PrivateCustomerNote" }, undefined, ENV_ID);
    expect(sent.map((input) => input.properties?.errorName)).toEqual(["Error", "unknown_error"]);
    expect(JSON.stringify(sent)).not.toContain("Private");
  });

  it("keeps workspace slugs, encoded profiles and local app identifiers out of events", () => {
    const sent: TelemetryTrackInput[] = [];
    setDesktopEventTransportForTest((_, input) => sent.push(input));
    trackScreenView("/_chat/", "private-project");
    trackDesktopEvent("desktop.app.chat_sent", { appId: "private-project" }, ENV_ID);
    trackDesktopEvent("desktop.app.opened", { appId: "anapp-4-beta-15-private-project" }, ENV_ID);
    trackDesktopEvent(
      "desktop.app.pinned",
      { appId: "local:private-project", pinned: true },
      ENV_ID,
    );
    trackDesktopEvent("desktop.app.chat_sent", { appId: "calendar" }, ENV_ID);
    expect(sent.map((input) => input.properties?.appId)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      "calendar",
    ]);
    expect(JSON.stringify(sent)).not.toContain("private-project");
  });

  it.each([
    "blocked-preview",
    "operation-unavailable",
    "stale-revision",
    "deletion-prevented",
    "no-change",
  ])("retains the approved mod failure category %s", (errorCategory) => {
    const sent: TelemetryTrackInput[] = [];
    setDesktopEventTransportForTest((_, input) => sent.push(input));
    trackDesktopEvent("desktop.mod.install_finished", { outcome: "failed", errorCategory }, ENV_ID);
    expect(sent[0]?.properties?.errorCategory).toBe(errorCategory);
  });

  it("retains only the closed failed step and cause on a finished mod", () => {
    const sent: TelemetryTrackInput[] = [];
    setDesktopEventTransportForTest((_, input) => sent.push(input));
    const finished = { outcome: "failed", errorCategory: "unknown" };
    trackDesktopEvent(
      "desktop.mod.install_finished",
      { ...finished, stage: "dependencies", errorName: "timeout" },
      ENV_ID,
    );
    trackDesktopEvent(
      "desktop.mod.install_finished",
      { ...finished, stage: "pnpm failed at /Users/someone", errorName: "ENOTFOUND github.com" },
      ENV_ID,
    );
    expect(sent.map((input) => input.properties)).toEqual([
      { ...finished, stage: "dependencies", errorName: "timeout" },
      finished,
    ]);
  });

  it("keeps reviewed install metadata but drops untrusted job fields", () => {
    const sent: TelemetryTrackInput[] = [];
    setDesktopEventTransportForTest((_, input) => sent.push(input));
    const modId = "excalidraw:" + "a".repeat(64);
    const valid = { appId: "excalidraw", modKind: "reviewed", modId };
    trackDesktopEvent("desktop.mod.install_started", valid, ENV_ID);
    const restored = {
      appId: "private-project",
      modId: "private-project:private-notes",
      modKind: "reviewed",
      detail: "private error",
      errorCategory: "private error",
      outcome: "failed",
    };
    trackDesktopEvent("desktop.mod.install_finished", restored, ENV_ID);
    expect(sent.map((input) => input.properties)).toEqual([
      valid,
      { modKind: "reviewed", outcome: "failed" },
    ]);
  });

  it("only sends the product plan for a provider choice", () => {
    const sent: TelemetryTrackInput[] = [];
    setDesktopEventTransportForTest((_, input) => sent.push(input));
    const choice = { plan: "chatgpt", alreadyConnected: true, email: "private@example.invalid" };
    trackDesktopEvent("onboarding.plan_selected", choice, ENV_ID);
    trackDesktopEvent("onboarding.plan_connected", { plan: "private-account" }, ENV_ID);
    expect(sent).toEqual([
      {
        event: "onboarding.plan_selected",
        properties: { plan: "chatgpt", alreadyConnected: true },
      },
      { event: "onboarding.plan_connected" },
    ]);
  });

  it("turns a route id into a template that carries no ids", () => {
    expect(routeTemplate("/_chat/settings/providers")).toBe("/settings/providers");
    expect(routeTemplate("/_chat/$environmentId/$threadId")).toBe("/:environmentId/:threadId");
    expect(routeTemplate("/_chat/")).toBe("/");
    expect(routeTemplate("/welcome")).toBe("/welcome");
  });

  it("sends one pageview per screen and one app_entered per launch", () => {
    const sent: Array<TelemetryTrackInput> = [];
    setDesktopEventTransportForTest((_environmentId, input) => {
      sent.push(input);
    });

    trackScreenView("/_chat/settings/providers", null);
    trackScreenView("/_chat/settings/providers", null);
    trackScreenView("/_chat/", "excalidraw");
    trackScreenView("/_chat/settings/providers", null);
    trackDesktopEvent("onboarding.started", {}, ENV_ID);

    expect(sent.map((input) => input.event)).toEqual([
      "pageview",
      "app_entered",
      "pageview",
      "pageview",
      "onboarding.started",
    ]);
    expect(sent[0]!.properties).toEqual({ route: "/settings/providers" });
    expect(sent[2]!.properties).toEqual({ route: "/", appId: "excalidraw" });
  });

  describe("replay session", () => {
    const pair = {
      sessionId: "019a0000-0000-7000-8000-00000000000a",
      distinctId: "install-hash",
    };

    it("attaches the recorder's session as its own field, never as a property", () => {
      vi.spyOn(sessionRecording, "currentReplaySession").mockReturnValue(pair);
      const sent: Array<TelemetryTrackInput> = [];
      setDesktopEventTransportForTest((_environmentId, input) => sent.push(input));

      trackDesktopEvent("desktop.app.opened", { appId: "dispatch" }, ENV_ID);
      trackDesktopEvent("onboarding.started", undefined, ENV_ID);

      expect(sent).toEqual([
        {
          event: "desktop.app.opened",
          properties: { appId: "dispatch" },
          replaySession: pair,
        },
        { event: "onboarding.started", replaySession: pair },
      ]);
      expect(JSON.stringify(sent[0]!.properties)).not.toContain(pair.sessionId);
    });

    it("sends no session while the recorder is not capturing", () => {
      vi.spyOn(sessionRecording, "currentReplaySession").mockReturnValue(null);
      const sent: Array<TelemetryTrackInput> = [];
      setDesktopEventTransportForTest((_environmentId, input) => sent.push(input));

      trackDesktopEvent("onboarding.started", { stage: "plan" }, ENV_ID);

      expect(sent).toEqual([{ event: "onboarding.started", properties: { stage: "plan" } }]);
    });

    it("drops replay metadata while no environment is available", () => {
      vi.spyOn(sessionRecording, "currentReplaySession").mockReturnValue(pair);
      const sent: Array<TelemetryTrackInput> = [];
      setDesktopEventTransportForTest((_, input) => sent.push(input));
      trackDesktopEvent("onboarding.started");
      trackDesktopEvent("onboarding.skipped", undefined, ENV_ID);
      expect(sent[0]).toEqual({ event: "onboarding.started" });
    });

    it("a queued event keeps the session it had when it happened, not a later one", () => {
      const reader = vi.spyOn(sessionRecording, "currentReplaySession").mockReturnValue(null);
      const sent: Array<TelemetryTrackInput> = [];
      setDesktopEventTransportForTest((_environmentId, input) => sent.push(input));

      trackDesktopEvent("onboarding.started", undefined, null);
      reader.mockReturnValue(pair);
      trackDesktopEvent("onboarding.skipped", undefined, ENV_ID);

      expect(sent).toEqual([
        { event: "onboarding.started" },
        { event: "onboarding.skipped", replaySession: pair },
      ]);
    });
  });
});
