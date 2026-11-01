import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { CalendarNative, type CalendarEvent, type CalendarHost } from "./index.ts";

type Timer = ReturnType<typeof setTimeout>;
const event: CalendarEvent = {
  id: "a",
  calendarId: "c",
  title: "Meeting",
  startAt: "2026-01-01T12:10:00Z",
  endAt: "2026-01-01T13:00:00Z",
  allDay: false,
  calendarVisible: true,
};
function fixture() {
  let events: CalendarEvent[] = [event];
  let responseOk = true;
  let payload: unknown;
  let next = 0;
  const timers = new Map<Timer, () => void>();
  const urls: string[] = [];
  const shown: string[] = [];
  const errors: Error[] = [];
  const host: CalendarHost = {
    now: () => Date.parse("2026-01-01T12:00:00Z"),
    setTimeout: (fn) => {
      const id = ++next as unknown as Timer;
      timers.set(id, fn);
      return id;
    },
    clearTimeout: (id) => {
      timers.delete(id);
    },
    fetch: async (url) => {
      urls.push(url);
      return {
        ok: responseOk,
        status: responseOk ? 200 : 401,
        json: async () => payload ?? { events },
      };
    },
    openCalendar: () => {},
    notify: (e) => {
      shown.push(e.title);
    },
    onError: (error) => {
      errors.push(error);
    },
  };
  return {
    host,
    timers,
    urls,
    shown,
    errors,
    setEvents: (value: CalendarEvent[]) => {
      events = value;
    },
    setPayload: (value: unknown) => {
      payload = value;
    },
    unauthenticate: () => {
      responseOk = false;
    },
  };
}
NodeTest.test(
  "refresh uses the read-only list action and cancels edited or deleted reminders",
  async () => {
    const f = fixture();
    const calendar = new CalendarNative(f.host, { upcomingMeetingMinutes: 5 });
    await calendar.refresh();
    NodeAssert.match(f.urls[0]!, /\/_agent-native\/actions\/list-events\?/);
    NodeAssert.equal(f.timers.size, 1);
    f.setEvents([{ ...event, startAt: "2026-01-01T12:20:00Z" }]);
    await calendar.refresh();
    NodeAssert.equal(f.timers.size, 1);
    f.setEvents([]);
    await calendar.refresh();
    NodeAssert.equal(f.timers.size, 0);
    NodeAssert.deepEqual(f.shown, []);
    calendar.dispose();
  },
);
NodeTest.test(
  "unauthenticated or invalid identity response clears scheduled reminders",
  async () => {
    for (const invalid of ["unauthorized", "invalid"]) {
      const f = fixture();
      const calendar = new CalendarNative(f.host, { upcomingMeetingMinutes: 1 });
      await calendar.refresh();
      NodeAssert.equal(f.timers.size, 1);
      if (invalid === "unauthorized") f.unauthenticate();
      else f.setPayload({ user: null });
      await calendar.refresh();
      NodeAssert.equal(f.timers.size, 0);
      NodeAssert.equal(f.errors.length, 1);
      calendar.dispose();
    }
  },
);
NodeTest.test("logout invalidates an in-flight refresh", async () => {
  const f = fixture();
  let resolve!: (value: Awaited<ReturnType<CalendarHost["fetch"]>>) => void;
  const calendar = new CalendarNative({
    ...f.host,
    fetch: () =>
      new Promise((r) => {
        resolve = r;
      }),
  });
  const refresh = calendar.refresh();
  calendar.logout();
  resolve({ ok: true, json: async () => ({ events: [event] }) });
  await refresh;
  NodeAssert.equal(f.timers.size, 0);
});

NodeTest.test("a due reminder re-reads the event before notifying", async () => {
  const f = fixture();
  let notified!: () => void;
  const notification = new Promise<void>((resolve) => {
    notified = resolve;
  });
  const calendar = new CalendarNative(
    {
      ...f.host,
      notify: (event) => {
        f.host.notify(event, "none");
        notified();
      },
    },
    { upcomingMeetingMinutes: 5 },
  );
  await calendar.refresh();
  const callback = [...f.timers.values()][0];
  NodeAssert.ok(callback);
  callback();
  await notification;
  NodeAssert.equal(f.urls.length, 2);
  NodeAssert.ok(f.urls.every((url) => url.startsWith("/_agent-native/actions/list-events?")));
  NodeAssert.deepEqual(f.shown, ["Meeting"]);
  calendar.dispose();
});
