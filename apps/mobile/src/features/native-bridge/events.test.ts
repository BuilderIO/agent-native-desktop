import type { NativeNetwork } from "@t3tools/contracts/nativeBridge";
import { describe, expect, it, vi } from "vite-plus/test";

import { startBridgeEvents } from "./events";
import { createNativeBridge } from "./protocol";

const baseUrl = "https://labs.agent-native.com/mail";
const caps = {
  version: 1,
  platform: "ios",
  capabilities: Object.fromEntries(
    [
      "audio",
      "liveActivity",
      "notifications",
      "haptics",
      "device",
      "share",
      "files",
      "storage",
      "lifecycle",
      "backgroundSync",
    ].map((name) => [name, { supported: true, permission: "granted" }]),
  ),
} as never;

function osEvents() {
  const appState = new Set<(state: string) => void>();
  const network = new Set<(value: NativeNetwork) => void>();
  return {
    sources: {
      onAppState: (listener: (state: string) => void) => {
        appState.add(listener);
        return () => appState.delete(listener);
      },
      onNetwork: (listener: (value: NativeNetwork) => void) => {
        network.add(listener);
        return () => network.delete(listener);
      },
    },
    appState: (state: string) => appState.forEach((listener) => listener(state)),
    network: (value: NativeNetwork) => network.forEach((listener) => listener(value)),
    listeners: () => appState.size + network.size,
  };
}

async function page(os: ReturnType<typeof osEvents>, subscribe: string[], pageUrl = baseUrl) {
  const send = vi.fn();
  const bridge = createNativeBridge({
    baseUrl,
    session: "s",
    adapter: { capabilities: async () => caps, execute: async () => ({ ok: true }) },
    send,
  });
  for (const capability of subscribe)
    await bridge.handleMessage(
      JSON.stringify({
        t: "an-native",
        version: 1,
        id: capability,
        session: "s",
        method: "events.subscribe",
        params: { capability },
      }),
      pageUrl,
    );
  send.mockClear();
  return { send, stop: startBridgeEvents(bridge, os.sources) };
}

describe("bridge events", () => {
  it("reaches every mounted page that subscribed, visible or hidden, and only those", async () => {
    const os = osEvents();
    const visible = await page(os, ["lifecycle", "device"]);
    const hidden = await page(os, ["lifecycle", "device"]);
    const lifecycleOnly = await page(os, ["lifecycle"]);
    const unsubscribed = await page(os, []);
    os.appState("background");
    os.network({ online: false, type: "none" });
    for (const target of [visible, hidden])
      expect(target.send.mock.calls.map(([m]) => m.event)).toEqual([
        {
          capability: "lifecycle",
          name: "state",
          value: { state: "background", appState: "background" },
        },
        { capability: "device", name: "network", value: { online: false, type: "none" } },
      ]);
    expect(lifecycleOnly.send).toHaveBeenCalledTimes(1);
    expect(unsubscribed.send).not.toHaveBeenCalled();
  });

  it("reports only foreground/background transitions and ignores inactive", async () => {
    const os = osEvents();
    const target = await page(os, ["lifecycle"]);
    for (const state of [
      "inactive",
      "active",
      "inactive",
      "active",
      "background",
      "inactive",
      "active",
    ])
      os.appState(state);
    expect(target.send.mock.calls.map(([m]) => m.event.value.state)).toEqual([
      "foreground",
      "background",
      "foreground",
    ]);
  });

  it("sends nothing to a page whose document is not the hosted app and stops on dispose", async () => {
    const os = osEvents();
    const foreign = await page(os, ["lifecycle"], "https://evil.test/mail");
    os.appState("background");
    expect(foreign.send).not.toHaveBeenCalled();
    const live = await page(os, ["lifecycle"]);
    live.stop();
    foreign.stop();
    expect(os.listeners()).toBe(0);
  });
});
