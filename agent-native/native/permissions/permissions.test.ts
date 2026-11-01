import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { PermissionStateAdapter, appPermissions } from "./index.ts";

NodeTest.test("maps OS permission states and opens only the requested pane", async () => {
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
  NodeAssert.deepEqual(appPermissions(["capture.audio@1", "capture.audio@1", "calendar.read@1"]), [
    "microphone",
    "calendar",
  ]);
});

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
