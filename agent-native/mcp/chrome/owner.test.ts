import { describe, expect, it } from "vitest";
import * as NodeURL from "node:url";
import {
  AppRegistry,
  ApprovalQueue,
  CallerBroker,
  type CallerContext,
} from "../../runtime/core.ts";
import { createChromeClient } from "./client.ts";
import { createChromeOwner } from "./owner.ts";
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
const fixture = NodeURL.fileURLToPath(new URL("./fake-server.mjs", import.meta.url));
function broker() {
  return new CallerBroker(
    { resolve: async () => ({ status: "ok", value: context }), subscribe: () => () => {} },
    new AppRegistry({
      read: async () => ({
        status: "ok",
        value: [{ id: "app", uses: ["chrome.chrome_read_page@1"] }],
      }),
    }),
    new ApprovalQueue(),
  );
}
describe("Chrome owner", () => {
  it("defaults off, requires an acknowledged host, and clears pending and approved grants", async () => {
    const shared = broker(),
      changes: boolean[] = [];
    const owner = createChromeOwner({
      broker: shared,
      policy: async () => true,
      launch: async () => createChromeClient({ executable: process.execPath, args: [fixture] }),
      onToolsChanged: async (enabled) => {
        changes.push(enabled);
        return true;
      },
    });
    expect(owner.state()).toBe("off");
    expect((await owner.toolkit.request("trusted", "chrome_read_page", { pageId: 4 })).status).toBe(
      "unavailable",
    );
    expect(await owner.setEnabled(true)).toBe(true);
    const read = await owner.toolkit.request("trusted", "chrome_read_page", { pageId: 4 });
    if (read.status !== "ok") throw Error();
    shared.approvals.decide(read.value.id, true);
    expect(
      await owner.toolkit.execute("trusted", "chrome_read_page", read.value.id, { pageId: 4 }),
    ).toMatchObject({ status: "ok", value: { content: [{ type: "text", text: "page" }] } });
    const first = await owner.toolkit.request("trusted", "chrome_read_page", { pageId: 4 });
    const second = await owner.toolkit.request("trusted", "chrome_read_page", { pageId: 4 });
    if (first.status !== "ok" || second.status !== "ok") throw Error();
    shared.approvals.decide(first.value.id, true);
    expect(await owner.setEnabled(false)).toBe(true);
    expect(shared.approvals.list()).toEqual([]);
    expect(
      shared.approvals.consume(first.value.id, context, "chrome.chrome_read_page@1").status,
    ).toBe("denied");
    expect(changes).toEqual([true, false]);
    shared.dispose();
    const missing = createChromeOwner({});
    expect(await missing.setEnabled(true)).toBe(false);
  });
  it("discards completion from a previous generation after off and on", async () => {
    const shared = broker();
    let release!: () => void, started!: () => void;
    const called = new Promise<void>((resolve) => {
      started = resolve;
    });
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const client = {
      listTools: async () => [
        "list_pages",
        "take_snapshot",
        "take_screenshot",
        "click",
        "fill",
        "press_key",
        "navigate_page",
      ],
      close() {},
      call: async () => {
        started();
        await wait;
        return { old: true };
      },
    };
    const owner = createChromeOwner({
      broker: shared,
      policy: async () => true,
      launch: async () => client,
      onToolsChanged: async () => true,
    });
    await owner.setEnabled(true);
    const grant = await owner.toolkit.request("trusted", "chrome_read_page", { pageId: 4 });
    if (grant.status !== "ok") throw Error();
    shared.approvals.decide(grant.value.id, true);
    const pending = owner.toolkit.execute("trusted", "chrome_read_page", grant.value.id, {
      pageId: 4,
    });
    await called;
    await owner.setEnabled(false);
    await owner.setEnabled(true);
    release();
    expect((await pending).status).toBe("unavailable");
    await owner.setEnabled(false);
    shared.dispose();
  });
  it("does not enable when registration is not acknowledged", async () => {
    const shared = broker();
    const owner = createChromeOwner({
      broker: shared,
      policy: async () => true,
      launch: async () => createChromeClient({ executable: process.execPath, args: [fixture] }),
      onToolsChanged: async () => false,
    });
    expect(await owner.setEnabled(true)).toBe(false);
    expect(owner.state()).toBe("off");
    shared.dispose();
  });
});

describe("Chrome owner startup", () => {
  it("closes an incomplete upstream without advertising tools", async () => {
    const shared = broker();
    let closed = false,
      registered = false;
    const client = {
      listTools: async () => ["list_pages"],
      call: async () => ({}),
      close: () => {
        closed = true;
      },
    };
    const owner = createChromeOwner({
      broker: shared,
      policy: async () => true,
      launch: async () => client,
      onToolsChanged: async () => {
        registered = true;
        return true;
      },
    });
    expect(await owner.setEnabled(true)).toBe(false);
    expect(owner.state()).toBe("off");
    expect(owner.failure()).toBe("startup");
    expect(closed).toBe(true);
    expect(registered).toBe(false);
    shared.dispose();
  });
});
