// Port acceptance for the status overlay, written before the port so it fails first on the property the port changes.
import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { createStatusOverlay, type StatusWindow, type StatusWindowOptions } from "./status.ts";
import { surfaceStyles } from "../meetings/surface-styles.ts";

class FakeWindow implements StatusWindow {
  loads: string[] = [];
  mouse: boolean[] = [];
  focusable: boolean[] = [];
  destroyed = false;
  webContents = { executeJavaScript: async () => undefined };
  setFocusable(value: boolean): void {
    this.focusable.push(value);
  }
  setIgnoreMouseEvents(value: boolean): void {
    this.mouse.push(value);
  }
  showInactive(): void {}
  hide(): void {}
  async loadURL(url: string): Promise<void> {
    this.loads.push(url);
  }
  isDestroyed(): boolean {
    return this.destroyed;
  }
  destroy(): void {
    this.destroyed = true;
  }
}

const decode = (load: string): string => decodeURIComponent(load.slice(load.indexOf(",") + 1));
const flush = async () => {
  for (let step = 0; step < 60; step++) await Promise.resolve();
};
const boot = (window: FakeWindow) =>
  createStatusOverlay({
    createWindow: (_options: StatusWindowOptions) => window,
    backgroundProof: true,
  });

NodeTest.test("the status page embeds the shared surface stylesheet", async () => {
  const window = new FakeWindow();
  const overlay = boot(window);
  overlay.setMeeting("recording");
  await flush();
  NodeAssert.ok(window.loads.length > 0, "the overlay must load a page");
  const html = decode(window.loads[0]!);
  NodeAssert.ok(
    html.includes(surfaceStyles),
    "the page must embed the shared surface stylesheet instead of hand-writing its own",
  );
});

NodeTest.test(
  "the status overlay keeps its own contract: click-through, never focusable, one status row",
  async () => {
    const window = new FakeWindow();
    const overlay = boot(window);
    overlay.setMeeting("recording");
    await flush();
    const html = decode(window.loads[0]!);
    NodeAssert.deepEqual(window.mouse.at(-1), true, "the status pill stays click-through");
    NodeAssert.deepEqual(window.focusable.at(-1), false, "it must never take focus");
    NodeAssert.equal((html.match(/role="status"/g) ?? []).length, 1, "one status row");
    NodeAssert.ok(/default-src 'none'/.test(html), "the page keeps its strict CSP");
  },
);
