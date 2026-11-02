export class CalendarUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CalendarUnavailableError";
  }
}

type Session = { fetch(url: string, init?: RequestInit): Promise<Response> };
export type CalendarMeeting = {
  id: string;
  title: string;
  scheduledStart: string;
  scheduledEnd: string;
};

export async function readMeetingCalendar<S extends Session>(options: {
  session(): S;
  identity(session: S): Promise<string>;
  origin: string;
  now(): number;
  signal?: AbortSignal;
}): Promise<CalendarMeeting[]> {
  const session = options.session();
  const check = () => {
    if (options.signal?.aborted || options.session() !== session)
      throw new CalendarUnavailableError("Calendar session changed");
  };
  check();
  const identity = await options.identity(session);
  check();
  if (!identity) throw new CalendarUnavailableError("Calendar session unavailable");
  const valid = async () => {
    check();
    const current = await options.identity(session);
    check();
    if (current !== identity) throw new CalendarUnavailableError("Calendar session changed");
  };
  const now = options.now();
  if (!Number.isFinite(now)) throw new CalendarUnavailableError("Invalid calendar time");
  const meetings = new Map<string, CalendarMeeting>();
  for (let page = 0; page < 20; page++) {
    await valid();
    check();
    const url = new URL("/_agent-native/actions/list-meeting-calendar-events", options.origin);
    url.searchParams.set("limit", "100");
    url.searchParams.set("offset", String(page * 100));
    const response = await session.fetch(url.href, {
      method: "GET",
      credentials: "include",
      redirect: "error",
      cache: "no-store",
      ...(options.signal ? { signal: options.signal } : {}),
    });
    await valid();
    check();
    if (!response.ok) throw new CalendarUnavailableError("Calendar request failed");
    const payload: unknown = await response.json();
    await valid();
    check();
    if (!payload || typeof payload !== "object")
      throw new CalendarUnavailableError("Invalid calendar response");
    const data = payload as Record<string, unknown>;
    if (
      !Array.isArray(data.events) ||
      data.events.length > 100 ||
      typeof data.hasMore !== "boolean"
    )
      throw new CalendarUnavailableError("Invalid calendar response");
    for (const item of data.events) {
      if (!item || typeof item !== "object")
        throw new CalendarUnavailableError("Invalid calendar event");
      const e = item as Record<string, unknown>;
      if (
        typeof e.id !== "string" ||
        !e.id ||
        typeof e.title !== "string" ||
        typeof e.startTime !== "string" ||
        typeof e.endTime !== "string"
      )
        throw new CalendarUnavailableError("Invalid calendar event");
      const start = Date.parse(e.startTime),
        end = Date.parse(e.endTime);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end < start)
        throw new CalendarUnavailableError("Invalid calendar event time");
      meetings.set(e.id, {
        id: e.id,
        title: e.title,
        scheduledStart: e.startTime,
        scheduledEnd: e.endTime,
      });
    }
    if (!data.hasMore)
      return [...meetings.values()]
        .filter((meeting) => Date.parse(meeting.scheduledEnd) > now)
        .sort(
          (a, b) =>
            Date.parse(a.scheduledStart) - Date.parse(b.scheduledStart) || a.id.localeCompare(b.id),
        )
        .slice(0, 200);
    if (page === 19)
      throw new CalendarUnavailableError("Calendar exceeds the supported page limit");
  }
  throw new CalendarUnavailableError("Calendar unavailable");
}
