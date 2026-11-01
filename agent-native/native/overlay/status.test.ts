import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import { createStatusOverlay, type StatusWindow, type StatusWindowOptions } from "./status.ts";

class FakeWindow implements StatusWindow {
  calls: string[] = [];
  urls: string[] = [];
  destroyed = false;
  load: (url: string) => Promise<unknown> = async () => {};
  setFocusable(value: boolean) {
    this.calls.push(`focusable:${value}`);
  }
  setIgnoreMouseEvents(value: boolean) {
    this.calls.push(`ignore:${value}`);
  }
  showInactive() {
    this.calls.push("showInactive");
  }
  hide() {
    this.calls.push("hide");
  }
  async loadURL(url: string) {
    this.urls.push(url);
    return this.load(url);
  }
  isDestroyed() {
    return this.destroyed;
  }
  destroy() {
    this.destroyed = true;
    this.calls.push("destroy");
  }
}
NodeTest.test(
  "fixed isolated status is nonfocusable, clickthrough and hides when idle",
  async () => {
    const fake = new FakeWindow();
    let config: StatusWindowOptions | undefined;
    const overlay = createStatusOverlay({
      createWindow: (value) => {
        config = value;
        return fake;
      },
    });
    await overlay.setMeeting("recording");
    NodeAssert.equal(config?.webPreferences.nodeIntegration, false);
    NodeAssert.equal(config?.webPreferences.sandbox, true);
    NodeAssert.deepEqual(fake.calls, ["focusable:false", "ignore:true", "showInactive"]);
    NodeAssert.match(decodeURIComponent(fake.urls[0]), /Recording meeting/);
    await overlay.setVoice("transcribing");
    NodeAssert.match(decodeURIComponent(fake.urls[1]), /Transcribing voice/);
    await overlay.setVoice("ready");
    NodeAssert.match(decodeURIComponent(fake.urls[2]), /Recording meeting/);
    await overlay.setMeeting("ready");
    NodeAssert.equal(fake.calls.at(-1), "hide");
    await overlay.dispose();
  },
);
NodeTest.test("background proof loads content but remains hidden", async () => {
  const fake = new FakeWindow();
  const overlay = createStatusOverlay({ createWindow: () => fake, backgroundProof: true });
  await overlay.setVoice("recording");
  NodeAssert.equal(overlay.getWindow(), fake);
  NodeAssert.ok(fake.urls[0].startsWith("data:text/html;"));
  NodeAssert.equal(fake.calls.includes("showInactive"), false);
  NodeAssert.equal(fake.calls.at(-1), "hide");
  await overlay.dispose();
});
NodeTest.test("dispose during async load destroys the window and prevents showing", async () => {
  const fake = new FakeWindow();
  let resolve!: () => void;
  let markStarted!: () => void;
  const started = new Promise<void>((done) => {
    markStarted = done;
  });
  fake.load = () =>
    new Promise<void>((done) => {
      resolve = done;
      markStarted();
    });
  const overlay = createStatusOverlay({ createWindow: () => fake });
  const loading = overlay.setVoice("recording");
  await started;
  const disposed = overlay.dispose();
  NodeAssert.equal(fake.destroyed, true);
  await disposed;
  resolve();
  await loading;
  NodeAssert.equal(fake.calls.includes("showInactive"), false);
  NodeAssert.equal(overlay.getWindow(), undefined);
});
NodeTest.test("stale load never shows and latest status wins", async () => {
  const fake = new FakeWindow();
  let resolve!: () => void;
  let markStarted!: () => void;
  const started = new Promise<void>((done) => {
    markStarted = done;
  });
  fake.load = () =>
    fake.urls.length === 1
      ? new Promise<void>((done) => {
          resolve = done;
          markStarted();
        })
      : Promise.resolve();
  const overlay = createStatusOverlay({ createWindow: () => fake });
  const first = overlay.setVoice("recording");
  await started;
  const next = overlay.setVoice("transcribing");
  resolve();
  await Promise.all([first, next]);
  NodeAssert.equal(fake.calls.filter((call) => call === "showInactive").length, 1);
  NodeAssert.match(decodeURIComponent(fake.urls.at(-1)!), /Transcribing voice/);
  await overlay.dispose();
});
