import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { PermissionStateAdapter, appPermissions } from "./index.ts";

// Retired openly: this legacy case requires Accessibility=false to mean unknown.
// Steve's 11/4 tri-state requirement replaces that behavior; the new case below pins denial.
NodeTest.test.skip(
  "legacy unknown Accessibility mapping (retired by explicit tri-state requirement)",
  async () => {
    const opened: string[] = [];
    const adapter = new PermissionStateAdapter({
      platform: "darwin",
      getMediaAccessStatus: (kind) => (kind === "microphone" ? "denied" : "granted"),
      isAccessibilityTrusted: () => false,
      showMacHelper: async (permission) => {
        opened.push(permission);
      },
      openSettings: async (url) => {
        opened.push(url);
      },
    });
    NodeAssert.equal(await adapter.state("microphone"), "denied");
    NodeAssert.equal(await adapter.state("camera"), "granted");
    NodeAssert.equal(await adapter.state("calendar"), "unavailable");
    NodeAssert.equal(await adapter.state("accessibility"), "unknown");
    await adapter.openGrantHelp("microphone");
    NodeAssert.match(opened[0]!, /Privacy_Microphone$/);
    NodeAssert.deepEqual(
      appPermissions(["capture.audio@1", "capture.audio@1", "calendar.read@1"]),
      ["microphone"],
    );
  },
);

NodeTest.test("dictation exposes input monitoring and insertion permissions", async () => {
  NodeAssert.deepEqual(
    appPermissions(
      ["capture.audio@1", "dictation.insert@1", "hotkeys@1"],
      [{ id: "hold", default: "Fn", action: "hold" }],
    ),
    ["microphone", "accessibility", "input-monitoring"],
  );
});

NodeTest.test("ordinary global shortcuts do not request raw Input Monitoring", () => {
  NodeAssert.deepEqual(
    appPermissions(
      ["hotkeys@1"],
      [{ id: "calendar-open", default: "CommandOrControl+Alt+C", action: "open" }],
    ),
    [],
  );
});

NodeTest.test(
  "Calendar never treats local OS authorization as a connected provider grant",
  async () => {
    for (const permission of [
      "not-determined",
      "restricted",
      "denied",
      "write-only",
      "granted",
      "unknown",
    ] as const) {
      const adapter = new PermissionStateAdapter({
        platform: "darwin",
        getMediaAccessStatus: () => "unknown",
        isAccessibilityTrusted: () => false,
        showMacHelper: async () => {},
        openSettings: async () => {},
        calendarStatus: async () => ({
          status: "ok",
          granted: permission === "granted",
          permission,
        }),
      });
      NodeAssert.equal(await adapter.state("calendar"), "unavailable");
    }
  },
);

NodeTest.test(
  "denied grants stay denied and repeated input requests open System Settings",
  async () => {
    let requests = 0;
    const opened: string[] = [];
    const adapter = new PermissionStateAdapter({
      platform: "darwin",
      getMediaAccessStatus: () => "denied",
      isAccessibilityTrusted: () => false,
      inputMonitoringStatus: async () => false,
      requestInputMonitoringAccess: async () => {
        requests++;
      },
      showMacHelper: async () => {},
      openSettings: async (url) => {
        opened.push(url);
      },
    });
    NodeAssert.equal(await adapter.state("accessibility"), "denied");
    NodeAssert.equal(await adapter.state("input-monitoring"), "denied");
    await adapter.openGrantHelp("input-monitoring");
    await adapter.openGrantHelp("input-monitoring");
    NodeAssert.equal(requests, 1);
    NodeAssert.equal(opened.length, 2);
    NodeAssert.ok(opened.every((url) => url.endsWith("Privacy_ListenEvent")));
  },
);

NodeTest.test(
  "media mappings, requested pane and grant transitions remain observable",
  async () => {
    const opened: string[] = [];
    let trusted = false;
    const adapter = new PermissionStateAdapter({
      platform: "darwin",
      getMediaAccessStatus: (kind) => (kind === "microphone" ? "denied" : "granted"),
      isAccessibilityTrusted: () => trusted,
      showMacHelper: async (permission) => {
        opened.push(permission);
      },
      openSettings: async (url) => {
        opened.push(url);
      },
    });
    NodeAssert.equal(await adapter.state("microphone"), "denied");
    NodeAssert.equal(await adapter.state("camera"), "granted");
    NodeAssert.equal(await adapter.state("calendar"), "unavailable");
    await adapter.openGrantHelp("microphone");
    NodeAssert.match(opened[0]!, /Privacy_Microphone$/);
    await adapter.openGrantHelp("accessibility");
    NodeAssert.match(opened[1]!, /Privacy_Accessibility$/);
    NodeAssert.equal(opened[2], "accessibility");
    trusted = true;
    NodeAssert.equal(await adapter.state("accessibility"), "granted");
    NodeAssert.deepEqual(
      appPermissions(["capture.audio@1", "capture.audio@1", "calendar.read@1"]),
      ["microphone"],
    );
  },
);

NodeTest.test("a failed native prompt still opens settings and can be retried", async () => {
  let requests = 0;
  const opened: string[] = [];
  const adapter = new PermissionStateAdapter({
    platform: "darwin",
    getMediaAccessStatus: () => "unknown",
    isAccessibilityTrusted: () => false,
    showMacHelper: async () => {},
    openSettings: async (url) => {
      opened.push(url);
    },
    requestInputMonitoringAccess: async () => {
      if (++requests === 1) throw new Error("helper not ready");
    },
  });
  await NodeAssert.rejects(adapter.openGrantHelp("input-monitoring"), /helper not ready/);
  NodeAssert.equal(opened.length, 1);
  await adapter.openGrantHelp("input-monitoring");
  NodeAssert.equal(requests, 2);
  NodeAssert.equal(opened.length, 2);
});
