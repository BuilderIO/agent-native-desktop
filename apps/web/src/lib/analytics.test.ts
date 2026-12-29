import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ClientTelemetryProperties, TelemetryTrackInput } from "@t3tools/contracts/telemetry";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { StartupSlowError } from "../environments/primary/auth";
import * as sessionRecording from "./sessionRecording";
import {
  classifyErrorCategory,
  configureDesktopAnalytics,
  trackWindowError,
  routeTemplate,
  safeErrorName,
  setDesktopEventTransportForTest,
  stopDesktopAnalytics,
  trackDesktopError,
  trackDesktopEvent,
  trackDesktopProcessExit,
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

  it("drops pending and new events when consent ends, even if it returns", () => {
    const send = vi.fn();
    configureDesktopAnalytics({ send, getPrimaryEnvironmentId: () => null });
    trackDesktopEvent("onboarding.started");
    stopDesktopAnalytics();
    trackDesktopEvent("onboarding.started", undefined, ENV_ID);
    configureDesktopAnalytics({ send, getPrimaryEnvironmentId: () => ENV_ID });
    trackDesktopEvent("onboarding.skipped", undefined, ENV_ID);
    expect(send).toHaveBeenCalledExactlyOnceWith(ENV_ID, { event: "onboarding.skipped" });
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

  it("limits Store evidence to terminal install events and closed values", () => {
    const sent: TelemetryTrackInput[] = [];
    setDesktopEventTransportForTest((_, input) => sent.push(input));
    trackDesktopEvent(
      "desktop.app.install_started",
      { stage: "agent_timeout", installAttempts: "once", installRecovery: "provider_retry" },
      ENV_ID,
    );
    trackDesktopEvent(
      "desktop.app.installed",
      { installAttempts: "once", installRecovery: "provider_retry" },
      ENV_ID,
    );
    trackDesktopEvent("desktop.app.install_cancelled", { stage: "agent_timeout" }, ENV_ID);
    trackDesktopEvent(
      "desktop.app.installed",
      { stage: "private detail", downloadReason: "proxy" },
      ENV_ID,
    );
    trackDesktopEvent(
      "desktop.app.install_failed",
      { stage: "private detail", downloadReason: "private detail" as never },
      ENV_ID,
    );
    trackDesktopEvent("desktop.app.install_unverified", { stage: "private detail" }, ENV_ID);
    trackDesktopEvent("desktop.app.opened", { stage: "agent_timeout" }, ENV_ID);
    expect(sent.every((input) => input.properties === undefined)).toBe(true);
    trackDesktopEvent("desktop.app.install_failed", { downloadReason: "proxy" }, ENV_ID);
    expect(sent.at(-1)?.properties).toEqual({ downloadReason: "proxy" });
    trackDesktopEvent(
      "desktop.app.installed",
      { source: "store", installAttempts: "private" as never, installRecovery: "private" as never },
      ENV_ID,
    );
    trackDesktopEvent(
      "desktop.app.opened",
      { source: "store", installAttempts: "once", installRecovery: "reconnect" },
      ENV_ID,
    );
    expect(sent.slice(-2).map((input) => input.properties)).toEqual([
      { source: "store" },
      { source: "store" },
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
    for (const [message, category] of [
      ["Install Brave Browser before opening it.", "not_found"],
      ["Could not verify Brave Browser. Try again or reinstall it.", "verification"],
      ["Zen exited immediately (exit code 1) while starting its isolated profile.", "startup"],
      ["Zen layout.json contains invalid JSON. Fix the file before continuing.", "settings"],
    ] as const)
      expect(classifyErrorCategory(new Error(message))).toBe(category);
    expect(safeErrorName(new TypeError("bad value"))).toBe("TypeError");
    expect(safeErrorName(new StartupSlowError())).toBe("StartupSlowError");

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

  it("groups rejected imports and storage errors without exposing their messages", () => {
    const sent: TelemetryTrackInput[] = [];
    setDesktopEventTransportForTest((_, input) => sent.push(input));
    trackDesktopError(
      "unhandled_rejection",
      new TypeError("Failed to fetch dynamically imported module: app://x/private.js"),
      undefined,
      ENV_ID,
    );
    trackDesktopError(
      "unhandled_rejection",
      Object.assign(new Error("private"), { name: "QuotaExceededError" }),
      undefined,
      ENV_ID,
    );
    expect(sent.map((event) => event.properties?.errorCategory)).toEqual([
      "chunk_load",
      "storage_quota",
    ]);
    expect(JSON.stringify(sent)).not.toContain("private");
  });

  describe("window errors", () => {
    const ORIGIN = "app://desktop";
    const report = (event: Record<string, unknown>) => {
      const sent: TelemetryTrackInput[] = [];
      setDesktopEventTransportForTest((_, input) => sent.push(input));
      trackWindowError(event as unknown as ErrorEvent, ORIGIN, ENV_ID);
      return sent.map((input) => input.properties);
    };
    const target = (tagName: string, url: string, rel?: string) => ({
      tagName,
      ...(tagName === "SCRIPT" ? { src: url } : { href: url }),
      ...(rel ? { rel } : {}),
    });

    it("names the opaque cross-origin script error and an event with no error object", () => {
      expect(report({ message: "Script error.", error: null })).toEqual([
        { source: "window_error", errorCategory: "cross_origin_script", errorName: "error_event" },
      ]);
      expect(report({ message: "Something private happened for jane@x.com", error: null })).toEqual(
        [{ source: "window_error", errorCategory: "unknown", errorName: "error_event" }],
      );
    });

    it("recognises resize observer, chunk load and storage quota errors", () => {
      expect(
        report({
          message: "ResizeObserver loop completed with undelivered notifications.",
          error: null,
        })?.[0]?.errorCategory,
      ).toBe("resize_observer");
      expect(
        report({
          message: "Uncaught TypeError: Failed to fetch dynamically imported module: app://x/a.js",
          error: new TypeError("Failed to fetch dynamically imported module: app://x/a.js"),
        })?.[0],
      ).toEqual({ source: "window_error", errorCategory: "chunk_load", errorName: "TypeError" });
      const quota = Object.assign(new Error("The quota has been exceeded."), {
        name: "QuotaExceededError",
      });
      expect(report({ message: "x", error: quota })?.[0]).toEqual({
        source: "window_error",
        errorCategory: "storage_quota",
        errorName: "Error",
      });
    });

    it("still uses the generic classifier for ordinary Error objects", () => {
      expect(report({ message: "x", error: new Error("Request timed out") })?.[0]).toEqual({
        source: "window_error",
        errorCategory: "timeout",
        errorName: "Error",
      });
      expect(report({ message: "x", error: new Error("weird") })?.[0]?.errorCategory).toBe(
        "unknown",
      );
    });

    it("reports only same-origin script and stylesheet load failures, never the URL", () => {
      expect(
        report({ target: target("SCRIPT", "app://desktop/assets/index-abc123.js?token=s3cret") }),
      ).toEqual([
        { source: "window_error", errorCategory: "asset_load", errorName: "script_load_error" },
      ]);
      expect(
        report({ target: target("LINK", "app://desktop/assets/a.css", "stylesheet") })?.[0],
      ).toEqual({
        source: "window_error",
        errorCategory: "asset_load",
        errorName: "stylesheet_load_error",
      });
      expect(report({ target: target("SCRIPT", "https://cdn.evil.example/a.js") })).toEqual([]);
      expect(report({ target: target("IMG", "app://desktop/a.png") })).toEqual([]);
      expect(report({ target: target("LINK", "app://desktop/icon.png", "icon") })).toEqual([]);
      expect(report({ target: { tagName: "SCRIPT" } })).toEqual([]);
    });

    it("keeps messages, urls, stacks and ids out of every window error event", () => {
      const sent: TelemetryTrackInput[] = [];
      setDesktopEventTransportForTest((_, input) => sent.push(input));
      const error = new Error("secret-thread-1234 /Users/jane/app.ts");
      error.stack = "at /Users/jane/app.ts:1:1";
      trackWindowError(
        { message: "secret-msg", error, filename: "app://desktop/x.js" } as never,
        ORIGIN,
        ENV_ID,
      );
      trackWindowError(
        { message: "ResizeObserver loop limit exceeded secret", error: null } as never,
        ORIGIN,
        ENV_ID,
      );
      trackWindowError(
        { target: target("SCRIPT", "app://desktop/assets/secret.js") } as never,
        ORIGIN,
        ENV_ID,
      );
      expect(sent).toHaveLength(3);
      expect(JSON.stringify(sent)).not.toMatch(/secret|jane|Users|app:\/\/|\.js/);
    });

    it("dedupes repeated window errors like other errors", () => {
      const sent: TelemetryTrackInput[] = [];
      setDesktopEventTransportForTest((_, input) => sent.push(input));
      for (let i = 0; i < 3; i++) {
        trackWindowError({ message: "Script error.", error: null } as never, ORIGIN, ENV_ID);
      }
      expect(sent).toHaveLength(1);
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

  it("keeps typed searches and unknown sources out of Store browsing events", () => {
    const sent: TelemetryTrackInput[] = [];
    setDesktopEventTransportForTest((_, input) => sent.push(input));
    trackDesktopEvent(
      "desktop.store.app_viewed",
      { appId: "excalidraw", source: "featured" },
      ENV_ID,
    );
    const typed = { storeTab: "apps", foundApps: false, source: "tax return", query: "tax return" };
    trackDesktopEvent("desktop.store.searched", typed as ClientTelemetryProperties, ENV_ID);
    expect(sent.map((input) => input.properties)).toEqual([
      { appId: "excalidraw", source: "featured" },
      { storeTab: "apps", foundApps: false },
    ]);
  });

  it("keeps typed text out of the goals step events", () => {
    const sent: TelemetryTrackInput[] = [];
    setDesktopEventTransportForTest((_, input) => sent.push(input));
    const known = { onboardingGroup: "goals", goal: "diagram", appId: "excalidraw" } as const;
    trackDesktopEvent("onboarding.first_prompt_sent", { ...known, promptEdited: true }, ENV_ID);
    const typed = {
      onboardingGroup: "tax return",
      goal: "tax return",
      appId: "tax return",
      prompt: "tax return",
      promptEdited: true,
    };
    trackDesktopEvent(
      "onboarding.first_prompt_sent",
      typed as unknown as ClientTelemetryProperties,
      ENV_ID,
    );
    expect(sent.map((input) => input.properties)).toEqual([
      { ...known, promptEdited: true },
      { promptEdited: true },
    ]);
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

  it("reports a main-process exit as the closed pair only", () => {
    const sent: Array<TelemetryTrackInput> = [];
    setDesktopEventTransportForTest((_environmentId, input) => sent.push(input));
    trackDesktopProcessExit({ source: "backend_exited", errorCategory: "nonzero_exit" });
    trackDesktopEvent("pageview", undefined, ENV_ID);
    expect(sent[0]).toEqual({
      event: "desktop.error",
      properties: { source: "backend_exited", errorCategory: "nonzero_exit" },
    });
  });
});
