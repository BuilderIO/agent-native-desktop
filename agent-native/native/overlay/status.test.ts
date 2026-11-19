import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import {
  createStatusOverlay,
  createVoiceStatusOverlay,
  type StatusWindow,
  type StatusWindowOptions,
} from "./status.ts";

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
  setAlwaysOnTop(value: boolean, level?: string) {
    this.calls.push(`ontop:${value}:${level ?? ""}`);
  }
  setVisibleOnAllWorkspaces(
    value: boolean,
    options?: { visibleOnFullScreen?: boolean; skipTransformProcessType?: boolean },
  ) {
    this.calls.push(
      `allspaces:${value}:${options?.visibleOnFullScreen ?? false}:${options?.skipTransformProcessType ?? false}`,
    );
  }
  setFullScreenable(value: boolean) {
    this.calls.push(`fullscreenable:${value}`);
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
      platform: "darwin",
    });
    await overlay.setMeeting("recording");
    NodeAssert.equal(config?.webPreferences.nodeIntegration, false);
    NodeAssert.equal(config?.webPreferences.sandbox, true);
    // Original status window is frameless, shadowless and unmovable.
    NodeAssert.equal(config?.hasShadow, false);
    NodeAssert.equal(config?.movable, false);
    NodeAssert.equal(config?.resizable, false);
    // Original: mac panel type kept out of Mission Control (main:220936-220957).
    NodeAssert.equal(config?.type, "panel");
    NodeAssert.equal(config?.hiddenInMissionControl, true);
    // Original keeps it above fullscreen apps on every Space (main:220956-220962).
    NodeAssert.deepEqual(fake.calls, [
      "focusable:false",
      "ignore:true",
      "ontop:true:screen-saver",
      "fullscreenable:false",
      "allspaces:true:true:true",
      "showInactive",
    ]);
    NodeAssert.match(decodeURIComponent(fake.urls[0]), /Recording meeting/);
    await overlay.setVoice("transcribing");
    NodeAssert.match(decodeURIComponent(fake.urls[1]), /Transcribing voice/);
    await overlay.setVoice("ready");
    NodeAssert.match(decodeURIComponent(fake.urls[2]), /Recording meeting/);
    // oracle-change: enabled dictation now has an idle indicator; disabled still hides.
    await overlay.setMeeting("ready");
    NodeAssert.match(decodeURIComponent(fake.urls.at(-1)!), /Ready to dictate/);
    await overlay.setVoice("disabled");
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

NodeTest.test(
  "voice errors remain visible with a keyboard retry and listening has a real level",
  async () => {
    const fake = new FakeWindow();
    const overlay = createStatusOverlay({ createWindow: () => fake });
    await overlay.setVoice("error");
    NodeAssert.match(decodeURIComponent(fake.urls.at(-1)!), /Hold your shortcut to retry/);
    await overlay.setVoice("recording");
    NodeAssert.match(decodeURIComponent(fake.urls.at(-1)!), /Microphone level/);
    NodeAssert.equal(fake.calls.includes("showInactive"), true);
    NodeAssert.equal(fake.calls.includes("focusable:true"), false);
    await overlay.dispose();
  },
);

NodeTest.test("level updates are bounded and ignored after the recording ends", async () => {
  const fake = new FakeWindow();
  const scripts: string[] = [];
  const overlay = createStatusOverlay({
    createWindow: () =>
      Object.assign(fake, {
        webContents: {
          executeJavaScript: async (code: string) => {
            scripts.push(code);
          },
        },
      }),
  });
  await overlay.setVoice("recording");
  await overlay.setVoiceLevel(2);
  NodeAssert.match(scripts[0], /'1'/);
  // The pill reads --audio-scale (VoicePill.tsx), so the live level must move it.
  NodeAssert.match(scripts[0], /--audio-scale/);
  NodeAssert.match(scripts[0], /'5'/); // clamp(2)=1 -> max(1, 5*1)
  NodeAssert.equal(scripts[0]?.includes("--voice-level"), false);
  await overlay.setVoiceLevel(Number.NaN);
  NodeAssert.equal(scripts.length, 1);
  await overlay.setVoice("ready");
  await overlay.setVoiceLevel(0.5);
  NodeAssert.equal(scripts.length, 1);
  await overlay.setVoice("recording");
  await overlay.setVoiceLevel(0.5);
  NodeAssert.match(scripts.at(-1)!, /'2.5'/);
  await overlay.dispose();
});

NodeTest.test(
  "component renderer receives voice state while meeting status keeps its own content",
  async () => {
    const fake = new FakeWindow();
    let config: StatusWindowOptions | undefined;
    const states: { phase: string; locked: boolean; level: number; message?: string }[] = [];
    const overlay = createStatusOverlay({
      createWindow: (options) => {
        config = options;
        return fake;
      },
      renderVoiceDocument: (state) => {
        states.push(state);
        return `<html><body><div role="status">${state.phase}</div></body></html>`;
      },
    });
    await overlay.setVoice("recording");
    NodeAssert.deepEqual([config?.width, config?.height], [440, 300]);
    await overlay.setVoiceLocked(true);
    NodeAssert.deepEqual(states.at(-1), { phase: "recording", locked: true, level: 0 });
    await overlay.setMeeting("recording");
    await overlay.setVoice("ready");
    NodeAssert.match(decodeURIComponent(fake.urls.at(-1)!), /Recording meeting/);
    await overlay.setMeeting("ready");
    NodeAssert.equal(states.at(-1)?.phase, "ready");
    await overlay.setVoice("error", "Paste was blocked");
    NodeAssert.equal(states.at(-1)?.message, "Paste was blocked");
    await overlay.setVoice("ready");
    NodeAssert.equal(states.at(-1)?.message, undefined);
    NodeAssert.equal(fake.calls.includes("focusable:true"), false);
    await overlay.dispose();
  },
);
NodeTest.test("all-Space visibility is mac-only, always-on-top level is not", async () => {
  const fake = new FakeWindow();
  const overlay = createStatusOverlay({ createWindow: () => fake, platform: "linux" });
  await overlay.setVoice("recording");
  NodeAssert.equal(fake.calls.includes("ontop:true:screen-saver"), true);
  NodeAssert.equal(
    fake.calls.some((call) => call.startsWith("allspaces:")),
    false,
  );
  await overlay.dispose();
});

NodeTest.test("voice owns its window independently of meeting recording", async () => {
  const voiceWindow = new FakeWindow();
  const meetingWindow = new FakeWindow();
  const voice = createVoiceStatusOverlay({ createWindow: () => voiceWindow });
  const meeting = createStatusOverlay({ createWindow: () => meetingWindow });
  NodeAssert.equal("setMeeting" in voice, false);
  await voice.setVoice("recording");
  const voiceLoads = voiceWindow.urls.length;
  await meeting.setMeeting("recording");
  NodeAssert.equal(voiceWindow.urls.length, voiceLoads);
  NodeAssert.match(decodeURIComponent(voiceWindow.urls.at(-1)!), /Recording voice/);
  await voice.setVoice("disabled");
  NodeAssert.equal(voiceWindow.calls.at(-1), "hide");
  NodeAssert.equal(meetingWindow.calls.at(-1), "showInactive");
  await meeting.setMeeting("stopping");
  NodeAssert.equal(voiceWindow.calls.at(-1), "hide");
  NodeAssert.equal(voiceWindow.urls.length, voiceLoads);
  await voice.dispose();
  NodeAssert.equal(meetingWindow.destroyed, false);
  await meeting.dispose();
});

NodeTest.test("the dictation window arms only the loaded hands-free document", async () => {
  const fake = new FakeWindow();
  type Navigation = { preventDefault(): void; url?: string; isMainFrame?: boolean };
  let navigate: ((event: Navigation, url?: string) => void | Promise<void>) | undefined;
  let urls: { cancel: string; finish: string } | undefined;
  const actions: string[] = [];
  const target = Object.assign(fake, {
    getBounds: () => ({ x: 0, y: 0, width: 440, height: 300 }),
    webContents: {
      async executeJavaScript() {
        return [
          { x: 10, y: 10, width: 18, height: 18 },
          { x: 40, y: 10, width: 18, height: 18 },
        ];
      },
      on(_event: "will-navigate", callback: NonNullable<typeof navigate>) {
        navigate = callback;
      },
      removeListener() {
        navigate = undefined;
      },
      setWindowOpenHandler() {},
    },
  });
  const overlay = createVoiceStatusOverlay({
    createWindow: () => target,
    renderVoiceDocument(state) {
      urls = state.actionUrls;
      return "<html></html>";
    },
    controls: {
      cursor: () => ({ x: 15, y: 15 }),
      action: async (action) => {
        actions.push(action);
      },
      onError: () => NodeAssert.fail("Unexpected control failure"),
      schedule: () => () => {},
    },
  });
  await overlay.setVoice("recording");
  NodeAssert.equal(urls, undefined);
  await overlay.setVoiceLocked(true);
  NodeAssert.ok(urls);
  const current = { ...urls };
  let prevented = false;
  await navigate?.({
    url: current.finish,
    isMainFrame: true,
    preventDefault() {
      prevented = true;
    },
  });
  NodeAssert.equal(prevented, true);
  NodeAssert.deepEqual(actions, ["finish"]);
  await overlay.setVoice("transcribing");
  await navigate?.({ url: current.cancel, isMainFrame: true, preventDefault() {} });
  NodeAssert.deepEqual(actions, ["finish"]);
  NodeAssert.equal(fake.calls.includes("focusable:true"), false);
  await overlay.dispose();
  NodeAssert.equal(navigate, undefined);
});
