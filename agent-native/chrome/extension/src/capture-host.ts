import type { LeaseBoundControl } from "../../control/index";

declare const chrome: any;
type CaptureLease = { id: string; tabId: number; ownerTabId: number };
const KEY = "captureLease";
/** Direct user recording and controlled tasks cannot own Chrome at the same time. */
export function installCaptureHost(
  control: LeaseBoundControl,
  ready: Promise<void>,
  controlBusy: () => boolean = () => false,
) {
  let lease: CaptureLease | undefined;
  const trustedPage = (sender: { id?: string; url?: string; tab?: { id?: number } }) =>
    sender.id === chrome.runtime.id &&
    !!sender.tab?.id &&
    sender.url?.startsWith(chrome.runtime.getURL("recorder.html") + "?");
  const initial = ready.then(async () => {
    const stored = (await chrome.storage.session.get(KEY))[KEY] as CaptureLease | undefined;
    if (
      stored &&
      typeof stored.id === "string" &&
      Number.isSafeInteger(stored.tabId) &&
      Number.isSafeInteger(stored.ownerTabId)
    ) {
      try {
        const owner = await chrome.tabs.get(stored.ownerTabId);
        const captured = await chrome.tabCapture.getCapturedTabs();
        if (
          owner.url?.startsWith(chrome.runtime.getURL("recorder.html") + "?") &&
          captured.some(
            (tab: { tabId: number; status: string }) =>
              tab.tabId === stored.tabId && tab.status === "active",
          )
        ) {
          lease = stored;
          return;
        }
      } catch {
        /* stale capture or permission revoked */
      }
    }
    await chrome.storage.session.remove(KEY);
  });
  let queue: Promise<unknown> = initial;
  const serial = <T>(work: () => Promise<T>) => {
    const result = queue.then(work);
    queue = result.catch(() => undefined);
    return result;
  };
  async function release(expected: CaptureLease) {
    if (lease !== expected) return;
    lease = undefined;
    await chrome.storage.session.remove(KEY);
  }
  chrome.runtime.onMessage.addListener(
    (message: any, sender: any, respond: (value: unknown) => void) => {
      if (!message || !["CLIPS_CAPTURE_START", "CLIPS_CAPTURE_RELEASE"].includes(message.type))
        return;
      if (!trustedPage(sender)) {
        respond({ ok: false, error: "Recording requires the extension recorder page." });
        return;
      }
      void serial(async () => {
        if (message.type === "CLIPS_CAPTURE_RELEASE") {
          if (lease && lease.id === message.leaseId && lease.ownerTabId === sender.tab.id)
            await release(lease);
          return { ok: true };
        }
        const target = Number(new URL(sender.url).searchParams.get("tabId"));
        if (!Number.isSafeInteger(target) || target <= 0 || target !== message.tabId)
          throw new Error("Invalid recording tab.");
        if (lease || controlBusy() || control.engine.activeTaskCount > 0)
          throw new Error("Chrome is already controlled or recording. Stop it first.");
        const tab = await chrome.tabs.get(target);
        if (!tab.url || !["http:", "https:"].includes(new URL(tab.url).protocol))
          throw new Error("Choose a web page to record.");
        const next: CaptureLease = {
          id: crypto.randomUUID(),
          tabId: target,
          ownerTabId: sender.tab.id,
        };
        if (lease || controlBusy() || control.engine.activeTaskCount > 0)
          throw new Error("Chrome is busy.");
        lease = next;
        try {
          await chrome.storage.session.set({ [KEY]: next });
          const streamId = await chrome.tabCapture.getMediaStreamId({
            targetTabId: target,
            consumerTabId: sender.tab.id,
          });
          return { ok: true, streamId, leaseId: next.id };
        } catch (error) {
          await release(next);
          throw error;
        }
      }).then(respond, (error) =>
        respond({ ok: false, error: error instanceof Error ? error.message : "Recording failed." }),
      );
      return true;
    },
  );
  chrome.tabs.onRemoved.addListener((tabId: number) => {
    void serial(async () => {
      if (lease && [lease.tabId, lease.ownerTabId].includes(tabId)) await release(lease);
    });
  });
  return { busy: () => !!lease, ready: initial };
}
