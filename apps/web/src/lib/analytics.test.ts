import { EnvironmentId, type TelemetryTrackInput } from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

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

    trackDesktopEvent("onboarding.started", { stage: "plan", directToStore: true }, null);
    expect(sent).toHaveLength(0);

    trackDesktopEvent("onboarding.plan_selected", { plan: "claude" }, ENV_ID);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toEqual({
      environmentId: ENV_ID,
      input: {
        event: "onboarding.started",
        properties: { stage: "plan", directToStore: true },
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
});
