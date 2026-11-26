import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeEvents from "node:events";
import {
  bootMeetingDesktopElectron,
  meetingWidgetDisplay,
  type MeetingElectronHost,
} from "./electron.ts";
import type { MenuEntry } from "./surfaces.ts";

NodeTest.test("recording widget retains its display as the cursor crosses monitors", () => {
  let cursor = { x: 100, y: 100 };
  let firstWidth = 1000;
  const first = () => ({
    bounds: { x: 0, y: 0, width: firstWidth, height: 900 },
    workArea: { x: 0, y: 25, width: firstWidth, height: 875 },
  });
  const second = {
    bounds: { x: 1000, y: 0, width: 1200, height: 1000 },
    workArea: { x: 1000, y: 25, width: 1200, height: 975 },
  };
  const display = meetingWidgetDisplay({
    getCursorScreenPoint: () => cursor,
    getDisplayNearestPoint: (point) => (point.x < 1000 ? first() : second),
  });
  NodeAssert.deepEqual(display(), first());
  cursor = { x: 1800, y: 200 };
  NodeAssert.deepEqual(display(), first());
  firstWidth = 900;
  NodeAssert.equal(display().workArea.width, 900);
});

NodeTest.test(
  "keeps recording through display and lock changes until suspend and refreshes on unlock",
  async (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
    let starts = 0;
    let stops = 0;
    const recordingStarted = Promise.withResolvers<void>();
    const observedStates: string[] = [];
    const notifications: Notification[] = [];
    class Notification extends NodeEvents.EventEmitter {
      closed = 0;
      readonly options: { title: string; body: string; silent: boolean };
      constructor(options: { title: string; body: string; silent: boolean }) {
        super();
        this.options = options;
        notifications.push(this);
      }
      static isSupported() {
        return true;
      }
      show() {}
      close() {
        this.closed++;
      }
    }
    let trays = 0,
      destroyed = 0,
      menus = 0,
      samples = 0;
    const helper = new NodeEvents.EventEmitter() as NodeEvents.EventEmitter & {
      request: () => Promise<unknown>;
      stop: () => Promise<void>;
    };
    helper.request = async () => ({ started: true });
    helper.stop = async () => {};
    class Tray {
      constructor(icon: string) {
        NodeAssert.equal(icon, "fixture-icon");
        trays++;
      }
      setTitle() {}
      setToolTip(value: string) {
        NodeAssert.equal(value, "Meeting Notes");
      }
      setContextMenu() {
        menus++;
      }
      destroy() {
        destroyed++;
      }
    }
    let floatingWindows = 0;
    const windows: Window[] = [];
    const screenEvents = new NodeEvents.EventEmitter();
    const powerEvents = new NodeEvents.EventEmitter();
    let calendarRefreshes = 0;
    let displayWidth = 1000;
    let flowState: ((state: "recording" | "ready") => void) | undefined;
    class Window {
      constructor() {
        windows.push(this);
      }
      html = "";
      hidden = true;
      destroyed = false;
      navigate?: (event: { preventDefault(): void }, url: string) => void;
      webContents = {
        on: (_event: string, callback: Window["navigate"]) => {
          this.navigate = callback;
        },
        setWindowOpenHandler() {},
      };
      setFocusable() {}
      bounds?: { x: number; y: number; width: number; height: number };
      setBounds(value: { x: number; y: number; width: number; height: number }) {
        this.bounds = value;
      }
      showInactive() {
        this.hidden = false;
      }
      hide() {
        this.hidden = true;
      }
      setContentProtection() {}
      setIgnoreMouseEvents() {}
      async loadURL(url: string) {
        this.html = decodeURIComponent(url.slice(url.indexOf(",") + 1));
      }
      isDestroyed() {
        return this.destroyed;
      }
      destroy() {
        this.destroyed = true;
      }
    }
    const electron = {
      Notification,
      Tray,
      BrowserWindow: Window,
      Menu: { buildFromTemplate: (entries: unknown) => entries },
      powerMonitor: powerEvents,
      screen: {
        on: screenEvents.on.bind(screenEvents),
        removeListener: screenEvents.removeListener.bind(screenEvents),
        getCursorScreenPoint: () => {
          samples++;
          return { x: 50, y: 50 };
        },
        getDisplayNearestPoint: () => ({
          bounds: { x: 0, y: 0, width: displayWidth, height: 900 },
          workArea: { x: 0, y: 0, width: displayWidth, height: 800 },
        }),
      },
    } as unknown as MeetingElectronHost;
    const session = {
      fetch: async () => Response.json({ email: "a@example.invalid", userId: "a", orgId: "org" }),
    };
    const desktop = bootMeetingDesktopElectron({
      electron,
      createFloatingWindow: () => {
        floatingWindows++;
        return new Window();
      },
      trayIcon: "fixture-icon",
      onState(state) {
        observedStates.push(state);
      },
      platform: "darwin",
      auxiliary: { isOwnerCurrent: () => true, actions: { openPermissionSettings() {} } },
      executable: "",
      calendarPolling: false,
      refreshCalendarOnUnlock: async () => {
        calendarRefreshes++;
      },
      stateDir: "",
      origin: "http://fixture.invalid",
      session: () => session,
      selectedNoteId: () => null,
      permissionGranted: async () => true,
      createDetectionHelper: () => helper,
      createFlow: (options) => {
        flowState = options.onState;
        return {
          start: async () => {},
          startNew: async () => {
            starts++;
            recordingStarted.resolve();
          },
          stop: async () => {
            stops++;
            options.onState("ready");
          },
          discardRecording: async () => {},
          cancel: async () => {},
          dispose: async () => {},
        };
      },
      openNote: () => {},
      openNotes: () => {},
      openSettings: () => {},
      openQuickChat: () => {},
      onError: recordingStarted.reject,
    });
    const permissionSurface = desktop.auxiliary;
    await permissionSurface.showPermissions({
      microphone: "denied",
      "system-audio": "unknown",
      accessibility: "granted",
      calendar: "granted",
    });
    NodeAssert.equal(windows.length, 1);
    NodeAssert.match(windows[0]!.html, /Denied/);
    await desktop.enable();
    helper.emit("meetings.detect.detected", { source: "native", platform: "call" });
    for (let i = 0; i < 32; i++) await Promise.resolve();
    t.mock.timers.tick(2000);
    for (let i = 0; i < 32; i++) await Promise.resolve();
    NodeAssert.equal(starts, 0);
    NodeAssert.equal(notifications.length, 0);
    const notice = windows.find(
      (window) => window.html.includes("Meeting detected") && !window.hidden,
    );
    NodeAssert.ok(notice);
    await t.test("notice creation uses the registered floating-window factory", () => {
      NodeAssert.equal(floatingWindows, 1);
    });
    const startHref = /href="([^"]*\/start)"/.exec(notice.html)?.[1];
    NodeAssert.ok(startHref);
    notice.navigate!({ preventDefault() {} }, startHref);
    notice.navigate!({ preventDefault() {} }, startHref);
    await recordingStarted.promise;
    NodeAssert.equal(starts, 1);
    flowState?.("recording");
    for (let i = 0; i < 24; i++) await Promise.resolve();
    NodeAssert.equal(
      windows.filter((w) => w.html.includes("Meeting audio is being captured")).length,
      0,
    );
    NodeAssert.ok(windows.find((w) => w.html.includes('class="recording-pill"') && !w.hidden));
    const pill = windows.find((w) => w.html.includes('class="recording-pill"') && !w.hidden)!;
    const windowCount = windows.length;
    powerEvents.emit("lock-screen");
    screenEvents.emit("display-removed");
    displayWidth = 800;
    screenEvents.emit("display-metrics-changed");
    NodeAssert.equal(pill.bounds?.x, 758);
    NodeAssert.equal(windows.length, windowCount);
    NodeAssert.equal(screenEvents.listenerCount("display-added"), 1);
    NodeAssert.equal(screenEvents.listenerCount("display-removed"), 1);
    NodeAssert.equal(stops, 0);
    NodeAssert.equal(desktop.recordingState().recording, true);
    powerEvents.emit("unlock-screen");
    for (let i = 0; i < 16; i++) await Promise.resolve();
    NodeAssert.equal(calendarRefreshes, 1);
    powerEvents.emit("suspend");
    await desktop.systemWillSleep();
    powerEvents.emit("resume");
    NodeAssert.equal(stops, 1);
    NodeAssert.deepEqual(observedStates, ["recording", "ready"]);
    NodeAssert.equal(trays, 1);
    NodeAssert.ok(menus > 0);
    const initialSamples = samples;
    desktop.setHotCorner(true);
    t.mock.timers.tick(79);
    NodeAssert.equal(samples, initialSamples);
    t.mock.timers.tick(1);
    await Promise.resolve();
    NodeAssert.equal(samples, initialSamples + 1);
    await desktop.revoke();
    NodeAssert.equal(screenEvents.listenerCount("display-metrics-changed"), 0);
    const oldBounds = pill.bounds;
    screenEvents.emit("display-metrics-changed");
    NodeAssert.deepEqual(pill.bounds, oldBounds);
    const stoppedAt = samples;
    t.mock.timers.tick(250);
    await Promise.resolve();
    NodeAssert.equal(samples, stoppedAt);
    NodeAssert.equal(destroyed, 1);
    NodeAssert.equal(
      windows.every((w) => w.destroyed),
      true,
    );
    const count = windows.length;
    await permissionSurface.showStatus({ title: "Stale", body: "Must remain closed" });
    NodeAssert.equal(windows.length, count);
    desktop.setHotCorner(true);
    t.mock.timers.tick(250);
    await Promise.resolve();
    NodeAssert.equal(samples, stoppedAt);
    await desktop.dispose();
    NodeAssert.throws(() => desktop.auxiliary, /unavailable/);
    desktop.setHotCorner(true);
    t.mock.timers.tick(250);
    await Promise.resolve();
    NodeAssert.equal(samples, stoppedAt);
  },
);

NodeTest.test("an injected menu feed keeps detection from constructing a second tray", async () => {
  let trays = 0,
    released = 0;
  const helper = new NodeEvents.EventEmitter() as NodeEvents.EventEmitter & {
    request(): Promise<unknown>;
    stop(): Promise<void>;
  };
  helper.request = async () => ({ started: true });
  helper.stop = async () => {};
  const session = {
    fetch: async () => Response.json({ email: "qa@example.invalid", userId: "qa" }),
  };
  const electron = {
    Tray: class {
      constructor() {
        trays++;
      }
      setToolTip() {}
      setTitle() {}
      setContextMenu() {}
      destroy() {}
    },
    Menu: { buildFromTemplate: (value: unknown) => value },
    screen: {
      getCursorScreenPoint: () => ({ x: 0, y: 0 }),
      getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 100, height: 100 } }),
    },
    BrowserWindow: class {
      webContents = { on() {} };
      setFocusable() {}
      setBounds() {}
      async loadURL() {}
      showInactive() {}
      hide() {}
      isDestroyed() {
        return false;
      }
      destroy() {}
    },
  } as unknown as MeetingElectronHost;
  const desktop = bootMeetingDesktopElectron({
    electron,
    trayIcon: "fixture",
    trayFeed: {
      setTitle() {},
      setContextMenu() {},
      release() {
        released++;
      },
    },
    executable: "",
    stateDir: "",
    origin: "https://example.invalid",
    session: () => session,
    selectedNoteId: () => null,
    permissionGranted: async () => false,
    detectionPermissionGranted: async () => true,
    calendarPolling: false,
    createDetectionHelper: () => helper,
    createFlow: () => ({
      start: async () => {},
      startNew: async () => {},
      stop: async () => {},
      discardRecording: async () => {},
      cancel: async () => {},
      dispose: async () => {},
    }),
    openNote() {},
    openNotes() {},
    openSettings() {},
    openQuickChat() {},
    onError(error) {
      throw error;
    },
  });
  await desktop.enable();
  await NodeAssert.rejects(desktop.startRecording(), /capture permission required/);
  await desktop.revoke();
  await desktop.enable();
  await desktop.dispose();
  NodeAssert.equal(trays, 0);
  NodeAssert.equal(released, 2);
});

function meetingControlsFixture() {
  const helper = new NodeEvents.EventEmitter() as NodeEvents.EventEmitter & {
    request(): Promise<unknown>;
    stop(): Promise<void>;
  };
  helper.request = async () => ({ started: true });
  helper.stop = async () => {};
  const asked: Omit<
    Parameters<NonNullable<MeetingElectronHost["dialog"]>["showMessageBox"]>[0],
    "signal"
  >[] = [];
  const answers: number[] = [];
  const electron = {
    Menu: { buildFromTemplate: (value: unknown) => value },
    screen: {
      getCursorScreenPoint: () => ({ x: 0, y: 0 }),
      getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 100, height: 100 } }),
    },
    BrowserWindow: class {
      webContents = { on() {} };
      setFocusable() {}
      setBounds() {}
      async loadURL() {}
      showInactive() {}
      hide() {}
      isDestroyed() {
        return false;
      }
      destroy() {}
    },
    app: { getName: () => "Agent-Native" },
    dialog: {
      showMessageBox: async ({
        signal: _signal,
        ...box
      }: Parameters<NonNullable<MeetingElectronHost["dialog"]>["showMessageBox"]>[0]) => {
        asked.push(box);
        return { response: answers.shift()! };
      },
    },
  } as unknown as MeetingElectronHost;
  const options = {
    electron,
    trayIcon: "fixture",
    trayFeed: { setTitle() {}, setContextMenu() {}, release() {} },
    executable: "",
    stateDir: "",
    origin: "https://example.invalid",
    selectedNoteId: () => null,
    permissionGranted: async () => true,
    detectionPermissionGranted: async () => true,
    calendarPolling: false,
    createDetectionHelper: () => helper,
    openNote() {},
    openNotes() {},
    openSettings() {},
    onError(error: Error) {
      throw error;
    },
  };
  return { options, asked, answers };
}

NodeTest.test(
  "retries one sleep-deferred finish on wake after the owner session responds",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    const finishDeferred = Promise.withResolvers<void>();
    const wakeRetryScheduled = Promise.withResolvers<void>();
    const finishCompleted = Promise.withResolvers<void>();
    const schedule = globalThis.setTimeout;
    t.mock.method(globalThis, "setTimeout", (callback: () => void, delay?: number) => {
      const timer = schedule(callback, delay);
      if (delay === 500) wakeRetryScheduled.resolve();
      return timer;
    });
    const { options } = meetingControlsFixture();
    const powerMonitor = new NodeEvents.EventEmitter();
    const lines: string[] = [];
    const transportUnavailable = new TypeError("Transport unavailable");
    let online = true;
    let wakeAuthorizations = 0;
    let starts = 0;
    let finishes = 0;
    let attempts = 0;
    const session = {
      async fetch(url: string, init?: RequestInit) {
        if (new URL(url).pathname !== "/_agent-native/auth/session")
          return new Response(null, { status: 404 });
        if (init?.signal) wakeAuthorizations++;
        if (!online) throw transportUnavailable;
        return Response.json({ email: "qa@example.invalid", userId: "qa" });
      },
    };
    const desktop = bootMeetingDesktopElectron({
      ...options,
      electron: { ...options.electron, powerMonitor },
      session: () => session,
      log: (line) => lines.push(line),
      onError: (error) => {
        if (error === transportUnavailable) finishDeferred.resolve();
      },
      createFlow: (flow) => ({
        start: async () => {},
        startNew: async () => {
          starts++;
          flow.onRecordingNote?.("sleep-note");
          flow.onState("recording");
        },
        stop: async () => {
          attempts++;
          flow.onState("stopping");
          if (!online) throw transportUnavailable;
          finishes++;
          flow.onState("ready");
          finishCompleted.resolve();
        },
        discardRecording: async () => {},
        cancel: async () => {},
        dispose: async () => {},
      }),
    });
    await desktop.enable();
    await desktop.startRecording();
    NodeAssert.equal(desktop.recordingState().recording, true);
    online = false;
    powerMonitor.emit("suspend");
    powerMonitor.emit("suspend");
    await finishDeferred.promise;
    NodeAssert.equal(attempts, 1);
    NodeAssert.equal(desktop.recordingState().pendingFinish, true);
    NodeAssert.equal(lines.filter((line) => /stop.requested.*"sleep"/.test(line)).length, 1);

    powerMonitor.emit("lock-screen");
    powerMonitor.emit("unlock-screen");
    powerMonitor.emit("resume");
    powerMonitor.emit("resume");
    await wakeRetryScheduled.promise;
    NodeAssert.equal(wakeAuthorizations, 1);
    NodeAssert.equal(attempts, 1);
    powerMonitor.emit("suspend");
    online = true;
    t.mock.timers.tick(500);
    NodeAssert.equal(wakeAuthorizations, 1, "a queued wake retry cannot run during a second sleep");
    powerMonitor.emit("resume");
    await finishCompleted.promise;
    NodeAssert.deepEqual(
      { starts, finishes, attempts, wakeAuthorizations },
      { starts: 1, finishes: 1, attempts: 2, wakeAuthorizations: 2 },
    );
    await desktop.dispose();
    NodeAssert.deepEqual(powerMonitor.eventNames(), []);
  },
);

NodeTest.test("an unanswered recording quit prompt expires as Cancel", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { options } = meetingControlsFixture();
  const response = Promise.withResolvers<{ response: number }>();
  const session = {
    fetch: async () => Response.json({ email: "qa@example.invalid", userId: "qa" }),
  };
  let signal: AbortSignal | undefined;
  let stops = 0;
  const desktop = bootMeetingDesktopElectron({
    ...options,
    electron: {
      ...options.electron,
      dialog: {
        showMessageBox: (box) => {
          signal = box.signal;
          return response.promise;
        },
      },
    },
    session: () => session,
    createFlow: (flow) => ({
      start: async () => flow.onState("recording"),
      startNew: async () => flow.onState("recording"),
      stop: async () => {
        stops++;
      },
      discardRecording: async () => {},
      cancel: async () => {},
      dispose: async () => {},
    }),
  });
  try {
    await desktop.enable();
    await desktop.startRecording();
    const asking = desktop.confirmQuit();
    t.mock.timers.tick(120_000);
    for (let i = 0; i < 8; i++) await Promise.resolve();
    NodeAssert.equal(signal?.aborted, true);
    NodeAssert.equal(await asking, false);
    response.resolve({ response: 0 });
    await Promise.resolve();
    NodeAssert.equal(stops, 0);
    NodeAssert.equal(desktop.recordingState().recording, true);
  } finally {
    response.resolve({ response: 1 });
    await desktop.dispose();
  }
});

NodeTest.test("quit confirmation cannot stop a replacement recording", async () => {
  const { options } = meetingControlsFixture();
  const answer = Promise.withResolvers<{ response: number }>();
  const session = {
    fetch: async () => Response.json({ email: "qa@example.invalid", userId: "qa" }),
  };
  let stops = 0;
  const desktop = bootMeetingDesktopElectron({
    ...options,
    electron: { ...options.electron, dialog: { showMessageBox: () => answer.promise } },
    session: () => session,
    createFlow: (flow) => ({
      start: async () => flow.onState("recording"),
      startNew: async () => flow.onState("recording"),
      stop: async () => {
        stops++;
        flow.onState("ready");
      },
      discardRecording: async () => {},
      cancel: async () => {},
      dispose: async () => {},
    }),
  });
  try {
    await desktop.enable();
    await desktop.startRecording();
    const asking = desktop.confirmQuit();
    await desktop.finish();
    await desktop.startRecording();
    answer.resolve({ response: 0 });
    NodeAssert.equal(await asking, false);
    NodeAssert.equal(stops, 1);
    NodeAssert.equal(desktop.recordingState().recording, true);
  } finally {
    await desktop.dispose();
  }
});

NodeTest.test("quitting during a recording asks first and finishes it only on Quit", async () => {
  const { options, asked, answers } = meetingControlsFixture();
  const session = {
    fetch: async () => Response.json({ email: "qa@example.invalid", userId: "qa" }),
  };
  let stops = 0;
  const desktop = bootMeetingDesktopElectron({
    ...options,
    session: () => session,
    createFlow: (flow) => ({
      start: async () => flow.onState("recording"),
      startNew: async () => flow.onState("recording"),
      stop: async () => {
        stops++;
        flow.onState("ready");
      },
      discardRecording: async () => {},
      cancel: async () => {},
      dispose: async () => {},
    }),
  });
  await desktop.enable();
  await desktop.startRecording();

  answers.push(1);
  NodeAssert.equal(await desktop.confirmQuit(), false);
  NodeAssert.equal(stops, 0, "Cancel keeps recording");
  NodeAssert.deepEqual(asked[0], {
    type: "question",
    message: "Stop transcribing?",
    detail: "Closing Agent-Native will stop transcription.",
    buttons: ["Quit", "Cancel"],
    defaultId: 0,
    cancelId: 1,
  });

  answers.push(0);
  NodeAssert.equal(await desktop.confirmQuit(), true);
  NodeAssert.equal(stops, 1, "Quit finishes the recording before the app goes");
  NodeAssert.equal(desktop.confirmQuit(), null, "nothing to ask once nothing is recording");
  NodeAssert.equal(asked.length, 2);
  await desktop.dispose();
});

// Retired delivery contract: calendar and call offers use the owned window alone.
// Full prior fixture and assertions are retained; the custom-window test covers the replacement.
NodeTest.skip(
  "electron adapter owns tray lifecycle and keeps hot-corner polling off until enabled",
  async (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    let starts = 0;
    let notified!: () => void;
    let recorded!: () => void;
    const notificationShown = new Promise<void>((resolve) => {
      notified = resolve;
    });
    const recordingStarted = new Promise<void>((resolve) => {
      recorded = resolve;
    });
    const notifications: Notification[] = [];
    class Notification extends NodeEvents.EventEmitter {
      closed = 0;
      readonly options: { title: string; body: string; silent: boolean };
      constructor(options: { title: string; body: string; silent: boolean }) {
        super();
        this.options = options;
        notifications.push(this);
      }
      static isSupported() {
        return true;
      }
      show() {
        notified();
      }
      close() {
        this.closed++;
      }
    }
    let trays = 0,
      destroyed = 0,
      menus = 0,
      samples = 0;
    const helper = new NodeEvents.EventEmitter() as NodeEvents.EventEmitter & {
      request: () => Promise<unknown>;
      stop: () => Promise<void>;
    };
    helper.request = async () => ({ started: true });
    helper.stop = async () => {};
    class Tray {
      constructor(icon: string) {
        NodeAssert.equal(icon, "fixture-icon");
        trays++;
      }
      setTitle() {}
      setToolTip(value: string) {
        NodeAssert.equal(value, "Meeting Notes");
      }
      setContextMenu() {
        menus++;
      }
      destroy() {
        destroyed++;
      }
    }
    const windows: Window[] = [];
    let flowState: ((state: "recording" | "ready") => void) | undefined;
    class Window {
      constructor() {
        windows.push(this);
      }
      html = "";
      hidden = true;
      destroyed = false;
      webContents = { on() {}, setWindowOpenHandler() {} };
      setFocusable() {}
      setBounds() {}
      showInactive() {
        this.hidden = false;
      }
      hide() {
        this.hidden = true;
      }
      setContentProtection() {}
      setIgnoreMouseEvents() {}
      async loadURL(url: string) {
        this.html = decodeURIComponent(url.slice(url.indexOf(",") + 1));
      }
      isDestroyed() {
        return this.destroyed;
      }
      destroy() {
        this.destroyed = true;
      }
    }
    const electron = {
      Notification,
      Tray,
      BrowserWindow: Window,
      Menu: { buildFromTemplate: (entries: unknown) => entries },
      screen: {
        getCursorScreenPoint: () => {
          samples++;
          return { x: 50, y: 50 };
        },
        getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 100, height: 100 } }),
      },
    } as unknown as MeetingElectronHost;
    const session = {
      fetch: async () => Response.json({ email: "a@example.invalid", userId: "a", orgId: "org" }),
    };
    let floatingWindows = 0;
    const desktop = bootMeetingDesktopElectron({
      electron,
      createFloatingWindow: () => {
        floatingWindows++;
        return new Window();
      },
      trayIcon: "fixture-icon",
      platform: "darwin",
      auxiliary: { isOwnerCurrent: () => true, actions: { openPermissionSettings() {} } },
      executable: "",
      calendarPolling: false,
      stateDir: "",
      origin: "http://fixture.invalid",
      session: () => session,
      selectedNoteId: () => null,
      permissionGranted: async () => true,
      createDetectionHelper: () => helper,
      createFlow: (options) => {
        flowState = options.onState;
        return {
          start: async () => {},
          startNew: async () => {
            starts++;
            recorded();
          },
          stop: async () => {},
          discardRecording: async () => {},
          cancel: async () => {},
          dispose: async () => {},
        };
      },
      openNote: () => {},
      openNotes: () => {},
      openSettings: () => {},
      openQuickChat: () => {},
      onError: (error) => {
        throw error;
      },
    });
    const permissionSurface = desktop.auxiliary;
    await permissionSurface.showPermissions({
      microphone: "denied",
      "system-audio": "unknown",
      accessibility: "granted",
      calendar: "granted",
    });
    NodeAssert.equal(windows.length, 1);
    NodeAssert.match(windows[0]!.html, /Denied/);
    await desktop.enable();
    helper.emit("meetings.detect.detected", { source: "native", platform: "call" });
    await notificationShown;
    NodeAssert.equal(starts, 0);
    NodeAssert.equal(notifications[0]!.options.title, "Take meeting notes?");
    notifications[0]!.emit("click");
    notifications[0]!.emit("click");
    await recordingStarted;
    NodeAssert.equal(starts, 1);
    NodeAssert.equal(notifications[0]!.closed, 1);
    flowState?.("recording");
    for (let i = 0; i < 24; i++) await Promise.resolve();
    // Steve's 11/10 P0: no separate "Meeting audio is being captured." banner; the capsule bars
    // carry the state (the reference's only "Listening" is the pill's aria-label, nub 6315).
    NodeAssert.equal(
      windows.filter((w) => w.html.includes("Meeting audio is being captured")).length,
      0,
      "recording must not raise a separate listening banner",
    );
    const dockMarkup = windows.filter((w) => w.html.includes("recording-pill"));
    NodeAssert.ok(dockMarkup.length > 0, "the recording dock still draws");
    NodeAssert.ok(floatingWindows > 0, "product windows use the host factory");
    NodeAssert.equal(trays, 1);

    NodeAssert.ok(menus > 0);
    const initialSamples = samples;
    desktop.setHotCorner(true);
    t.mock.timers.tick(250);
    await Promise.resolve();
    NodeAssert.ok(samples > initialSamples);
    await desktop.revoke();
    const stoppedAt = samples;
    t.mock.timers.tick(250);
    await Promise.resolve();
    NodeAssert.equal(samples, stoppedAt);
    NodeAssert.equal(destroyed, 1);
    NodeAssert.equal(
      windows.every((w) => w.destroyed),
      true,
    );
    const count = windows.length;
    await permissionSurface.showStatus({ title: "Stale", body: "Must remain closed" });
    NodeAssert.equal(windows.length, count);
    desktop.setHotCorner(true);
    t.mock.timers.tick(250);
    await Promise.resolve();
    NodeAssert.equal(samples, stoppedAt);
    await desktop.dispose();
    NodeAssert.throws(() => desktop.auxiliary, /unavailable/);
    desktop.setHotCorner(true);
    t.mock.timers.tick(250);
    await Promise.resolve();
    NodeAssert.equal(samples, stoppedAt);
  },
);

// Retired automatic-banner contract: assistant cards are a separate account-selected feature.
// The entire earlier fixture and assertions remain; recording alone must not manufacture a card.
NodeTest.skip(
  "electron adapter uses one custom notice and keeps tray and polling ownership",
  async (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
    let starts = 0;
    const notifications: Notification[] = [];
    class Notification extends NodeEvents.EventEmitter {
      closed = 0;
      readonly options: { title: string; body: string; silent: boolean };
      constructor(options: { title: string; body: string; silent: boolean }) {
        super();
        this.options = options;
        notifications.push(this);
      }
      static isSupported() {
        return true;
      }
      show() {}
      close() {
        this.closed++;
      }
    }
    let trays = 0,
      destroyed = 0,
      menus = 0,
      samples = 0;
    const helper = new NodeEvents.EventEmitter() as NodeEvents.EventEmitter & {
      request: () => Promise<unknown>;
      stop: () => Promise<void>;
    };
    helper.request = async () => ({ started: true });
    helper.stop = async () => {};
    class Tray {
      constructor(icon: string) {
        NodeAssert.equal(icon, "fixture-icon");
        trays++;
      }
      setTitle() {}
      setToolTip(value: string) {
        NodeAssert.equal(value, "Meeting Notes");
      }
      setContextMenu() {
        menus++;
      }
      destroy() {
        destroyed++;
      }
    }
    const windows: Window[] = [];
    let flowState: ((state: "recording" | "ready") => void) | undefined;
    class Window {
      constructor() {
        windows.push(this);
      }
      html = "";
      hidden = true;
      destroyed = false;
      navigate?: (event: { preventDefault(): void }, url: string) => void;
      webContents = {
        on: (_event: string, callback: Window["navigate"]) => {
          this.navigate = callback;
        },
        setWindowOpenHandler() {},
      };
      setFocusable() {}
      setBounds() {}
      showInactive() {
        this.hidden = false;
      }
      hide() {
        this.hidden = true;
      }
      setContentProtection() {}
      setIgnoreMouseEvents() {}
      async loadURL(url: string) {
        this.html = decodeURIComponent(url.slice(url.indexOf(",") + 1));
      }
      isDestroyed() {
        return this.destroyed;
      }
      destroy() {
        this.destroyed = true;
      }
    }
    const electron = {
      Notification,
      Tray,
      BrowserWindow: Window,
      Menu: { buildFromTemplate: (entries: unknown) => entries },
      screen: {
        getCursorScreenPoint: () => {
          samples++;
          return { x: 50, y: 50 };
        },
        getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 100, height: 100 } }),
      },
    } as unknown as MeetingElectronHost;
    const session = {
      fetch: async () => Response.json({ email: "a@example.invalid", userId: "a", orgId: "org" }),
    };
    const desktop = bootMeetingDesktopElectron({
      electron,
      trayIcon: "fixture-icon",
      platform: "darwin",
      auxiliary: { isOwnerCurrent: () => true, actions: { openPermissionSettings() {} } },
      executable: "",
      calendarPolling: false,
      stateDir: "",
      origin: "http://fixture.invalid",
      session: () => session,
      selectedNoteId: () => null,
      permissionGranted: async () => true,
      createDetectionHelper: () => helper,
      createFlow: (options) => {
        flowState = options.onState;
        return {
          start: async () => {},
          startNew: async () => {
            starts++;
          },
          stop: async () => {},
          discardRecording: async () => {},
          cancel: async () => {},
          dispose: async () => {},
        };
      },
      openNote: () => {},
      openNotes: () => {},
      openSettings: () => {},
      openQuickChat: () => {},
      onError: (error) => {
        throw error;
      },
    });
    const permissionSurface = desktop.auxiliary;
    await permissionSurface.showPermissions({
      microphone: "denied",
      "system-audio": "unknown",
      accessibility: "granted",
      calendar: "granted",
    });
    NodeAssert.equal(windows.length, 1);
    NodeAssert.match(windows[0]!.html, /Denied/);
    await desktop.enable();
    helper.emit("meetings.detect.detected", { source: "native", platform: "call" });
    for (let i = 0; i < 32; i++) await Promise.resolve();
    t.mock.timers.tick(2000);
    for (let i = 0; i < 32; i++) await Promise.resolve();
    NodeAssert.equal(starts, 0);
    NodeAssert.equal(notifications.length, 0);
    const notice = windows.find(
      (window) => window.html.includes("Meeting detected") && !window.hidden,
    );
    NodeAssert.ok(notice);
    const startHref = /href="([^"]*\/start)"/.exec(notice.html)?.[1];
    NodeAssert.ok(startHref);
    notice.navigate!({ preventDefault() {} }, startHref);
    notice.navigate!({ preventDefault() {} }, startHref);
    for (let i = 0; i < 32; i++) await Promise.resolve();
    NodeAssert.equal(starts, 1);
    flowState?.("recording");
    for (let i = 0; i < 24; i++) await Promise.resolve();
    NodeAssert.equal(
      windows.filter((w) => w.html.includes("Meeting audio is being captured")).length,
      0,
      "recording must not raise a separate listening banner",
    );
    NodeAssert.equal(trays, 1);
    NodeAssert.ok(menus > 0);
    const initialSamples = samples;
    desktop.setHotCorner(true);
    t.mock.timers.tick(250);
    await Promise.resolve();
    NodeAssert.ok(samples > initialSamples);
    await desktop.revoke();
    const stoppedAt = samples;
    t.mock.timers.tick(250);
    await Promise.resolve();
    NodeAssert.equal(samples, stoppedAt);
    NodeAssert.equal(destroyed, 1);
    NodeAssert.equal(
      windows.every((w) => w.destroyed),
      true,
    );
    const count = windows.length;
    await permissionSurface.showStatus({ title: "Stale", body: "Must remain closed" });
    NodeAssert.equal(windows.length, count);
    desktop.setHotCorner(true);
    t.mock.timers.tick(250);
    await Promise.resolve();
    NodeAssert.equal(samples, stoppedAt);
    await desktop.dispose();
    NodeAssert.throws(() => desktop.auxiliary, /unavailable/);
    desktop.setHotCorner(true);
    t.mock.timers.tick(250);
    await Promise.resolve();
    NodeAssert.equal(samples, stoppedAt);
  },
);

NodeTest.test(
  "installs New Note on the macOS Dock and starts one owned fresh capture",
  async () => {
    const priorMenu: MenuEntry[] = [{ label: "Existing" }];
    const installed: MenuEntry[][] = [];
    let dockMenu = priorMenu;
    const electron = {
      Menu: { buildFromTemplate: (entries: MenuEntry[]) => entries },
      app: {
        getName: () => "Meeting Notes",
        on() {},
        removeListener() {},
        dock: {
          getMenu: () => dockMenu,
          setMenu: (entries: MenuEntry[]) => {
            dockMenu = entries;
            installed.push(entries);
          },
        },
      },
      screen: {
        getCursorScreenPoint: () => ({ x: 100, y: 100 }),
        getDisplayNearestPoint: () => ({
          bounds: { x: 0, y: 0, width: 1000, height: 900 },
          workArea: { x: 0, y: 25, width: 1000, height: 875 },
        }),
      },
    } as unknown as MeetingElectronHost;
    const calls: string[] = [];
    const identities: (string | undefined)[] = [];
    let account = "before";
    const session = {
      fetch: async () =>
        Response.json({ email: "qa@example.invalid", userId: account, orgId: "org" }),
    };
    const created = Promise.withResolvers<void>();
    const helper = Object.assign(new NodeEvents.EventEmitter(), {
      request: async () => ({ started: true }),
      stop: async () => {},
    });
    const boot = (platform: string) =>
      bootMeetingDesktopElectron({
        electron,
        platform,
        trayIcon: "",
        trayFeed: { setTitle() {}, setContextMenu() {}, release() {} },
        executable: "",
        stateDir: "",
        origin: "http://fixture.invalid",
        session: () => session,
        calendarPolling: false,
        selectedNoteId: () => null,
        permissionGranted: async () => true,
        createDetectionHelper: () => helper,
        createFlow: (options) => ({
          start: async () => {},
          startNew: async (title, identity) => {
            identities.push(identity);
            calls.push(`start:${title}`);
            options.onNoteCreated?.("fresh");
            created.resolve();
          },
          stop: async () => {},
          cancel: async () => {},
          dispose: async () => {},
        }),
        openNote: (id, choice) => calls.push(`open:${id}:${choice?.reveal}`),
        openNotes: () => calls.push("open-app"),
        openSettings: () => calls.push("settings"),
        onError: created.reject,
      });
    const linux = boot("linux");
    linux.installDockMenu?.();
    NodeAssert.deepEqual(installed, []);
    await linux.dispose();

    const mac = boot("darwin");
    mac.installDockMenu?.();
    mac.installDockMenu?.();
    NodeAssert.equal(installed.length, 1);
    NodeAssert.deepEqual(
      dockMenu.map((item) => item.label),
      ["New Note", "Open Meeting Notes", "Settings"],
    );
    dockMenu[1]!.click!();
    dockMenu[2]!.click!();
    const click = dockMenu[0]!.click!;
    account = "after";
    click();
    click();
    await created.promise;
    NodeAssert.deepEqual(identities, [JSON.stringify(["after", "org"])]);
    NodeAssert.deepEqual(calls, ["open-app", "settings", "start:", "open:fresh:true"]);
    await mac.dispose();
    NodeAssert.equal(dockMenu, priorMenu);
    click();
    NodeAssert.equal(calls.length, 4);
  },
);
