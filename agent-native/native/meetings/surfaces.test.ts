import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeVM from "node:vm";
import {
  bootMeetingSurfaces,
  type MenuEntry,
  type SurfaceWindow,
  type SurfaceWindowOptions,
  type MeetingSurfacesOptions,
} from "./surfaces.ts";
import type { DetectionNotice } from "./detection.ts";
import { surfaceStyles } from "./surface-styles.ts";

function fixture(
  submit: boolean | ((prompt: string) => Promise<void>) = false,
  notifications?: { show(title: string, start: () => void): { close(): void } },
  cursorPoint?: () => { x: number; y: number },
  widgetDisplay?: Parameters<typeof bootMeetingSurfaces>[0]["widgetDisplay"],
  compactCallOffers = false,
  pointerOptions: {
    noCursor?: boolean;
    backgroundProof?: boolean;
    displayBounds?: MeetingSurfacesOptions["displayBounds"];
    readMeetingAppIcon?: MeetingSurfacesOptions["readMeetingAppIcon"];
    /**
     * Electron queues a script on a window that has no document yet and the promise never settles. Ask the
     * fake for the same answer so a render that reads before its first load fails instead of hanging.
     */
    documentlessJavaScriptNeverSettles?: boolean;
    captureBusy?: () => boolean;
    canAutoStartOffer?: NonNullable<MeetingSurfacesOptions["canAutoStartOffer"]>;
  } = {},
  launchMeeting?: MeetingSurfacesOptions["openJoinUrl"],
  clientInCall?: () => Promise<boolean>,
) {
  let owner = true,
    destroyed = 0,
    menu: MenuEntry[] = [],
    title = "";
  const calls: string[] = [],
    joinOpens: string[] = [],
    logLines: string[] = [],
    closedOffers: string[] = [],
    closedIdentities: (DetectionNotice | undefined)[] = [],
    windows: FakeWindow[] = [],
    optionsSeen: SurfaceWindowOptions[] = [];
  const noticeLoaded = Promise.withResolvers<FakeWindow>();
  class FakeWindow implements SurfaceWindow {
    readyToShow?: () => void;
    once(event: "ready-to-show", listener: () => void) {
      NodeAssert.equal(event, "ready-to-show");
      this.readyToShow = listener;
    }
    listener?: (e: { preventDefault(): void }, url: string) => void;
    shown = 0;
    hidden = 0;
    destroyed = false;
    loads: string[] = [];
    scripts: string[] = [];
    gate?: Promise<void>;
    failLoad = false;
    onLoad?: () => void;
    // Whether the page "still carries" the document an in-place patch is aimed at. Off by default, so a
    // surface reloads exactly as it always did unless a test says the live page accepts the patch.
    morphAccepts = false;
    /** Mirrors Electron: a window with no document never answers a script. */
    documentlessJavaScriptNeverSettles = false;
    webContents = {
      executeJavaScript: async (script: string) => {
        this.scripts.push(script);
        if (
          this.documentlessJavaScriptNeverSettles &&
          this.loads.length === 0 &&
          !script.includes("data-surface-morph")
        )
          throw new Error("executeJavaScript on a window with no document never settles");
        await this.measurementGate;
        if (script.includes("data-surface-morph")) return this.morphAccepts;
        if (script.includes("notice-menu"))
          return {
            card: 66,
            menu: script.includes('stack.dataset.menu = "open"') ? 96 : 0,
          };
        if (script.includes(".offer-card")) return { x: 4, y: 3, width: 96, height: 116 };
        return script.includes(".recording-pill")
          ? { x: 4, y: 4, width: 34, height: 62 }
          : { x: 12, y: 12, width: 380, height: 66 };
      },
      on: (_: "will-navigate", listener: NonNullable<FakeWindow["listener"]>) => {
        this.listener = listener;
      },
      setWindowOpenHandler: (fn: () => { action: "deny" }) => {
        NodeAssert.equal(fn().action, "deny");
      },
    };
    measurementGate?: Promise<void>;
    mouseIgnored: boolean[] = [];
    setIgnoreMouseEvents(ignore: boolean) {
      this.mouseIgnored.push(ignore);
    }
    focusable: boolean[] = [];
    setFocusable(value: boolean) {
      this.focusable.push(value);
    }
    bounds?: { x: number; y: number; width: number; height: number };
    events = new Map<string, Array<(...args: unknown[]) => void>>();
    on(event: "floating-drag" | "floating-hover", listener: (...args: unknown[]) => void) {
      const list = this.events.get(event) ?? [];
      list.push(listener);
      this.events.set(event, list);
    }
    emit(event: "floating-drag" | "floating-hover", ...args: unknown[]) {
      for (const listener of this.events.get(event) ?? []) listener(...args);
    }
    setBounds(bounds: { x: number; y: number; width: number; height: number }) {
      this.bounds = { ...bounds };
    }
    focused = 0;
    showInactive() {
      this.shown++;
    }
    focus() {
      this.focused++;
    }
    hide() {
      this.hidden++;
    }
    async loadURL(url: string) {
      if (this.failLoad) throw new Error("Load failed");
      this.loads.push(url);
      this.onLoad?.();
      if (this.readyToShow) noticeLoaded.resolve(this);
      await this.gate;
    }
    isDestroyed() {
      return this.destroyed;
    }
    destroy() {
      this.destroyed = true;
    }
    action(id: string) {
      const html = decodeURIComponent(this.loads.at(-1)!);
      const href = [...html.matchAll(/\s(?:href|action)="([^"]+)"/g)]
        .map((m) => m[1]!)
        .find((h) => h.endsWith("/" + id));
      NodeAssert.ok(href);
      return href;
    }
    chat(query: string) {
      const base = /action="([^"]+)"/.exec(decodeURIComponent(this.loads.at(-1)!))![1]!;
      return base + "?prompt=" + query;
    }
    navigate(url: string) {
      let prevented = false;
      this.listener!(
        {
          preventDefault() {
            prevented = true;
          },
        },
        url,
      );
      NodeAssert.equal(prevented, true);
    }
  }
  let hoverPoint: { x: number; y: number } | undefined;
  const surfaces = bootMeetingSurfaces({
    platform: "darwin",
    compactCallOffers,
    ...(pointerOptions.readMeetingAppIcon
      ? { readMeetingAppIcon: pointerOptions.readMeetingAppIcon }
      : {}),
    ...(pointerOptions.noCursor
      ? {}
      : { cursorPoint: () => hoverPoint ?? cursorPoint?.() ?? { x: -10000, y: -10000 } }),
    ...(pointerOptions.backgroundProof ? { backgroundProof: true } : {}),
    ...(widgetDisplay ? { widgetDisplay } : {}),
    ...(notifications ? { notifications } : {}),
    createWindow(options) {
      optionsSeen.push(options);
      const w = new FakeWindow();
      w.documentlessJavaScriptNeverSettles =
        pointerOptions.documentlessJavaScriptNeverSettles === true;
      windows.push(w);
      return w;
    },
    tray: {
      setTitle(t) {
        title = t;
      },
      setContextMenu(m) {
        menu = m;
      },
      destroy() {
        destroyed++;
      },
    },
    workArea: () => ({ x: 0, y: 0, width: 1000, height: 800 }),
    displayBounds:
      pointerOptions.displayBounds ?? (() => ({ x: 0, y: 0, width: 1000, height: 900 })),
    isOwnerCurrent: () => owner,
    log: (line) => logLines.push(line),
    openJoinUrl: (url, validate, canLaunch) => {
      joinOpens.push(url);
      return launchMeeting?.(url, validate, canLaunch);
    },
    ...(clientInCall ? { meetingClientInCall: clientInCall } : {}),
    ...(pointerOptions.captureBusy ? { captureBusy: pointerOptions.captureBusy } : {}),
    ...(pointerOptions.canAutoStartOffer
      ? { canAutoStartOffer: pointerOptions.canAutoStartOffer }
      : {}),
    actions: {
      newNote: () => calls.push("new"),
      enableSpeakerTags: () => calls.push("enable-speaker-tags"),
      dismissSpeakerTags: () => calls.push("dismiss-speaker-tags"),
      startRecording: () => {
        calls.push("start");
      },
      startFreshRecording: () => calls.push("start-fresh"),
      openRecordingNotice: () => {
        calls.push("open-recording");
      },
      openNotificationSettings: () => {
        calls.push("notification-settings");
      },
      stopRecording: () => calls.push("stop"),
      requestOffRecord: (id) => calls.push(`off-record:${id}`),
      actOnOffRecord: (action, id) => calls.push(`${action}:${id}`),
      inactivityKeep: () => calls.push("keep"),
      inactivityStop: () => calls.push("idle-warning-stop"),
      inactivityResume: (id) => {
        calls.push(`resume:${id}`);
      },
      inactivityDismiss: (id) => calls.push(`dismiss:${id}`),
      openNotes: () => calls.push("notes"),
      openSettings: () => calls.push("settings"),
      openMeeting: (id) => calls.push(id),
      openQuickChat: () => calls.push("quick"),
      silenceDetectedApp: (id) => calls.push(`mute:${id}`),
      offerClosed(reason, offer) {
        closedOffers.push(reason);
        closedIdentities.push(offer);
      },
      ...(submit
        ? {
            submitQuickChat: (prompt: string) => {
              calls.push(prompt);
              if (typeof submit === "function") return submit(prompt);
            },
          }
        : {}),
    },
  });
  return {
    surfaces,
    joinOpens,
    logLines,
    closedOffers,
    closedIdentities,
    // Exercise the real pointer path; normal pill clicks open the note.
    hover: async (state: Parameters<typeof surfaces.update>[0]) => {
      const bounds = windows[0]!.bounds!;
      hoverPoint = { x: bounds.x + 13, y: bounds.y + 13 };
      try {
        await surfaces.update(state);
      } finally {
        hoverPoint = undefined;
      }
    },
    calls,
    windows,
    optionsSeen,
    noticeLoaded: noticeLoaded.promise,
    menu: () => menu,
    title: () => title,
    revokeOwner: () => {
      owner = false;
    },
    destroyed: () => destroyed,
  };
}
NodeTest.test("tray and local surfaces dispatch allowed actions in background", async () => {
  const f = fixture();
  await f.surfaces.update({ upcoming: [{ id: "one", title: "Planning" }], recording: true });
  NodeAssert.equal(f.title(), "Planning");
  f.menu().find((x) => x.label === "Planning")!.click!();
  f.menu().find((x) => x.label === "Stop transcription")!.click!();
  await f.surfaces.update({ upcoming: [], recording: false });
  await f.surfaces.showAskToRecord({ title: "<unsafe>" });
  const notice = f.windows[1]!;
  NodeAssert.match(decodeURIComponent(notice.loads[0]!), /&lt;unsafe&gt;/);
  notice.navigate(notice.action("start"));
  notice.navigate("https://example.com");
  notice.navigate("meeting-action://constructor");
  NodeAssert.deepEqual(f.calls, ["one", "stop", "start"]);
  NodeAssert.ok(f.windows.every((w) => w.shown === 1));
  NodeAssert.ok(f.optionsSeen.every((o) => o.focusable === true));
  NodeAssert.ok(
    f.optionsSeen.every(
      (o) =>
        o.type === "panel" &&
        o.hiddenInMissionControl === true &&
        !o.webPreferences.nodeIntegration &&
        o.webPreferences.sandbox &&
        o.webPreferences.contextIsolation,
    ),
  );
  f.surfaces.dispose();
});
NodeTest.test("shows no floating meeting widget while idle", async () => {
  const f = fixture();
  await f.surfaces.update({ upcoming: [], recording: false });
  NodeAssert.equal(f.windows.length, 0);
});

NodeTest.test("call-end notice waits for paint and expires after it is shown", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  let opened = 0;
  const showing = f.surfaces.showCallEnded(() => opened++);
  const card = await f.noticeLoaded;
  NodeAssert.equal(card.shown, 0);
  t.mock.timers.tick(20_000);
  await f.surfaces.update({ upcoming: [], recording: false });
  NodeAssert.equal(card.hidden, 0);
  NodeAssert.match(decodeURIComponent(card.loads[0]!), /class="[^"]*completion-notice[^"]*"/);
  NodeAssert.match(surfaceStyles, /\.notice-card\.completion-notice\{animation:none\}/);
  card.readyToShow?.();
  await showing;
  NodeAssert.equal(card.shown, 1);
  t.mock.timers.tick(9_999);
  NodeAssert.equal(card.hidden, 0);
  card.navigate(card.action("open-finished-note"));
  NodeAssert.equal(opened, 1);
  NodeAssert.equal(card.hidden, 1);
  f.surfaces.dispose();

  const second = fixture();
  const showingAgain = second.surfaces.showCallEnded(() => opened++);
  const expiring = await second.noticeLoaded;
  expiring.readyToShow?.();
  await showingAgain;
  t.mock.timers.tick(10_000);
  NodeAssert.equal(expiring.hidden, 1);
  expiring.navigate(expiring.action("open-finished-note"));
  NodeAssert.equal(opened, 1);
  second.surfaces.dispose();
});

NodeTest.test("transcript is a separate panel and idle clears every call surface", async () => {
  const f = fixture();
  const state = { upcoming: [], recording: true };
  await f.surfaces.update(state);
  const pill = f.windows[0]!;
  const pillBounds = pill.bounds;
  await f.hover(state);
  await f.surfaces.update(state);
  NodeAssert.equal(f.windows.length, 2);
  NodeAssert.deepEqual(pill.bounds, pillBounds);
  const panel = f.windows[1]!;
  NodeAssert.equal(panel.bounds?.width, 300);
  NodeAssert.equal(panel.bounds?.height, 350);
  NodeAssert.equal(f.optionsSeen[1]!.focusable, true);
  const old = pill.action("notes");
  await f.surfaces.showEndPrompt("Call ended");
  await f.surfaces.update({ upcoming: [], recording: false });
  NodeAssert.ok(f.windows.every((window) => window.hidden > 0));
  pill.navigate(old);
  NodeAssert.deepEqual(f.calls, []);
  f.surfaces.dispose();
});

NodeTest.test(
  "hover keeps the pill stable while the transcript is entered, then closes on leave",
  async (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
    let point = { x: 960, y: 624 };
    const f = fixture(false, undefined, () => point);
    await f.surfaces.update({ upcoming: [], recording: true });
    const pill = f.windows[0]!;
    point = { x: 978, y: 624 };
    t.mock.timers.tick(50);
    // Drain the owned render queue without changing the recording or its controls.
    await f.surfaces.update({ upcoming: [], recording: true });
    const panel = f.windows[1]!;
    // The original's transcript card is 292x342 beside its pill (676x700 px window capture at DPR 2).
    NodeAssert.deepEqual(panel.bounds, { x: 662, y: 404, width: 300, height: 350 });
    NodeAssert.deepEqual(pill.bounds, { x: 958, y: 604, width: 42, height: 70 });
    const hidden = panel.hidden;
    point = { x: 800, y: 500 };
    t.mock.timers.tick(200);
    NodeAssert.equal(panel.hidden, hidden);
    point = { x: 100, y: 100 };
    t.mock.timers.tick(50);
    t.mock.timers.tick(100);
    NodeAssert.ok(panel.hidden > hidden);
    await f.surfaces.update({ upcoming: [], recording: false });
    const shown = panel.shown;
    point = { x: 978, y: 624 };
    t.mock.timers.tick(500);
    NodeAssert.equal(panel.shown, shown);
    f.surfaces.dispose();
  },
);

NodeTest.test("stale owner invalidates saved callbacks and destroys surfaces once", async () => {
  const f = fixture();
  // The dock only exists while recording now, so start one to have a surface to revoke.
  await f.surfaces.update({ upcoming: [], recording: true });
  const click = f.menu()[0]!.click!;
  f.revokeOwner();
  click();
  click();
  NodeAssert.deepEqual(f.calls, []);
  NodeAssert.equal(f.destroyed(), 1);
  NodeAssert.equal(f.windows[0]!.destroyed, true);
});
NodeTest.test("hide and dispose prevent in-flight loads from showing", async () => {
  const f = fixture();
  await f.surfaces.showReminder("First");
  const w = f.windows[0]!;
  let release!: () => void;
  w.gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const work = f.surfaces.showReminder("Second");
  await Promise.resolve();
  f.surfaces.hideNotice();
  release();
  await work;
  NodeAssert.equal(w.shown, 1);
  let release2!: () => void;
  w.gate = new Promise<void>((resolve) => {
    release2 = resolve;
  });
  const next = f.surfaces.showReminder("Third");
  await Promise.resolve();
  f.surfaces.dispose();
  release2();
  await next;
  NodeAssert.equal(w.shown, 1);
  NodeAssert.equal(w.destroyed, true);
});
// The compact call offer is the other clickable card ("Take notes" / "Not now"): it needs the same
// focusable-first-press treatment as the notice, or its buttons can never take a real click - and it was
// left non-focusable when the notice was made focusable.
NodeTest.test("the compact call offer is focusable and takes the first click", async () => {
  const f = fixture(false, undefined, () => ({ x: -10000, y: -10000 }), undefined, true);
  await f.surfaces.showAskToRecord({
    title: "QA test call",
    body: "Call app",
    calendar: false,
  });
  NodeAssert.equal(f.optionsSeen[0]!.focusable, true);
  NodeAssert.equal(f.optionsSeen[0]!.acceptFirstMouse, true);
  NodeAssert.equal(
    f.windows[0]!.focusable.at(-1),
    true,
    "the focusable state is applied, not only requested",
  );
  NodeAssert.equal(f.windows[0]!.focused, 0, "and appearing still does not steal focus");
  NodeAssert.match(decodeURIComponent(f.windows[0]!.loads[0]!), /Take notes/);
  f.surfaces.dispose();
});

NodeTest.test("the focusable notice still never takes focus when it appears", async () => {
  // Making the panel focusable must not turn the card into a focus grabber: it is shown with
  // showInactive() and never focused, so the call app keeps the keyboard while it appears.
  const f = fixture();
  await f.surfaces.showAskToRecord({
    title: "QA test no focus steal",
    body: "Zoom",
    calendar: false,
  });
  NodeAssert.equal(f.optionsSeen[0]!.show, false);
  NodeAssert.equal(f.windows[0]!.shown, 1);
  NodeAssert.equal(f.windows[0]!.focused, 0);
  f.surfaces.dispose();
});

NodeTest.test("the notice window can become key so its buttons take the first click", async () => {
  // A non-focusable macOS panel never receives a mouseDown, which is why "hover works, clicks pass
  // through" reproduced on 0.2.341. The card must be a focusable non-activating panel instead.
  const f = fixture();
  await f.surfaces.showAskToRecord({
    title: "QA test clickable",
    body: "Zoom",
    calendar: false,
  });
  NodeAssert.equal(f.optionsSeen[0]!.focusable, true);
  NodeAssert.equal(f.optionsSeen[0]!.acceptFirstMouse, true);
  NodeAssert.equal(f.windows[0]!.focusable.at(-1), true);
  f.surfaces.dispose();
});

NodeTest.test("end prompt actions and opt-in corner entry with cooldown", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(false, undefined, undefined, undefined, false, {
    displayBounds: () => ({ x: 0, y: 0, width: 1000, height: 800 }),
  });
  await f.surfaces.showEndPrompt("Meeting ended");
  f.windows[0]!.navigate(f.windows[0]!.action("stop"));
  f.windows[0]!.navigate(f.windows[0]!.action("dismiss"));
  NodeAssert.deepEqual(f.calls, ["stop"]);
  NodeAssert.equal(f.windows[0]!.hidden, 1);

  const edge = { x: 2, y: 799 };
  await f.surfaces.sampleCorner(edge);
  NodeAssert.equal(f.windows.length, 1);
  f.surfaces.enableHotCorner(true);
  await f.surfaces.sampleCorner(edge);
  NodeAssert.equal(f.windows.length, 2);
  const corner = f.windows[1]!;
  NodeAssert.deepEqual(corner.bounds, { x: 0, y: 540, width: 260, height: 260 });
  const html = decodeURIComponent(corner.loads.at(-1)!);
  NodeAssert.match(html, /class="corner-panel"/);
  NodeAssert.match(html, /class="corner-body"/);
  NodeAssert.match(html, /corner-action/);
  NodeAssert.match(html, /Start transcribing/);
  await f.surfaces.sampleCorner(edge);
  NodeAssert.equal(corner.shown, 1);
  await f.surfaces.sampleCorner({ x: 900, y: 20 });
  t.mock.timers.tick(220);
  await f.surfaces.sampleCorner(edge);
  NodeAssert.equal(corner.shown, 2);
  f.surfaces.enableHotCorner(false);
  NodeAssert.ok(corner.hidden >= 2);
  f.surfaces.dispose();
});

NodeTest.test("end prompt actions are accepted only once", async () => {
  const f = fixture();
  await f.surfaces.showEndPrompt("Meeting ended");
  f.windows[0]!.navigate(f.windows[0]!.action("stop"));
  f.windows[0]!.navigate(f.windows[0]!.action("dismiss"));
  NodeAssert.deepEqual(f.calls, ["stop"]);
  NodeAssert.equal(f.windows[0]!.hidden, 1);
  f.surfaces.dispose();
});

NodeTest.test(
  "starts one recording from the hot corner and cancels a pending hide on reentry",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let display = { x: 1000, y: -200, width: 1200, height: 950 };
    const f = fixture(false, undefined, undefined, undefined, false, {
      displayBounds: () => display,
    });
    const edge = { x: 1032, y: 717 };
    const outside = { x: 1600, y: 0 };
    await f.surfaces.sampleCorner(edge);
    NodeAssert.equal(f.windows.length, 0);
    f.surfaces.enableHotCorner(true);
    await f.surfaces.sampleCorner({ x: edge.x + 1, y: edge.y });
    NodeAssert.equal(f.windows.length, 0);
    const { sampleCorner } = f.surfaces;
    await sampleCorner(edge);
    const corner = f.windows[0]!;
    NodeAssert.deepEqual(corner.bounds, { x: 1000, y: 490, width: 260, height: 260 });
    NodeAssert.match(decodeURIComponent(corner.loads.at(-1)!), /Start transcribing/);
    await f.surfaces.sampleCorner({ x: 1120, y: 600 });
    t.mock.timers.tick(220);
    NodeAssert.equal(corner.hidden, 0);
    await f.surfaces.sampleCorner(outside);
    t.mock.timers.tick(219);
    NodeAssert.equal(corner.hidden, 0);
    await f.surfaces.sampleCorner(edge);
    t.mock.timers.tick(220);
    NodeAssert.equal(corner.hidden, 0);
    await f.surfaces.sampleCorner(outside);
    t.mock.timers.tick(220);
    NodeAssert.equal(corner.hidden, 1);
    display = { x: 0, y: 0, width: 1000, height: 900 };
    await f.surfaces.sampleCorner({ x: 0, y: 899 });
    NodeAssert.deepEqual(corner.bounds, { x: 0, y: 640, width: 260, height: 260 });
    const start = corner.action("fresh");
    corner.navigate(start);
    corner.navigate(start);
    NodeAssert.deepEqual(f.calls, ["start-fresh"]);
    NodeAssert.equal(corner.hidden, 2);
    await f.surfaces.update({ upcoming: [], recording: true });
    await f.surfaces.sampleCorner({ x: 0, y: 899 });
    NodeAssert.equal(corner.shown, 2);
    f.surfaces.dispose();
  },
);

NodeTest.test("keeps the recording pill compact across capture states", async () => {
  const f = fixture();
  const state = { upcoming: [], recording: false };
  await f.surfaces.update({ ...state, starting: true });
  const dock = f.windows[0]!;
  const markup = () => decodeURIComponent(dock.loads.at(-1)!);
  NodeAssert.match(markup(), /aria-label="Starting…"/);
  NodeAssert.doesNotMatch(markup(), /Stop transcription/);
  await f.surfaces.update({ ...state, recording: true });
  NodeAssert.match(markup(), /aria-label="Transcribing"/);
  NodeAssert.doesNotMatch(markup(), /aria-label="Stop transcription"/);
  f.surfaces.setAppFocused?.(true);
  NodeAssert.ok(dock.hidden > 0);
  f.surfaces.setAppFocused?.(false);
  await f.surfaces.update({ ...state, recording: true, stopping: true });
  NodeAssert.match(markup(), /aria-label="Finishing…"/);
  NodeAssert.doesNotMatch(markup(), /Stop transcription/);
  await f.surfaces.update({ ...state, pendingFinish: true });
  NodeAssert.match(markup(), /aria-label="Finishing needs a retry"/);
  NodeAssert.match(markup(), /class="pill-spinner"/);
  NodeAssert.doesNotMatch(markup(), /Retry finishing|Stop transcription/);
  NodeAssert.equal([...markup().matchAll(/<a /g)].length, 1);
  await f.surfaces.update({ ...state, transcriptionWarning: "Transcription stopped" });
  NodeAssert.match(markup(), /Transcription stopped/);
  NodeAssert.doesNotMatch(markup(), /Stop transcription|aria-label="Transcribing"/);
  f.surfaces.dispose();
});

NodeTest.test(
  "the Nub shows the off-record copy and scopes its actions to the rendered notice",
  async () => {
    const f = fixture();
    const recording = { upcoming: [], recording: true };
    const stopped = { upcoming: [], recording: false };
    try {
      await f.surfaces.update({ ...recording, offRecordRecordingId: "capture" });
      const dock = f.windows[0]!;
      const notes = dock.action("notes");
      NodeAssert.equal([...decodeURIComponent(dock.loads.at(-1)!).matchAll(/<a /g)].length, 1);
      NodeAssert.doesNotMatch(decodeURIComponent(dock.loads.at(-1)!), /Go off the record/);
      dock.navigate(notes.replace(/\/notes$/, "/off-record-request"));
      await f.surfaces.update({
        ...recording,
        offRecord: { kind: "prompt", id: "prompt", keepsAt: 30_000 },
      });
      const notice = f.windows[1]!;
      const markup = () => decodeURIComponent(notice.loads.at(-1)!);
      NodeAssert.match(markup(), /Go off the record\?/);
      NodeAssert.match(markup(), /Keep transcribing/);
      NodeAssert.match(markup(), /Discard and pause/);
      notice.navigate(notice.action("off-record-pause"));
      const stale = notice.action("off-record-keep");
      await f.surfaces.update({ ...stopped, offRecord: { kind: "paused", id: "prompt" } });
      NodeAssert.match(markup(), /Paused, off the record/);
      NodeAssert.match(markup(), /Restart transcribing/);
      NodeAssert.match(markup(), /aria-label="Dismiss"/);
      notice.navigate(stale);
      notice.navigate(notice.action("off-record-dismiss"));
      notice.navigate(notice.action("off-record-resume"));
      NodeAssert.deepEqual(f.calls, [
        "off-record:capture",
        "pause:prompt",
        "dismiss:prompt",
        "resume:prompt",
      ]);
    } finally {
      f.surfaces.dispose();
    }
  },
);

NodeTest.test("destroyed window load rejection during disposal is harmless", async () => {
  const f = fixture();
  await f.surfaces.showReminder("First");
  const w = f.windows[0]!;
  let reject!: (error: Error) => void;
  w.gate = new Promise<void>((_, r) => {
    reject = r;
  });
  let loaded!: () => void;
  const started = new Promise<void>((resolve) => {
    loaded = resolve;
  });
  w.onLoad = loaded;
  const pending = f.surfaces.showReminder("Second");
  await started;
  f.surfaces.dispose();
  reject(new Error("destroyed"));
  await NodeAssert.doesNotReject(pending);
  NodeAssert.equal(w.shown, 1);
});

NodeTest.test("quick chat accepts only one valid prompt and remains background", async () => {
  const f = fixture(true);
  await f.surfaces.update({ upcoming: [], recording: false });
  await f.surfaces.showQuickChat();
  // No idle dock now, so the quick surface is the only floating window.
  NodeAssert.equal(f.optionsSeen[0]!.focusable, true);
  const w = f.windows[0]!;
  NodeAssert.match(decodeURIComponent(w.loads[0]!), /name="prompt"/);
  for (const url of [
    "https://chat?prompt=hello",
    w.chat("x&prompt=y"),
    w.chat("x&extra=y"),
    w.chat("x".repeat(4001)),
    w.chat("%20"),
    "meeting-action://chat/path?prompt=x",
    "meeting-action://user@chat?prompt=x",
  ])
    w.navigate(url);
  NodeAssert.deepEqual(f.calls, []);
  w.navigate(w.chat("Hello+%26+goodbye"));
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  NodeAssert.deepEqual(f.calls, ["Hello & goodbye"]);
  NodeAssert.equal(w.hidden, 1);
  f.revokeOwner();
  w.navigate(w.chat("late"));
  NodeAssert.deepEqual(f.calls, ["Hello & goodbye"]);
});

NodeTest.test("quick chat sits low and centred and renders the dark pill", async () => {
  const f = fixture(true);
  await f.surfaces.showQuickChat();
  const w = f.windows.at(-1)!;
  NodeAssert.deepEqual(w.bounds, { x: 190, y: 680, width: 620, height: 104 });
  const html = decodeURIComponent(w.loads.at(-1)!);
  NodeAssert.match(html, /class="quick-form"/);
  NodeAssert.match(html, /placeholder="Ask anything\.\.\."/);
  NodeAssert.match(html, /aria-label="Send quick chat message"/);
  f.surfaces.dispose();
});

NodeTest.test(
  "quick chat preserves failed prompt and prevents duplicate pending submits",
  async () => {
    let reject!: (error: Error) => void;
    const deferred = new Promise<void>((_, r) => {
      reject = r;
    });
    const f = fixture(() => deferred);
    await f.surfaces.showQuickChat();
    const w = f.windows[0]!;
    w.navigate(w.chat("Save+%3Cthis%3E"));
    w.navigate(w.chat("duplicate"));
    await Promise.resolve();
    NodeAssert.deepEqual(f.calls, ["Save <this>"]);
    NodeAssert.equal(w.hidden, 0);
    let loaded!: () => void;
    const rerendered = new Promise<void>((r) => {
      loaded = r;
    });
    w.onLoad = loaded;
    reject(new Error("private failure"));
    await rerendered;
    const html = decodeURIComponent(w.loads.at(-1)!);
    NodeAssert.match(html, /value="Save &lt;this&gt;"/);
    NodeAssert.match(html, /Could not send/);
    NodeAssert.doesNotMatch(html, /private failure/);
    f.surfaces.dispose();
  },
);
NodeTest.test("pending finish offers retry and blocks recording until cleared", async () => {
  const f = fixture();
  await f.surfaces.update({ upcoming: [], recording: false });
  const oldStart = f.menu().find((x) => x.label === "Start recording new note")!.click!;
  await f.surfaces.update({ upcoming: [], recording: false, pendingFinish: true });
  NodeAssert.equal(f.menu().find((x) => x.label === "Start recording new note")!.enabled, false);
  NodeAssert.ok(!f.menu().some((x) => x.label === "Stop transcription"));
  NodeAssert.match(decodeURIComponent(f.windows[0]!.loads.at(-1)!), /Finishing needs a retry/);
  NodeAssert.match(decodeURIComponent(f.windows[0]!.loads.at(-1)!), /class="pill-spinner"/);
  NodeAssert.doesNotMatch(decodeURIComponent(f.windows[0]!.loads.at(-1)!), /Retry finishing/);
  oldStart();
  f.menu().find((x) => x.label === "Start recording new note")!.click!();
  f.menu().find((x) => x.label === "Retry finishing")!.click!();
  f.windows[0]!.navigate(f.windows[0]!.action("notes"));
  NodeAssert.deepEqual(f.calls, ["stop", "notes"]);
  await f.surfaces.update({ upcoming: [], recording: false });
  NodeAssert.equal(f.menu().find((x) => x.label === "Start recording new note")!.enabled, true);
  NodeAssert.ok(!f.menu().some((x) => x.label === "Retry finishing"));
  oldStart();
  NodeAssert.deepEqual(f.calls, ["stop", "notes", "start"]);
  f.surfaces.dispose();
});

NodeTest.test(
  "replaced and hidden notices cannot dispatch a previous render's action",
  async () => {
    const f = fixture();
    await f.surfaces.showAskToRecord({ title: "QA test call" });
    const notice = f.windows[0]!;
    const old = /href="([^"]+)"/.exec(decodeURIComponent(notice.loads.at(-1)!))![1]!;
    await f.surfaces.showReminder("QA test reminder");
    notice.navigate(old);
    NodeAssert.deepEqual(f.calls, []);
    const current = /href="([^"]+)"/.exec(decodeURIComponent(notice.loads.at(-1)!))![1]!;
    f.surfaces.hideNotice();
    notice.navigate(current);
    NodeAssert.deepEqual(f.calls, []);
    await f.surfaces.update({ upcoming: [], recording: true });
    f.windows.at(-1)!.navigate("meeting-action://start");
    NodeAssert.deepEqual(f.calls, []);
    f.surfaces.dispose();
  },
);

// Retired candidate contract: normal hover is bubbles only, as the real native reference confirms.
// Assertions preserved; new bubble/empty/hover/tray regressions cover the source behavior.
NodeTest.skip(
  "recording rail expands the current live transcript and invalidates old controls on finish",
  async () => {
    const f = fixture();
    const state = {
      upcoming: [],
      recording: true,
      liveNote: {
        title: "QA test call",
        segments: [{ speaker: "Me", content: "<script>private</script>" }],
        phase: "ready" as const,
      },
    };
    await f.surfaces.update(state);
    const dock = f.windows[0]!;
    await f.hover(state);
    await f.surfaces.update(state);
    // Transcript content now lives in its own native panel; keep all content assertions.
    const html = decodeURIComponent(f.windows[1]!.loads.at(-1)!);
    NodeAssert.match(html, /QA test call/);
    NodeAssert.match(html, /&lt;script&gt;private&lt;\/script&gt;/);
    NodeAssert.match(html, /Live transcript/);
    // Both capsule rows open the note; stale navigation stays revoked.
    const old = dock.action("notes");
    await f.surfaces.update({ upcoming: [], recording: false });
    dock.navigate(old);
    NodeAssert.deepEqual(f.calls, []);
    f.surfaces.dispose();
  },
);

// Retired system-notification contract; assertions preserved for history.
NodeTest.skip(
  "native meeting prompt is owner-bound, single-use and withdrawn with its local notice",
  async () => {
    const notices: { title: string; start(): void; closed: number }[] = [];
    const f = fixture(false, {
      show(title, start) {
        const notice = { title, start, closed: 0 };
        notices.push(notice);
        return {
          close() {
            notice.closed++;
          },
        };
      },
    });
    await f.surfaces.showAskToRecord({ title: "QA test first" });
    NodeAssert.equal(notices.length, 1);
    NodeAssert.equal(notices[0]!.title, "QA test first");
    notices[0]!.start();
    notices[0]!.start();
    NodeAssert.deepEqual(f.calls, ["start"]);
    NodeAssert.equal(notices[0]!.closed, 1);
    await f.surfaces.showAskToRecord({ title: "QA test second" });
    const stale = notices[1]!;
    await f.surfaces.showReminder("QA test reminder");
    stale.start();
    NodeAssert.deepEqual(f.calls, ["start"]);
    NodeAssert.equal(stale.closed, 1);
    await f.surfaces.showAskToRecord({ title: "QA test third" });
    f.surfaces.hideNotice();
    notices[2]!.start();
    NodeAssert.deepEqual(f.calls, ["start"]);
    await f.surfaces.showAskToRecord({ title: "QA test fourth" });
    f.revokeOwner();
    notices[3]!.start();
    NodeAssert.deepEqual(f.calls, ["start"]);
    f.surfaces.revoke();
    NodeAssert.equal(notices[3]!.closed, 1);
  },
);

// Retired candidate contract: normal hover is bubbles only, as the real native reference confirms.
// Assertions preserved; new bubble/empty/hover/tray regressions cover the source behavior.
NodeTest.skip("empty live transcript uses the source hint", async () => {
  const f = fixture();
  await f.surfaces.update({ upcoming: [], recording: true });
  await f.hover({ upcoming: [], recording: true });
  await f.surfaces.update({ upcoming: [], recording: true });
  const html = decodeURIComponent(f.windows[1]!.loads.at(-1)!);
  NodeAssert.match(html, /Transcript will appear here/);
  f.surfaces.dispose();
});

NodeTest.test("live transcript refresh preserves the meeting-end decision", async () => {
  const f = fixture();
  await f.surfaces.update({ upcoming: [], recording: true });
  await f.surfaces.showEndPrompt("QA test ended");
  const notice = f.windows.find((w) =>
    decodeURIComponent(w.loads.at(-1)!).includes("QA test ended"),
  )!;
  const finish = notice.action("stop");
  await f.surfaces.update({ upcoming: [], recording: true });
  notice.navigate(finish);
  NodeAssert.deepEqual(f.calls, ["stop"]);
  f.surfaces.dispose();
});

NodeTest.test("notice primary shares the source action button size", async () => {
  const f = fixture();
  await f.surfaces.showAskToRecord({ title: "QA test primary" });
  const html = decodeURIComponent(f.windows[0]!.loads[0]!);
  const start = html.indexOf('class="primary"');
  NodeAssert.ok(start >= 0, "notice primary is present");
  const primary = html.slice(start, html.indexOf("</a>", start));
  NodeAssert.match(primary, /width="24"/);
  NodeAssert.doesNotMatch(primary, /width="20"/);
  // Source notification bundle 1180-1191: no open-app subtitle without a join URI.
  NodeAssert.doesNotMatch(primary, /class="primary-sub"/);
  NodeAssert.match(primary, /Take notes/);
  f.surfaces.dispose();
});

NodeTest.test("notice dismiss button uses the source cross size and shadow", async () => {
  const f = fixture();
  await f.surfaces.showAskToRecord({ title: "QA test dismiss" });
  const html = decodeURIComponent(f.windows[0]!.loads[0]!);
  const start = html.indexOf('class="dismiss"');
  NodeAssert.ok(start >= 0, "notice dismiss is present");
  const dismiss = html.slice(start, html.indexOf("</a>", start));
  NodeAssert.match(dismiss, /width="14"/);
  NodeAssert.doesNotMatch(dismiss, /width="12"/);
  f.surfaces.dispose();
});

NodeTest.test("notice anchors below menu bar and recording pill stays at right edge", async () => {
  const f = fixture();
  await f.surfaces.showAskToRecord({ title: "QA test geometry" });
  NodeAssert.deepEqual(f.windows[0]!.bounds, { x: 592, y: 4, width: 404, height: 90 });
  await f.surfaces.update({ upcoming: [], recording: true });
  NodeAssert.deepEqual(f.windows[1]!.bounds, { x: 958, y: 604, width: 42, height: 70 });
  f.surfaces.dispose();
});

NodeTest.test(
  "notice transparent region forwards mouse input and stops watching on dismissal",
  { skip: "Retired by visible-notice input policy; former polling assertions preserved below" },
  async (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    let point = { x: 700, y: 250 };
    const f = fixture(false, undefined, () => point);
    await f.surfaces.showAskToRecord({ title: "QA test hit region" });
    const w = f.windows[0]!;
    NodeAssert.deepEqual(w.mouseIgnored, [true]);
    point = { x: 700, y: 40 };
    t.mock.timers.tick(50);
    NodeAssert.equal(w.mouseIgnored.at(-1), false);
    point = { x: 700, y: 250 };
    t.mock.timers.tick(50);
    NodeAssert.equal(w.mouseIgnored.at(-1), true);
    f.surfaces.hideNotice();
    const count = w.mouseIgnored.length;
    point = { x: 700, y: 40 };
    t.mock.timers.tick(50);
    NodeAssert.equal(w.mouseIgnored.length, count);
    f.surfaces.dispose();
  },
);
NodeTest.test(
  "inactive notices accept the first click for start and dismissal",
  { skip: "Retired polling sequence; covered by visible-notice input regression" },
  async () => {
    for (const action of ["start", "dismiss"]) {
      const f = fixture(false, undefined, () => ({ x: 700, y: 40 }));
      await f.surfaces.showAskToRecord({
        title: "QA test call",
        body: "Call app",
        calendar: false,
      });
      const notice = f.windows[0]!;
      NodeAssert.equal(f.optionsSeen[0]!.acceptFirstMouse, true);
      // Retired expectation (was `false`): a macOS window that cannot become key never receives the
      // mouseDown, so the card was dead - Steve hit the same dead buttons on the original.
      NodeAssert.equal(f.optionsSeen[0]!.focusable, true);
      NodeAssert.equal(notice.shown, 1);
      // No pointer movement or timer tick is needed when the card appears beneath it.
      NodeAssert.deepEqual(notice.mouseIgnored, [true, false]);
      const url = notice.action(action);
      notice.navigate(url);
      notice.navigate(url);
      NodeAssert.equal(notice.hidden, 1);
      NodeAssert.deepEqual(f.calls, action === "start" ? ["start"] : []);
      f.surfaces.dispose();
    }
  },
);
NodeTest.test("recording dock passes clicks through outside the pill", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let point = { x: 960, y: 624 };
  const f = fixture(false, undefined, () => point);
  await f.surfaces.update({ upcoming: [], recording: true });
  const w = f.windows[0]!;
  NodeAssert.deepEqual(w.mouseIgnored, [true]);
  point = { x: 978, y: 624 };
  t.mock.timers.tick(50);
  NodeAssert.equal(w.mouseIgnored.at(-1), false);
  point = { x: 960, y: 624 };
  t.mock.timers.tick(50);
  NodeAssert.equal(w.mouseIgnored.at(-1), true);
  f.surfaces.update({ upcoming: [], recording: false });
  const count = w.mouseIgnored.length;
  point = { x: 978, y: 624 };
  t.mock.timers.tick(50);
  NodeAssert.equal(w.mouseIgnored.length, count);
  f.surfaces.dispose();
});
NodeTest.test(
  "finish recovery retains Collapse and Open note without a false listening status",
  async () => {
    const f = fixture();
    const state = { upcoming: [], recording: true };
    await f.surfaces.update(state);
    const w = f.windows[0]!;
    await f.hover(state);
    await f.surfaces.update(state);
    await f.surfaces.update({ upcoming: [], recording: false, pendingFinish: true });
    // Recovery content and Open note remain on the separate transcript panel.
    const panel = f.windows[1]!;
    let html = decodeURIComponent(panel.loads.at(-1)!);
    NodeAssert.match(html, /Recording stopped/);
    NodeAssert.doesNotMatch(html, /Listening\. Transcript/);
    NodeAssert.ok(panel.action("notes"));
    panel.navigate(panel.action("transcript"));
    await f.surfaces.update({ upcoming: [], recording: false, pendingFinish: true });
    html = decodeURIComponent(w.loads.at(-1)!);
    NodeAssert.equal([...html.matchAll(/href="[^"]+\/stop"/g)].length, 0);
    NodeAssert.match(html, /class="pill-spinner"/);
    NodeAssert.ok(w.action("notes"));
    await f.surfaces.showAskToRecord({ title: "QA test another call" });
    NodeAssert.equal(f.windows.length, 2);
    f.surfaces.dispose();
  },
);
NodeTest.test(
  "upcoming notice advances at the meeting start and a hidden notice never returns",
  async (t) => {
    const now = Date.UTC(2027, 0, 5, 18);
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now });
    const f = fixture();
    await f.surfaces.showAskToRecord({
      title: "QA test phase",
      phase: "upcoming",
      startsAt: now + 60000,
    });
    NodeAssert.match(decodeURIComponent(f.windows[0]!.loads.at(-1)!), /Starting soon/);
    t.mock.timers.tick(60000);
    for (let i = 0; i < 8; i++) await Promise.resolve();
    NodeAssert.match(decodeURIComponent(f.windows[0]!.loads.at(-1)!), /Meeting detected/);
    await f.surfaces.showAskToRecord({
      title: "QA test hidden",
      phase: "upcoming",
      startsAt: now + 120000,
    });
    f.surfaces.hideNotice();
    const count = f.windows[0]!.loads.length;
    t.mock.timers.tick(60000);
    for (let i = 0; i < 8; i++) await Promise.resolve();
    NodeAssert.equal(f.windows[0]!.loads.length, count);
    f.surfaces.dispose();
  },
);

NodeTest.test("the notice body is the caller's time range, not the phase word", async () => {
  const f = fixture();
  await f.surfaces.showAskToRecord({
    title: "QA test range",
    phase: "upcoming",
    body: "9:30 AM - 10:00 AM",
  });
  const html = decodeURIComponent(f.windows[0]!.loads.at(-1)!);
  NodeAssert.match(html, /9:30 AM - 10:00 AM/);
  await f.surfaces.showAskToRecord({ title: "QA test fallback" });
  NodeAssert.match(decodeURIComponent(f.windows[0]!.loads.at(-1)!), /Meeting detected/);
  f.surfaces.dispose();
});

NodeTest.test(
  "the untitled compact offer displays its prompt heading and app subtitle",
  async () => {
    const f = fixture(false, undefined, undefined, undefined, true);
    try {
      await f.surfaces.showAskToRecord({
        title: "Huddle detected",
        body: "Slack",
        calendar: false,
        callTitle: "",
      });
      const html = decodeURIComponent(f.windows[0]!.loads.at(-1)!);
      NodeAssert.match(html, /class="offer-title"[^>]*>Take notes</);
      NodeAssert.match(html, />Slack</);
    } finally {
      f.surfaces.dispose();
    }
  },
);

NodeTest.test("the notice rail is dashed without a calendar event", async () => {
  const f = fixture();
  await f.surfaces.showAskToRecord({ title: "QA test detected", calendar: false });
  const detected = decodeURIComponent(f.windows[0]!.loads.at(-1)!);
  NodeAssert.match(detected, /class="notice-mark dashed"/);
  NodeAssert.equal(detected.includes("open note"), false);
  await f.surfaces.showAskToRecord({ title: "QA test calendar", calendar: true });
  const html = decodeURIComponent(f.windows[0]!.loads.at(-1)!);
  NodeAssert.match(html, /class="notice-mark"/);
  NodeAssert.equal(html.includes("notice-mark dashed"), false);
  // Source notification bundle 1180-1191: a calendar event alone supplies no join URI.
  NodeAssert.doesNotMatch(html, /class="primary-sub"/);
  f.surfaces.dispose();
});

NodeTest.test(
  "ownership loss during notice measurement tears down an already visible surface",
  async () => {
    const f = fixture(false, undefined, () => ({ x: 0, y: 0 }));
    await f.surfaces.showAskToRecord({ title: "QA test visible" });
    const w = f.windows[0]!;
    let release!: () => void;
    w.measurementGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const work = f.surfaces.showAskToRecord({ title: "QA test replacement" });
    for (let i = 0; i < 16; i++) await Promise.resolve();
    f.revokeOwner();
    release();
    await work;
    NodeAssert.equal(w.destroyed, true);
    NodeAssert.equal(f.destroyed(), 1);
    f.surfaces.dispose();
  },
);
NodeTest.test(
  "an upcoming notice that finishes loading after the start transitions immediately",
  async (t) => {
    const now = Date.UTC(2027, 0, 5, 18);
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now });
    const f = fixture();
    await f.surfaces.showAskToRecord({ title: "QA test first" });
    const w = f.windows[0]!;
    let release!: () => void;
    w.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const work = f.surfaces.showAskToRecord({
      title: "QA test slow render",
      phase: "upcoming",
      startsAt: now + 1000,
    });
    for (let i = 0; i < 8; i++) await Promise.resolve();
    t.mock.timers.tick(2000);
    release();
    await work;
    t.mock.timers.tick(0);
    for (let i = 0; i < 16; i++) await Promise.resolve();
    NodeAssert.match(decodeURIComponent(w.loads.at(-1)!), /Meeting detected/);
    f.surfaces.dispose();
  },
);

NodeTest.test(
  "detected-call offer expires and cannot start recording after its timeout",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const f = fixture();
    await f.surfaces.showAskToRecord({
      title: "Call detected",
      body: "Call app",
      calendar: false,
    });
    const notice = f.windows[0]!;
    const start = notice.action("start");
    t.mock.timers.tick(120_000);
    NodeAssert.equal(notice.hidden, 1);
    notice.navigate(start);
    NodeAssert.deepEqual(f.calls, []);
    f.surfaces.dispose();
  },
);

NodeTest.test(
  "the recording offer reports Not now and its timeout, and a reminder dismissal reports neither",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const compact = fixture(false, undefined, undefined, undefined, true);
    await compact.surfaces.showAskToRecord({ title: "Call", calendar: false });
    compact.windows[0]!.navigate(compact.windows[0]!.action("dismiss"));
    await compact.surfaces.showAskToRecord({ title: "Call", calendar: false });
    t.mock.timers.tick(20_000);
    NodeAssert.deepEqual(compact.closedOffers, ["dismissed", "expired"]);
    compact.surfaces.dispose();

    const f = fixture();
    await f.surfaces.showAskToRecord({
      title: "Call detected",
      body: "Call app",
      calendar: false,
    });
    t.mock.timers.tick(120_000);
    await f.surfaces.showReminder("QA test reminder");
    f.windows[0]!.navigate(f.windows[0]!.action("dismiss"));
    NodeAssert.deepEqual(f.closedOffers, ["expired"]);
    f.surfaces.dispose();
  },
);

NodeTest.test("an invalid calendar timestamp does not expire the offer immediately", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  await f.surfaces.showAskToRecord({
    title: "Meeting",
    startsAt: NaN,
    calendar: true,
  });
  const notice = f.windows[0]!;
  t.mock.timers.tick(1);
  NodeAssert.equal(notice.hidden, 0);
  t.mock.timers.tick(239_999);
  NodeAssert.equal(notice.hidden, 1);
  f.surfaces.dispose();
});
// Retired candidate contract: normal hover is bubbles only, as the real native reference confirms.
// Assertions preserved; new bubble/empty/hover/tray regressions cover the source behavior.
NodeTest.skip(
  "explicit collapse is not reversed by the pointer remaining over the pill",
  async (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
    let point = { x: 978, y: 624 };
    const f = fixture(false, undefined, () => point);
    const state = { upcoming: [], recording: true };
    await f.surfaces.update(state);
    await f.surfaces.update(state);
    const panel = f.windows[1]!;
    panel.navigate(panel.action("transcript"));
    await f.surfaces.update(state);
    const shown = panel.shown;
    t.mock.timers.tick(250);
    NodeAssert.equal(panel.shown, shown);
    point = { x: 100, y: 100 };
    t.mock.timers.tick(50);
    point = { x: 978, y: 624 };
    t.mock.timers.tick(50);
    await f.surfaces.update(state);
    NodeAssert.ok(panel.shown > shown);
    f.surfaces.dispose();
  },
);

NodeTest.test(
  "the recording pill note glyph opens the note without replacing the pill",
  async () => {
    const f = fixture();
    await f.surfaces.update({ upcoming: [], recording: true });
    const pill = f.windows[0]!;
    pill.navigate(pill.action("notes"));
    NodeAssert.deepEqual(f.calls, ["notes"]);
    NodeAssert.equal(f.windows.length, 1);
    NodeAssert.deepEqual(pill.bounds, { x: 958, y: 604, width: 42, height: 70 });
    f.surfaces.dispose();
  },
);

NodeTest.test(
  "pill and transcript geometry use the product display instead of cursor work area",
  async (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
    let displayWidth = 1200;
    let point = { x: 0, y: 0 };
    const f = fixture(
      false,
      undefined,
      () => point,
      () => ({
        bounds: { x: 1000, y: 0, width: displayWidth, height: 1000 },
        workArea: { x: 1000, y: 25, width: displayWidth, height: 975 },
      }),
    );
    const state = { upcoming: [], recording: true };
    await f.surfaces.update(state);
    const pill = f.windows[0]!;
    NodeAssert.deepEqual(pill.bounds, { x: 2158, y: 674, width: 42, height: 70 });
    await f.hover(state);
    await f.surfaces.update(state);
    NodeAssert.deepEqual(f.windows[1]!.bounds, { x: 1862, y: 474, width: 300, height: 350 });
    displayWidth = 1000;
    f.surfaces.refreshGeometry?.();
    NodeAssert.deepEqual(pill.bounds, { x: 1958, y: 674, width: 42, height: 70 });
    NodeAssert.deepEqual(f.windows[1]!.bounds, { x: 1662, y: 474, width: 300, height: 350 });
    point = { x: 1974, y: 690 };
    t.mock.timers.tick(50);
    NodeAssert.equal(pill.mouseIgnored.at(-1), false);
    point = { x: 2174, y: 690 };
    t.mock.timers.tick(50);
    NodeAssert.equal(pill.mouseIgnored.at(-1), true);
    NodeAssert.equal(f.windows.length, 2);
    f.surfaces.dispose();
  },
);

// Retired candidate contract: normal hover is bubbles only, as the real native reference confirms.
// Assertions preserved; new bubble/empty/hover/tray regressions cover the source behavior.
NodeTest.skip(
  "recording capsule leaves Stop in the tray while its note and transcript controls remain",
  async () => {
    const f = fixture();
    await f.surfaces.update({ upcoming: [], recording: true });
    const pill = f.windows[0]!;
    const html = decodeURIComponent(pill.loads.at(-1)!);
    NodeAssert.doesNotMatch(html, /href="[^"]+\/stop"/);
    NodeAssert.doesNotMatch(html, /href="[^"]+\/transcript"/);
    NodeAssert.ok(pill.action("notes"));
    await f.hover({ upcoming: [], recording: true });
    NodeAssert.ok(f.windows[1]!.action("transcript"));
    f.menu().find((entry) => entry.label === "Stop transcription")!.click!();
    NodeAssert.deepEqual(f.calls, ["stop"]);
    f.surfaces.dispose();
  },
);

// Retires "both recording capsule rows open the note without toggling transcript" (which asserted two note
// links in the capsule). Steve's 11-10 08:48 report, item 8, says the capsule has "two buttons cickable vs
// one" and the reference has one; the rows now live inside a single target, so the old count is wrong by
// intent rather than by accident. The rows still open the note, once, through that one target.
NodeTest.test("a hover that opens the transcript says so in the log", async () => {
  // Item 7 of the M5 report: hovering the pill does not open the panel there, and nothing in the log says
  // whether the pointer sampler ever fired or which gate stopped it. This line makes the next run answerable.
  const f = fixture();
  const state = { upcoming: [], recording: true };
  await f.surfaces.update(state);
  NodeAssert.equal(
    f.logLines.some((line) => line.includes("opening the transcript")),
    false,
    "nothing is logged before a pointer is over the pill",
  );
  await f.hover(state);
  await f.surfaces.update(state);
  NodeAssert.ok(
    f.logLines.some((line) => line.includes("opening the transcript")),
    f.logLines.join(" | "),
  );
  f.surfaces.dispose();
});

NodeTest.test(
  "the compact recording pill opens Meeting Notes and contains only its icon and 3-bar audio visualizer",
  async () => {
    const f = fixture();
    await f.surfaces.update({ upcoming: [], recording: true });
    const pill = f.windows[0]!;
    const html = decodeURIComponent(pill.loads.at(-1)!);
    const capsule = /<nav class="recording-pill"[\s\S]*?<\/nav>/.exec(html)?.[0] ?? "";
    const anchors = [...capsule.matchAll(/<a [^>]*href="([^"]+)"[^>]*class="([^"]*)"/g)];
    NodeAssert.equal(f.optionsSeen[0]!.focusable, true);
    NodeAssert.equal(f.windows[0]!.focusable.at(-1), true);
    NodeAssert.equal(f.optionsSeen[0]!.acceptFirstMouse, true);
    NodeAssert.equal(anchors.length, 1);
    NodeAssert.match(anchors[0]![2]!, /pill-target/);
    NodeAssert.ok(anchors[0]![1]!.endsWith("/notes"));
    NodeAssert.match(
      capsule,
      /class="pill-target"[\s\S]*class="pill-note"[\s\S]*class="pill-audio"[\s\S]*class="meter-half"[\s\S]*data-meter-bar/,
    );
    pill.navigate(anchors[0]![1]!);
    NodeAssert.deepEqual(f.calls, ["notes"]);
    NodeAssert.doesNotMatch(capsule, /href="[^"]+\/(?:stop|off-record-request)"/);
    NodeAssert.equal((capsule.match(/class="meter-half"/g) ?? []).length, 2);
    NodeAssert.equal((capsule.match(/data-meter-bar=/g) ?? []).length, 6);
    NodeAssert.equal(f.windows.length, 1);
    f.surfaces.dispose();
  },
);

NodeTest.test(
  "detected calls use the compact offer with no duplicate system notification",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    let native = 0;
    const f = fixture(
      false,
      {
        show() {
          native++;
          return { close() {} };
        },
      },
      undefined,
      undefined,
      true,
    );
    await f.surfaces.showAskToRecord({ title: "QA test event", calendar: false });
    const offer = f.windows[0]!;
    NodeAssert.deepEqual(offer.bounds, { x: 853, y: 604, width: 147, height: 184 });
    const html = decodeURIComponent(offer.loads.at(-1)!);
    NodeAssert.match(html, /class="offer-card/);
    NodeAssert.match(html, /Take notes/);
    NodeAssert.match(html, /Not now/);
    NodeAssert.equal(native, 0);
    const start = offer.action("start");
    t.mock.timers.tick(19_999);
    NodeAssert.equal(offer.hidden, 0);
    t.mock.timers.tick(1);
    NodeAssert.equal(offer.hidden, 1);
    offer.navigate(start);
    NodeAssert.deepEqual(f.calls, []);
    f.surfaces.dispose();
  },
);

NodeTest.test(
  "compact offer pauses its remaining lifetime on hover and dismisses without a note",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
    let point = { x: 0, y: 0 };
    const f = fixture(false, undefined, () => point, undefined, true);
    await f.surfaces.showAskToRecord({ title: "QA test event", calendar: false });
    const offer = f.windows[0]!;
    t.mock.timers.tick(5_000);
    point = { x: offer.bounds!.x + 10, y: offer.bounds!.y + 10 };
    t.mock.timers.tick(50);
    t.mock.timers.tick(30_000);
    NodeAssert.equal(offer.hidden, 0);
    point = { x: 0, y: 0 };
    t.mock.timers.tick(50);
    t.mock.timers.tick(14_900);
    NodeAssert.equal(offer.hidden, 0);
    t.mock.timers.tick(100);
    NodeAssert.equal(offer.hidden, 1);
    // First-show placement uses the new state's width; later resizes retain position.
    const fresh = fixture(false, undefined, undefined, undefined, true);
    await fresh.surfaces.showAskToRecord({ title: "", calendar: false });
    const freshOffer = fresh.windows[0]!;
    NodeAssert.deepEqual(freshOffer.bounds, { x: 877, y: 604, width: 123, height: 152 });
    NodeAssert.match(decodeURIComponent(freshOffer.loads.at(-1)!), />Start</);
    freshOffer.navigate(freshOffer.action("dismiss"));
    NodeAssert.deepEqual(fresh.calls, []);
    NodeAssert.ok(fresh.windows.every((window) => window.hidden > 0));
    fresh.surfaces.dispose();
    NodeAssert.deepEqual(f.calls, []);
    NodeAssert.ok(f.windows.every((window) => window.hidden > 0));
    f.surfaces.dispose();
  },
);

NodeTest.test(
  "calendar notices keep their calendar rail beside the independent call offer",
  async () => {
    const f = fixture(false, undefined, undefined, undefined, true);
    await f.surfaces.showAskToRecord({ title: "Call", calendar: false });
    const offer = f.windows[0]!;
    await f.surfaces.showAskToRecord({ title: "QA test calendar", calendar: true });
    const html = decodeURIComponent(f.windows[1]!.loads.at(-1)!);
    NodeAssert.match(html, /class="notice-mark"/);
    NodeAssert.equal(html.includes("notice-mark dashed"), false);
    // Source notification bundle 1180-1191: a calendar event alone supplies no join URI.
    NodeAssert.doesNotMatch(html, /class="primary-sub"/);
    NodeAssert.equal(offer.hidden, 1);
    f.surfaces.dispose();
  },
);

// Retired unmerged candidate contract: the offer and pill reuse a single physical window.
// Assertions retained; the shared-window consent/recovery regressions replace this model.
NodeTest.skip(
  "offer Start is single-shot and waits for consent time and actual recording before the pill",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const f = fixture(false, undefined, undefined, undefined, true);
    await f.surfaces.showAskToRecord({ title: "QA test event", calendar: false });
    const offer = f.windows[0]!;
    const start = offer.action("start");
    offer.navigate(start);
    offer.navigate(start);
    f.surfaces.hideNotice(true);
    await Promise.resolve();
    await Promise.resolve();
    await f.surfaces.update({ upcoming: [], recording: false });
    NodeAssert.deepEqual(f.calls, ["start"]);
    NodeAssert.match(
      decodeURIComponent(offer.loads.at(-1)!),
      /Always get consent when transcribing others/,
    );
    t.mock.timers.tick(5_000);
    NodeAssert.equal(offer.hidden, 0);
    NodeAssert.equal(f.windows.length, 1);
    await f.surfaces.update({ upcoming: [], recording: true });
    NodeAssert.equal(offer.hidden, 1);
    NodeAssert.equal(f.windows.length, 2);
    const pill = f.windows[1]!;
    NodeAssert.match(decodeURIComponent(pill.loads.at(-1)!), /recording-pill/);
    offer.navigate(start);
    NodeAssert.deepEqual(f.calls, ["start"]);
    f.surfaces.dispose();
  },
);

NodeTest.test("call end and owner loss revoke compact offer controls during loading", async () => {
  const f = fixture(false, undefined, undefined, undefined, true);
  await f.surfaces.showAskToRecord({ title: "QA test event", calendar: false });
  const offer = f.windows[0]!;
  const start = offer.action("start");
  f.surfaces.hideNotice();
  offer.navigate(start);
  NodeAssert.deepEqual(f.calls, []);
  await f.surfaces.showAskToRecord({ title: "New call", calendar: false });
  const current = offer.action("start");
  f.revokeOwner();
  offer.navigate(current);
  NodeAssert.deepEqual(f.calls, []);
  NodeAssert.ok(offer.destroyed);
});

NodeTest.test(
  "failed offer startup clears the consent card without repainting the offer",
  async () => {
    const f = fixture(false, undefined, undefined, undefined, true);
    const identity = { event: { source: "native", platform: "zoom" }, authorize: async () => {} };
    await f.surfaces.showAskToRecord({
      title: "QA event",
      body: "Zoom",
      calendar: false,
      callTitle: "Linked title",
      detectedApp: "us.zoom.xos",
      notice: identity,
    });
    const offer = f.windows[0]!;
    const start = offer.action("start");
    offer.navigate(start);
    await f.surfaces.recordingStartFailed?.(identity);
    NodeAssert.ok(offer.hidden > 0);
    offer.navigate(start);
    NodeAssert.deepEqual(f.calls, ["start"]);
    await f.surfaces.showAskToRecord({
      title: "QA event",
      body: "Zoom",
      calendar: false,
      callTitle: "Linked title",
      detectedApp: "us.zoom.xos",
      notice: identity,
    });
    NodeAssert.match(decodeURIComponent(offer.loads.at(-1)!), /Linked title/);
    offer.navigate(offer.action("dismiss"));
    NodeAssert.strictEqual(f.closedIdentities[0], identity);
    await f.surfaces.showAskToRecord({ title: "New offer", calendar: false });
    offer.navigate(offer.action("start"));
    f.surfaces.hideNotice();
    const count = offer.shown;
    await f.surfaces.recordingStartFailed?.();
    NodeAssert.equal(offer.shown, count);
    f.surfaces.dispose();
  },
);

// Retired unmerged candidate contract: the offer and pill reuse a single physical window.
// Assertions retained; the shared-window consent/recovery regressions replace this model.
NodeTest.skip("startup recovery replaces the consent card with actionable recovery", async () => {
  const f = fixture(false, undefined, undefined, undefined, true);
  await f.surfaces.showAskToRecord({ title: "QA event", calendar: false });
  const offer = f.windows[0]!;
  offer.navigate(offer.action("start"));
  await f.surfaces.update({ upcoming: [], recording: false, pendingFinish: true });
  NodeAssert.ok(offer.hidden > 0);
  NodeAssert.equal(f.windows.length, 2);
  NodeAssert.ok(f.windows[1]!.action("stop"));
  f.surfaces.dispose();
});

NodeTest.test(
  "offer hit testing uses settled layout even during its entrance transform",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
    let point = { x: 0, y: 0 };
    const f = fixture(false, undefined, () => point, undefined, true);
    await f.surfaces.showAskToRecord({ title: "First", calendar: false });
    const offer = f.windows[0]!;
    offer.webContents.executeJavaScript = async (script) =>
      NodeVM.runInNewContext(script, {
        document: {
          querySelector: () => ({
            offsetLeft: 4,
            offsetTop: 3,
            offsetWidth: 96,
            offsetHeight: 116,
            getBoundingClientRect: () => ({ x: 9, y: -3, width: 86, height: 104 }),
          }),
        },
      });
    point = { x: offer.bounds!.x + 99, y: offer.bounds!.y + 118 };
    await f.surfaces.showAskToRecord({ title: "Second", calendar: false });
    NodeAssert.equal(offer.mouseIgnored.at(-1), false);
    const hidden = offer.hidden;
    t.mock.timers.tick(30_000);
    NodeAssert.equal(offer.hidden, hidden);
    f.surfaces.dispose();
  },
);

NodeTest.test("default notice hit region is independent of its slide-in transform", async () => {
  let point = { x: 0, y: 0 };
  const f = fixture(false, undefined, () => point);
  await f.surfaces.showAskToRecord({ title: "First", calendar: true });
  const notice = f.windows[0]!;
  notice.webContents.executeJavaScript = async (script) =>
    NodeVM.runInNewContext(script, {
      document: {
        querySelector: () => ({
          offsetLeft: 12,
          offsetTop: 12,
          offsetWidth: 380,
          offsetHeight: 66,
          getBoundingClientRect: () => ({ x: 392, y: 12, width: 380, height: 66 }),
        }),
      },
    });
  point = { x: notice.bounds!.x + 20, y: notice.bounds!.y + 20 };
  await f.surfaces.showAskToRecord({ title: "Second", calendar: true });
  NodeAssert.equal(notice.mouseIgnored.at(-1), false);
  notice.navigate(notice.action("start"));
  NodeAssert.deepEqual(f.calls, ["start"]);
  f.surfaces.dispose();
});

NodeTest.test(
  "normal transcript hover uses source-aligned bubbles without invented header controls",
  async () => {
    const f = fixture();
    const state = {
      upcoming: [],
      recording: true,
      liveNote: {
        title: "QA test note",
        phase: "ready" as const,
        segments: [
          {
            speaker: null,
            source: "system" as const,
            content: "Other side <script>unsafe</script>",
          },
          { speaker: null, source: "microphone" as const, content: "My response" },
        ],
      },
    };
    await f.surfaces.update(state);
    await f.hover(state);
    const html = decodeURIComponent(f.windows[1]!.loads.at(-1)!);
    NodeAssert.match(html, /bubble-row other/);
    NodeAssert.match(html, /bubble-row self/);
    NodeAssert.match(html, /Other side &lt;script&gt;unsafe&lt;\/script&gt;/);
    NodeAssert.match(html, /My response/);
    NodeAssert.doesNotMatch(html, /<header>|<footer>|class="collapse"/);
    NodeAssert.doesNotMatch(html, /href="[^"]+\/(notes|transcript)"/);
    f.menu().find((entry) => entry.label === "Stop transcription")!.click!();
    NodeAssert.deepEqual(f.calls, ["stop"]);
    f.surfaces.dispose();
  },
);

NodeTest.test("the live transcript renders saved text across an unavailable read", async () => {
  const f = fixture();
  const state = {
    upcoming: [],
    recording: true,
    liveNote: {
      title: "QA test note",
      phase: "unavailable" as const,
      segments: [{ speaker: "Me", content: "Previously saved" }],
    },
  };
  await f.surfaces.update(state);
  await f.hover(state);
  NodeAssert.match(decodeURIComponent(f.windows[1]!.loads.at(-1)!), /Previously saved/);
  f.surfaces.dispose();
});

NodeTest.test("empty normal transcript shows its active source instruction", async () => {
  const f = fixture();
  const state = {
    upcoming: [],
    recording: true,
    liveNote: {
      title: "QA test note",
      phase: "ready" as const,
      segments: [],
    },
  };
  await f.surfaces.update(state);
  await f.hover(state);
  const html = decodeURIComponent(f.windows[1]!.loads.at(-1)!);
  NodeAssert.match(html, /Transcript on…/);
  NodeAssert.match(html, /Try saying/);
  NodeAssert.doesNotMatch(html, /Transcript will appear here/);
  f.surfaces.dispose();
});

NodeTest.test(
  "transcript append follows the bottom but preserves a reader's history position",
  async () => {
    const f = fixture();
    const state = {
      upcoming: [],
      recording: true,
      liveNote: {
        title: "QA test note",
        phase: "ready" as const,
        segments: [{ speaker: null, source: "system" as const, content: "Earlier speech" }],
      },
    };
    await f.surfaces.update(state);
    await f.hover(state);
    await f.surfaces.update(state);
    const panel = f.windows[1]!;
    let viewport = { scrollTop: 10, scrollHeight: 800, clientHeight: 300 };
    panel.webContents.executeJavaScript = async (script) =>
      NodeVM.runInNewContext(script, {
        document: { querySelector: () => viewport },
      });
    panel.onLoad = () => {
      viewport = { scrollTop: 0, scrollHeight: 1000, clientHeight: 300 };
    };
    await f.surfaces.update(state);
    NodeAssert.equal(viewport.scrollTop, 10);
    viewport = { scrollTop: 480, scrollHeight: 800, clientHeight: 300 };
    await f.surfaces.update({
      ...state,
      liveNote: {
        ...state.liveNote,
        segments: [
          ...state.liveNote.segments,
          { speaker: null, source: "system", content: "Newest speech" },
        ],
      },
    });
    NodeAssert.equal(viewport.scrollTop, 1000);
    f.surfaces.dispose();
  },
);

NodeTest.test(
  "keeps the compact consent reminder for five seconds even when capture is ready",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const f = fixture(false, undefined, undefined, undefined, true);
    await f.surfaces.showAskToRecord({ title: "QA event", calendar: false });
    const widget = f.windows[0]!;
    const start = widget.action("start");
    NodeAssert.deepEqual(widget.bounds, { x: 853, y: 604, width: 147, height: 184 });
    widget.navigate(start);
    widget.navigate(start);
    f.surfaces.hideNotice(true);
    t.mock.timers.tick(200);
    NodeAssert.equal(widget.bounds!.width, 147);
    await f.surfaces.update({ upcoming: [], recording: true });
    t.mock.timers.tick(4799);
    NodeAssert.equal(widget.bounds!.width, 147);
    NodeAssert.equal(widget.hidden, 0);
    t.mock.timers.tick(1);
    await f.surfaces.update({ upcoming: [], recording: true });
    NodeAssert.equal(f.windows.length, 1);
    NodeAssert.deepEqual(widget.bounds, { x: 853, y: 604, width: 42, height: 70 });
    NodeAssert.doesNotMatch(
      decodeURIComponent(widget.loads.at(-1)!),
      /aria-label="Stop transcription"/,
    );
    widget.navigate(start);
    NodeAssert.deepEqual(f.calls, ["start"]);
    NodeAssert.deepEqual(f.joinOpens, []);
    widget.navigate(widget.action("notes"));
    NodeAssert.deepEqual(f.calls, ["start", "notes"]);
    await f.surfaces.update({ upcoming: [], recording: false });
    const shown = widget.shown;
    widget.navigate(start);
    NodeAssert.equal(widget.shown, shown);
    NodeAssert.deepEqual(f.calls, ["start", "notes"]);
    f.surfaces.dispose();
  },
);

NodeTest.test(
  "startup recovery keeps the widget window and revokes the offer action",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const f = fixture(false, undefined, undefined, undefined, true);
    await f.surfaces.showAskToRecord({ title: "QA event", calendar: false });
    const widget = f.windows[0]!;
    const start = widget.action("start");
    widget.navigate(start);
    await f.surfaces.update({ upcoming: [], recording: false, pendingFinish: true });
    t.mock.timers.tick(6000);
    NodeAssert.equal(f.windows.length, 1);
    NodeAssert.deepEqual(widget.bounds, { x: 853, y: 604, width: 42, height: 70 });
    NodeAssert.match(decodeURIComponent(widget.loads.at(-1)!), /class="pill-spinner"/);
    widget.navigate(start);
    NodeAssert.deepEqual(f.calls, ["start"]);
    widget.navigate(widget.action("notes"));
    NodeAssert.deepEqual(f.calls, ["start", "notes"]);
    f.surfaces.dispose();
  },
);

NodeTest.test(
  "late offer loading cannot replace the recording state in the shared widget",
  async () => {
    const f = fixture(false, undefined, undefined, undefined, true);
    await f.surfaces.showAskToRecord({ title: "QA event", calendar: false });
    const widget = f.windows[0]!;
    let release!: () => void;
    widget.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const old = f.surfaces.showAskToRecord({ title: "Replacing event", calendar: false });
    for (let i = 0; i < 8; i++) await Promise.resolve();
    widget.gate = undefined;
    await f.surfaces.update({ upcoming: [], recording: true });
    const shown = widget.shown;
    release();
    await old;
    NodeAssert.equal(f.windows.length, 1);
    NodeAssert.equal(widget.shown, shown);
    NodeAssert.match(decodeURIComponent(widget.loads.at(-1)!), /recording-pill/);
    NodeAssert.equal(widget.bounds!.width, 42);
    f.surfaces.dispose();
  },
);

NodeTest.test(
  "an untitled compact offer shows Start and remains in startup until capture is ready",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const f = fixture(false, undefined, undefined, undefined, true);
    await f.surfaces.showAskToRecord({
      title: "Meeting detected",
      calendar: false,
      callTitle: "",
    });
    const widget = f.windows[0]!;
    NodeAssert.match(
      decodeURIComponent(widget.loads.at(-1)!),
      /class="offer-start"[^>]*>Start<\/button>/,
    );
    widget.navigate(widget.action("start"));
    f.surfaces.hideNotice(true);
    await f.surfaces.update({ upcoming: [], recording: false });
    t.mock.timers.tick(6000);
    NodeAssert.equal(widget.bounds!.width, 123);
    NodeAssert.equal(widget.hidden, 0);
    await f.surfaces.update({ upcoming: [], recording: true });
    NodeAssert.equal(f.windows.length, 1);
    NodeAssert.deepEqual(widget.bounds, { x: 877, y: 604, width: 42, height: 70 });
    f.surfaces.dispose();
  },
);

NodeTest.test(
  "call and calendar offers use only the owned window and guard its actions",
  async () => {
    let systemNotices = 0;
    const f = fixture(false, {
      show() {
        systemNotices++;
        return { close() {} };
      },
    });
    await f.surfaces.showAskToRecord({ title: "Call", calendar: false });
    const notice = f.windows[0]!;
    NodeAssert.equal(notice.shown, 1);
    NodeAssert.equal(systemNotices, 0);
    const old = notice.action("start");
    await f.surfaces.showAskToRecord({ title: "Calendar", calendar: true });
    NodeAssert.equal(systemNotices, 0);
    notice.navigate(old);
    NodeAssert.deepEqual(f.calls, []);
    const current = notice.action("start");
    f.revokeOwner();
    notice.navigate(current);
    NodeAssert.deepEqual(f.calls, []);
    f.surfaces.dispose();
  },
);

NodeTest.test("live meter updates the existing recording window without navigation", async () => {
  const f = fixture();
  await f.surfaces.update({ upcoming: [], recording: true });
  const w = f.windows[0]!;
  const loads = w.loads.length;
  f.surfaces.setAudioLevels({
    documentId: "n",
    clientRecordingId: "r",
    microphone: 0.8,
    system: 0.2,
    systemEnabled: true,
    microphoneMuted: false,
    systemMuted: null,
  });
  await Promise.resolve();
  NodeAssert.equal(w.loads.length, loads);
  NodeAssert.ok(
    w.scripts.some((script) => script.includes("data-meter-bar") && script.includes("translateY")),
  );
  const count = w.scripts.length;
  f.revokeOwner();
  f.surfaces.setAudioLevels(null);
  NodeAssert.equal(w.scripts.length, count);
  f.surfaces.dispose();
});

NodeTest.test(
  "the recording pill animates its meter on its own until a live level arrives",
  async (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const f = fixture();
    await f.surfaces.update({ upcoming: [], recording: true });
    const w = f.windows[0]!;
    const frame = (script: string) =>
      script.includes("data-meter-bar") && script.includes("translateY");
    // The render writes the first frame itself; the source keeps animating every 200 ms while the
    // mic level is unavailable (nub chunk 470-495), so three static dots are not the real state.
    NodeAssert.ok(w.scripts.some(frame));
    const first = w.scripts.length;
    t.mock.timers.tick(200);
    await Promise.resolve();
    NodeAssert.ok(w.scripts.length > first);
    // A live level takes over and the fallback animation stops writing.
    f.surfaces.setAudioLevels({
      documentId: "n",
      clientRecordingId: "r",
      microphone: 0.8,
      system: 0.2,
      systemEnabled: true,
      microphoneMuted: false,
      systemMuted: null,
    });
    await Promise.resolve();
    const withLevel = w.scripts.length;
    NodeAssert.ok(w.scripts.some(frame));
    t.mock.timers.tick(600);
    await Promise.resolve();
    NodeAssert.equal(w.scripts.length, withLevel);
    f.surfaces.dispose();
  },
);

NodeTest.test("meter silence turns warning colored and clear restores minimum", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 100000 });
  const f = fixture();
  await f.surfaces.update({ upcoming: [], recording: true });
  const w = f.windows[0]!;
  const silent = {
    documentId: "n",
    clientRecordingId: "r",
    microphone: 0,
    system: 0,
    systemEnabled: false,
    microphoneMuted: null,
    systemMuted: null,
  };
  f.surfaces.setAudioLevels(silent);
  t.mock.timers.tick(3001);
  f.surfaces.setAudioLevels(silent);
  NodeAssert.match(w.scripts.at(-1)!, /#BD4A30/);
  // A cleared stream no longer paints the minimum offsets and stops: it starts the meter's own animation
  // (nub 470-495), so a capture channel that stops reporting cannot leave a frozen bar row on screen.
  const beforeClear = w.scripts.length;
  f.surfaces.setAudioLevels(null);
  NodeAssert.ok(w.scripts.length > beforeClear, "clearing hands the meter its own animation");
  NodeAssert.doesNotMatch(w.scripts.at(-1)!, /#BD4A30/, "and the warning colour is gone");
  f.surfaces.setAudioLevels(silent);
  NodeAssert.match(w.scripts.at(-1)!, /#74bd00/);
  f.surfaces.dispose();
});

NodeTest.test(
  "meter script animates mirrored 3-bar visualizer only for its rendered version",
  async () => {
    const f = fixture();
    await f.surfaces.update({ upcoming: [], recording: true });
    const w = f.windows[0]!;
    const html = decodeURIComponent(w.loads.at(-1)!);
    NodeAssert.equal((html.match(/data-meter-bar=/g) ?? []).length, 6);
    f.surfaces.setAudioLevels({
      documentId: "n",
      clientRecordingId: "r",
      microphone: 0.8,
      system: 0.2,
      systemEnabled: true,
      microphoneMuted: false,
      systemMuted: null,
    });
    const script = w.scripts.at(-1)!;
    const bars = Array.from({ length: 6 }, () => ({
      style: { transform: "", backgroundColor: "" },
    }));
    const doc = { body: { dataset: { meterVersion: "dock:1" } }, querySelectorAll: () => bars };
    NodeVM.runInNewContext(script, { document: doc });
    NodeAssert.ok(bars.every((bar) => bar.style.transform.startsWith("translateY(")));
    NodeAssert.deepEqual(
      bars.slice(0, 3).map((bar) => bar.style.transform),
      bars.slice(3, 6).map((bar) => bar.style.transform),
    );
    const before = bars.map((bar) => bar.style.transform);
    doc.body.dataset.meterVersion = "dock:999";
    NodeVM.runInNewContext(script, { document: doc });
    NodeAssert.deepEqual(
      bars.map((bar) => bar.style.transform),
      before,
    );
    f.surfaces.dispose();
  },
);

NodeTest.test("consent indicator animates only during the current consent window", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  const f = fixture(false, undefined, undefined, undefined, true);
  await f.surfaces.showAskToRecord({ title: "Event", calendar: false });
  const w = f.windows[0]!;
  w.navigate(w.action("start"));
  for (let i = 0; i < 32; i++) await Promise.resolve();
  const html = decodeURIComponent(w.loads.at(-1)!);
  NodeAssert.equal((html.match(/data-consent-bar=/g) ?? []).length, 6);
  const meterScripts = () => w.scripts.filter((script) => script.includes("data-consent-bar"));
  NodeAssert.equal(meterScripts().length, 1);
  t.mock.timers.tick(200);
  NodeAssert.equal(meterScripts().length, 2);
  const script = meterScripts().at(-1)!;
  const bars = Array.from({ length: 6 }, () => ({ style: { transform: "" } }));
  const doc = { body: { dataset: { meterVersion: "offer:999" } }, querySelectorAll: () => bars };
  NodeVM.runInNewContext(script, { document: doc });
  NodeAssert.ok(bars.every((bar) => bar.style.transform === ""));
  doc.body.dataset.meterVersion = /data-meter-version="([^"]+)"/.exec(html)![1]!;
  NodeVM.runInNewContext(script, { document: doc });
  NodeAssert.ok(bars.every((bar) => /^translateY\([3-8]px\)$/.test(bar.style.transform)));
  NodeAssert.deepEqual(
    bars.slice(0, 3).map((bar) => bar.style.transform),
    bars.slice(3).map((bar) => bar.style.transform),
  );
  f.surfaces.hideNotice();
  const count = meterScripts().length;
  t.mock.timers.tick(1000);
  NodeAssert.equal(meterScripts().length, count);
  f.surfaces.dispose();
});

NodeTest.test("consent animation stops on recording transition and owner revocation", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  for (const end of ["recording", "revoke", "owner-loss", "failure"] as const) {
    const f = fixture(false, undefined, undefined, undefined, true);
    await f.surfaces.showAskToRecord({ title: "Event", calendar: false });
    const w = f.windows[0]!;
    w.navigate(w.action("start"));
    for (let i = 0; i < 32; i++) await Promise.resolve();
    if (end === "recording") {
      await f.surfaces.update({ upcoming: [], recording: true });
      t.mock.timers.tick(5000);
      for (let i = 0; i < 32; i++) await Promise.resolve();
    } else if (end === "failure") await f.surfaces.recordingStartFailed?.();
    else if (end === "owner-loss") f.revokeOwner();
    else f.surfaces.revoke();
    const count = w.scripts.filter((script) => script.includes("data-consent-bar")).length;
    t.mock.timers.tick(400);
    NodeAssert.equal(
      w.scripts.filter((script) => script.includes("data-consent-bar")).length,
      count,
      end,
    );
    f.surfaces.dispose();
  }
});

NodeTest.test(
  "consent updates the current offer document without another navigation",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
    const f = fixture(false, undefined, undefined, undefined, true);
    await f.surfaces.showAskToRecord({ title: "Event", calendar: false });
    const w = f.windows[0]!;
    const initialHtml = decodeURIComponent(w.loads.at(-1)!);
    NodeAssert.match(initialHtml, /class="offer-consent"[^>]*inert=""[^>]*aria-hidden="true"/);
    const initialVersion = /data-meter-version="([^"]+)"/.exec(initialHtml)![1]!;
    const details = { inert: false, setAttribute() {} };
    const consent = { inert: true, setAttribute() {} };
    const classes = new Set<string>();
    const doc = {
      body: { dataset: { meterVersion: initialVersion } },
      querySelector: (selector: string) =>
        selector === ".offer-card"
          ? { classList: { add: (value: string) => classes.add(value) } }
          : selector === ".offer-details"
            ? details
            : consent,
    };
    const execute = w.webContents.executeJavaScript;
    let transition = "";
    w.webContents.executeJavaScript = async (script: string) => {
      if (!script.includes("const consentCard =")) return execute(script);
      transition = script;
      return NodeVM.runInNewContext(script, { document: doc });
    };
    const start = w.action("start");
    w.navigate(start);
    w.navigate(start);
    for (let i = 0; i < 40; i++) await Promise.resolve();
    NodeAssert.equal(w.loads.length, 1);
    NodeAssert.ok(classes.has("consenting"));
    NodeAssert.equal(details.inert, true);
    NodeAssert.equal(consent.inert, false);
    NodeAssert.notEqual(doc.body.dataset.meterVersion, initialVersion);
    NodeAssert.deepEqual(f.calls, ["start"]);
    classes.clear();
    NodeAssert.equal(NodeVM.runInNewContext(transition, { document: doc }), false);
    NodeAssert.equal(classes.size, 0);
    doc.body.dataset.meterVersion = "dock:999";
    NodeAssert.equal(NodeVM.runInNewContext(transition, { document: doc }), false);
    NodeAssert.equal(classes.size, 0);
    f.surfaces.dispose();
  },
);

NodeTest.test("late consent mutation completion cannot revive a revoked widget", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  const f = fixture(false, undefined, undefined, undefined, true);
  await f.surfaces.showAskToRecord({ title: "Event", calendar: false });
  const w = f.windows[0]!;
  const execute = w.webContents.executeJavaScript;
  let release!: (value: boolean) => void;
  const gate = new Promise<boolean>((resolve) => {
    release = resolve;
  });
  let entered = false;
  w.webContents.executeJavaScript = async (script: string) => {
    if (!script.includes("const consentCard =")) return execute(script);
    entered = true;
    return gate;
  };
  w.navigate(w.action("start"));
  for (let i = 0; i < 20; i++) await Promise.resolve();
  NodeAssert.equal(entered, true);
  f.revokeOwner();
  release(true);
  for (let i = 0; i < 40; i++) await Promise.resolve();
  t.mock.timers.tick(1000);
  NodeAssert.equal(w.loads.length, 1);
  NodeAssert.equal(w.destroyed, true);
  NodeAssert.equal(
    w.scripts.some((script) => script.includes("data-consent-bar")),
    false,
  );
  f.surfaces.dispose();
});

NodeTest.test("floating cards report pointer entry before the cursor poll", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000 });
  for (const kind of ["offer", "dock", "notice"] as const) {
    const f = fixture(false, undefined, undefined, undefined, kind === "offer", {
      canAutoStartOffer: () => true,
    });
    if (kind === "dock") await f.surfaces.update({ upcoming: [], recording: true });
    else
      await f.surfaces.showAskToRecord({
        title: "QA test call",
        body: "Call app",
        calendar: false,
        notice: { event: { source: "native", platform: "zoom" }, authorize: async () => {} },
        autoStart: kind === "notice",
      });
    const w = f.windows[0]!;
    const script = w.scripts.filter((value) => value.includes("reportFloatingHover")).at(-1);
    NodeAssert.ok(script, `${kind} must install the renderer pointer bridge`);
    const reports: boolean[] = [];
    const listeners = new Map<string, () => void>();
    let hovered = false;
    const card = {
      isConnected: true,
      matches: () => hovered,
      addEventListener: (name: string, fn: () => void) => listeners.set(name, fn),
      removeEventListener: (name: string) => listeners.delete(name),
    };
    const initialVersion = /data-meter-version="([^"]+)"/.exec(
      decodeURIComponent(w.loads.at(-1)!),
    )![1]!;
    const body = { dataset: { meterVersion: initialVersion } };
    const pageListeners = new Map<string, () => void>();
    const selectors = {
      offer: ".offer-card",
      dock: ".recording-pill,.recording-panel",
      notice: ".notice-card",
    };
    const document = {
      body,
      querySelector: (selector: string) => (selector === selectors[kind] ? card : null),
    };
    const context = {
      document,
      window: {
        desktopBridge: {
          native: {
            reportFloatingHover: (inside: boolean) => {
              reports.push(inside);
              if (kind === "notice") {
                w.setIgnoreMouseEvents(!inside);
                w.emit("floating-hover", inside);
                NodeAssert.equal(w.mouseIgnored.at(-1), false);
              }
            },
          },
        },
        addEventListener: (name: string, fn: () => void) => pageListeners.set(name, fn),
        removeEventListener: (name: string) => pageListeners.delete(name),
      },
    };
    NodeAssert.equal(NodeVM.runInNewContext(script, context), true);
    NodeAssert.deepEqual(reports, [false]);
    if (kind === "notice") t.mock.timers.tick(4_000);
    hovered = true;
    listeners.get("pointerenter")!();
    NodeAssert.equal(reports.at(-1), true);
    if (kind === "notice") {
      t.mock.timers.tick(20_000);
      NodeAssert.deepEqual(f.calls, []);
    }
    hovered = false;
    listeners.get("pointerleave")!();
    NodeAssert.equal(reports.at(-1), false);
    if (kind === "notice") {
      t.mock.timers.tick(13_823);
      NodeAssert.deepEqual(f.calls, []);
      t.mock.timers.tick(1);
      NodeAssert.deepEqual(f.calls, ["start"]);
      f.surfaces.dispose();
      continue;
    }
    // A retained consent document installs again without accumulating callbacks.
    NodeAssert.equal(NodeVM.runInNewContext(script, context), true);
    NodeAssert.equal(listeners.size, 2);
    hovered = true;
    NodeAssert.equal(reports.at(-1), false);
    listeners.get("pointerenter")!();
    NodeAssert.equal(reports.at(-1), true);
    const beforeStale = reports.length;
    body.dataset.meterVersion = `${kind}:stale`;
    listeners.get("pointerleave")!();
    NodeAssert.equal(reports.length, beforeStale);
    NodeAssert.equal(NodeVM.runInNewContext(script, context), false);
    body.dataset.meterVersion = initialVersion;
    card.isConnected = false;
    listeners.get("pointerenter")!();
    NodeAssert.equal(reports.length, beforeStale);
    card.isConnected = true;
    pageListeners.get("pagehide")!();
    NodeAssert.equal(reports.at(-1), false);
    NodeAssert.equal(listeners.size, 0);
    NodeAssert.equal(pageListeners.size, 0);
    NodeAssert.equal(NodeVM.runInNewContext(script, { document, window: {} }), false);
    f.surfaces.dispose();
  }
});

NodeTest.test("visible notices accept input without a cursor poll or hover preload", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  for (const mode of [{}, { noCursor: true }, { backgroundProof: true }]) {
    for (const action of ["start", "dismiss", "notes"]) {
      const f = fixture(false, undefined, () => ({ x: -10000, y: -10000 }), undefined, false, mode);
      if (action === "notes") await f.surfaces.showReminder("QA test call");
      else
        await f.surfaces.showAskToRecord({
          title: "QA test call",
          body: "Call app",
          calendar: false,
        });
      const notice = f.windows[0]!;
      NodeAssert.equal(f.optionsSeen[0]!.acceptFirstMouse, true);
      // Retired expectation (was `false`): a macOS window that cannot become key never receives the
      // mouseDown, so the card was dead - Steve hit the same dead buttons on the original.
      NodeAssert.equal(f.optionsSeen[0]!.focusable, true);
      NodeAssert.deepEqual(notice.mouseIgnored, [false]);
      t.mock.timers.tick(250);
      NodeAssert.deepEqual(notice.mouseIgnored, [false]);
      NodeAssert.equal(
        notice.scripts.some((script) => script.includes("reportFloatingHover")),
        false,
      );
      const url = notice.action(action);
      notice.navigate(url);
      if (action !== "notes") notice.navigate(url);
      NodeAssert.equal(
        notice.hidden,
        (mode.backgroundProof ? 1 : 0) + (action === "notes" ? 0 : 1),
      );
      NodeAssert.deepEqual(
        f.calls,
        action === "start" ? ["start"] : action === "notes" ? ["notes"] : [],
      );
      f.surfaces.dispose();
    }
  }
});

NodeTest.test("the notice action is the source's 48 px segmented button", () => {
  // The real notice card measures 380x66 pt inside its 404x104 window: 8 px card padding top and
  // bottom, and a 48 px action row above them (chunk 1119-1210, the disclosure segment is `h-12`).
  // At the previous 40 px the whole card came out 58.5 pt, visibly shorter than the real one.
  NodeAssert.match(surfaceStyles, /\.notice-card \.primary\{min-height:48px;border-radius:12px;/);
});

/** The primary control's label, read off the anchor itself so a stray match elsewhere cannot pass it. */
/** The disclosure menu's rows, in document order, from a rendered notice document. */
function menuLabels(html: string): string[] {
  const menu = /<div class="notice-menu">([\s\S]*?)<\/div><\/div>/.exec(html)?.[1] ?? "";
  return [...menu.matchAll(/<button type="submit">([^<]+)<\/button>/g)].map((m) => m[1]!);
}
const tick = async () => {
  for (let i = 0; i < 4; i++) await Promise.resolve();
};
function noticePrimary(html: string): string {
  return /<a[^>]*class="primary"[^>]*aria-label="([^"]*)"/.exec(html)?.[1] ?? "";
}

NodeTest.test(
  "the ask notice labels its action the way the source does, and never a status word",
  async () => {
    // The original's notice has one label rule: "Join <conference>" when the event carries a join
    // link, otherwise "Take notes" (notification chunk 986 and 2228). "Start recording" appears
    // nowhere in that chunk, so it was our invention and is gone.
    const f = fixture();
    await f.surfaces.showAskToRecord({
      title: "QA notice label",
      body: "Zoom",
      calendar: true,
    });
    const html = f.windows[0]!.loads.map((url) => decodeURIComponent(url)).join("\n");
    NodeAssert.equal(noticePrimary(html), "Take notes");
    NodeAssert.doesNotMatch(html, /Start recording/);
    f.surfaces.dispose();
  },
);

NodeTest.test("a failed inactivity notice load retries the same outcome", async () => {
  const f = fixture();
  try {
    await f.surfaces.showReminder("Previous reminder");
    const notice = f.windows[0]!;
    notice.failLoad = true;
    const stopped = { upcoming: [], recording: false, inactivityStop: { id: "one", minutes: 15 } };
    await NodeAssert.rejects(f.surfaces.update(stopped), /Load failed/);
    notice.failLoad = false;
    await f.surfaces.update({ ...stopped });
    notice.navigate(notice.action("inactivity-resume"));
    NodeAssert.deepEqual(f.calls, ["resume:one"]);
  } finally {
    f.surfaces.dispose();
  }
});

NodeTest.test(
  "a later offer replaces the inactivity card across updates and outcome expiry",
  async () => {
    for (const { calendar, compact } of [
      { calendar: true, compact: true },
      { calendar: false, compact: true },
      { calendar: false, compact: false },
    ]) {
      const f = fixture(false, undefined, undefined, undefined, compact);
      try {
        const stopped = {
          upcoming: [],
          recording: false,
          inactivityStop: { id: "one", minutes: 15 },
        };
        await f.surfaces.update(stopped);
        const toast = f.windows[0]!;
        const staleResume = toast.action("inactivity-resume");
        await f.surfaces.showAskToRecord({
          title: "Next meeting",
          calendar,
          callTitle: "Next meeting",
        });
        const offer = f.windows.at(-1)!;
        NodeAssert.match(decodeURIComponent(offer.loads.at(-1)!), /Next meeting/);
        const start = offer.action("start");
        await f.surfaces.update({ ...stopped });
        await f.surfaces.update({ upcoming: [], recording: false });
        toast.navigate(staleResume);
        offer.navigate(start);
        NodeAssert.deepEqual(f.calls, ["start"]);
      } finally {
        f.surfaces.dispose();
      }
    }
  },
);

NodeTest.test("the ask notice joins the meeting app when the event has a join link", async () => {
  const f = fixture();
  await f.surfaces.showAskToRecord({
    title: "QA notice label",
    body: "Zoom",
    calendar: true,
    joinApp: "Zoom",
    joinUrl: "https://example.com/qa-meeting",
  });
  const html = f.windows[0]!.loads.map((url) => decodeURIComponent(url)).join("\n");
  NodeAssert.equal(noticePrimary(html), "Join Zoom");
  f.surfaces.dispose();
});

NodeTest.test(
  "the hover transcript card fills its window with the original's 4 pt edge gap",
  () => {
    // The original's transcript card keeps a 4 pt gap to its window edge (676x700 px capture at DPR 2,
    // card y8-691 beside its pill). At our previous 8 px the card would have come out 8 pt smaller.
    NodeAssert.match(surfaceStyles, /body\.dock\.expanded\{padding:4px\}/);
  },
);

NodeTest.test(
  "the first hover transcript render does not read a document the window does not have yet",
  async () => {
    // The transcript render reads the bubble viewport's scroll position before it loads, to keep a live
    // reader's place. On the first hover the window has just been created and has no document, and Electron
    // never answers a script for a window like that - so the render waited forever and the panel never
    // painted. The read now happens only for a window that already carries our transcript document.
    const f = fixture(false, undefined, undefined, undefined, false, {
      documentlessJavaScriptNeverSettles: true,
    });
    const state = { upcoming: [], recording: true };
    await f.surfaces.update(state);
    await f.hover(state);
    await f.surfaces.update(state);
    NodeAssert.equal(f.windows.length, 2, "the hover panel window is created");
    const panel = f.windows[1]!;
    // Without the guard this is 0: the render never gets past the pre-load read.
    NodeAssert.ok(panel.loads.length >= 1, "and it gets its document on the first hover");
    NodeAssert.match(decodeURIComponent(panel.loads[0]!), /bubble-viewport/);
    NodeAssert.ok(panel.shown >= 1, "and it is shown");
    f.surfaces.dispose();
  },
);

NodeTest.test(
  "pressing Start draws the recording pill before the note and the capture exist",
  async () => {
    // Creating the note and starting capture are network and session work that takes seconds; the press has
    // to answer in under 100 ms, so the pill is drawn from the press itself and the real state lands over it.
    const f = fixture();
    await f.surfaces.showAskToRecord({
      title: "QA start feedback",
      body: "Zoom",
      calendar: true,
    });
    const notice = f.windows[0]!;
    notice.navigate(notice.action("start"));
    // The pill renders from the press; the load and pointer work still take a few turns of the loop.
    for (let i = 0; i < 80; i++) await Promise.resolve();
    const dock = f.windows.find((w) => w !== notice);
    NodeAssert.ok(dock, "the pill window is created from the press");
    NodeAssert.equal(dock.shown, 1, "and it is shown without waiting for a state update");
    NodeAssert.deepEqual(
      { width: dock.bounds?.width, height: dock.bounds?.height },
      { width: 42, height: 70 },
      "it is the recording pill, not another card",
    );
    NodeAssert.match(decodeURIComponent(dock.loads.at(-1)!), /Starting/);
    NodeAssert.deepEqual(f.calls, ["start"], "the real start still runs exactly once");
    f.surfaces.dispose();
  },
);

NodeTest.test("a start that fails takes the optimistic pill back down", async () => {
  const f = fixture();
  await f.surfaces.showAskToRecord({
    title: "QA start rollback",
    body: "Zoom",
    calendar: true,
  });
  const notice = f.windows[0]!;
  notice.navigate(notice.action("start"));
  for (let i = 0; i < 80; i++) await Promise.resolve();
  const dock = f.windows.find((w) => w !== notice)!;
  NodeAssert.equal(dock.shown, 1);
  await f.surfaces.recordingStartFailed?.();
  NodeAssert.ok(dock.hidden > 0, "the pill is gone: it never recorded");
  f.surfaces.dispose();
});

NodeTest.test("the pill keeps breathing when the audio level stream goes quiet", async (t) => {
  // A producer that stops reporting must not leave the meter frozen mid-call: the reference animates it on its
  // own whenever it has no gain to draw (nub 470-495), and a stale level is exactly that case.
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const f = fixture();
  await f.surfaces.update({ upcoming: [], recording: true });
  const dock = f.windows[0]!;
  f.surfaces.setAudioLevels!({
    documentId: "qa-note",
    clientRecordingId: "11111111-1111-4111-8111-111111111111",
    microphone: 0.4,
    system: 0,
    systemEnabled: true,
    microphoneMuted: false,
    systemMuted: null,
  });
  const written = dock.scripts.length;
  t.mock.timers.tick(2000);
  for (let i = 0; i < 8; i++) await Promise.resolve();
  NodeAssert.ok(
    dock.scripts.length > written,
    "the meter keeps moving once the level stream stops",
  );
  f.surfaces.dispose();
});

NodeTest.test("the transcript bubbles carry the source's own type and bubble box", () => {
  // nub transcript rows (7.907 nub bundle `_o`): `flex flex-col px-2.5 text-sm`, `ps-4`/`pe-4` by side,
  // `pt-1.5` first, `pt-3` on a new speaker, `pt-1` otherwise; the bubble is `rounded-xl px-2 py-1
  // leading-snug` on `bg-fill-soft` (others) or `bg-fill-accent-highlight` (You). text-sm is 13px.
  NodeAssert.match(
    surfaceStyles,
    /\.bubble-row\{[^}]*padding:4px 16px 0 10px[^}]*font-size:13px;line-height:16px/,
  );
  NodeAssert.match(surfaceStyles, /\.bubble-row\.turn\{padding-top:12px\}/);
  NodeAssert.match(surfaceStyles, /\.bubble-row:first-child\{padding-top:6px\}/);
  NodeAssert.match(surfaceStyles, /\.bubble-row:last-child\{padding-bottom:6px\}/);
  NodeAssert.match(
    surfaceStyles,
    /\.speech-bubble\{[^}]*border-radius:12px;padding:4px 8px;line-height:1\.375;background:#ffffff0f/,
  );
  NodeAssert.match(surfaceStyles, /\.self \.speech-bubble\{background:#788c1533\}/);
  NodeAssert.match(surfaceStyles, /\.self \.bubble-speaker\{color:#788c15\}/);
});

NodeTest.test(
  "the notice's join control opens the meeting link before the note starts",
  async () => {
    // The original's notice `click` case opens the join URI and only then creates the document
    // (main index.js 162786-162800). Ours started the note and never opened the meeting, which is the
    // "clicking the widget to join doesn't launch the meeting" bug.
    const f = fixture();
    const token = "https://us02web.zoom.us/j/1234567890?pwd=private-join-token";
    await f.surfaces.showAskToRecord({
      title: "QA join",
      body: "Zoom",
      calendar: true,
      joinApp: "Zoom",
      joinUrl: token,
    });
    const notice = f.windows[0]!;
    NodeAssert.match(decodeURIComponent(notice.loads.at(-1)!), /Join Zoom/);
    notice.navigate(notice.action("start"));
    NodeAssert.deepEqual(f.joinOpens, [token], "the meeting link is opened");
    NodeAssert.deepEqual(f.calls, ["start"], "and the note starts exactly once");
    // The log names the host only: a join link can carry a meeting token.
    NodeAssert.deepEqual(f.logLines, ["notice: opening the meeting link (us02web.zoom.us)"]);
    NodeAssert.equal(
      f.logLines.some((line) => line.includes("private-join-token")),
      false,
      "the join token never reaches the log",
    );
    f.surfaces.dispose();
  },
);

NodeTest.test(
  "the notice's disclosure menu carries the original's rows, in its order",
  async () => {
    const f = fixture();
    await f.surfaces.showAskToRecord({
      title: "QA menu",
      body: "Zoom",
      calendar: true,
      joinApp: "Zoom",
      joinUrl: "https://example.com/qa-meeting",
    });
    const html = decodeURIComponent(f.windows[0]!.loads.at(-1)!);
    NodeAssert.match(html, /class="notice-action-group"/);
    NodeAssert.match(html, /class="notice-toggle"/);
    NodeAssert.match(html, /class="notice-menu"/);
    NodeAssert.match(html, /class="notice-backdrop"/);
    NodeAssert.match(html, /data-menu="closed"/);
    // A calendar notice has no detected app, so there is nothing to silence.
    NodeAssert.deepEqual(menuLabels(html), [
      "Join Meeting",
      "Open Meeting Notes",
      "Change Notification Settings",
    ]);
    NodeAssert.equal(html.includes("Turn off notifications for"), false);
    f.surfaces.dispose();
  },
);

NodeTest.test("a detected notice offers to silence the app that triggered it", async () => {
  const f = fixture();
  await f.surfaces.showAskToRecord({
    title: "QA detected menu",
    body: "Zoom",
    calendar: false,
    callTitle: "QA standup",
    detectedApp: "us.zoom.xos",
  });
  const html = decodeURIComponent(f.windows[0]!.loads.at(-1)!);
  NodeAssert.deepEqual(menuLabels(html), [
    "Open Meeting Notes",
    "Turn off notifications for Zoom",
    "Change Notification Settings",
  ]);
  const notice = f.windows[0]!;
  notice.navigate(notice.action("mute"));
  NodeAssert.deepEqual(f.calls, ["mute:us.zoom.xos"]);
  NodeAssert.equal(notice.hidden, 1, "the notice goes away with the app it silences");
  f.surfaces.dispose();
});

NodeTest.test(
  "the menu opens over the live document and grows the window instead of reloading",
  async () => {
    const f = fixture();
    await f.surfaces.showAskToRecord({
      title: "QA menu size",
      body: "Zoom",
      calendar: true,
    });
    const notice = f.windows[0]!;
    const loads = notice.loads.length;
    const closed = notice.bounds!.height;
    notice.navigate(notice.action("menu"));
    await tick();
    NodeAssert.equal(notice.loads.length, loads, "the document is patched, not reloaded");
    NodeAssert.ok(
      notice.scripts.some((script) => script.includes('stack.dataset.menu = "open"')),
      "the live page was told to open",
    );
    NodeAssert.equal(
      notice.bounds!.height,
      66 + 96 + 6 + 24,
      "the window grows to card + menu + 24",
    );
    notice.navigate(notice.action("menu"));
    await tick();
    NodeAssert.equal(notice.bounds!.height, closed, "closing restores the card height");
    NodeAssert.equal(
      notice.bounds!.y,
      4,
      "the card keeps its top edge while the window grows down",
    );
    f.surfaces.dispose();
  },
);

NodeTest.test("menu Open leaves the reminder actionable until recording can start", async () => {
  const f = fixture();
  await f.surfaces.showAskToRecord({
    title: "QA menu rows",
    body: "Zoom",
    calendar: true,
    joinApp: "Zoom",
    joinUrl: "https://example.com/qa-meeting-row",
  });
  const notice = f.windows[0]!;
  notice.navigate(notice.action("open"));
  NodeAssert.deepEqual(f.calls, ["open-recording"]);
  NodeAssert.deepEqual(f.joinOpens, []);
  NodeAssert.equal(notice.hidden, 0);
  notice.navigate(notice.action("open"));
  NodeAssert.deepEqual(f.calls, ["open-recording", "open-recording"]);
  f.surfaces.dispose();
});

NodeTest.test("each menu row dispatches the action it names and the notice closes", async () => {
  const f = fixture();
  await f.surfaces.showAskToRecord({
    title: "QA menu rows",
    body: "Zoom",
    calendar: true,
    joinApp: "Zoom",
    joinUrl: "https://example.com/qa-meeting-row",
  });
  const notice = f.windows[0]!;
  notice.navigate(notice.action("open"));
  NodeAssert.deepEqual(f.calls, ["open-recording"]);
  f.surfaces.dispose();

  const g = fixture();
  await g.surfaces.showAskToRecord({
    title: "QA menu rows",
    body: "Zoom",
    calendar: true,
    joinApp: "Zoom",
    joinUrl: "https://example.com/qa-meeting-row",
  });
  const joined = g.windows[0]!;
  joined.navigate(joined.action("join"));
  NodeAssert.deepEqual(g.joinOpens, ["https://example.com/qa-meeting-row"]);
  NodeAssert.deepEqual(g.calls, [], "joining from the menu does not also start a note");
  NodeAssert.equal(joined.hidden, 1);
  g.surfaces.dispose();

  const h = fixture();
  await h.surfaces.showAskToRecord({
    title: "QA menu rows",
    body: "Zoom",
    calendar: true,
  });
  const settings = h.windows[0]!;
  settings.navigate(settings.action("settings"));
  NodeAssert.equal(settings.hidden, 1);
  NodeAssert.deepEqual(h.calls, ["notification-settings"]);
  NodeAssert.deepEqual(h.joinOpens, []);
  NodeAssert.deepEqual(h.closedOffers, ["dismissed"]);
  h.surfaces.dispose();
});

NodeTest.test("a notice without a join link opens no link", async () => {
  const f = fixture();
  await f.surfaces.showAskToRecord({
    title: "QA no join",
    body: "Zoom",
    calendar: true,
  });
  const notice = f.windows[0]!;
  notice.navigate(notice.action("start"));
  NodeAssert.deepEqual(f.joinOpens, []);
  NodeAssert.deepEqual(f.calls, ["start"]);
  f.surfaces.dispose();
});

NodeTest.test(
  "a notice for a meeting seconds away lives until four minutes after it starts",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    const f = fixture();
    await f.surfaces.showAskToRecord({
      title: "QA test soon",
      phase: "upcoming",
      startsAt: 1_000_000 + 30_000,
      body: "12:00 PM - 12:30 PM",
      calendar: true,
    });
    const notice = f.windows[0]!;
    NodeAssert.equal(notice.hidden, 0);
    t.mock.timers.tick(268_000);
    await Promise.resolve();
    NodeAssert.equal(notice.hidden, 0, "still showing 4m28s after it appeared");
    t.mock.timers.tick(3_000);
    await Promise.resolve();
    NodeAssert.equal(notice.hidden, 1, "hidden four minutes after the start");
    f.surfaces.dispose();
  },
);

NodeTest.test("a scheduled notice expires at the helper deadline", async (t) => {
  const now = 1_000_000;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now });
  const f = fixture();
  try {
    for (const lifetime of [240_000, 30_000]) {
      const offer: DetectionNotice = {
        event: { source: "calendar", hideAt: now + lifetime },
        authorize: async () => {},
      };
      t.mock.timers.setTime(now);
      await f.surfaces.showAskToRecord({
        title: "Planning",
        phase: "upcoming",
        startsAt: now + 58_000,
        body: "12:00 PM - 12:30 PM",
        calendar: true,
        notice: offer,
      });
      t.mock.timers.tick(lifetime - 1);
      NodeAssert.equal(f.closedIdentities.includes(offer), false);
      t.mock.timers.tick(1);
      NodeAssert.equal(f.closedIdentities.at(-1), offer);
    }
  } finally {
    f.surfaces.dispose();
  }
});

NodeTest.test("a scheduled notice cannot appear after expiring during document load", async (t) => {
  const now = 1_000_000;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now });
  const f = fixture();
  const loading = Promise.withResolvers<void>();
  try {
    await f.surfaces.showAskToRecord({
      title: "First",
      phase: "started",
      startsAt: now,
      body: "First call",
      calendar: true,
    });
    const notice = f.windows[0]!;
    const shown = notice.shown;
    notice.gate = loading.promise;
    const offer = {
      event: { source: "calendar", hideAt: now + 1000 },
      authorize: async () => {},
    };
    const render = f.surfaces.showAskToRecord({
      title: "Planning",
      phase: "started",
      startsAt: now,
      body: "Call",
      calendar: true,
      notice: offer,
    });
    t.mock.timers.tick(1000);
    loading.resolve();
    await render;
    NodeAssert.equal(notice.shown, shown);
    NodeAssert.deepEqual(f.closedIdentities, [offer]);
  } finally {
    loading.resolve();
    f.surfaces.dispose();
  }
});

NodeTest.test(
  "the pill goes away while the app window is focused, and the recording keeps going",
  async () => {
    // The reference hides the floating pill when its primary window is focused, mid-recording included
    // (main index.js 166041-166043; Uk() there is the offer, the assistant and the off-record prompt -
    // not the recording). The recording is unaffected: only the widget goes away, and it returns when
    // the window loses focus.
    const f = fixture();
    await f.surfaces.update({ upcoming: [], recording: true });
    const pill = f.windows[0]!;
    NodeAssert.equal(pill.hidden, 0, "the pill is up while recording");
    await f.surfaces.setAppFocused!(true);
    NodeAssert.ok(pill.hidden >= 1, "focusing the app window hides the pill");
    const shownWhileFocused = pill.shown;
    await f.surfaces.update({ upcoming: [], recording: true });
    NodeAssert.equal(pill.shown, shownWhileFocused, "a state update does not put it back on top");
    await f.surfaces.setAppFocused!(false);
    await f.surfaces.update({ upcoming: [], recording: true });
    NodeAssert.ok(
      pill.shown > shownWhileFocused,
      "once the window blurs, the recording surface renders again",
    );
    f.surfaces.dispose();
  },
);

const morphScripts = (w: { scripts: string[] }) =>
  w.scripts.filter((script) => script.includes("data-surface-morph"));
const morphPayload = (script: string) =>
  JSON.parse(/next = (\{.*\});\n/.exec(script)![1]!) as {
    className: string;
    version: string;
    html: string;
  };

NodeTest.test(
  "a state change patches the live recording pill instead of reloading it",
  async () => {
    const f = fixture();
    await f.surfaces.update({ upcoming: [], recording: true });
    const dock = f.windows[0]!;
    NodeAssert.equal(dock.loads.length, 1);
    dock.morphAccepts = true;
    await f.surfaces.update({
      upcoming: [],
      recording: true,
      liveNote: { id: "n1", title: "Weekly sync" },
    } as never);
    NodeAssert.equal(dock.loads.length, 1, "the page that is up is patched, not navigated again");
    const patch = morphScripts(dock).at(-1);
    NodeAssert.ok(patch, "the second render asks the page to patch itself");
    const body = morphPayload(patch);
    NodeAssert.match(body.className, /^dock/);
    // The pill shows no title, so the visible difference is the version its links carry.
    NodeAssert.notEqual(body.version, "dock:1");
    // The patch carries the new version's action links, and a click on one reaches the host.
    const href = /href="(meeting-action:\/\/dock\/\d+\/notes)"/.exec(body.html)?.[1];
    NodeAssert.ok(href, "the patched markup keeps its action links");
    NodeAssert.ok(patch.includes(JSON.stringify(`dock:${/\/dock\/(\d+)\//.exec(href)![1]}`)));
    const before = f.calls.length;
    dock.navigate(href);
    NodeAssert.equal(f.calls.length, before + 1, "the patched version's link reaches the host");
    f.surfaces.dispose();
  },
);

NodeTest.test("a page that no longer carries the last document gets a fresh load", async () => {
  const f = fixture();
  await f.surfaces.update({ upcoming: [], recording: true });
  const dock = f.windows[0]!;
  dock.morphAccepts = false; // the live page answers "not the document you think it is"
  await f.surfaces.update({
    upcoming: [],
    recording: true,
    liveNote: { id: "n1", title: "Weekly sync" },
  } as never);
  NodeAssert.equal(morphScripts(dock).length, 1, "the patch was tried once");
  NodeAssert.equal(dock.loads.length, 2, "and a refused patch falls back to loading the document");
  NodeAssert.notEqual(dock.loads[1], dock.loads[0], "the fallback document is the new version");
  f.surfaces.dispose();
});

NodeTest.test(
  "a pill that was hidden comes back as a fresh document so its entrance plays",
  async () => {
    const f = fixture();
    await f.surfaces.update({ upcoming: [], recording: true });
    const dock = f.windows[0]!;
    dock.morphAccepts = true;
    await f.surfaces.update({ upcoming: [], recording: false });
    const patchesBefore = morphScripts(dock).length;
    await f.surfaces.update({ upcoming: [], recording: true });
    NodeAssert.equal(
      morphScripts(dock).length,
      patchesBefore,
      "no patch is aimed at a hidden page",
    );
    NodeAssert.equal(dock.loads.length, 2, "showing it again loads a new document");
    f.surfaces.dispose();
  },
);

NodeTest.test("surfaces other than the pill and its transcript always reload", async () => {
  const f = fixture(false, undefined, undefined, undefined, true);
  await f.surfaces.showAskToRecord({
    title: "QA test call",
    body: "Call app",
    calendar: false,
  });
  const offer = f.windows[0]!;
  offer.morphAccepts = true;
  await f.surfaces.showAskToRecord({
    title: "QA test call",
    body: "Call app",
    calendar: false,
  });
  NodeAssert.equal(morphScripts(offer).length, 0);
  NodeAssert.ok(offer.loads.length >= 2);
  f.surfaces.dispose();
});

NodeTest.test(
  "the compact recording pill matches Granola 34x61 capsule and 3-bar visualizer",
  async () => {
    NodeAssert.match(surfaceStyles, /\.recording-pill\{position:relative;height:61px;width:34px;/);
    NodeAssert.match(
      surfaceStyles,
      /\.recording-pill \.pill-note,\.recording-pill \.pill-audio\{display:flex;width:100%;height:30px;/,
    );
    NodeAssert.match(
      surfaceStyles,
      /\.meter-half\{display:flex;width:12px;height:10px;justify-content:space-between;gap:3px;overflow:hidden\}/,
    );
    NodeAssert.match(
      surfaceStyles,
      /\.meter-half i\{display:block;width:2px;height:16px;flex:none;border-radius:9999px;/,
    );
    const f = fixture();
    await f.surfaces.update({ upcoming: [], recording: true });
    const html = decodeURIComponent(f.windows[0]!.loads[0]!);
    const capsule = /<nav class="recording-pill"[\s\S]*?<\/nav>/.exec(html)?.[0] ?? "";
    NodeAssert.match(capsule, /class="pill-note"[\s\S]*class="pill-audio"/);
    NodeAssert.equal((capsule.match(/data-meter-bar=/g) ?? []).length, 6);
    NodeAssert.doesNotMatch(
      capsule,
      /pill-action|\b(?:Stop|Pause|New Note|Quick Chat|Retry finishing)\b/,
    );
    f.surfaces.dispose();
  },
);

NodeTest.test(
  "the hover transcript panel scales in from its bottom corner on the dock's side",
  () => {
    // Source: scale .98 to 1 with opacity over 100 ms, origin-bottom-right when the dock is on the right.
    NodeAssert.match(
      surfaceStyles,
      /body\.transcript \.recording-panel\{transform-origin:100% 100%\}/,
    );
    NodeAssert.match(
      surfaceStyles,
      /@keyframes transcript-in\{from\{transform:scale\(\.98\);opacity:0\}to\{transform:scale\(1\);opacity:1\}\}/,
    );
  },
);

NodeTest.test("the compact recording target hovers with the original's inset rounded fill", () => {
  // The original's pill target paints its hover on `before:inset-[3px] before:rounded-full`; the
  // measured capture shows a #3c3c3c (white 10%) inner pill 2.5 pt inside the outer edge on every
  // side, not an edge-to-edge fill.
  NodeAssert.match(
    surfaceStyles,
    /\.recording-pill a::before\{[^}]*inset:1\.5px 2\.5px 0[^}]*border-radius:9999px/,
  );
  NodeAssert.match(surfaceStyles, /\.recording-pill a:hover::before\{background:#ffffff1a\}/);
  // Its rim is a `--default-border-width` (0.5 px) stroke: one device pixel at 2x. A 0.5 px CSS
  // border rounds up to a full pixel, so the rim must be an inset shadow, not a border.
  NodeAssert.match(
    surfaceStyles,
    /\.recording-pill\{[^}]*border:0;[^}]*box-shadow:inset 0 0 0 \.5px rgba\(114,114,110,\.95\)/,
  );
});

NodeTest.test("notice waits for the meeting launch and ignores duplicate presses", async () => {
  let finish!: () => void;
  const launched = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const f = fixture(false, undefined, undefined, undefined, false, {}, () => launched);
  try {
    await f.surfaces.showAskToRecord({
      title: "QA launch",
      body: "Call",
      calendar: true,
      joinApp: "Call",
      joinUrl: "https://meeting.example/test",
    });
    const notice = f.windows[0]!;
    const action = notice.action("start");
    notice.navigate(action);
    notice.navigate(action);
    NodeAssert.deepEqual(f.calls, [], "notes must wait for launch completion");
    NodeAssert.equal(f.joinOpens.length, 1, "pending launch is single flight");
    finish();
    await launched;
    NodeAssert.deepEqual(f.calls, ["start"]);
  } finally {
    f.surfaces.dispose();
  }
});

NodeTest.test(
  "a manual launch keeps an opted-in detected offer from auto-starting in flight",
  async (t) => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000 });
    const launched = Promise.withResolvers<void>();
    const f = fixture(
      false,
      undefined,
      undefined,
      undefined,
      false,
      { noCursor: true, canAutoStartOffer: () => true },
      () => launched.promise,
    );
    const url = "https://meeting.example/test";
    try {
      await f.surfaces.showAskToRecord({
        title: "Detected call",
        calendar: false,
        joinUrl: url,
        notice: { event: { source: "native", platform: "zoom" }, authorize: async () => {} },
        autoStart: true,
      });
      const notice = f.windows[0]!;
      notice.navigate(notice.action("start"));
      await flushSurfaceActions();
      t.mock.timers.tick(20_000);
      NodeAssert.deepEqual(f.joinOpens, [url]);
      NodeAssert.deepEqual(f.calls, []);
      launched.resolve();
      await flushSurfaceActions();
      NodeAssert.deepEqual(f.calls, ["start"]);
    } finally {
      f.surfaces.dispose();
    }
  },
);

NodeTest.test("the calendar reminder body shares the primary join action", async (t) => {
  const now = 1_000_000;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now });
  const launched = Promise.withResolvers<void>();
  const f = fixture(false, undefined, undefined, undefined, false, {}, () => launched.promise);
  try {
    await f.surfaces.showAskToRecord({
      title: "Planning",
      phase: "upcoming",
      startsAt: now + 1000,
      body: "12:00 PM - 12:30 PM",
      calendar: true,
      joinApp: "Meet",
      joinUrl: "https://meet.google.com/abc-defg-hij",
    });
    const notice = f.windows[0]!;
    const html = decodeURIComponent(notice.loads.at(-1)!);
    const copy = /<a[^>]*class="notice-copy"[^>]*>/.exec(html)?.[0];
    const bodyAction = / href="([^"]+)"/.exec(copy ?? "")?.[1];
    NodeAssert.equal(bodyAction, notice.action("start"));
    notice.navigate(bodyAction!);
    notice.navigate(notice.action("start"));
    notice.navigate(notice.action("join"));
    notice.navigate(notice.action("open"));
    NodeAssert.deepEqual(f.joinOpens, ["https://meet.google.com/abc-defg-hij"]);
    NodeAssert.deepEqual(f.calls, []);
    t.mock.timers.tick(1000);
    launched.resolve();
    await launched.promise;
    NodeAssert.deepEqual(f.calls, ["start"]);
  } finally {
    f.surfaces.dispose();
  }
});

NodeTest.test("join-only can retry a failed launch and never starts recording", async () => {
  const attempts = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  let next = 0;
  const f = fixture(
    false,
    undefined,
    undefined,
    undefined,
    false,
    {},
    () => attempts[next++]!.promise,
  );
  try {
    const url = "https://meet.google.com/abc-defg-hij";
    await f.surfaces.showAskToRecord({
      title: "Planning",
      phase: "started",
      body: "Call",
      calendar: true,
      joinApp: "Meet",
      joinUrl: url,
    });
    const notice = f.windows[0]!;
    const join = notice.action("join");
    notice.navigate(join);
    notice.navigate(join);
    attempts[0]!.reject(new Error("Launch rejected"));
    await attempts[0]!.promise.catch(() => {});
    NodeAssert.deepEqual(f.joinOpens, [url]);
    NodeAssert.equal(notice.hidden, 0);
    notice.navigate(join);
    attempts[1]!.resolve();
    await attempts[1]!.promise;
    NodeAssert.deepEqual(f.joinOpens, [url, url]);
    NodeAssert.deepEqual(f.calls, []);
    NodeAssert.equal(notice.hidden, 1);
    NodeAssert.deepEqual(f.closedOffers, ["dismissed"]);
  } finally {
    f.surfaces.dispose();
  }
});

NodeTest.test("a rejected meeting launch does not start notes and allows retry", async () => {
  let attempt = 0;
  let settled!: Promise<void>;
  const f = fixture(false, undefined, undefined, undefined, false, {}, () => {
    settled =
      ++attempt === 1 ? Promise.reject(new Error("private launch detail")) : Promise.resolve();
    return settled;
  });
  try {
    await f.surfaces.showAskToRecord({
      title: "QA retry",
      body: "Call",
      calendar: true,
      joinApp: "Call",
      joinUrl: "https://meeting.example/test",
    });
    const notice = f.windows[0]!;
    notice.navigate(notice.action("start"));
    await settled.catch(() => {});
    NodeAssert.deepEqual(f.calls, []);
    NodeAssert.equal(
      f.logLines.some((line) => line.includes("private launch detail")),
      false,
    );
    notice.navigate(notice.action("start"));
    await settled;
    NodeAssert.deepEqual(f.calls, ["start"]);
  } finally {
    f.surfaces.dispose();
  }
});

NodeTest.test("late launch completion cannot start notes after owner loss", async () => {
  let finish!: () => void;
  const launched = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const f = fixture(false, undefined, undefined, undefined, false, {}, () => launched);
  try {
    await f.surfaces.showAskToRecord({
      title: "QA owner",
      body: "Call",
      calendar: true,
      joinApp: "Call",
      joinUrl: "https://meeting.example/test",
    });
    const notice = f.windows[0]!;
    notice.navigate(notice.action("start"));
    f.revokeOwner();
    finish();
    await launched;
    NodeAssert.deepEqual(f.calls, []);
  } finally {
    f.surfaces.dispose();
  }
});

NodeTest.test("late app icon cannot invalidate an in-flight Join capability", async () => {
  let releaseIcon!: (icon: string) => void;
  let releaseLaunch!: () => void;
  const icon = new Promise<string>((resolve) => {
    releaseIcon = resolve;
  });
  const launch = new Promise<void>((resolve) => {
    releaseLaunch = resolve;
  });
  const f = fixture(
    false,
    undefined,
    undefined,
    undefined,
    false,
    { readMeetingAppIcon: async () => icon },
    async () => launch,
  );
  try {
    await f.surfaces.showAskToRecord({
      title: "QA test join",
      calendar: true,
      joinApp: "Meeting",
      joinUrl: "https://meeting.example/qa",
      detectedApp: "meeting",
    });
    const notice = f.windows[0]!;
    notice.navigate(notice.action("start"));
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    const loads = notice.loads.length;
    releaseIcon("data:image/png;base64,AAAA");
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    NodeAssert.equal(notice.loads.length, loads, "icon must preserve the live action version");
    const script = notice.scripts.find((value) => value.includes("data-notice-icon"));
    NodeAssert.ok(script, "icon patches its own slot in the existing document");
    let installed = false;
    NodeVM.runInNewContext(script, {
      document: {
        body: { dataset: { meterVersion: "notice:1" } },
        querySelector: () => ({
          replaceChildren() {
            installed = true;
          },
        }),
        createElement: () => ({ style: {} }),
      },
    });
    NodeAssert.equal(installed, true, "the guarded DOM patch executes");
    releaseLaunch();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    NodeAssert.deepEqual(f.calls, ["start"], "notes start after the actual launch completes");
  } finally {
    f.surfaces.dispose();
  }
});
NodeTest.test("late icon from a replaced meeting never patches the new notice", async () => {
  let release!: (icon: string) => void;
  const pending = new Promise<string>((resolve) => {
    release = resolve;
  });
  const f = fixture(false, undefined, undefined, undefined, false, {
    readMeetingAppIcon: async () => pending,
  });
  try {
    await f.surfaces.showAskToRecord({
      title: "QA test old",
      calendar: true,
      joinApp: "Meeting",
      joinUrl: "https://meeting.example/qa",
      detectedApp: "meeting",
    });
    await f.surfaces.showReminder("QA test reminder");
    release("data:image/png;base64,AAAA");
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    NodeAssert.equal(
      f.windows[0]!.scripts.some((s) => s.includes("data-notice-icon")),
      false,
    );
    NodeAssert.doesNotMatch(decodeURIComponent(f.windows[0]!.loads.at(-1)!), /<img/);
  } finally {
    f.surfaces.dispose();
  }
});

NodeTest.test(
  "compact offer form submissions retain action authority and expire after dismissal",
  async () => {
    const f = fixture(false, undefined, undefined, undefined, true);
    try {
      await f.surfaces.showAskToRecord({ title: "", calendar: false });
      const offer = f.windows[0]!;
      const start = offer.action("start");
      const dismiss = offer.action("dismiss");
      offer.navigate(start + "?unexpected=value");
      NodeAssert.deepEqual(f.calls, []);
      const hidden = offer.hidden;
      offer.navigate(dismiss + "?");
      NodeAssert.equal(offer.hidden, hidden + 1);
      offer.navigate(start + "?");
      NodeAssert.deepEqual(f.calls, []);
      await f.surfaces.showAskToRecord({ title: "", calendar: false });
      offer.navigate(start + "?");
      NodeAssert.deepEqual(f.calls, []);
      const currentStart = offer.action("start") + "?";
      offer.navigate(currentStart);
      offer.navigate(currentStart);
      NodeAssert.deepEqual(f.calls, ["start"]);
    } finally {
      f.surfaces.dispose();
    }
  },
);

NodeTest.test("mutes the triggering browser from the compact offer menu", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const f = fixture(false, undefined, undefined, undefined, true);
  try {
    await f.surfaces.showAskToRecord({
      title: "Meeting detected",
      body: "Chrome",
      calendar: false,
      callTitle: "",
      joinApp: "Meet",
      joinUrl: "https://meet.google.com/abc-defg-hij",
      detectedApp: "com.google.Chrome",
    });
    const offer = f.windows[0]!;
    const toggle = offer.action("menu");
    offer.navigate(toggle.replace(/\/menu$/, "/mute"));
    NodeAssert.deepEqual(f.calls, []);
    offer.navigate(toggle + "?");
    for (let step = 0; step < 20; step++) await Promise.resolve();
    NodeAssert.match(decodeURIComponent(offer.loads.at(-1)!), /Turn off notifications for Chrome/);
    t.mock.timers.tick(20_001);
    NodeAssert.deepEqual(f.closedOffers, []);
    const mute = offer.action("mute");
    offer.navigate(mute + "?");
    offer.navigate(mute + "?");
    NodeAssert.deepEqual(f.calls, ["mute:com.google.Chrome"]);
    NodeAssert.deepEqual(f.closedOffers, ["muted"]);
  } finally {
    f.surfaces.dispose();
  }
});

NodeTest.test(
  "an unrelated calendar reminder stays visible beside an active recording",
  async () => {
    const f = fixture();
    try {
      const recording = { upcoming: [], recording: true };
      await f.surfaces.update(recording);
      await f.surfaces.showAskToRecord({
        title: "Next meeting",
        calendar: true,
        callTitle: "",
        joinApp: "Meet",
        joinUrl: "https://meet.google.com/abc-defg-hij",
      });
      const notice = f.windows.find((window) =>
        decodeURIComponent(window.loads.at(-1) ?? "").includes("Next meeting"),
      )!;
      const hidden = notice.hidden;
      await f.surfaces.update(recording);
      NodeAssert.equal(notice.hidden, hidden);
      const html = decodeURIComponent(notice.loads.at(-1)!);
      NodeAssert.match(html, /aria-disabled="true" class="primary"/);
      const start = /data-offer-start="([^"]+)"/.exec(html)![1]!;
      notice.navigate(start);
      NodeAssert.deepEqual(f.joinOpens, []);
      NodeAssert.deepEqual(f.calls, []);
    } finally {
      f.surfaces.dispose();
    }
  },
);

NodeTest.test(
  "the quiet-call warning and the auto-stop toast carry the original's copy",
  async () => {
    // 3f46a989…:4840-4912 - title "Are you still there?", body picked by whether an auto-stop is
    // configured, actions "I'm still here" / "Stop transcribing"; the toast after an auto-stop reads
    // "Transcription stopped after N minutes of inactivity" with "Dismiss" / "Resume"
    // (90616dbf…:301140-301160).
    const f = fixture();
    await f.surfaces.update({
      upcoming: [],
      recording: true,
      inactivityWarning: { autoStopAt: 1_120_000 },
    });
    const warned = f.windows.find((w) =>
      decodeURIComponent(w.loads.at(-1) ?? "").includes("still there"),
    );
    NodeAssert.ok(warned, "the warning is rendered");
    NodeAssert.match(decodeURIComponent(warned.loads.at(-1)!), /Are you still there\?/);
    NodeAssert.match(
      decodeURIComponent(warned.loads.at(-1)!),
      />I&#x27;m still here<.*>Stop transcribing</,
    );
    warned.navigate(warned.action("inactivity-keep"));
    warned.navigate(warned.action("inactivity-stop"));
    NodeAssert.deepEqual(f.calls, ["keep", "idle-warning-stop"]);
    const staleKeep = warned.action("inactivity-keep");
    await f.surfaces.update({ upcoming: [], recording: true });
    warned.navigate(staleKeep);
    NodeAssert.deepEqual(f.calls, ["keep", "idle-warning-stop"]);
    f.surfaces.dispose();

    const g = fixture();
    await g.surfaces.update({
      upcoming: [],
      recording: true,
      inactivityStop: { id: "stopped", minutes: 2 },
    });
    const stopped = g.windows.find((w) =>
      decodeURIComponent(w.loads.at(-1) ?? "").includes("minutes of inactivity"),
    );
    NodeAssert.ok(stopped, "the auto-stop toast is rendered");
    NodeAssert.match(decodeURIComponent(stopped.loads.at(-1)!), />Dismiss<.*>Resume</);
    stopped.navigate(stopped.action("inactivity-resume"));
    stopped.navigate(stopped.action("inactivity-dismiss"));
    NodeAssert.deepEqual(g.calls, ["resume:stopped", "dismiss:stopped"]);
    g.surfaces.dispose();
  },
);

NodeTest.test(
  "an error during a live recording keeps the pill, with the warning badge",
  async () => {
    // The original never hides the nub for an error: the pill stays with `face: working` and a `!` badge
    // (nub 6025-6033 badge classes, 6959-6972 spinner, 8345-8346 the state the badge is keyed on).
    const f = fixture();
    await f.surfaces.update({ upcoming: [], recording: true });
    const pill = f.windows[0]!;
    const hiddenBefore = pill.hidden;
    await f.surfaces.update({
      upcoming: [],
      recording: false,
      transcriptionWarning: "Transcription is retrying",
    });
    NodeAssert.equal(pill.hidden, hiddenBefore, "the pill is not hidden by the error");
    const html = decodeURIComponent(pill.loads.at(-1)!);
    NodeAssert.match(html, /transcription-warning/);
    NodeAssert.match(html, />!</);
    NodeAssert.match(html, /role="img" aria-label="Transcription is retrying"/);
    NodeAssert.match(html, /title="Transcription is retrying"/);
    f.surfaces.dispose();
  },
);

NodeTest.test("the warning badge stays inside the 42x70 dock window", async () => {
  // Steve 11/10: the yellow `!` was clipped by the dock window's top-right edge. The badge is
  // 18 px at -4/-4 of the pill (nub 6025-6033), and the pill sits in the window's 4 px body
  // padding, so the overhang must anchor to the pill and fit inside that inset.
  const inset = /body\.dock\{padding:(\d+)px\}/.exec(surfaceStyles)?.[1];
  NodeAssert.equal(inset, "4", "the dock body keeps the window's 4 px inset");
  const pad = Number(inset);
  NodeAssert.match(
    surfaceStyles,
    /\.recording-pill\{position:relative;/,
    "the badge must anchor to the pill, not to the window viewport",
  );
  const badge = /\.transcription-warning\{([^}]*)\}/.exec(surfaceStyles)?.[1] ?? "";
  const top = Number(/top:(-?\d+)px/.exec(badge)?.[1]);
  const right = Number(/right:(-?\d+)px/.exec(badge)?.[1]);
  const size = Number(/width:(\d+)px/.exec(badge)?.[1]);
  NodeAssert.equal(size, 18, "the badge is 18 px, the reference's size-4.5");
  NodeAssert.ok(-top <= pad, `top overhang ${-top}px must fit the ${pad}px inset`);
  NodeAssert.ok(-right <= pad, `right overhang ${-right}px must fit the ${pad}px inset`);
  NodeAssert.doesNotMatch(badge, /left:/, "one side offset, not two");
  // The pill is 34x62 in a 42x70 window: with a 4 px overhang the badge's outer edges land on the
  // window edge, never past it (18 px badge, pill right edge 4+34=38, +4 = 42).
  const pill = /\.recording-pill\{[^}]*width:(\d+)px/.exec(surfaceStyles)?.[1];
  const windowWidth = 42; // surfaces.ts dimensions.dock
  NodeAssert.ok(
    pad + Number(pill) + -right <= windowWidth,
    `badge right edge ${pad + Number(pill) + -right} must fit the ${windowWidth}px window`,
  );
});

NodeTest.test("a cleared level stream keeps the pill breathing", async (t) => {
  // A capture that stops reporting hands the shell `onAudioLevelsCleared` -> setAudioLevels(null). That used to
  // write a meter at rest and arm nothing, so the bars never moved again even though the recording was still
  // live - the frozen row of green dots players reported mid-call.
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 2_000_000 });
  const f = fixture();
  await f.surfaces.update({ upcoming: [], recording: true });
  const dock = f.windows[0]!;
  f.surfaces.setAudioLevels!({
    documentId: "qa-note",
    clientRecordingId: "22222222-2222-4222-8222-222222222222",
    microphone: 0.4,
    system: 0.1,
    systemEnabled: true,
    microphoneMuted: false,
    systemMuted: null,
  });
  f.surfaces.setAudioLevels!(null);
  const written = dock.scripts.length;
  t.mock.timers.tick(600);
  for (let i = 0; i < 8; i++) await Promise.resolve();
  NodeAssert.ok(
    dock.scripts.length > written,
    "the meter animates on its own once the level stream clears",
  );
  f.surfaces.dispose();
});

NodeTest.test("an error state swaps the frozen meter for the reference's spinner", async () => {
  // The reference replaces the capture meter with a 12 px spinner while transcription is starting or in an
  // error state (nub 6959-6972). Ours kept drawing the meter, so a dead capture channel showed a frozen row
  // of green dots - Steve's "bars stop -> three static green dots" - next to the `!`.
  const live = fixture();
  await live.surfaces.update({ upcoming: [], recording: true });
  const liveHtml = decodeURIComponent(live.windows[0]!.loads.at(-1)!);
  NodeAssert.match(liveHtml, /class="live-meter"/, "a live recording still draws the meter");
  NodeAssert.doesNotMatch(liveHtml, /class="pill-spinner"/);
  live.surfaces.dispose();

  const errored = fixture();
  await errored.surfaces.update({
    upcoming: [],
    recording: false,
    transcriptionWarning: "Transcription stopped",
  });
  const html = decodeURIComponent(errored.windows[0]!.loads.at(-1)!);
  NodeAssert.match(html, /class="pill-spinner"/, "the error state shows the spinner");
  NodeAssert.doesNotMatch(html, /class="live-meter"/, "and not a meter that can never move again");
  NodeAssert.match(surfaceStyles, /\.pill-spinner\{[^}]*animation:pill-spin 1s linear infinite/);
  NodeAssert.match(
    surfaceStyles,
    /prefers-reduced-motion:reduce\)\{\.pill-spinner\{animation:none\}/,
  );
  errored.surfaces.dispose();

  const starting = fixture();
  await starting.surfaces.showAskToRecord({
    title: "QA spinner",
    body: "Zoom",
    calendar: true,
  });
  const notice = starting.windows[0]!;
  notice.navigate(notice.action("start"));
  for (let i = 0; i < 80; i++) await Promise.resolve();
  const optimistic = starting.windows.find((w) => w !== notice)!;
  const optimisticHtml = decodeURIComponent(optimistic.loads.at(-1)!);
  NodeAssert.match(optimisticHtml, /Starting/);
  NodeAssert.match(
    optimisticHtml,
    /class="pill-spinner"/,
    "the optimistic Starting… pill spins too",
  );
  starting.surfaces.dispose();
});

NodeTest.test("an idle state without a warning still clears the pill", async () => {
  const f = fixture();
  await f.surfaces.update({ upcoming: [], recording: true });
  const pill = f.windows[0]!;
  const before = pill.hidden;
  await f.surfaces.update({ upcoming: [], recording: false });
  NodeAssert.ok(pill.hidden > before, "no warning and no recording still hides it");
  f.surfaces.dispose();
});

NodeTest.test(
  "a notice with no join link says it takes the note without a meeting app",
  async () => {
    // The reported three call states: the log has to distinguish "opened the meeting link" from
    // "started the note and touched no meeting app", or a readback cannot tell which control fired.
    const f = fixture();
    await f.surfaces.showAskToRecord({ title: "QA no link" });
    const notice = f.windows[0]!;
    NodeAssert.deepEqual(f.joinOpens, [], "no link to open");
    notice.navigate(notice.action("start"));
    NodeAssert.deepEqual(f.calls, ["start"]);
    NodeAssert.deepEqual(f.logLines, ["notice: starting the note without a meeting link"]);
    f.surfaces.dispose();
  },
);

NodeTest.test(
  "a meeting launch that lands after the notice went away says the note did not start",
  async () => {
    // The half-applied press is the reported failure: the meeting client comes up, the note never
    // starts, and nothing says so. The line is the only way a readback can see it.
    let finish!: () => void;
    const launched = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const f = fixture(false, undefined, undefined, undefined, false, {}, () => launched);
    await f.surfaces.showAskToRecord({
      title: "QA stale launch",
      body: "Call",
      calendar: true,
      joinApp: "Call",
      joinUrl: "https://meeting.example/test",
    });
    const notice = f.windows[0]!;
    notice.navigate(notice.action("start"));
    f.surfaces.dispose();
    finish();
    await launched;
    for (let i = 0; i < 4; i++) await Promise.resolve();
    NodeAssert.deepEqual(f.calls, [], "the note never starts once the surface is gone");
    NodeAssert.ok(
      f.logLines.includes(
        "notice: the press did not start the note; the launch settled after the notice went away",
      ),
      `expected the stale-launch line, got ${JSON.stringify(f.logLines)}`,
    );
  },
);

NodeTest.test("a launch that settles while the notice is still up logs no stop line", async () => {
  // The stop line must mean "this press did not start the note". The desktop host resolves its launch
  // promise whether or not a link opened, so a successful press must not emit it.
  const f = fixture(false, undefined, undefined, undefined, false, {}, () => Promise.resolve());
  await f.surfaces.showAskToRecord({
    title: "QA settling launch",
    body: "Call",
    calendar: true,
    joinApp: "Call",
    joinUrl: "https://meeting.example/test",
  });
  const notice = f.windows[0]!;
  notice.navigate(notice.action("start"));
  for (let i = 0; i < 6; i++) await Promise.resolve();
  NodeAssert.deepEqual(f.calls, ["start"], "the note still starts");
  NodeAssert.equal(
    f.logLines.some((line) => line.includes("the press did not start the note")),
    false,
    `a successful press must not log a stop line: ${JSON.stringify(f.logLines)}`,
  );
  f.surfaces.dispose();
});

NodeTest.test("the call offer's Take notes press names its own surface in the log", async () => {
  // The offer card is the other place a "Take notes" press can happen with no meeting link. Its line
  // must not read as the notice window's, and it must not be silent.
  const f = fixture(false, undefined, undefined, undefined, true);
  await f.surfaces.showAskToRecord({ title: "QA offer", calendar: false });
  const offer = f.windows[0]!;
  offer.navigate(offer.action("start"));
  NodeAssert.deepEqual(f.calls, ["start"], "the note still starts from the card");
  NodeAssert.ok(
    f.logLines.includes("offer: starting the note without a meeting link"),
    `expected the offer line, got ${JSON.stringify(f.logLines)}`,
  );
  NodeAssert.equal(
    f.logLines.some((line) => line.startsWith("notice: starting the note")),
    false,
    "the card's line must not read as the notice window's",
  );
  f.surfaces.dispose();
});

NodeTest.test(
  "a press on the notice does not reopen a client that is already in a call",
  async () => {
    // Steve's report (row 280): pressing the notice's control opened the meeting app again even when he was
    // already in the call. When the host says the client is in a call, the note starts and the link is not
    // reopened; the log says which of the two happened.
    const f = fixture(
      false,
      undefined,
      undefined,
      undefined,
      false,
      {},
      undefined,
      async () => true,
    );
    await f.surfaces.showAskToRecord({
      title: "QA in call",
      body: "Zoom",
      calendar: true,
      joinApp: "Zoom",
      joinUrl: "https://us02web.zoom.us/j/1234567890?pwd=private-join-token",
    });
    const notice = f.windows[0]!;
    notice.navigate(notice.action("start"));
    for (let i = 0; i < 8; i++) await Promise.resolve();
    NodeAssert.deepEqual(f.joinOpens, [], "the meeting link is NOT reopened");
    NodeAssert.deepEqual(f.calls, ["start"], "and the note still starts exactly once");
    NodeAssert.ok(
      f.logLines.includes(
        "notice: us02web.zoom.us is already in a call; starting the note without reopening it",
      ),
      `expected the in-call line, got ${JSON.stringify(f.logLines)}`,
    );
    NodeAssert.equal(
      f.logLines.some((line) => line.includes("private-join-token")),
      false,
      "the join token never reaches the log",
    );
    f.surfaces.dispose();
  },
);

NodeTest.test("when the client is not in a call the press opens the link, as before", async () => {
  const f = fixture(
    false,
    undefined,
    undefined,
    undefined,
    false,
    {},
    undefined,
    async () => false,
  );
  await f.surfaces.showAskToRecord({
    title: "QA not in call",
    body: "Zoom",
    calendar: true,
    joinApp: "Zoom",
    joinUrl: "https://us02web.zoom.us/j/1234567890",
  });
  const notice = f.windows[0]!;
  notice.navigate(notice.action("start"));
  for (let i = 0; i < 8; i++) await Promise.resolve();
  NodeAssert.equal(f.joinOpens.length, 1, "the link is opened once");
  NodeAssert.deepEqual(f.calls, ["start"], "the note starts");
  f.surfaces.dispose();
});

NodeTest.test(
  "recording pill can be dragged within workArea, moves transcript in lockstep, and keeps position across updates",
  async () => {
    const f = fixture();
    const state = { upcoming: [], recording: true };
    await f.surfaces.update(state);
    const pill = f.windows[0]!;
    NodeAssert.equal(f.optionsSeen[0]!.movable, true);
    await f.hover(state);
    await f.surfaces.update(state);
    const panel = f.windows[1]!;

    // Drag to top-left beyond workArea; it clamps to workArea (x: 0, y: 0 in fixture).
    pill.emit("floating-drag", { phase: "start", dx: -2000, dy: -2000 });
    NodeAssert.deepEqual(pill.bounds, { x: 0, y: 0, width: 42, height: 70 });
    // Transcript flips to the right side of the pill when there is no room on the left.
    NodeAssert.deepEqual(panel.bounds, { x: 38, y: 0, width: 300, height: 350 });

    // Drag to an interior point and release.
    pill.emit("floating-drag", { phase: "move", dx: -600, dy: -400 });
    const expectedPill = { x: 358, y: 204, width: 42, height: 70 };
    NodeAssert.deepEqual(pill.bounds, expectedPill);
    NodeAssert.deepEqual(panel.bounds, { x: 62, y: 4, width: 300, height: 350 });
    pill.emit("floating-drag", { phase: "end", dx: 0, dy: 0 });

    // Position persists across updates, geometry refreshes, and focus hide/show.
    await f.surfaces.update(state);
    NodeAssert.deepEqual(pill.bounds, expectedPill);
    f.surfaces.refreshGeometry?.();
    NodeAssert.deepEqual(pill.bounds, expectedPill);
    f.surfaces.setAppFocused?.(true);
    f.surfaces.setAppFocused?.(false);
    await Promise.resolve();
    await Promise.resolve();
    NodeAssert.deepEqual(pill.bounds, expectedPill);
    f.surfaces.dispose();
  },
);

NodeTest.test(
  "dock window options match Granola 42x70 panel parity while notice stays non-movable",
  async () => {
    const f = fixture();
    await f.surfaces.showAskToRecord({ title: "QA meeting", calendar: true });
    NodeAssert.equal(f.optionsSeen[0]!.movable, false);
    await f.surfaces.update({
      upcoming: [],
      recording: true,
      offRecordRecordingId: "capture-1",
    });
    const dockOptions = f.optionsSeen[1]!;
    NodeAssert.equal(dockOptions.width, 42);
    NodeAssert.equal(dockOptions.height, 70);
    NodeAssert.equal(dockOptions.movable, true);
    NodeAssert.equal(dockOptions.type, "panel");
    NodeAssert.equal(dockOptions.hiddenInMissionControl, true);
    NodeAssert.equal(dockOptions.frame, false);
    NodeAssert.equal(dockOptions.transparent, true);
    NodeAssert.equal(dockOptions.backgroundColor, "#00000000");
    NodeAssert.equal(dockOptions.roundedCorners, false);
    NodeAssert.equal(dockOptions.hasShadow, false);
    NodeAssert.equal(dockOptions.resizable, false);
    NodeAssert.equal(dockOptions.minimizable, false);
    NodeAssert.equal(dockOptions.maximizable, false);
    NodeAssert.equal(dockOptions.fullscreenable, false);
    NodeAssert.equal(dockOptions.alwaysOnTop, true);
    NodeAssert.equal(dockOptions.skipTaskbar, true);
    NodeAssert.equal(dockOptions.show, false);
    // Even with offRecordRecordingId present, dock stays 42x70 (never 42x94).
    NodeAssert.deepEqual(
      { width: f.windows[1]!.bounds?.width, height: f.windows[1]!.bounds?.height },
      { width: 42, height: 70 },
    );
    f.surfaces.dispose();
  },
);

NodeTest.test(
  "renderer drag script enforces 3px threshold, suppresses click after drag, survives live morphs, and keeps window clickable during drag",
  async (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
    let cursor = { x: 970, y: 620 };
    const f = fixture(false, undefined, () => cursor);
    await f.surfaces.update({ upcoming: [], recording: true });
    const pill = f.windows[0]!;
    const script = pill.scripts.filter((value) => value.includes("reportFloatingDrag")).at(-1)!;
    NodeAssert.ok(script);
    const initialVersion = /data-meter-version="([^"]+)"/.exec(
      decodeURIComponent(pill.loads.at(-1)!),
    )![1]!;
    const cardListeners = new Map<string, (...args: unknown[]) => void>();
    const windowListeners = new Map<string, (...args: unknown[]) => void>();
    const drags: Array<{ phase: string; dx: number; dy: number }> = [];
    const hovers: boolean[] = [];
    const captured: number[] = [];
    const released: number[] = [];
    const card: Record<string, unknown> = {
      isConnected: true,
      matches: () => true,
      addEventListener: (name: string, fn: (...args: unknown[]) => void) =>
        cardListeners.set(name, fn),
      removeEventListener: (name: string) => cardListeners.delete(name),
      setPointerCapture: (id: number) => captured.push(id),
      hasPointerCapture: (id: number) => captured.includes(id) && !released.includes(id),
      releasePointerCapture: (id: number) => released.push(id),
    };
    const body = { dataset: { meterVersion: initialVersion } };
    const context = {
      document: {
        body,
        querySelector: (selector: string) =>
          selector === ".recording-pill,.recording-panel" ? card : null,
      },
      window: {
        desktopBridge: {
          native: {
            reportFloatingHover: (inside: boolean) => hovers.push(inside),
            reportFloatingDrag: (payload: { phase: string; dx: number; dy: number }) => {
              drags.push({ phase: payload.phase, dx: payload.dx, dy: payload.dy });
              pill.emit("floating-drag", { phase: payload.phase, dx: payload.dx, dy: payload.dy });
            },
          },
        },
        addEventListener: (name: string, fn: (...args: unknown[]) => void) =>
          windowListeners.set(name, fn),
        removeEventListener: (name: string) => windowListeners.delete(name),
      },
    };
    NodeAssert.equal(NodeVM.runInNewContext(script, context), true);

    // Native HTML5 link drag is prevented.
    let dragStartPrevented = false;
    cardListeners.get("dragstart")!({
      preventDefault() {
        dragStartPrevented = true;
      },
    });
    NodeAssert.equal(dragStartPrevented, true);

    // Movement <= 3px (3*3 + 0*0 === 9) does NOT start drag and does NOT suppress click.
    cardListeners.get("pointerdown")!({ button: 0, screenX: 970, screenY: 620, pointerId: 1 });
    windowListeners.get("pointermove")!({ screenX: 973, screenY: 620 });
    windowListeners.get("pointerup")!({ screenX: 973, screenY: 620 });
    NodeAssert.deepEqual(drags.splice(0), [
      { phase: "press", dx: 0, dy: 0 },
      { phase: "end", dx: 0, dy: 0 },
    ]);
    let smallClickPrevented = false;
    cardListeners.get("click")!({
      preventDefault() {
        smallClickPrevented = true;
      },
      stopPropagation() {},
    });
    NodeAssert.equal(smallClickPrevented, false);

    // Movement > 3px (3*3 + 1*1 === 10 > 9) starts drag, suppresses hover leave and cursor poll click-through,
    // survives a live morph version bump, moves bounds, and suppresses the trailing click.
    const hoverCountBeforeDrag = hovers.length;
    cardListeners.get("pointerdown")!({ button: 0, screenX: 970, screenY: 620, pointerId: 2 });
    const ignoredAfterPress = pill.mouseIgnored.length;
    cursor = { x: 10, y: 10 };
    cardListeners.get("pointerleave")!();
    t.mock.timers.tick(50);
    NodeAssert.equal(pill.mouseIgnored.length, ignoredAfterPress);
    NodeAssert.equal(hovers.length, hoverCountBeforeDrag);
    windowListeners.get("pointermove")!({ screenX: 973, screenY: 621 });
    NodeAssert.deepEqual(drags, [
      { phase: "press", dx: 0, dy: 0 },
      { phase: "start", dx: 3, dy: 1 },
    ]);

    // Even if cursor jumps far away during drag, the 50ms poll must not flip click-through.
    const ignoredBeforePoll = pill.mouseIgnored.length;
    cursor = { x: 10, y: 10 };
    t.mock.timers.tick(100);
    NodeAssert.equal(pill.mouseIgnored.length, ignoredBeforePoll);

    // Stray pointerleave during drag does not emit hover false.
    cardListeners.get("pointerleave")!();
    NodeAssert.equal(hovers.length, hoverCountBeforeDrag);

    // A live morph re-running the script mid-drag updates the expected version without dropping drag.
    body.dataset.meterVersion = "dock:2";
    const morphedScript = script.replace(initialVersion, "dock:2");
    NodeAssert.equal(NodeVM.runInNewContext(morphedScript, context), true);
    windowListeners.get("pointermove")!({ screenX: 870, screenY: 520 });
    NodeAssert.deepEqual(drags.at(-1), { phase: "move", dx: -100, dy: -100 });
    NodeAssert.deepEqual(pill.bounds, { x: 858, y: 504, width: 42, height: 70 });

    windowListeners.get("pointerup")!({ screenX: 860, screenY: 510 });
    NodeAssert.deepEqual(pill.bounds, { x: 848, y: 494, width: 42, height: 70 });
    NodeAssert.deepEqual(drags.at(-1), { phase: "end", dx: 0, dy: 0 });
    let dragClickPrevented = false;
    let dragClickStopped = false;
    cardListeners.get("click")!({
      preventDefault() {
        dragClickPrevented = true;
      },
      stopPropagation() {
        dragClickStopped = true;
      },
    });
    NodeAssert.equal(dragClickPrevented, true);
    NodeAssert.equal(dragClickStopped, true);
    f.surfaces.dispose();
  },
);

NodeTest.test(
  "pre-warmed transcript opens immediately on floating-hover without reloading unchanged content",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    const f = fixture();
    const state = {
      upcoming: [],
      recording: true,
      liveNote: {
        id: "note-1",
        title: "Standup",
        phase: "ready" as const,
        segments: [{ id: "1", speaker: "Alex", content: "Hello", source: "microphone" as const }],
      },
    };
    await f.surfaces.update(state);
    const pill = f.windows[0]!;

    // Warmup runs 50ms after dock renders and preloads the hidden transcript window.
    t.mock.timers.tick(50);
    for (let i = 0; i < 10; i++) await Promise.resolve();
    NodeAssert.equal(f.windows.length, 2);
    const panel = f.windows[1]!;
    panel.morphAccepts = true;
    NodeAssert.equal(panel.loads.length, 1);
    NodeAssert.equal(panel.shown, 0, "warmup keeps transcript hidden");

    // Instant hover via floating-hover opens with 0 additional loads and 0 scripts.
    const loadsBefore = panel.loads.length;
    const scriptsBefore = panel.scripts.length;
    pill.emit("floating-hover", true);
    for (let i = 0; i < 10; i++) await Promise.resolve();
    NodeAssert.equal(panel.shown, 1);
    NodeAssert.equal(panel.loads.length, loadsBefore);
    NodeAssert.equal(panel.scripts.length, scriptsBefore);

    // Updating segments uses a single scroll-preserving surfaceMorphScript call (1 script, 0 loads).
    await f.surfaces.update({
      ...state,
      liveNote: {
        ...state.liveNote,
        segments: [
          ...state.liveNote.segments,
          { id: "2", speaker: "Sam", content: "Hi", source: "system" as const },
        ],
      },
    });
    NodeAssert.equal(panel.loads.length, loadsBefore);
    NodeAssert.equal(panel.scripts.length, scriptsBefore + 1);
    NodeAssert.match(panel.scripts.at(-1)!, /data-surface-morph/);
    NodeAssert.match(panel.scripts.at(-1)!, /preserveScroll = true/);
    f.surfaces.dispose();
  },
);

async function flushSurfaceActions() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

NodeTest.test("dismissing an offer forwards the same notice object", async () => {
  const f = fixture();
  const identity = { event: { source: "calendar" }, authorize: async () => {} };
  try {
    await f.surfaces.showAskToRecord({
      title: "Calendar reminder",
      calendar: true,
      notice: identity,
    });
    const notice = f.windows[0]!;
    notice.navigate(notice.action("dismiss"));
    NodeAssert.deepEqual(f.closedOffers, ["dismissed"]);
    NodeAssert.strictEqual(f.closedIdentities[0], identity);
  } finally {
    f.surfaces.dispose();
  }
});

NodeTest.test(
  "a calendar reminder revalidates both join controls before opening the link",
  async () => {
    for (const action of ["start", "join"]) {
      const f = fixture();
      let authorized = false;
      const identity = {
        event: { source: "calendar" },
        authorize: async () => {
          if (!authorized) throw new Error("Meeting notice expired");
        },
      };
      const url = "https://meet.google.com/abc-defg-hij";
      try {
        await f.surfaces.showAskToRecord({
          title: "Calendar reminder",
          calendar: true,
          joinApp: "Meet",
          joinUrl: url,
          notice: identity,
        });
        const notice = f.windows[0]!;
        notice.navigate(notice.action(action));
        await flushSurfaceActions();
        NodeAssert.deepEqual(f.joinOpens, [], action);
        NodeAssert.deepEqual(f.calls, [], action);
        authorized = true;
        notice.navigate(notice.action(action));
        await flushSurfaceActions();
        NodeAssert.deepEqual(f.joinOpens, [url], action);
        NodeAssert.deepEqual(f.calls, action === "start" ? ["start"] : [], action);
      } finally {
        f.surfaces.dispose();
      }
    }
  },
);

NodeTest.test(
  "a calendar reminder disables recording while a compact offer is starting",
  async () => {
    let starting = false;
    const f = fixture(false, undefined, undefined, undefined, true, {
      captureBusy: () => starting,
    });
    try {
      await f.surfaces.showAskToRecord({ title: "Detected call", calendar: false });
      const offer = f.windows[0]!;
      offer.navigate(offer.action("start"));
      starting = true;
      await f.surfaces.showAskToRecord({
        title: "Next call",
        calendar: true,
        joinApp: "Meet",
        joinUrl: "https://meet.google.com/abc-defg-hij",
      });
      const notice = f.windows.find((w) =>
        decodeURIComponent(w.loads.at(-1) ?? "").includes("Next call"),
      )!;
      const html = decodeURIComponent(notice.loads.at(-1)!);
      NodeAssert.match(html, /aria-disabled="true" class="primary"/);
      NodeAssert.doesNotMatch(html, /href="[^"]+\/start"/);
      notice.navigate(/data-offer-start="([^"]+)"/.exec(html)![1]!);
      NodeAssert.deepEqual(f.joinOpens, []);
      NodeAssert.deepEqual(f.calls, ["start"]);
    } finally {
      f.surfaces.dispose();
    }
  },
);

NodeTest.test("the reminder checks capture again after the meeting-client probe", async () => {
  let starting = false;
  let resolve!: (value: boolean) => void;
  const client = new Promise<boolean>((settle) => {
    resolve = settle;
  });
  const f = fixture(
    false,
    undefined,
    undefined,
    undefined,
    false,
    {
      captureBusy: () => starting,
    },
    undefined,
    () => client,
  );
  try {
    await f.surfaces.showAskToRecord({
      title: "Next call",
      calendar: true,
      joinApp: "Meet",
      joinUrl: "https://meet.google.com/abc-defg-hij",
    });
    const notice = f.windows[0]!;
    const press = notice.action("start");
    notice.navigate(press);
    starting = true;
    resolve(false);
    await flushSurfaceActions();
    NodeAssert.deepEqual(f.joinOpens, []);
    starting = false;
    notice.navigate(press);
    await flushSurfaceActions();
    NodeAssert.deepEqual(f.joinOpens, ["https://meet.google.com/abc-defg-hij"]);
    NodeAssert.deepEqual(f.calls, ["start"]);
  } finally {
    f.surfaces.dispose();
  }
});

NodeTest.test(
  "a failed compact menu reload closes the offer and forwards its identity",
  async () => {
    const f = fixture(false, undefined, undefined, undefined, true);
    const identity = { event: { source: "native", platform: "zoom" }, authorize: async () => {} };
    try {
      await f.surfaces.showAskToRecord({
        title: "Detected call",
        body: "Zoom",
        calendar: false,
        detectedApp: "us.zoom.xos",
        notice: identity,
      });
      const offer = f.windows[0]!;
      const hidden = offer.hidden;
      offer.failLoad = true;
      offer.navigate(offer.action("menu"));
      await flushSurfaceActions();
      NodeAssert.equal(offer.hidden, hidden + 1);
      NodeAssert.strictEqual(f.closedIdentities[0], identity);
    } finally {
      f.surfaces.dispose();
    }
  },
);

NodeTest.test(
  "a calendar link is still authorized after the launcher prepares the installed client",
  async () => {
    const preparing = Promise.withResolvers<void>();
    const launching = Promise.withResolvers<{ completion: Promise<void> }>();
    let valid = true;
    const identity = {
      event: { source: "calendar" },
      authorize: async () => {
        if (!valid) throw new Error("Meeting notice expired");
      },
    };
    const opened: string[] = [];
    const f = fixture(false, undefined, undefined, undefined, false, {}, (url, validate) => {
      const completion = preparing.promise.then(async () => {
        await validate();
        opened.push(url);
      });
      launching.resolve({ completion });
      return completion;
    });
    const url = "https://us02web.zoom.us/j/1234567890";
    try {
      await f.surfaces.showAskToRecord({
        title: "Next call",
        calendar: true,
        joinApp: "Zoom",
        joinUrl: url,
        notice: identity,
      });
      const notice = f.windows[0]!;
      notice.navigate(notice.action("start"));
      const { completion } = await launching.promise;
      NodeAssert.deepEqual(f.joinOpens, [url]);
      valid = false;
      preparing.resolve();
      await Promise.allSettled([completion]);
      NodeAssert.deepEqual(opened, []);
      NodeAssert.deepEqual(f.calls, []);
    } finally {
      preparing.resolve();
      f.surfaces.dispose();
    }
  },
);

NodeTest.test(
  "auto-starts the current opted-in detected offer once and respects hover and cancellation",
  async (t) => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000 });
    for (const outcome of [
      "complete",
      "cancel",
      "off",
      "ended",
      "revoked",
      "ineligible",
      "superseded",
    ] as const) {
      let eligible = true;
      const f = fixture(false, undefined, undefined, undefined, true, {
        noCursor: true,
        canAutoStartOffer: () => eligible,
      });
      const notice: DetectionNotice = {
        event: { source: "native", platform: "zoom" },
        authorize: async () => {},
      };
      const present = (autoStart: boolean) =>
        f.surfaces.showAskToRecord({
          title: "Meeting detected",
          phase: "started",
          body: "Zoom",
          calendar: false,
          callTitle: "",
          joinApp: "Zoom",
          joinUrl: "https://us02web.zoom.us/j/1234567890",
          notice,
          autoStart,
        });
      try {
        await present(outcome !== "off");
        const offer = f.windows[0]!;
        const manualStart = offer.action("start");
        if (outcome !== "off") {
          const html = decodeURIComponent(offer.loads.at(-1)!);
          NodeAssert.match(html, />Auto-starting\.\.\.</);
          NodeAssert.match(html, />Cancel<\/button>/);
        }
        t.mock.timers.tick(10_000);
        if (outcome === "cancel") offer.navigate(offer.action("dismiss"));
        if (outcome === "ended") f.surfaces.hideNotice(false, notice);
        if (outcome === "revoked") f.revokeOwner();
        if (outcome === "ineligible") eligible = false;
        if (outcome === "superseded") await present(false);
        if (outcome === "complete") {
          offer.emit("floating-hover", true);
          t.mock.timers.tick(20_000);
          NodeAssert.deepEqual(f.calls, []);
          offer.emit("floating-hover", false);
          t.mock.timers.tick(7823);
          NodeAssert.deepEqual(f.calls, []);
          t.mock.timers.tick(1);
          offer.navigate(manualStart);
        }
        t.mock.timers.tick(30_000);
        await flushSurfaceActions();
        NodeAssert.deepEqual(f.joinOpens, [], outcome);
        NodeAssert.deepEqual(f.calls, outcome === "complete" ? ["start"] : [], outcome);
      } finally {
        f.surfaces.dispose();
      }
    }
  },
);

NodeTest.test("policy actions answer only the notice that displayed the decision", async () => {
  const f = fixture();
  const first = new AbortController();
  try {
    const confirmation = f.surfaces.showTranscribingPolicy(
      { outcome: "confirm", always: true },
      first.signal,
    );
    await tick();
    const notice = f.windows[0]!;
    const stale = notice.action("policy-accept");
    const confirmationHtml = decodeURIComponent(notice.loads.at(-1)!);
    NodeAssert.match(confirmationHtml, /Confirm before using Meeting Notes/);
    NodeAssert.match(confirmationHtml, /Start Meeting Notes/);
    first.abort();
    NodeAssert.equal(await confirmation, false);

    const block = f.surfaces.showTranscribingPolicy(
      { outcome: "block", calendarActive: true },
      new AbortController().signal,
    );
    await tick();
    const blockHtml = decodeURIComponent(notice.loads.at(-1)!);
    NodeAssert.match(blockHtml, /Meeting Notes can&#x27;t take notes right now/);
    NodeAssert.doesNotMatch(blockHtml, /policy-accept/);
    notice.navigate(stale);
    notice.navigate(notice.action("policy-decline"));
    NodeAssert.equal(await block, false);

    const current = f.surfaces.showTranscribingPolicy(
      { outcome: "override" },
      new AbortController().signal,
    );
    await tick();
    notice.navigate(notice.action("policy-accept"));
    NodeAssert.equal(await current, true);
  } finally {
    f.surfaces.dispose();
  }
});

NodeTest.test(
  "keeps policy confirmation visible after an ended reminder and rejects the previous answer",
  async () => {
    const f = fixture();
    try {
      await f.surfaces.showEndPrompt("Previous call");
      const confirmation = f.surfaces.showTranscribingPolicy(
        { outcome: "confirm", concurrentEvent: { title: " Budget " }, rule: "Ask first." },
        new AbortController().signal,
      );
      await tick();
      const notice = f.windows[0]!;
      const previous = notice.action("policy-accept");
      const html = decodeURIComponent(notice.loads.at(-1)!);
      for (const message of [
        "Should you be using Meeting Notes?",
        "Ask first.",
        "A current event in your calendar matches this policy: &quot;Budget&quot;.",
        "By starting Meeting Notes you are confirming this meeting is compliant with your workspace&#x27;s policies.",
        "Don&#x27;t take notes",
        "Start Meeting Notes",
      ])
        NodeAssert.ok(html.includes(message), message);
      await f.surfaces.update({ upcoming: [], recording: false, starting: true });
      const override = f.surfaces.showTranscribingPolicy(
        { outcome: "override" },
        new AbortController().signal,
      );
      await tick();
      NodeAssert.equal(await confirmation, false);
      await f.surfaces.update({ upcoming: [], recording: false, starting: true });
      notice.navigate(previous);
      notice.navigate(notice.action("policy-accept"));
      NodeAssert.equal(await override, true);
    } finally {
      f.surfaces.dispose();
    }
  },
);

NodeTest.test(
  "the live transcript offers and retires the speaker tags permission prompt",
  async () => {
    const f = fixture();
    const state = { upcoming: [], recording: true, speakerTagsPermissionNeeded: true };
    try {
      await f.surfaces.update(state);
      await f.hover(state);
      const panel = f.windows[1]!;
      const markup = () => decodeURIComponent(panel.loads.at(-1)!);
      NodeAssert.match(markup(), /Required permissions/);
      NodeAssert.match(
        markup(),
        /Meeting Notes needs accessibility permission to identify speakers by name\./,
      );
      NodeAssert.match(markup(), /aria-label="Dismiss speaker tags permission banner"/);
      const enable = panel.action("enable-speaker-tags");
      panel.morphAccepts = true;
      const patches = morphScripts(panel).length;
      await f.surfaces.update(state);
      NodeAssert.equal(morphScripts(panel).length, patches);
      panel.navigate(enable);
      panel.navigate(panel.action("dismiss-speaker-tags"));
      NodeAssert.deepEqual(f.calls, ["enable-speaker-tags", "dismiss-speaker-tags"]);
      panel.morphAccepts = false;
      await f.surfaces.update({ ...state, speakerTagsPermissionNeeded: false });
      NodeAssert.doesNotMatch(markup(), /Required permissions/);
      panel.navigate(enable);
      NodeAssert.equal(f.calls.length, 2);
    } finally {
      f.surfaces.dispose();
    }
  },
);
