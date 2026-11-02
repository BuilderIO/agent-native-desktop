import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { readMeetingCalendar, CalendarUnavailableError } from "./calendar-source.ts";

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
