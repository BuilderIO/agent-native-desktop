import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { bootMeetingImagePreview } from "./image-preview.ts";

const png = () => {
  const bytes = Buffer.alloc(33);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12);
  bytes.writeUInt32BE(320, 16);
  bytes.writeUInt32BE(200, 20);
  return bytes;
};
const anchor = { x: -800, y: 100, width: 300, height: 300 };
function fixture() {
  let owner = true;
  const calls: string[] = [];
  let bounds = { x: 0, y: 0, width: 0, height: 0 };
  let html = "";
  let resolveLoad: (() => void) | undefined;
  let delay = false;
  const window = {
    webContents: {
      on() {},
      setWindowOpenHandler() {},
      async executeJavaScript() {
        return true;
      },
    },
    setFocusable(value: boolean) {
      NodeAssert.equal(value, false);
    },
    setIgnoreMouseEvents(value: boolean) {
      NodeAssert.equal(value, true);
      calls.push("clickthrough");
    },
    setContentProtection(value: boolean) {
      NodeAssert.equal(value, true);
      calls.push("protect");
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
    async loadURL(url: string) {
      html = decodeURIComponent(url.split(",").slice(1).join(","));
      if (delay)
        await new Promise<void>((resolve) => {
          resolveLoad = resolve;
        });
    },
    isDestroyed: () => calls.includes("destroy"),
    destroy() {
      calls.push("destroy");
    },
  };
  const preview = bootMeetingImagePreview({
    createWindow(options) {
      NodeAssert.equal(options.width, 1);
      return window;
    },
    workArea: () => ({ x: -1000, y: -100, width: 1000, height: 800 }),
    isOwnerCurrent: () => owner,
  });
  return {
    preview,
    calls,
    bounds: () => bounds,
    html: () => html,
    revokeOwner: () => {
      owner = false;
    },
    delay: () => {
      delay = true;
    },
    loaded: () => resolveLoad?.(),
  };
}
NodeTest.test(
  "local PNG preview chooses roomier side, clamps negative display and never takes focus",
  async () => {
    const f = fixture();
    await f.preview.show(png(), anchor);
    NodeAssert.deepEqual(f.bounds(), { x: -492, y: 200, width: 320, height: 200 });
    NodeAssert.deepEqual(f.calls, ["clickthrough", "protect", "show"]);
    NodeAssert.match(f.html(), /img-src data:/);
    NodeAssert.match(f.html(), /data:image\/png;base64,/);
    f.preview.dispose();
    f.preview.dispose();
    NodeAssert.equal(f.calls.filter((x) => x === "destroy").length, 1);
  },
);
NodeTest.test(
  "rejects remote, arbitrary bytes and oversized PNG dimensions before creating a window",
  async () => {
    const f = fixture();
    await NodeAssert.rejects(f.preview.show(Buffer.from("https://example.invalid"), anchor));
    const invalid = png();
    invalid.writeUInt32BE(9000, 16);
    await NodeAssert.rejects(f.preview.show(invalid, anchor));
    NodeAssert.deepEqual(f.calls, []);
  },
);
NodeTest.test("hide invalidates in-flight image; revocation destroys without showing", async () => {
  const f = fixture();
  f.delay();
  const show = f.preview.show(png(), anchor);
  await Promise.resolve();
  await Promise.resolve();
  f.preview.hide();
  f.loaded();
  await show;
  NodeAssert.equal(f.calls.includes("show"), false);
  const next = f.preview.show(png(), anchor);
  await Promise.resolve();
  await Promise.resolve();
  f.revokeOwner();
  f.loaded();
  await next;
  NodeAssert.equal(f.calls.includes("destroy"), true);
  NodeAssert.equal(f.calls.includes("show"), false);
});
NodeTest.test(
  "latest queued preview wins and input is copied before an asynchronous load",
  async () => {
    const f = fixture();
    const image = png();
    const first = f.preview.show(image, anchor);
    const second = f.preview.show(image, { ...anchor, x: -950 });
    image.fill(0);
    await Promise.all([first, second]);
    NodeAssert.equal(f.calls.filter((x) => x === "show").length, 1);
    NodeAssert.match(f.html(), /iVBOR/);
  },
);

NodeTest.test("off-display anchors cannot produce a window wider than the display", async () => {
  const f = fixture();
  const image = png();
  image.writeUInt32BE(8000, 16);
  await f.preview.show(image, { ...anchor, x: -10000 });
  NodeAssert.ok(f.bounds().width <= 1000);
  NodeAssert.ok(f.bounds().x >= -1000);
  NodeAssert.ok(f.bounds().x + f.bounds().width <= 0);
});

NodeTest.test(
  "invalid runtime PNG arguments consistently reject through the Promise contract",
  async () => {
    const f = fixture();
    let operation: Promise<void> | undefined;
    NodeAssert.doesNotThrow(() => {
      operation = f.preview.show(undefined as unknown as Uint8Array, anchor);
    });
    await NodeAssert.rejects(operation!);
    NodeAssert.deepEqual(f.calls, []);
  },
);
