import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import * as deps from "./chrome-dependencies.ts";
import { createChromeRegistration } from "./chrome-registration.ts";
const chrome = createChromeRegistration(deps);
const decode = Schema.decodeUnknownSync(chrome.ChromeToolkit.tools.chrome_act.parametersSchema);
describe("Chrome registration", () => {
  it("validates action schemas", () => {
    expect(decode({ action: { kind: "click", pageId: 4, uid: "x" } })).toEqual({
      action: { kind: "click", pageId: 4, uid: "x" },
    });
    expect(() => decode({ action: { kind: "script", pageId: 4 } })).toThrow();
  });
  it("returns pending, denied and unavailable and checks live opt-in", async () => {
    let enabled = true;
    const toolkit = {
      request: async () => ({ status: "ok" as const, value: { id: "grant" } }),
      execute: async () => ({ status: "denied" as const }),
    };
    const request = chrome.bindChromeRequest(true, { toolkit, enabled: () => enabled }, "trusted");
    expect(
      await chrome
        .bindChromeRequest(false, { toolkit, enabled: () => true }, "trusted")
        .call("chrome_read_page", undefined, { pageId: 4 }),
    ).toEqual({ status: "unavailable" });
    expect(await request.call("chrome_read_page", undefined, { pageId: 4 })).toEqual({
      status: "pending",
      approvalId: "grant",
    });
    expect(await request.call("chrome_read_page", "grant", { pageId: 4 })).toEqual({
      status: "denied",
    });
    enabled = false;
    expect(await request.call("chrome_read_page", undefined, { pageId: 4 })).toEqual({
      status: "unavailable",
    });
  });
});

it("passes decoded action to the real approval-bound toolkit", async () => {
  const { createChromeToolkit } = await import("@agent-native/chrome/mcp");
  const { AppRegistry, ApprovalQueue, CallerBroker } = await import("@agent-native/runtime/core");
  const context = {
    connection: { authority: "https://example.test", workspaceId: "w", kind: "hosted" as const },
    identity: {
      authority: "https://example.test",
      workspaceId: "w",
      principalId: "p",
      epoch: "1",
      revocation: "1",
    },
    environmentId: "env",
    sessionId: "s",
    threadId: "t",
    runId: "r",
    target: "desktop",
    generation: "1",
  };
  const source = {
    resolve: async () => ({ status: "ok" as const, value: context }),
    subscribe: () => () => {},
  };
  const approvals = new ApprovalQueue();
  const broker = new CallerBroker(
    source,
    new AppRegistry({
      read: async () => ({
        status: "ok",
        value: [{ id: "desktop", uses: ["chrome.chrome_act@1"] }],
      }),
    }),
    approvals,
  );
  const calls: unknown[] = [];
  const client = {
    call: async (name: string, args: unknown) => {
      calls.push({ name, args });
      return { content: [] };
    },
    close: () => {},
  };
  const toolkit = createChromeToolkit({
    enabled: true,
    broker,
    client: client as never,
    policy: async () => true,
  });
  expect(toolkit).toBeDefined();
  if (!toolkit) throw new Error("Toolkit unavailable");
  try {
    const decoded = decode({ action: { kind: "click", pageId: 4, uid: "node" } });
    const request = chrome.bindChromeRequest(true, { toolkit, enabled: () => true }, "credential");
    const pending = await request.call("chrome_act", undefined, decoded.action);
    expect(pending.status).toBe("pending");
    if (!pending.approvalId) throw new Error("Missing approval");
    expect(approvals.decide(pending.approvalId, true).status).toBe("ok");
    expect((await request.call("chrome_act", pending.approvalId, decoded.action)).status).toBe(
      "ok",
    );
    expect(calls).toEqual([{ name: "click", args: { pageId: 4, uid: "node" } }]);
  } finally {
    toolkit.close();
    broker.dispose();
  }
});
