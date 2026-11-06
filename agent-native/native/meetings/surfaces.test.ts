import * as NodeVM from "node:vm";
import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import {
  bootMeetingSurfaces,
  type MenuEntry,
  type SurfaceWindow,
  type SurfaceWindowOptions,
} from "./surfaces.ts";

function fixture(
  submit: boolean | ((prompt: string) => Promise<void>) = false,
  notifications?: { show(title: string, start: () => void): { close(): void } },
  cursorPoint?: () => { x: number; y: number },
  backgroundProof = false,
) {
  let owner = true,
    destroyed = 0,
    menu: MenuEntry[] = [],
    title = "";
  const calls: string[] = [],
    windows: FakeWindow[] = [],
    optionsSeen: SurfaceWindowOptions[] = [];
  class FakeWindow implements SurfaceWindow {
    listener?: (e: { preventDefault(): void }, url: string) => void;
    shown = 0;
    hidden = 0;
    destroyed = false;
    loads: string[] = [];
    scripts: string[] = [];
    gate?: Promise<void>;
    onLoad?: () => void;
    webContents = {
      executeJavaScript: async (script: string) => {
        this.scripts.push(script);
        await this.measurementGate;
        return { x: 12, y: 12, width: 380, height: 66 };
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
    setFocusable(_value: boolean) {}
    bounds?: { x: number; y: number; width: number; height: number };
    setBounds(bounds: { x: number; y: number; width: number; height: number }) {
      this.bounds = bounds;
    }
    showInactive() {
      this.shown++;
    }
    hide() {
      this.hidden++;
    }
    async loadURL(url: string) {
      this.loads.push(url);
      this.onLoad?.();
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
      const href = [...html.matchAll(/href="([^"]+)"/g)]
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
  const surfaces = bootMeetingSurfaces({
    platform: "darwin",
    backgroundProof,
    ...(cursorPoint ? { cursorPoint } : {}),
    ...(notifications ? { notifications } : {}),
    createWindow(options) {
      optionsSeen.push(options);
      const w = new FakeWindow();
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
    displayBounds: () => ({ x: 0, y: 0, width: 1000, height: 900 }),
    isOwnerCurrent: () => owner,
    actions: {
      newNote: () => calls.push("new"),
      startRecording: () => calls.push("start"),
      stopRecording: () => calls.push("stop"),
      openNotes: () => calls.push("notes"),
      openSettings: () => calls.push("settings"),
      openMeeting: (id) => calls.push(id),
      openQuickChat: () => calls.push("quick"),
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
    calls,
    windows,
    optionsSeen,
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
  f.menu().find((x) => x.label === "Stop recording")!.click!();
  await f.surfaces.showAskToRecord("<unsafe>");
  const notice = f.windows[1]!;
  NodeAssert.match(decodeURIComponent(notice.loads[0]!), /&lt;unsafe&gt;/);
  notice.navigate(notice.action("start"));
  notice.navigate("https://example.com");
  notice.navigate("meeting-action://constructor");
  NodeAssert.deepEqual(f.calls, ["one", "stop", "start"]);
  NodeAssert.ok(f.windows.every((w) => w.shown === 1));
  // RETIRED IN THE OPEN (11/6): this required `!o.focusable` for every surface. The notice must be focusable
  // for a real click to reach it (main:157476-157521 sets no `focusable`), so focusability is now per kind.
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
  NodeAssert.ok(
    f.optionsSeen.every((o) => o.focusable !== true || o.acceptFirstMouse === true),
    "only the notice is focusable, and it is the surface that takes a first click",
  );
  f.surfaces.dispose();
});
NodeTest.test("shows no floating meeting widget while idle", async () => {
  const f = fixture();
  await f.surfaces.update({ upcoming: [], recording: false });
  // Like the original, the widget is absent until a call is detected or recording (Steve 11/4).
  NodeAssert.equal(f.windows.length, 0);
});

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
NodeTest.test("end prompt actions and opt-in corner entry with cooldown", async () => {
  const f = fixture();
  await f.surfaces.showEndPrompt("Meeting ended");
  f.windows[0]!.navigate(f.windows[0]!.action("stop"));
  f.windows[0]!.navigate(f.windows[0]!.action("dismiss"));
  NodeAssert.deepEqual(f.calls, ["stop"]);
  NodeAssert.equal(f.windows[0]!.hidden, 1);
  await f.surfaces.sampleCorner({ x: 2, y: 799 }, 0);
  NodeAssert.equal(f.windows.length, 1);
  f.surfaces.enableHotCorner(true);
  await f.surfaces.sampleCorner({ x: 2, y: 799 }, 0);
  NodeAssert.equal(f.windows.length, 2);
  NodeAssert.deepEqual(f.windows[1]!.bounds, { x: 0, y: 540, width: 260, height: 260 });
  const corner = decodeURIComponent(f.windows[1]!.loads.at(-1)!);
  NodeAssert.match(corner, /class="corner-panel"/);
  NodeAssert.match(corner, /class="corner-body"/);
  NodeAssert.match(corner, /corner-action/);
  // The source hot-corner pill label is `Start transcribing` (hot-corner chunk ~2363).
  NodeAssert.match(corner, /Start transcribing/);
  await f.surfaces.sampleCorner({ x: 2, y: 799 }, 2000);
  NodeAssert.equal(f.windows[1]!.shown, 1);
  await f.surfaces.sampleCorner({ x: 900, y: 20 }, 2100);
  await f.surfaces.sampleCorner({ x: 2, y: 799 }, 2200);
  NodeAssert.equal(f.windows[1]!.shown, 2);
  f.surfaces.enableHotCorner(false);
  NodeAssert.ok(f.windows[1]!.hidden >= 2);
  f.surfaces.dispose();
});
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

NodeTest.test("quick chat sits low and centred and renders the original's dark pill", async () => {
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
  NodeAssert.ok(!f.menu().some((x) => x.label === "Stop recording"));
  NodeAssert.match(decodeURIComponent(f.windows[0]!.loads.at(-1)!), /Finishing needs a retry/);
  oldStart();
  f.menu().find((x) => x.label === "Start recording new note")!.click!();
  f.menu().find((x) => x.label === "Retry finishing")!.click!();
  f.windows[0]!.navigate(f.windows[0]!.action("stop"));
  NodeAssert.deepEqual(f.calls, ["stop", "stop"]);
  await f.surfaces.update({ upcoming: [], recording: false });
  NodeAssert.equal(f.menu().find((x) => x.label === "Start recording new note")!.enabled, true);
  NodeAssert.ok(!f.menu().some((x) => x.label === "Retry finishing"));
  oldStart();
  NodeAssert.deepEqual(f.calls, ["stop", "stop", "start"]);
  f.surfaces.dispose();
});

NodeTest.test(
  "replaced and hidden notices cannot dispatch a previous render's action",
  async () => {
    const f = fixture();
    await f.surfaces.showAskToRecord("QA test call");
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

NodeTest.test(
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
    dock.navigate(dock.action("transcript"));
    await f.surfaces.update(state);
    const html = decodeURIComponent(dock.loads.at(-1)!);
    NodeAssert.match(html, /QA test call/);
    NodeAssert.match(html, /&lt;script&gt;private&lt;\/script&gt;/);
    NodeAssert.match(html, /Live transcript/);
    const old = dock.action("stop");
    await f.surfaces.update({ upcoming: [], recording: false });
    dock.navigate(old);
    NodeAssert.deepEqual(f.calls, []);
    f.surfaces.dispose();
  },
);

NodeTest.test(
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
    await f.surfaces.showAskToRecord("QA test first");
    NodeAssert.equal(notices.length, 1);
    NodeAssert.equal(notices[0]!.title, "QA test first");
    notices[0]!.start();
    notices[0]!.start();
    NodeAssert.deepEqual(f.calls, ["start"]);
    NodeAssert.equal(notices[0]!.closed, 1);
    await f.surfaces.showAskToRecord("QA test second");
    const stale = notices[1]!;
    await f.surfaces.showReminder("QA test reminder");
    stale.start();
    NodeAssert.deepEqual(f.calls, ["start"]);
    NodeAssert.equal(stale.closed, 1);
    await f.surfaces.showAskToRecord("QA test third");
    f.surfaces.hideNotice();
    notices[2]!.start();
    NodeAssert.deepEqual(f.calls, ["start"]);
    await f.surfaces.showAskToRecord("QA test fourth");
    f.revokeOwner();
    notices[3]!.start();
    NodeAssert.deepEqual(f.calls, ["start"]);
    f.surfaces.revoke();
    NodeAssert.equal(notices[3]!.closed, 1);
  },
);

NodeTest.test("empty live transcript uses the source hint", async () => {
  const f = fixture();
  await f.surfaces.update({ upcoming: [], recording: true });
  const w = f.windows[0]!;
  w.navigate(w.action("transcript"));
  await f.surfaces.update({ upcoming: [], recording: true });
  const html = decodeURIComponent(w.loads.at(-1)!);
  // The source transcript panel's empty hint is `Transcript will appear here`
  // (nub renderer ~62730).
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
  await f.surfaces.showAskToRecord("QA test primary");
  const html = decodeURIComponent(f.windows[0]!.loads[0]!);
  const start = html.indexOf('class="primary"');
  NodeAssert.ok(start >= 0, "notice primary is present");
  const primary = html.slice(start, html.indexOf("</a>", start));
  // The source primary is a 24px app mark beside the two-line label
  // (notification chunk ~1170: `img size-6 rounded-md` / VCAM icon `size: 24`).
  NodeAssert.match(primary, /width="24"/);
  NodeAssert.doesNotMatch(primary, /width="20"/);
  NodeAssert.match(primary, /&amp; open note/);
  NodeAssert.match(primary, /Take notes/);
  f.surfaces.dispose();
});

NodeTest.test("notice dismiss button uses the source cross size and shadow", async () => {
  const f = fixture();
  await f.surfaces.showAskToRecord("QA test dismiss");
  const html = decodeURIComponent(f.windows[0]!.loads[0]!);
  const start = html.indexOf('class="dismiss"');
  NodeAssert.ok(start >= 0, "notice dismiss is present");
  const dismiss = html.slice(start, html.indexOf("</a>", start));
  // Source dismiss is a 20px soft-opaque circle with a 14px cross and shadow-md
  // (notification chunk ~1090: `size-5 rounded-full p-0 shadow-md`, icon size 14).
  NodeAssert.match(dismiss, /width="14"/);
  NodeAssert.doesNotMatch(dismiss, /width="12"/);
  f.surfaces.dispose();
});

NodeTest.test("notice anchors below menu bar and recording pill stays at right edge", async () => {
  const f = fixture();
  await f.surfaces.showAskToRecord("QA test geometry");
  NodeAssert.deepEqual(f.windows[0]!.bounds, { x: 592, y: 4, width: 404, height: 90 });
  await f.surfaces.update({ upcoming: [], recording: true });
  NodeAssert.deepEqual(f.windows[1]!.bounds, { x: 958, y: 604, width: 42, height: 70 });
  f.surfaces.dispose();
});

NodeTest.test(
  "notice transparent region forwards mouse input and stops watching on dismissal",
  { skip: "Retired polling policy; visible-input regression replaces it" },
  async (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    let point = { x: 700, y: 250 };
    const f = fixture(false, undefined, () => point);
    await f.surfaces.showAskToRecord("QA test hit region");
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
    w.navigate(w.action("transcript"));
    await f.surfaces.update(state);
    await f.surfaces.update({ upcoming: [], recording: false, pendingFinish: true });
    let html = decodeURIComponent(w.loads.at(-1)!);
    NodeAssert.match(html, /Recording stopped/);
    NodeAssert.doesNotMatch(html, /Listening\. Transcript/);
    NodeAssert.ok(w.action("notes"));
    w.navigate(w.action("transcript"));
    await f.surfaces.update({ upcoming: [], recording: false, pendingFinish: true });
    html = decodeURIComponent(w.loads.at(-1)!);
    NodeAssert.equal([...html.matchAll(/href="[^"]+\/stop"/g)].length, 1);
    await f.surfaces.showAskToRecord("QA test another call");
    NodeAssert.equal(f.windows.length, 1);
    f.surfaces.dispose();
  },
);
NodeTest.test(
  "upcoming notice advances at the meeting start and a hidden notice never returns",
  async (t) => {
    const now = Date.UTC(2027, 0, 5, 18);
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now });
    const f = fixture();
    await f.surfaces.showAskToRecord("QA test phase", "upcoming", now + 60000);
    NodeAssert.match(decodeURIComponent(f.windows[0]!.loads.at(-1)!), /Starting soon/);
    t.mock.timers.tick(60000);
    for (let i = 0; i < 8; i++) await Promise.resolve();
    NodeAssert.match(decodeURIComponent(f.windows[0]!.loads.at(-1)!), /Meeting detected/);
    await f.surfaces.showAskToRecord("QA test hidden", "upcoming", now + 120000);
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
  await f.surfaces.showAskToRecord("QA test range", "upcoming", undefined, "9:30 AM - 10:00 AM");
  const html = decodeURIComponent(f.windows[0]!.loads.at(-1)!);
  NodeAssert.match(html, /9:30 AM - 10:00 AM/);
  await f.surfaces.showAskToRecord("QA test fallback");
  NodeAssert.match(decodeURIComponent(f.windows[0]!.loads.at(-1)!), /Meeting detected/);
  f.surfaces.dispose();
});

NodeTest.test("the notice rail is dashed without a calendar event", async () => {
  const f = fixture();
  await f.surfaces.showAskToRecord("QA test detected", "started", undefined, undefined, false);
  const detected = decodeURIComponent(f.windows[0]!.loads.at(-1)!);
  NodeAssert.match(detected, /class="notice-mark dashed"/);
  NodeAssert.equal(detected.includes("open note"), false);
  await f.surfaces.showAskToRecord("QA test calendar", "started", undefined, undefined, true);
  const html = decodeURIComponent(f.windows[0]!.loads.at(-1)!);
  NodeAssert.match(html, /class="notice-mark"/);
  NodeAssert.equal(html.includes("notice-mark dashed"), false);
  NodeAssert.match(html, /open note/);
  f.surfaces.dispose();
});

NodeTest.test(
  "ownership loss during notice measurement tears down an already visible surface",
  async () => {
    const f = fixture(false, undefined, () => ({ x: 0, y: 0 }));
    await f.surfaces.showAskToRecord("QA test visible");
    const w = f.windows[0]!;
    let release!: () => void;
    w.measurementGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const work = f.surfaces.showAskToRecord("QA test replacement");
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
    await f.surfaces.showAskToRecord("QA test first");
    const w = f.windows[0]!;
    let release!: () => void;
    w.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const work = f.surfaces.showAskToRecord("QA test slow render", "upcoming", now + 1000);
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

NodeTest.test("visible notice receives first input without pointer polling", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  for (const cursor of [undefined, () => ({ x: -10000, y: -10000 })]) {
    for (const proof of [false, true]) {
      for (const action of ["start", "dismiss"]) {
        const f = fixture(false, undefined, cursor, proof);
        await f.surfaces.showAskToRecord("QA test call");
        const notice = f.windows[0]!;
        NodeAssert.equal(f.optionsSeen[0]!.acceptFirstMouse, true);
        // RETIRED IN THE OPEN (11/6): this asserted `focusable === false`. A window that cannot become key
        // never handed a real click to its renderer - on 0.2.341 HID clicks on X and Take notes did nothing
        // (native-click/proof-0.2.341/receipt.json). The original sets no `focusable` (main:157476-157521).
        NodeAssert.equal(f.optionsSeen[0]!.focusable, true);
        NodeAssert.deepEqual(notice.mouseIgnored, [false]);
        t.mock.timers.tick(250);
        NodeAssert.deepEqual(notice.mouseIgnored, [false]);
        const url = notice.action(action);
        notice.navigate(url);
        notice.navigate(url);
        NodeAssert.equal(notice.hidden, proof ? 2 : 1);
        NodeAssert.deepEqual(f.calls, action === "start" ? ["start"] : []);
        f.surfaces.dispose();
      }
    }
  }
});

NodeTest.test("floating cards report pointer entry before the cursor poll", async () => {
  for (const kind of ["dock"]) {
    const f = fixture();
    if (kind === "dock") await f.surfaces.update({ upcoming: [], recording: true });
    else await f.surfaces.showAskToRecord("QA test call", "started", undefined, "Call app", false);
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
    const initialVersion = /data-meeting-pointer-version="([^"]+)"/.exec(
      decodeURIComponent(w.loads.at(-1)!),
    )![1]!;
    const body = { dataset: { meetingPointerVersion: initialVersion } };
    const pageListeners = new Map<string, () => void>();
    const document = { body, querySelector: () => card };
    const context = {
      document,
      window: {
        desktopBridge: {
          native: { reportFloatingHover: (inside: boolean) => reports.push(inside) },
        },
        addEventListener: (name: string, fn: () => void) => pageListeners.set(name, fn),
        removeEventListener: (name: string) => pageListeners.delete(name),
      },
    };
    NodeAssert.equal(NodeVM.runInNewContext(script, context), true);
    NodeAssert.deepEqual(reports, [false]);
    hovered = true;
    listeners.get("pointerenter")!();
    NodeAssert.equal(reports.at(-1), true);
    hovered = false;
    listeners.get("pointerleave")!();
    NodeAssert.equal(reports.at(-1), false);
    // A retained consent document installs again without accumulating callbacks.
    NodeAssert.equal(NodeVM.runInNewContext(script, context), true);
    NodeAssert.equal(listeners.size, 2);
    hovered = true;
    NodeAssert.equal(reports.at(-1), false);
    listeners.get("pointerenter")!();
    NodeAssert.equal(reports.at(-1), true);
    const beforeStale = reports.length;
    body.dataset.meetingPointerVersion = `${kind}:stale`;
    listeners.get("pointerleave")!();
    NodeAssert.equal(reports.length, beforeStale);
    NodeAssert.equal(NodeVM.runInNewContext(script, context), false);
    body.dataset.meetingPointerVersion = initialVersion;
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
