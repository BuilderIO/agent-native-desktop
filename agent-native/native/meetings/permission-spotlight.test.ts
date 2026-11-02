import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { bootMeetingPermissionSpotlight } from "./permission-spotlight.ts";

NodeTest.test(
  "spotlight follows only frontmost settings, clips display and passes clicks through",
  async () => {
    const calls: string[] = [];
    let html = "";
    let owner = true;
    let bounds = { x: 0, y: 0, width: 0, height: 0 };
    const window = {
      webContents: { on() {}, setWindowOpenHandler() {} },
      setFocusable(value: boolean) {
        NodeAssert.equal(value, false);
      },
      setIgnoreMouseEvents(value: boolean) {
        NodeAssert.equal(value, true);
        calls.push("passthrough");
      },
      setBounds(value: typeof bounds) {
        bounds = value;
      },
      showInactive() {
        calls.push("show");
      },
      hide() {
        calls.push("hide");
      },
      loadURL: async (url: string) => {
        html = decodeURIComponent(url.slice(url.indexOf(",") + 1));
      },
      isDestroyed: () => calls.includes("destroy"),
      destroy() {
        calls.push("destroy");
      },
    };
    const spotlight = bootMeetingPermissionSpotlight({
      createWindow: () => window,
      isOwnerCurrent: () => owner,
    });
    const display = { x: -1200, y: 0, width: 1200, height: 800 };
    await spotlight.show(display, null);
    NodeAssert.deepEqual(calls, []);
    await spotlight.show(display, { x: -1300, y: 100, width: 600, height: 400, frontmost: true });
    NodeAssert.deepEqual(bounds, display);
    NodeAssert.match(html, /left:0px;top:100px;width:500px;height:400px/);
    NodeAssert.deepEqual(calls, ["passthrough", "show"]);
    await spotlight.show(display, { x: 100, y: 100, width: 600, height: 400, frontmost: true });
    NodeAssert.equal(calls.at(-1), "hide");
    owner = false;
    await spotlight.show(display, { ...display, frontmost: true });
    spotlight.dispose();
    NodeAssert.equal(calls.filter((x) => x === "destroy").length, 1);
  },
);
NodeTest.test("revocation while spotlight loads never shows its window", async () => {
  let resolve!: () => void;
  let shown = false;
  let destroyed = false;
  const spotlight = bootMeetingPermissionSpotlight({
    isOwnerCurrent: () => true,
    createWindow: () => ({
      webContents: { on() {}, setWindowOpenHandler() {} },
      setFocusable() {},
      setIgnoreMouseEvents() {},
      setBounds() {},
      hide() {},
      showInactive() {
        shown = true;
      },
      isDestroyed: () => destroyed,
      destroy() {
        destroyed = true;
      },
      loadURL: () =>
        new Promise<void>((r) => {
          resolve = r;
        }),
    }),
  });
  const rect = { x: 0, y: 0, width: 1000, height: 800 };
  const rendering = spotlight.show(rect, { ...rect, frontmost: true });
  await Promise.resolve();
  await Promise.resolve();
  spotlight.revoke();
  resolve();
  await rendering;
  NodeAssert.equal(shown, false);
  NodeAssert.equal(destroyed, true);
});
