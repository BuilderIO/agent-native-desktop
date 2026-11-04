import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { PermissionStateAdapter, appPermissions } from "./permissions/index.ts";
import { ClipsCompanion } from "./clips/index.ts";
import { ComputerClient } from "./computer/index.ts";
import type { CallerContext } from "./context.ts";

// Legacy false-to-unknown expectation retained; superseded by the explicit tri-state repair.
NodeTest.test.skip(
  "legacy Electron accessibility unknown mapping (retired for tri-state repair)",
  async () => {
    const opened: string[] = [];
    const adapter = new PermissionStateAdapter({
      platform: "darwin",
      getMediaAccessStatus: (media) => (media === "camera" ? "restricted" : "not-determined"),
      isAccessibilityTrusted: () => false,
      calendarStatus: async () => ({ status: "ok", granted: false, permission: "denied" }),
      showMacHelper: async (permission) => {
        opened.push(permission);
      },
      openSettings: async (url) => {
        opened.push(url);
      },
    });
    NodeAssert.equal(await adapter.state("microphone"), "not-determined");
    NodeAssert.equal(await adapter.state("camera"), "restricted");
    NodeAssert.equal(await adapter.state("calendar"), "unavailable");
    NodeAssert.equal(await adapter.state("accessibility"), "unknown");
    NodeAssert.equal(await adapter.state("full-disk-access"), "unknown");
    await adapter.openGrantHelp("screen-recording");
    await NodeAssert.rejects(adapter.openGrantHelp("calendar"), /connected calendar provider/);
    NodeAssert.equal(opened[0], "screen-recording");
    NodeAssert.deepEqual(opened, ["screen-recording"]);
    NodeAssert.deepEqual(
      appPermissions(["capture.audio@1", "calendar.read@1", "capture.audio@1"]),
      ["microphone"],
    );
  },
);

NodeTest.test(
  "maps tri-state Electron grants and keeps calendar setup outside OS grant help",
  async () => {
    const opened: string[] = [];
    const adapter = new PermissionStateAdapter({
      platform: "darwin",
      getMediaAccessStatus: (media) => (media === "camera" ? "restricted" : "not-determined"),
      isAccessibilityTrusted: () => false,
      calendarStatus: async () => ({ status: "ok", granted: false, permission: "denied" }),
      showMacHelper: async (permission) => {
        opened.push(permission);
      },
      openSettings: async (url) => {
        opened.push(url);
      },
    });
    NodeAssert.equal(await adapter.state("microphone"), "not-determined");
    NodeAssert.equal(await adapter.state("camera"), "restricted");
    NodeAssert.equal(await adapter.state("calendar"), "unavailable");
    NodeAssert.equal(await adapter.state("accessibility"), "denied");
    NodeAssert.equal(await adapter.state("full-disk-access"), "unknown");
    await adapter.openGrantHelp("screen-recording");
    await NodeAssert.rejects(adapter.openGrantHelp("calendar"), /connected calendar provider/);
    NodeAssert.equal(opened[0], "screen-recording");
    NodeAssert.deepEqual(opened, ["screen-recording"]);
    NodeAssert.deepEqual(
      appPermissions(["capture.audio@1", "calendar.read@1", "capture.audio@1"]),
      ["microphone"],
    );
  },
);

NodeTest.test("opens only the documented Clips link", async () => {
  const links: string[] = [];
  await new ClipsCompanion({
    openExternal: async (url) => {
      links.push(url);
    },
  }).open();
  NodeAssert.deepEqual(links, ["clips://open"]);
});

NodeTest.test(
  "real private fake process speaks OCU protocol and requires broker authorization",
  async () => {
    const initial: CallerContext = {
      authority: "a",
      workspaceId: "w",
      accountId: "u",
      accountEpoch: "e",
      sessionId: "s",
      runId: "r",
      target: "t",
      revocation: "1",
    };
    let current: CallerContext | null = initial;
    const listeners = new Set<() => void>();
    const source = {
      current: () => current,
      subscribe: (fn: () => void) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    };
    let allow = false;
    const client = new ComputerClient(
      new URL("./computer/fixtures/fake-helper.cjs", import.meta.url).pathname,
      "/tmp/unused-ocu-config",
      source,
      async () => allow,
    );
    try {
      NodeAssert.deepEqual(await client.listTools(), { tools: [{ name: "list_apps" }] });
      await NodeAssert.rejects(client.call("list_apps", {}), /denied/);
      allow = true;
      NodeAssert.deepEqual(await client.call("list_apps", {}), {
        ok: true,
        value: { safe: true, name: "list_apps" },
      });
      current = null;
      NodeAssert.deepEqual(await client.call("list_apps", {}), {
        ok: false,
        reason: "unavailable",
      });
      await NodeAssert.rejects(client.call("locked-use", {}), /Unsupported/);
    } finally {
      client.close();
    }
  },
);
