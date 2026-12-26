import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type TelemetryTrackInput } from "@t3tools/contracts/telemetry";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  configureDesktopAnalytics,
  setDesktopEventTransportForTest,
  trackDesktopEvent,
} from "./analytics";
import { resetPublishIntentForTest, trackPublishIntent } from "./publishIntent";

const ENV_ID = EnvironmentId.make("env-test-publish-intent");

function capture() {
  const sent: Array<TelemetryTrackInput> = [];
  configureDesktopAnalytics({
    send: (_env, input) => void sent.push(input),
    getPrimaryEnvironmentId: () => ENV_ID,
  });
  return sent;
}

describe("publish intent analytics", () => {
  afterEach(() => {
    setDesktopEventTransportForTest(null);
    resetPublishIntentForTest();
    vi.useRealTimers();
  });

  it("sends separate app and mod events carrying only the entry point", () => {
    const sent = capture();
    trackPublishIntent("app", "my_apps_menu");
    trackPublishIntent("mod", "mod_history");
    expect(sent).toEqual([
      { event: "desktop.publish_app.clicked", properties: { source: "my_apps_menu" } },
      { event: "desktop.publish_mod.clicked", properties: { source: "mod_history" } },
    ]);
  });

  it("delivers once per gesture and again after the dedupe window", () => {
    vi.useFakeTimers();
    const sent = capture();
    trackPublishIntent("app", "my_apps_menu");
    trackPublishIntent("app", "my_apps_menu");
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(1000);
    trackPublishIntent("app", "my_apps_menu");
    expect(sent).toHaveLength(2);
  });

  it("drops a source that is not a closed entry and any private fields", () => {
    const sent = capture();
    trackDesktopEvent(
      "desktop.publish_mod.clicked",
      { source: "/Users/me/secret-mod", modId: "my private mod" },
      ENV_ID,
    );
    const input = sent.find((e) => e.event === "desktop.publish_mod.clicked");
    expect(input?.properties?.source).toBeUndefined();
  });

  it("keeps a closed entry", () => {
    const sent = capture();
    trackDesktopEvent("desktop.publish_app.clicked", { source: "my_apps_detail" }, ENV_ID);
    expect(sent[0]).toEqual({
      event: "desktop.publish_app.clicked",
      properties: { source: "my_apps_detail" },
    });
  });
});
