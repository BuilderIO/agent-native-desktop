import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { meetingMenuModel, bootMeetingMenuBar, type MenuBarEvent } from "./menubar.ts";
const now = new Date(2026, 10, 1, 12).getTime();
const event = (id: string, minutes: number, duration = 30): MenuBarEvent => ({
  id,
  title: `QA test ${id}`,
  scheduledStart: new Date(now + minutes * 60000).toISOString(),
  scheduledEnd: new Date(now + (minutes + duration) * 60000).toISOString(),
});
NodeTest.test(
  "title follows current, imminent handoff, Unicode truncation and local-day bounds",
  () => {
    const model = (events: MenuBarEvent[], internalOnly = false) =>
      meetingMenuModel({ phase: "ready", events }, { now, internalOnly });
    NodeAssert.equal(model([]).title, "");
    NodeAssert.equal(model([event("later", 70)]).title, " QA test later\u2009•\u2009in 1h 10m");
    NodeAssert.match(model([event("call", -1)]).title, /29m left$/);
    NodeAssert.match(model([event("call", -0.5)]).title, /now$/);
    NodeAssert.match(model([event("call", -5), event("next", 5)]).title, /QA test next.*in 5m$/);
    NodeAssert.match(model([event("call", -5), event("next", 6)]).title, /QA test call/);
    NodeAssert.equal(
      model([{ ...event("long", 10), title: "🙂".repeat(20) }], true).title,
      ` ${"🙂".repeat(6)}..\u2009•\u2009in 10m`,
    );
    NodeAssert.equal(model([event("tomorrow", 24 * 60)]).title, "");
    NodeAssert.equal(model([{ ...event("all day", -60, 200), allDay: true }]).title, "");
  },
);
NodeTest.test(
  "menu groups highlighted then today/tomorrow and marks join only within ten minutes",
  () => {
    const current = { ...event("A&B", -5), joinUrl: "https://meet.google.com/qa-test" };
    const next = event("next", 90),
      tomorrow = event("tomorrow", 1440);
    const model = meetingMenuModel({ phase: "ready", events: [tomorrow, next, current] }, { now });
    NodeAssert.equal(model.groups[0]?.label, "Ends in 25m");
    NodeAssert.equal(model.groups[0]?.events[0]?.label, "QA test A&&B");
    NodeAssert.equal(model.groups[0]?.events[0]?.provider, "meet");
    NodeAssert.equal(model.groups[0]?.events[0]?.join, true);
    NodeAssert.equal(model.groups[1]?.label, "Today");
    NodeAssert.equal(model.groups[2]?.label, "Tomorrow");
    NodeAssert.equal(
      meetingMenuModel({ phase: "ready", events: [{ ...next, joinUrl: current.joinUrl }] }, { now })
        .groups[0]?.events[0]?.join,
      false,
    );
  },
);
NodeTest.test(
  "one owner tray survives both feed revocations and invalidates old menu actions",
  async () => {
    let created = 0,
      destroyed = 0,
      calls = 0,
      menu: Array<{ id?: string; click?: () => void }> = [];
    class Tray {
      constructor() {
        created++;
      }
      getTitle() {
        if (destroyed) throw new Error("Destroyed tray");
        return "";
      }
      setTitle() {}
      setToolTip() {}
      setContextMenu(value: typeof menu) {
        menu = value;
      }
      destroy() {
        destroyed++;
      }
    }
    const bar = bootMeetingMenuBar({
      electron: { Tray, Menu: { buildFromTemplate: (rows) => rows } },
      icon: "fixture",
      version: "1",
      now: () => now,
      actions: {
        open() {
          calls++;
        },
        newNote() {
          calls++;
        },
        settings() {},
        quit() {},
        openMeeting() {
          calls++;
        },
      },
      onError() {},
      schedule: false,
    });
    bar.update({ phase: "ready", events: [event("one", 1)] });
    const old = menu.find((row) => row.id === "meeting-event:one")!;
    NodeAssert.ok(old);
    bar.meetingTray.setTitle("ignored");
    bar.meetingTray.setContextMenu([]);
    bar.calendarTray.setContextMenu([]);
    bar.meetingTray.release();
    bar.calendarTray.release();
    NodeAssert.equal(created, 1);
    NodeAssert.equal(destroyed, 0);
    bar.update({ phase: "signed-out", events: [] });
    old.click?.();
    NodeAssert.equal(calls, 0);
    NodeAssert.ok(menu.some((row) => row.id === "meeting-login"));
    bar.dispose();
    bar.dispose();
    NodeAssert.equal(destroyed, 1);
    NodeAssert.deepEqual(bar.inspect(), { title: null, bounds: null, destroyed: true });
  },
);
NodeTest.test("disconnected and partial calendars are distinct from an empty connected day", () => {
  for (const phase of ["signed-out", "disconnected", "unavailable", "loading", "ready"] as const) {
    const result = meetingMenuModel({ phase, events: [] }, { now });
    NodeAssert.ok(result.status);
    if (phase !== "ready") NodeAssert.doesNotMatch(result.status!, /No upcoming/);
  }
});

NodeTest.test("signed-out tray entry uses the source Login label", () => {
  // The source tray's signed-out entry is exactly `Login` (main:162887)
  // and opens the home window.
  const result = meetingMenuModel({ phase: "signed-out", events: [] }, { now });
  NodeAssert.equal(result.status, "Login");
});

NodeTest.test("recording tray offers Stop transcription only while recording", () => {
  let menu: Array<{ id?: string; label?: string; click?: () => void }> = [];
  let stops = 0;
  let retries = 0;
  class Tray {
    getTitle() {
      return "";
    }
    setTitle() {}
    setToolTip() {}
    setContextMenu(value: typeof menu) {
      menu = value;
    }
    destroy() {}
  }
  const bar = bootMeetingMenuBar({
    electron: { Tray, Menu: { buildFromTemplate: (rows) => rows } },
    icon: "fixture",
    version: "1",
    now: () => now,
    actions: {
      open() {},
      newNote() {},
      settings() {},
      quit() {},
      openMeeting() {},
      stopRecording() {
        stops++;
      },
      retryFinish() {
        retries++;
      },
    },
    onError() {},
    schedule: false,
  });
  bar.update({ phase: "ready", events: [] });
  NodeAssert.ok(!menu.some((row) => row.id === "meeting-stop"));
  bar.update({ phase: "ready", events: [], recording: true });
  const stop = menu.find((row) => row.id === "meeting-stop")!;
  NodeAssert.equal(stop.label, "Stop transcription");
  stop.click?.();
  NodeAssert.equal(stops, 1);
  bar.update({ phase: "ready", events: [], pendingFinish: true });
  NodeAssert.ok(!menu.some((row) => row.id === "meeting-stop"));
  const retry = menu.find((row) => row.id === "meeting-retry-finish")!;
  NodeAssert.equal(retry.label, "Retry finishing");
  retry.click?.();
  NodeAssert.equal(retries, 1);
  bar.dispose();
});
