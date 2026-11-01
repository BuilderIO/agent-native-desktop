import { test } from "node:test";
import assert from "node:assert/strict";
import { PermissionStateAdapter, appPermissions } from "./index.ts";

test("maps OS permission states and opens only the requested pane", async () => {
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
  assert.equal(await adapter.state("microphone"), "denied");
  assert.equal(await adapter.state("camera"), "granted");
  assert.equal(await adapter.state("calendar"), "unavailable");
  assert.equal(await adapter.state("accessibility"), "unknown");
  await adapter.openGrantHelp("microphone");
  assert.match(opened[0]!, /Privacy_Microphone$/);
  assert.deepEqual(appPermissions(["capture.audio@1", "capture.audio@1", "calendar.read@1"]), [
    "microphone",
    "calendar",
  ]);
});
