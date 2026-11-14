import * as NodeVM from "node:vm";
import { nativeBridgeGuestScript } from "@agent-native/shell/nativeBridge";
import type { NativeBridgeClient, NativeResponse } from "@t3tools/contracts/nativeBridge";
import { expect, it, vi } from "vite-plus/test";

function setup(topFrame = true) {
  const sent: string[] = [];
  const pageEvents = new Map<string, () => void>();
  const page = {
    top: null as unknown,
    ReactNativeWebView: { postMessage: (data: string) => sent.push(data) },
    addEventListener: (name: string, listener: () => void) => pageEvents.set(name, listener),
  };
  page.top = topFrame ? page : {};
  const timers: (() => void)[] = [];
  NodeVM.runInNewContext(nativeBridgeGuestScript("document-token"), {
    window: page,
    setTimeout: (fn: () => void) => {
      timers.push(fn);
      return timers.length;
    },
    clearTimeout: vi.fn(),
  });
  const window = page as typeof page & {
    agentNativeNative?: NativeBridgeClient;
    __anNativeReceive: (response: NativeResponse | { event: unknown }) => void;
  };
  return { window, sent, pageEvents, timers };
}

it("injects only into the top frame and resolves typed replies on the existing transport", async () => {
  expect(setup(false).window.agentNativeNative).toBeUndefined();
  const { window, sent } = setup();
  const pending = window.agentNativeNative!.call("haptics.impact", { style: "light" });
  expect(JSON.parse(sent[0]!)).toEqual({
    t: "an-native",
    version: 1,
    id: "1",
    session: "document-token",
    method: "haptics.impact",
    params: { style: "light" },
  });
  window.__anNativeReceive({ t: "an-native", version: 1, id: "1", ok: true, value: { ok: true } });
  await expect(pending).resolves.toEqual({ ok: true });
});

it("delivers subscriptions, removes listeners, and rejects pending calls on page exit or timeout", async () => {
  const { window, sent, pageEvents, timers } = setup();
  const client = window.agentNativeNative!;
  const listener = vi.fn();
  const pending = client.subscribe("lifecycle", listener);
  window.__anNativeReceive({ t: "an-native", version: 1, id: "1", ok: true, value: { ok: true } });
  const unsubscribe = await pending;
  const event = { capability: "lifecycle", value: { appState: "background" } };
  window.__anNativeReceive({ event });
  expect(listener).toHaveBeenCalledExactlyOnceWith(event);
  unsubscribe();
  window.__anNativeReceive({ event });
  expect(listener).toHaveBeenCalledTimes(1);
  expect(JSON.parse(sent[1]!)).toMatchObject({
    method: "events.unsubscribe",
    params: { capability: "lifecycle" },
  });
  window.__anNativeReceive({ t: "an-native", version: 1, id: "2", ok: true, value: { ok: true } });
  const onExit = expect(client.getCapabilities()).rejects.toMatchObject({ code: "CANCELLED" });
  pageEvents.get("pagehide")!();
  await onExit;
  const timed = expect(client.getCapabilities()).rejects.toMatchObject({ code: "TIMEOUT" });
  timers.at(-1)!();
  await timed;
});
