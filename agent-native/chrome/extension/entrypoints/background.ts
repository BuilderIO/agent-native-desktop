import { HostBridge } from "../src/host";
import { connectNativeRelay } from "../src/native-relay";

declare const chrome: any;
export default defineBackground(() => {
  const bridge = new HostBridge(chrome.storage.session);
  let active: ReturnType<typeof connectNativeRelay> | undefined;
  let connecting = false;
  const connect = async () => {
    if (connecting || active) return;
    connecting = true;
    await bridge.revoke();
    try {
      await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
      active = connectNativeRelay(chrome.runtime, bridge, chrome.storage.local, () => {
        active = undefined;
        chrome.alarms.create("native-reconnect", { delayInMinutes: 0.5 });
        setTimeout(() => void connect(), 1000);
      });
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
