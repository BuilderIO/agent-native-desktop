// Port acceptance for the permission spotlight, written before the port so it can fail first.
// It reads what the surface actually loads: the shared palette must be present and no bespoke <style>
// block may reappear, and the contract that must not change (click-through, non-focusable, one cutout,
// strict CSP) is asserted separately.
import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { bootMeetingPermissionSpotlight } from "./permission-spotlight.ts";
import type { SurfaceWindow, SurfaceWindowOptions } from "./surfaces.ts";

async function flush(): Promise<void> {
  for (let step = 0; step < 60; step++) await Promise.resolve();
}

class FakeWindow {
  loads: string[] = [];
  shown = 0;
  hidden = 0;
  destroyed = false;
  bounds: number[][] = [];
  focusable: boolean[] = [];
  mouse: [boolean, { forward: boolean }][] = [];
  webContents = {
    on: () => {},
    setWindowOpenHandler: () => {},
  };
  setBounds(bounds: { x: number; y: number; width: number; height: number }): void {
    this.bounds.push([bounds.x, bounds.y, bounds.width, bounds.height]);
  }
  isDestroyed(): boolean {
    return this.destroyed;
  }
  isVisible(): boolean {
    return this.shown > this.hidden;
  }
  show(): void {
    this.shown += 1;
  }
  showInactive(): void {
    this.shown += 1;
  }
  hide(): void {
    this.hidden += 1;
  }
  destroy(): void {
    this.destroyed = true;
  }
  setFocusable(value: boolean): void {
    this.focusable.push(value);
  }
  setIgnoreMouseEvents(ignore: boolean, options: { forward: boolean }): void {
    this.mouse.push([ignore, options]);
  }
  async loadURL(url: string): Promise<void> {
    this.loads.push(url);
  }
}

const decode = (load: string): string => {
  const comma = load.indexOf(",");
  return decodeURIComponent(load.slice(comma + 1));
};

const frame = { x: 0, y: 0, width: 1440, height: 900 };

NodeTest.test(
  "the spotlight loads its page from the shared surface stylesheet, not a private one",
  async () => {
    const window = new FakeWindow();
    const spotlight = bootMeetingPermissionSpotlight({
      createWindow: (_options: SurfaceWindowOptions) =>
        window as unknown as SurfaceWindow & FakeWindow,
      isOwnerCurrent: () => true,
    });
    await spotlight.show(frame, { x: 600, y: 300, width: 300, height: 120, frontmost: true });
    await flush();
    NodeAssert.ok(window.loads.length > 0, "the spotlight must load a page");
    const html = decode(window.loads[0]!);
    // The shared sheet declares the surface palette; a hand-written page cannot contain it by accident.
    NodeAssert.ok(
      html.includes("--surface-base"),
      "the page must carry the shared surface palette instead of a bespoke one",
    );
    NodeAssert.ok(
      !/<style>[^<]*\{[^}]*background:transparent/.test(html.replace(/\s+/g, " ")),
      "the page must not hand-write its own style block for layout the shared sheet already covers",
    );
  },
);

NodeTest.test(
  "the port keeps the spotlight's own contract: click-through, no focus, one cutout",
  async () => {
    const window = new FakeWindow();
    const spotlight = bootMeetingPermissionSpotlight({
      createWindow: (_options: SurfaceWindowOptions) =>
        window as unknown as SurfaceWindow & FakeWindow,
      isOwnerCurrent: () => true,
    });
    await spotlight.show(frame, { x: 600, y: 300, width: 300, height: 120, frontmost: true });
    await flush();
    // Click-through with forwarding: the spotlight must never swallow a click meant for the window beneath it.
    NodeAssert.deepEqual(window.mouse.at(-1), [true, { forward: true }]);
    // Non-focusable: a spotlight that takes focus would interrupt what the person is doing.
    NodeAssert.deepEqual(window.focusable.at(-1), false);
    // The cutout is the whole point: one element positioned at the settings button, and a scrim around it.
    const html = decode(window.loads[0]!);
    NodeAssert.equal((html.match(/class="cutout"/g) ?? []).length, 1, "exactly one cutout");
    NodeAssert.ok(/default-src 'none'/.test(html), "the page keeps its strict CSP");
  },
);
