import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import {
  openCalendarMeetingNote,
  readMeetingCalendar,
  readMeetingCalendarSnapshot,
  CalendarUnavailableError,
} from "./calendar-source.ts";

const row = (id: string, startTime = "2026-11-01T12:00:00Z", endTime = "2026-11-01T13:00:00Z") => ({
  id,
  title: id,
  startTime,
  endTime,
});
const now = Date.parse("2026-11-01T11:00:00Z");
NodeTest.test(
  "reads authenticated pages, skips historical records, sorts and limits upcoming",
  async () => {
    const urls: string[] = [];
    const inits: RequestInit[] = [];
    const session = {
      fetch: async (url: string, init?: RequestInit) => {
        urls.push(url);
        inits.push(init!);
        return Response.json(
          urls.length === 1
            ? {
                events: [row("old", "2025-01-01T00:00:00Z", "2025-01-01T01:00:00Z")],
                hasMore: true,
              }
            : {
                events: [
                  row("later", "2026-11-01T13:00:00Z", "2026-11-01T14:00:00Z"),
                  row("first"),
                ],
                hasMore: false,
              },
        );
      },
    };
    const result = await readMeetingCalendar({
      session: () => session,
      identity: async () => "a",
      origin: "https://example.invalid",
      now: () => now,
    });
    NodeAssert.deepEqual(
      result.map((e) => e.id),
      ["first", "later"],
    );
    NodeAssert.ok(urls[0]);
    NodeAssert.ok(urls[1]);
    NodeAssert.ok(inits[0]);
    NodeAssert.equal(
      new URL(urls[0]).pathname,
      "/_agent-native/actions/list-meeting-calendar-events",
    );
    NodeAssert.equal(new URL(urls[0]).searchParams.get("limit"), "100");
    NodeAssert.equal(new URL(urls[1]).searchParams.get("offset"), "100");
    NodeAssert.equal(inits[0].credentials, "include");
    NodeAssert.equal(inits[0].redirect, "error");
    NodeAssert.equal(inits[0].cache, "no-store");
  },
);
NodeTest.test("rejects account switch during fetch and invalid shapes", async () => {
  let identity = "a";
  const session = {
    fetch: async () => {
      identity = "b";
      return Response.json({ events: [], hasMore: false });
    },
  };
  await NodeAssert.rejects(
    readMeetingCalendar({
      session: () => session,
      identity: async () => identity,
      origin: "https://example.invalid",
      now: () => now,
    }),
  );
  const broken = {
    fetch: async () => Response.json({ events: [row("x", "invalid")], hasMore: false }),
  };
  await NodeAssert.rejects(
    readMeetingCalendar({
      session: () => broken,
      identity: async () => "a",
      origin: "https://example.invalid",
      now: () => now,
    }),
    CalendarUnavailableError,
  );
});
NodeTest.test("rejects data exceeding bounded pagination", async () => {
  let count = 0;
  const session = {
    fetch: async () => {
      count++;
      return Response.json({
        events: Array.from({ length: 100 }, (_, i) => row(`${count}-${i}`)),
        hasMore: true,
      });
    },
  };
  await NodeAssert.rejects(
    readMeetingCalendar({
      session: () => session,
      identity: async () => "a",
      origin: "https://example.invalid",
      now: () => now,
    }),
    CalendarUnavailableError,
  );
  NodeAssert.equal(count, 20);
});
NodeTest.test("later duplicate rows replace older rows before ended filtering", async () => {
  let page = 0;
  const session = {
    fetch: async () => {
      page++;
      return Response.json(
        page === 1
          ? { events: [row("same")], hasMore: true }
          : {
              events: [row("same", "2025-01-01T00:00:00Z", "2025-01-01T01:00:00Z"), row("other")],
              hasMore: false,
            },
      );
    },
  };
  const result = await readMeetingCalendar({
    session: () => session,
    identity: async () => "a",
    origin: "https://example.invalid",
    now: () => now,
  });
  NodeAssert.deepEqual(
    result.map((e) => e.id),
    ["other"],
  );
});

const snapshotEvent = (over: Record<string, unknown> = {}) => ({
  id: "e1",
  title: "Event",
  startTime: "2026-11-01T12:00:00Z",
  endTime: "2026-11-01T13:00:00Z",
  location: null,
  documentId: null,
  ...over,
});
const snapshotPage = (over: Record<string, unknown> = {}) => ({
  events: [],
  hasMore: false,
  providerState: { connectionCount: 1, needsConnection: false, partial: false },
  ...over,
});
const snapshotOptions = (session: {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
}) => ({
  session: () => session,
  identity: async () => "a",
  origin: "https://example.invalid",
  now: () => now,
});

NodeTest.test("snapshot reads a bounded connected window and maps validated events", async () => {
  const urls: string[] = [];
  const inits: RequestInit[] = [];
  const session = {
    fetch: async (url: string, init?: RequestInit) => {
      urls.push(url);
      inits.push(init!);
      return Response.json(
        snapshotPage({
          events: [
            snapshotEvent({
              id: "a",
              title: "Standup",
              location: "Room 1",
              documentId: "doc-a",
              allDay: false,
              joinUrl: "https://meet.example.com/abc",
              attendees: [{ email: "a@example.com", name: "A" }],
            }),
          ],
        }),
      );
    },
  };
  const result = await readMeetingCalendarSnapshot(snapshotOptions(session));
  NodeAssert.equal(result.events.length, 1);
  const mapped = result.events[0]!;
  NodeAssert.equal(mapped.id, "a");
  NodeAssert.equal(mapped.title, "Standup");
  NodeAssert.equal(mapped.scheduledStart, "2026-11-01T12:00:00Z");
  NodeAssert.equal(mapped.scheduledEnd, "2026-11-01T13:00:00Z");
  NodeAssert.equal(mapped.joinUrl, "https://meet.example.com/abc");
  NodeAssert.equal(mapped.location, "Room 1");
  NodeAssert.equal(mapped.documentId, "doc-a");
  NodeAssert.equal(mapped.allDay, false);
  NodeAssert.deepEqual(mapped.attendees, [{ email: "a@example.com", name: "A" }]);
  NodeAssert.deepEqual(result.providerState, {
    connectionCount: 1,
    needsConnection: false,
    partial: false,
  });
  NodeAssert.equal(result.endAfter, new Date(now).toISOString());
  NodeAssert.equal(new Date(result.startBefore).getHours(), 0);
  const span = Date.parse(result.startBefore) - Date.parse(result.endAfter);
  NodeAssert.ok(span > 0 && span <= 8 * 24 * 60 * 60 * 1000);
  const url = new URL(urls[0]!);
  NodeAssert.equal(url.pathname, "/_agent-native/actions/list-meeting-calendar-events");
  NodeAssert.equal(url.searchParams.get("includeConnected"), "true");
  NodeAssert.equal(url.searchParams.get("limit"), "100");
  NodeAssert.equal(url.searchParams.get("offset"), "0");
  NodeAssert.equal(url.searchParams.get("endAfter"), result.endAfter);
  NodeAssert.equal(url.searchParams.get("startBefore"), result.startBefore);
  NodeAssert.equal(inits[0]!.method, "GET");
  NodeAssert.equal(inits[0]!.credentials, "include");
  NodeAssert.equal(inits[0]!.redirect, "error");
  NodeAssert.equal(inits[0]!.cache, "no-store");
});

NodeTest.test("snapshot pages the bounded window and fails closed on truncation", async () => {
  const offsets: string[] = [];
  let page = 0;
  const paged = {
    fetch: async (url: string) => {
      page++;
      offsets.push(new URL(url).searchParams.get("offset")!);
      return Response.json(
        snapshotPage({
          events: [snapshotEvent({ id: `p${page}` })],
          hasMore: page === 1,
        }),
      );
    },
  };
  const result = await readMeetingCalendarSnapshot(snapshotOptions(paged));
  NodeAssert.deepEqual(offsets, ["0", "100"]);
  NodeAssert.deepEqual(
    result.events.map((e) => e.id),
    ["p1", "p2"],
  );

  let count = 0;
  const endless = {
    fetch: async () => {
      count++;
      return Response.json(snapshotPage({ events: [snapshotEvent()], hasMore: true }));
    },
  };
  await NodeAssert.rejects(
    readMeetingCalendarSnapshot(snapshotOptions(endless)),
    CalendarUnavailableError,
  );
  NodeAssert.equal(count, 20);
});

NodeTest.test("snapshot rejects missing or invalid provider state", async () => {
  const candidates: unknown[] = [
    undefined,
    {},
    { connectionCount: -1, needsConnection: false, partial: false },
    { connectionCount: 1, needsConnection: "no", partial: false },
    { connectionCount: 1, needsConnection: false },
  ];
  for (const providerState of candidates) {
    const session = {
      fetch: async () =>
        Response.json({
          events: [],
          hasMore: false,
          ...(providerState === undefined ? {} : { providerState }),
        }),
    };
    await NodeAssert.rejects(
      readMeetingCalendarSnapshot(snapshotOptions(session)),
      CalendarUnavailableError,
    );
  }
});

NodeTest.test("snapshot rejects identity or session changes without leaking events", async () => {
  let identity = "a";
  const switched = {
    fetch: async () => {
      identity = "b";
      return Response.json(snapshotPage({ events: [snapshotEvent({ id: "secret" })] }));
    },
  };
  await NodeAssert.rejects(
    readMeetingCalendarSnapshot({
      session: () => switched,
      identity: async () => identity,
      origin: "https://example.invalid",
      now: () => now,
    }),
    CalendarUnavailableError,
  );

  const session = {
    fetch: async () => Response.json(snapshotPage({ events: [snapshotEvent({ id: "x" })] })),
  };
  await NodeAssert.rejects(
    readMeetingCalendarSnapshot({
      session: () => session,
      identity: async () => "a",
      origin: "https://example.invalid",
      now: () => now,
      signal: AbortSignal.abort(),
    }),
    CalendarUnavailableError,
  );
});

NodeTest.test(
  "snapshot preserves all-day date rows at local midnight and rejects impossible times",
  async () => {
    const session = {
      fetch: async () =>
        Response.json(
          snapshotPage({
            events: [
              {
                id: "d1",
                title: "Holiday",
                startTime: "2026-11-03",
                endTime: "2026-11-04",
                allDay: true,
              },
            ],
          }),
        ),
    };
    const result = await readMeetingCalendarSnapshot(snapshotOptions(session));
    NodeAssert.equal(result.events[0]!.allDay, true);
    NodeAssert.equal(result.events[0]!.scheduledStart, new Date(2026, 10, 3).toISOString());
    NodeAssert.equal(result.events[0]!.scheduledEnd, new Date(2026, 10, 4).toISOString());

    const broken = {
      fetch: async () =>
        Response.json(
          snapshotPage({
            events: [
              {
                id: "x",
                title: "Impossible",
                startTime: "2026-02-30",
                endTime: "2026-03-02",
                allDay: true,
              },
            ],
          }),
        ),
    };
    await NodeAssert.rejects(
      readMeetingCalendarSnapshot(snapshotOptions(broken)),
      CalendarUnavailableError,
    );
  },
);

NodeTest.test("snapshot drops unsafe links and filters unvalidated fields", async () => {
  const session = {
    fetch: async () =>
      Response.json(
        snapshotPage({
          events: [
            snapshotEvent({
              id: "u",
              joinUrl: "javascript:alert(1)",
              location: "L",
              attendees: [{ email: "not-an-email" }, { email: "ok@example.com", name: "Ok" }],
            }),
          ],
        }),
      ),
  };
  const result = await readMeetingCalendarSnapshot(snapshotOptions(session));
  NodeAssert.equal(result.events[0]!.joinUrl, undefined);
  NodeAssert.deepEqual(result.events[0]!.attendees, [{ email: "ok@example.com", name: "Ok" }]);
});

NodeTest.test("open posts through the guarded action and returns a bounded note id", async () => {
  const urls: string[] = [];
  const inits: RequestInit[] = [];
  const session = {
    fetch: async (url: string, init?: RequestInit) => {
      urls.push(url);
      inits.push(init!);
      return Response.json({
        expectedStart: JSON.parse(String(init?.body)).expectedStart,
        note: { id: "note-123" },
      });
    },
  };
  const eventId = "event-1";
  const expectedStart = "2026-11-01T12:00:00.000Z";
  const endAfter = "2026-11-01T11:00:00.000Z";
  const startBefore = "2026-11-03T00:00:00.000Z";
  const id = await openCalendarMeetingNote({
    session: () => session,
    identity: async () => "a",
    origin: "https://example.invalid",
    eventId,
    expectedStart,
    endAfter,
    startBefore,
  });
  NodeAssert.equal(id, "note-123");
  NodeAssert.equal(new URL(urls[0]!).pathname, "/_agent-native/actions/open-calendar-meeting-note");
  NodeAssert.equal(inits[0]!.method, "POST");
  NodeAssert.equal(inits[0]!.credentials, "include");
  NodeAssert.equal(inits[0]!.redirect, "error");
  NodeAssert.equal(inits[0]!.cache, "no-store");
  const headers = new Headers(inits[0]!.headers);
  NodeAssert.equal(headers.get("content-type"), "application/json");
  NodeAssert.equal(headers.get("x-agent-native-csrf"), "1");
  NodeAssert.deepEqual(JSON.parse(String(inits[0]!.body)), {
    eventId,
    expectedStart,
    endAfter,
    startBefore,
  });
  NodeAssert.equal(inits.length, 1);
});

NodeTest.test(
  "open retries the legacy request when the server rejects or ignores expectedStart",
  async () => {
    for (const status of [200, 400, 422]) {
      const calls: unknown[] = [];
      const eventId = "event-1";
      const expectedStart = "2026-11-01T12:00:00.000Z";
      const endAfter = "2026-11-01T11:00:00.000Z";
      const startBefore = "2026-11-03T00:00:00.000Z";
      const session = {
        fetch: async (_url: string, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body));
          calls.push(body);
          if ("expectedStart" in body) {
            return status === 200
              ? Response.json({ note: { id: "unconfirmed" } })
              : Response.json({ error: "Unknown field expectedStart" }, { status });
          }
          return Response.json({ note: { id: "linked-calendar-note" } });
        },
      };
      const id = await openCalendarMeetingNote({
        session: () => session,
        identity: async () => "owner",
        origin: "https://example.invalid",
        eventId,
        expectedStart,
        endAfter,
        startBefore,
      });
      NodeAssert.equal(id, "linked-calendar-note");
      NodeAssert.deepEqual(calls, [
        { eventId, expectedStart, endAfter, startBefore },
        { eventId, endAfter, startBefore },
      ]);
    }
  },
);

NodeTest.test(
  "open does not drop expectedStart after an occurrence conflict or account change",
  async () => {
    for (const status of [409, 422]) {
      let identity = "owner";
      let calls = 0;
      const session = {
        fetch: async () => {
          calls++;
          if (status === 422) identity = "other";
          return Response.json({ error: "Conflict" }, { status });
        },
      };
      await NodeAssert.rejects(
        openCalendarMeetingNote({
          session: () => session,
          identity: async () => identity,
          origin: "https://example.invalid",
          eventId: "event-1",
          expectedStart: "2026-11-01T12:00:00.000Z",
          endAfter: "2026-11-01T11:00:00.000Z",
          startBefore: "2026-11-03T00:00:00.000Z",
        }),
        CalendarUnavailableError,
      );
      NodeAssert.equal(calls, 1);
    }
  },
);

NodeTest.test("open rejects identity switches and invalid note ids without retry", async () => {
  let identity = "a";
  const switched = {
    fetch: async () => {
      identity = "b";
      return Response.json({ note: { id: "n" } });
    },
  };
  await NodeAssert.rejects(
    openCalendarMeetingNote({
      session: () => switched,
      identity: async () => identity,
      origin: "https://example.invalid",
      eventId: "event-1",
      endAfter: "2026-11-01T11:00:00.000Z",
      startBefore: "2026-11-03T00:00:00.000Z",
    }),
    CalendarUnavailableError,
  );

  let calls = 0;
  const bad = {
    fetch: async () => {
      calls++;
      return Response.json({ note: { id: "" } });
    },
  };
  await NodeAssert.rejects(
    openCalendarMeetingNote({
      session: () => bad,
      identity: async () => "a",
      origin: "https://example.invalid",
      eventId: "event-1",
      endAfter: "2026-11-01T11:00:00.000Z",
      startBefore: "2026-11-03T00:00:00.000Z",
    }),
    CalendarUnavailableError,
  );
  NodeAssert.equal(calls, 1);
});

NodeTest.test("mixed page health never masks an incomplete or disconnected provider", async () => {
  for (const disconnected of [false, true]) {
    let page = 0;
    const session = {
      fetch: async () =>
        Response.json(
          snapshotPage({
            hasMore: page++ === 0,
            providerState:
              page === 1
                ? { connectionCount: 1, needsConnection: false, partial: false }
                : {
                    connectionCount: disconnected ? 0 : 1,
                    needsConnection: disconnected,
                    partial: true,
                  },
          }),
        ),
    };
    const result = readMeetingCalendarSnapshot(snapshotOptions(session));
    if (disconnected) await NodeAssert.rejects(result, CalendarUnavailableError);
    else NodeAssert.equal((await result).providerState.partial, true);
  }
});

NodeTest.test(
  "both calendar readers retain only a literal positive notification classification",
  async () => {
    for (const flag of [true, false, "true", undefined]) {
      const event = {
        ...row("eligibility"),
        ...(flag === undefined ? {} : { notificationEligible: flag }),
      };
      const session = { fetch: async () => Response.json(snapshotPage({ events: [event] })) };
      const legacy = await readMeetingCalendar(snapshotOptions(session));
      const snapshot = await readMeetingCalendarSnapshot(snapshotOptions(session));
      for (const mapped of [legacy[0], snapshot.events[0]]) {
        NodeAssert.equal(
          mapped?.notificationEligible,
          flag === undefined ? undefined : flag === true,
        );
      }
    }
  },
);
