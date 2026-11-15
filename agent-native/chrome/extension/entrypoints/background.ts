import { defineBackground } from "wxt/utils/define-background";
import { LeaseBoundControl } from "../../control/index";
import { installCaptureHost } from "../src/capture-host";
import { createControlHost } from "../src/control-host";
import { HostBridge } from "../src/host";
import { connectNativeRelay } from "../src/native-relay";

declare const chrome: any;
export default defineBackground(() => {
  const control = new LeaseBoundControl();
  const ready = control.engine.restore().then(() => control.emergencyStopAll());
  let controlHost: ReturnType<typeof createControlHost>;
  const capture = installCaptureHost(control, ready, () => controlHost?.busy() ?? false);
  chrome.debugger.onDetach.addListener((source: { tabId?: number }) => {
    if (source.tabId !== undefined) void control.engine.handleDebuggerDetach(source.tabId);
  });
  chrome.tabs.onUpdated.addListener((tabId: number, change: { url?: string }) => {
    if (change.url) void control.engine.enforceTabOrigin(tabId, change.url);
  });
  const bridge = new HostBridge(chrome.storage.session);
  controlHost = createControlHost({
    bridge,
    control,
    captureBusy: capture.busy,
    selectedTab: async () => {
      const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (tabs.length !== 1) return null;
      const tab = tabs[0];
      return typeof tab.id === "number" &&
        typeof tab.url === "string" &&
        typeof tab.title === "string"
        ? { id: tab.id, url: tab.url, title: tab.title }
        : null;
    },
  });
  const revokeState = bridge.revoke.bind(bridge);
  bridge.revoke = async () => {
    await controlHost.revoke();
    await revokeState();
  };
  let active: ReturnType<typeof connectNativeRelay> | undefined;
  let connecting = false;
  const connect = async () => {
    if (connecting || active) return;
    connecting = true;
    await bridge.revoke();
    try {
      await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
      await capture.ready;
      active = connectNativeRelay(
        chrome.runtime,
        bridge,
        chrome.storage.local,
        () => {
          active = undefined;
          chrome.alarms.create("native-reconnect", { delayInMinutes: 0.5 });
          setTimeout(() => void connect(), 1000);
        },
        controlHost,
      );
    } catch {
      chrome.alarms.create("native-reconnect", { delayInMinutes: 0.5 });
    } finally {
      connecting = false;
    }
  };
  chrome.alarms.onAlarm.addListener((alarm: { name: string }) => {
    if (alarm.name === "native-reconnect") void connect();
  });
  chrome.runtime.onStartup.addListener(() => void connect());
  chrome.runtime.onInstalled.addListener(() => void connect());
  chrome.runtime.onMessage.addListener(
    (
      message: unknown,
      sender: { id?: string; url?: string },
      respond: (value: unknown) => void,
    ) => {
      if (
        message &&
        (message as { op?: string }).op === "wake-native" &&
        sender.id === chrome.runtime.id &&
        sender.url?.startsWith(chrome.runtime.getURL(""))
      ) {
        void connect();
        respond({ status: "connecting" });
      }
    },
  );
  void connect();
});
