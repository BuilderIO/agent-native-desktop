import { describe, it, expect } from "vitest";
import {
  AppRegistry,
  ApprovalQueue,
  CallerBroker,
  type CallerContext,
} from "../../runtime/core.ts";
import { createChromeToolkit } from "./toolkit.ts";
const context: CallerContext = {
  connection: { authority: "https://example.com", workspaceId: "w", kind: "hosted" },
  identity: {
    authority: "https://example.com",
    workspaceId: "w",
    principalId: "p",
    epoch: "e",
    revocation: "r",
  },
  environmentId: "env",
  sessionId: "s",
  threadId: "t",
  runId: "run",
  target: "app",
  generation: "g",
};
describe("Chrome toolkit authorization", () => {
  it("is absent by default and binds one-use approval to the operation", async () => {
    let calls = 0;
    const broker = new CallerBroker(
      { resolve: async () => ({ status: "ok", value: context }), subscribe: () => () => {} },
      new AppRegistry({
        read: async () => ({ status: "ok", value: [{ id: "app", uses: ["chrome.chrome_act@1"] }] }),
      }),
      new ApprovalQueue(),
    );
    const client = {
      call: async () => {
        calls++;
        return {};
      },
      close: () => {},
      listTools: async () => [],
    };
    expect(createChromeToolkit({ broker, client })).toBeUndefined();
    const toolkit = createChromeToolkit({
      enabled: true,
      broker,
      client,
      policy: async () => true,
    })!;
    const requested = await toolkit.request("trusted", "chrome_act", {
      kind: "click",
      pageId: 4,
      uid: "a",
    });
    expect(requested.status).toBe("ok");
    if (requested.status !== "ok") throw Error();
    expect(toolkit.approvalDetails(requested.value.id)).toEqual({
      tool: "chrome_act",
      operation: { name: "click", args: { pageId: 4, uid: "a" } },
    });
    broker.approvals.decide(requested.value.id, true);
    expect(
      (
        await toolkit.execute("trusted", "chrome_act", requested.value.id, {
          kind: "click",
          pageId: 4,
          uid: "b",
        })
      ).status,
    ).toBe("denied");
    expect(calls).toBe(0);
    const next = await toolkit.request("trusted", "chrome_act", {
      kind: "click",
      pageId: 4,
      uid: "a",
    });
    if (next.status !== "ok") throw Error();
    broker.approvals.decide(next.value.id, true);
    expect(
      (
        await toolkit.execute("trusted", "chrome_act", next.value.id, {
          kind: "click",
          pageId: 4,
          uid: "a",
        })
      ).status,
    ).toBe("ok");
    expect(
      (
        await toolkit.execute("trusted", "chrome_act", next.value.id, {
          kind: "click",
          pageId: 4,
          uid: "a",
        })
      ).status,
    ).toBe("denied");
    expect(calls).toBe(1);
    broker.dispose();
  });
});

describe("Chrome caller invalidation", () => {
  it("aborts in-flight work and suppresses its result on logout", async () => {
    let invalidate: ((affected: (context: CallerContext) => boolean) => void) | undefined;
    let started!: () => void;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    const broker = new CallerBroker(
      {
        resolve: async () => ({ status: "ok", value: context }),
        subscribe: (listener) => {
          invalidate = listener;
          return () => {};
        },
      },
      new AppRegistry({
        read: async () => ({
          status: "ok",
          value: [{ id: "app", uses: ["chrome.chrome_read_page@1"] }],
        }),
      }),
      new ApprovalQueue(),
    );
    const client = {
      listTools: async () => [],
      close: () => {},
      call: async (_name: string, _args: Record<string, unknown>, signal: AbortSignal) => {
        started();
        return new Promise((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(Error("aborted")), { once: true }),
        );
      },
    };
    const toolkit = createChromeToolkit({
      enabled: true,
      broker,
      client,
      policy: async () => true,
    })!;
    const request = await toolkit.request("trusted", "chrome_read_page", { pageId: 4 });
    if (request.status !== "ok") throw Error();
    broker.approvals.decide(request.value.id, true);
    const result = toolkit.execute("trusted", "chrome_read_page", request.value.id, { pageId: 4 });
    await running;
    invalidate?.(() => true);
    expect((await result).status).toBe("revoked");
    broker.dispose();
  });
});

describe("Chrome page routing", () => {
  it("requires and preserves approved page IDs and serializes upstream calls", async () => {
    const calls: unknown[] = [];
    let release!: () => void;
    let started!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const firstDone = new Promise<void>((resolve) => {
      release = resolve;
    });
    let secondResolveCount = 0;
    let secondStarted = false;
    let queued!: () => void;
    const secondChecked = new Promise<void>((resolve) => {
      queued = resolve;
    });
    const client = {
      listTools: async () => [],
      close: () => {},
      call: async (name: string, args: Record<string, unknown>) => {
        calls.push({ name, args });
        if (calls.length === 1) {
          started();
          await firstDone;
        }
        return {};
      },
    };
    const broker = new CallerBroker(
      {
        resolve: async () => {
          if (secondStarted && ++secondResolveCount === 2) queued();
          return { status: "ok", value: context };
        },
        subscribe: () => () => {},
      },
      new AppRegistry({
        read: async () => ({
          status: "ok",
          value: [{ id: "app", uses: ["chrome.chrome_read_page@1"] }],
        }),
      }),
      new ApprovalQueue(),
    );
    const toolkit = createChromeToolkit({
      enabled: true,
      broker,
      client,
      policy: async () => true,
    })!;
    expect((await toolkit.request("trusted", "chrome_read_page", {})).status).toBe("invalid");
    const one = await toolkit.request("trusted", "chrome_read_page", { pageId: 4 });
    const two = await toolkit.request("trusted", "chrome_read_page", { pageId: 7 });
    if (one.status !== "ok" || two.status !== "ok") throw Error();
    broker.approvals.decide(one.value.id, true);
    broker.approvals.decide(two.value.id, true);
    const p1 = toolkit.execute("trusted", "chrome_read_page", one.value.id, { pageId: 4 });
    await firstStarted;
    secondStarted = true;
    const p2 = toolkit.execute("trusted", "chrome_read_page", two.value.id, { pageId: 7 });
    await secondChecked;
    expect(calls).toEqual([{ name: "take_snapshot", args: { pageId: 4 } }]);
    release();
    await Promise.all([p1, p2]);
    expect(calls).toEqual([
      { name: "take_snapshot", args: { pageId: 4 } },
      { name: "take_snapshot", args: { pageId: 7 } },
    ]);
    broker.dispose();
  });
});
