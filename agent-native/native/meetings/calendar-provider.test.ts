import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeTest from "node:test";
import { appPermissions, PermissionStateAdapter } from "../permissions/index.ts";

NodeTest.test(
  "meeting capture ships no local calendar framework or permission declaration",
  async () => {
    const [main, helperInfo, appBuild] = await Promise.all([
      NodeFSP.readFile(new URL("./helper/src/main.rs", import.meta.url), "utf8"),
      NodeFSP.readFile(new URL("./helper/Info.plist", import.meta.url), "utf8"),
      NodeFSP.readFile(
        new URL("../../../scripts/build-desktop-artifact.ts", import.meta.url),
        "utf8",
      ),
    ]);
    NodeAssert.equal(
      /mod eventkit|eventkit::/.test(main),
      false,
      "Local calendar module is linked",
    );
    NodeAssert.equal(/NSCalendars(?:FullAccess)?UsageDescription/.test(helperInfo), false);
    NodeAssert.equal(/NSCalendars(?:FullAccess)?UsageDescription/.test(appBuild), false);
    await NodeAssert.rejects(NodeFSP.access(new URL("./helper/src/eventkit.rs", import.meta.url)), {
      code: "ENOENT",
    });
  },
);

NodeTest.test("connected calendars never expose or request an OS calendar permission", async () => {
  NodeAssert.deepEqual(appPermissions(["calendar.read@1", "capture.audio@1"]), ["microphone"]);
  let nativeCalls = 0;
  const adapter = new PermissionStateAdapter({
    platform: "darwin",
    getMediaAccessStatus: () => "granted",
    isAccessibilityTrusted: () => true,
    calendarStatus: async () => {
      nativeCalls++;
      return { status: "ok", permission: "granted" };
    },
    requestCalendarAccess: async () => {
      nativeCalls++;
    },
    showMacHelper: async () => {
      nativeCalls++;
    },
    openSettings: async () => {
      nativeCalls++;
    },
  });
  NodeAssert.equal(await adapter.state("calendar"), "unavailable");
  await NodeAssert.rejects(adapter.openGrantHelp("calendar"), /connected calendar provider/i);
  NodeAssert.equal(nativeCalls, 0);
});
