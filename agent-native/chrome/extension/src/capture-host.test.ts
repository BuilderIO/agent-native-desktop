import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { installCaptureHost } from "./capture-host.ts";
function fixture(saved?: unknown, controlBusy: () => boolean = () => false) {
  const data: Record<string, unknown> = { captureLease: saved };
  const handlers: Array<
    (message: unknown, sender: unknown, reply: (value: any) => void) => unknown
  > = [];
  const removed: Array<(tabId: number) => void> = [];
  const origin = "chrome-extension://qa/";
  const api = {
    runtime: {
      id: "qa",
      getURL: (path: string) => origin + path,
      onMessage: { addListener: (fn: any) => handlers.push(fn) },
    },
    storage: {
      session: {
        get: async () => data,
        set: async (value: Record<string, unknown>) => Object.assign(data, value),
        remove: async (key: string) => {
          delete data[key];
        },
      },
    },
    tabs: {
      get: async (id: number) => ({
        id,
        url: id === 2 ? origin + "recorder.html?tabId=1" : "https://workspace.example/",
      }),
      onRemoved: { addListener: (fn: any) => removed.push(fn) },
    },
    tabCapture: {
      getCapturedTabs: async () => [{ tabId: 1, status: "active" }],
      getMediaStreamId: async (options: { targetTabId: number; consumerTabId: number }) => {
        NodeAssert.deepEqual(options, { targetTabId: 1, consumerTabId: 2 });
        return "stream";
      },
    },
  };
  (globalThis as any).chrome = api;
  const control = { engine: { activeTaskCount: 0 } } as never;
  const host = installCaptureHost(control, Promise.resolve(), controlBusy);
  const sender = { id: "qa", url: origin + "recorder.html?tabId=1", tab: { id: 2 } };
  return {
    data,
    host,
    request: (message: unknown, who: unknown = sender) =>
      new Promise<any>((resolve) => handlers[0]!(message, who, resolve)),
  };
}
NodeTest.test(
  "worker recovers a still-active recording lease and refuses another capture",
  async () => {
    const f = fixture({ id: "old", tabId: 1, ownerTabId: 2 });
    await f.host.ready;
    NodeAssert.equal(f.host.busy(), true);
    NodeAssert.equal((await f.request({ type: "CLIPS_CAPTURE_START", tabId: 1 })).ok, false);
  },
);
NodeTest.test(
  "only exact recorder owner can release a capture; concurrent starts serialize",
  async () => {
    const f = fixture();
    await f.host.ready;
    const [first, second] = await Promise.all([
      f.request({ type: "CLIPS_CAPTURE_START", tabId: 1 }),
      f.request({ type: "CLIPS_CAPTURE_START", tabId: 1 }),
    ]);
    NodeAssert.equal(first.ok, true);
    NodeAssert.equal(second.ok, false);
    await f.request(
      { type: "CLIPS_CAPTURE_RELEASE", leaseId: first.leaseId },
      { id: "other", url: "https://site.example", tab: { id: 2 } },
    );
    NodeAssert.equal(f.host.busy(), true);
    await f.request({ type: "CLIPS_CAPTURE_RELEASE", leaseId: first.leaseId });
    NodeAssert.equal(f.host.busy(), false);
  },
);

NodeTest.test("a reserved control grant blocks capture before debugger attachment", async () => {
  let reserved = true;
  const f = fixture(undefined, () => reserved);
  await f.host.ready;
  NodeAssert.equal((await f.request({ type: "CLIPS_CAPTURE_START", tabId: 1 })).ok, false);
  reserved = false;
  NodeAssert.equal((await f.request({ type: "CLIPS_CAPTURE_START", tabId: 1 })).ok, true);
});
