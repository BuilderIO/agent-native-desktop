// Port acceptance for the image preview, written before the port so it fails first on the property the port changes.
import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { bootMeetingImagePreview } from "./image-preview.ts";
import { surfaceStyles } from "./surface-styles.ts";

async function flush(): Promise<void> {
  for (let step = 0; step < 60; step++) await Promise.resolve();
}

class FakeWindow {
  loads: string[] = [];
  bounds: number[][] = [];
  focusable: boolean[] = [];
  mouse: [boolean, { forward: boolean }][] = [];
  protection: boolean[] = [];
  destroyed = false;
  webContents = {
    on: () => {},
    setWindowOpenHandler: () => {},
    // The surface refuses to call a preview shown unless the page reports its <img> decoded, so the fake answers that.
    executeJavaScript: async () => true,
  };
  setBounds(next: { x: number; y: number; width: number; height: number }): void {
    this.bounds.push([next.x, next.y, next.width, next.height]);
  }
  isDestroyed(): boolean {
    return this.destroyed;
  }
  isVisible(): boolean {
    return true;
  }
  show(): void {}
  showInactive(): void {}
  hide(): void {}
  destroy(): void {
    this.destroyed = true;
  }
  setFocusable(value: boolean): void {
    this.focusable.push(value);
  }
  setIgnoreMouseEvents(ignore: boolean, options: { forward: boolean }): void {
    this.mouse.push([ignore, options]);
  }
  setContentProtection(value: boolean): void {
    this.protection.push(value);
  }
  async loadURL(url: string): Promise<void> {
    this.loads.push(url);
  }
}

const decode = (load: string): string => decodeURIComponent(load.slice(load.indexOf(",") + 1));

// The surface validates a real PNG header (signature, IHDR, dimensions), so the fixture is a minimal well-formed one
// rather than arbitrary bytes: a fake that skipped this would test a path the product never takes.
const png = (() => {
  const bytes = Buffer.alloc(33);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes, 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12, "ascii");
  bytes.writeUInt32BE(320, 16);
  bytes.writeUInt32BE(200, 20);
  return bytes;
})();
const anchor = { x: 10, y: 10, width: 320, height: 200 };
const image = {
  isEmpty: () => false,
  resize: () => image,
  toPNG: () => new Uint8Array([1, 2, 3, 4]),
};
const boot = (window: FakeWindow) =>
  bootMeetingImagePreview({
    createWindow: () => window as never,
    // workArea is the display, not the anchor: passing the anchor back made the computed scale zero and the surface
    // (correctly) showed nothing, which is a fixture error rather than a product one.
    workArea: () => ({ x: 0, y: 0, width: 1440, height: 900 }),
    isOwnerCurrent: () => true,
    nativeImage: { createFromBuffer: () => image },
  });

NodeTest.test("the preview page embeds the shared surface stylesheet", async () => {
  const window = new FakeWindow();
  await boot(window).show(png, anchor);
  await flush();
  NodeAssert.ok(window.loads.length > 0, "the preview must load a page");
  const html = decode(window.loads[0]!);
  NodeAssert.ok(
    html.includes(surfaceStyles),
    "the page must embed the shared surface stylesheet instead of hand-writing its own",
  );
});

NodeTest.test(
  "the preview keeps its own contract: protected, click-through, one image, data-only CSP",
  async () => {
    const window = new FakeWindow();
    await boot(window).show(png, anchor);
    await flush();
    const html = decode(window.loads[0]!);
    NodeAssert.equal((html.match(/<img /g) ?? []).length, 1, "exactly one preview image");
    NodeAssert.ok(/img-src data:/.test(html), "the page keeps its data-only image policy");
    NodeAssert.deepEqual(window.mouse.at(-1), [true, { forward: true }]);
    NodeAssert.deepEqual(window.focusable.at(-1), false);
    NodeAssert.deepEqual(window.protection.at(-1), true, "content protection stays on");
  },
);
