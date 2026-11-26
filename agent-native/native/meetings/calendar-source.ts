export class CalendarUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CalendarUnavailableError";
  }
}

type Session = { fetch(url: string, init?: RequestInit): Promise<Response> };
export type CalendarMeeting = {
  notificationEligible?: boolean;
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
        ...(e.notificationEligible === undefined
          ? {}
          : { notificationEligible: e.notificationEligible === true }),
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

const snapshotPageSize = 100;
const snapshotMaxPages = 20;
const maxEventIdLength = 119;
const maxDocumentIdLength = 128;
const maxTitleLength = 500;
const maxLocationLength = 500;
const maxUrlLength = 2048;
const maxAttendees = 100;
const maxEmailLength = 320;
const maxNameLength = 500;
const maxWindowMs = 8 * 24 * 60 * 60 * 1000;

export type CalendarSnapshotEvent = {
  notificationEligible?: boolean;
  id: string;
  title: string;
  scheduledStart: string;
  scheduledEnd: string;
  calendarId?: string;
  joinUrl?: string;
  location?: string;
  documentId?: string;
  allDay?: boolean;
  attendees?: Array<{ email: string; name: string | null }>;
};
export type CalendarProviderState = {
  connectionCount: number;
  needsConnection: boolean;
  partial: boolean;
};
export type CalendarSnapshot = {
  events: CalendarSnapshotEvent[];
  providerState: CalendarProviderState;
  endAfter: string;
  startBefore: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDateOnly(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function localDateMidnight(value: string): number {
  const [year = NaN, month = NaN, day = NaN] = value.split("-").map(Number);
  const date = new Date(year, month - 1, day, 0, 0, 0, 0);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day)
    throw new CalendarUnavailableError("Invalid calendar event time");
  return date.getTime();
}

function parseProviderState(value: unknown): CalendarProviderState {
  if (!isRecord(value)) throw new CalendarUnavailableError("Invalid calendar provider state");
  const { connectionCount, needsConnection, partial } = value;
  if (
    typeof connectionCount !== "number" ||
    !Number.isInteger(connectionCount) ||
    connectionCount < 0 ||
    connectionCount > 100 ||
    typeof needsConnection !== "boolean" ||
    typeof partial !== "boolean"
  )
    throw new CalendarUnavailableError("Invalid calendar provider state");
  return { connectionCount, needsConnection, partial };
}

function safeJoinUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > maxUrlLength) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || !url.hostname || url.username || url.password)
      return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

function parseAttendees(value: unknown): Array<{ email: string; name: string | null }> | undefined {
  if (!Array.isArray(value)) return undefined;
  const attendees: Array<{ email: string; name: string | null }> = [];
  for (const attendee of value.slice(0, maxAttendees)) {
    if (!isRecord(attendee) || typeof attendee.email !== "string") continue;
    const email = attendee.email.trim();
    if (!email || email.length > maxEmailLength || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      continue;
    attendees.push({
      email,
      name: typeof attendee.name === "string" ? attendee.name.slice(0, maxNameLength) : null,
    });
  }
  return attendees.length ? attendees : undefined;
}

function parseSnapshotEvent(value: unknown): CalendarSnapshotEvent {
  if (!isRecord(value)) throw new CalendarUnavailableError("Invalid calendar event");
  const id = typeof value.id === "string" ? value.id : "";
  if (!id || id.length > maxEventIdLength)
    throw new CalendarUnavailableError("Invalid calendar event");
  if (
    typeof value.title !== "string" ||
    typeof value.startTime !== "string" ||
    typeof value.endTime !== "string"
  )
    throw new CalendarUnavailableError("Invalid calendar event");
  const startRaw = value.startTime;
  const endRaw = value.endTime;
  const markedAllDay = value.allDay === true;
  const allDay = markedAllDay || isDateOnly(startRaw) || isDateOnly(endRaw);
  let scheduledStart: string;
  let scheduledEnd: string;
  if (allDay) {
    if (!isDateOnly(startRaw) || !isDateOnly(endRaw))
      throw new CalendarUnavailableError("Invalid calendar event time");
    const startMs = localDateMidnight(startRaw);
    const endMs = localDateMidnight(endRaw);
    if (endMs <= startMs) throw new CalendarUnavailableError("Invalid calendar event time");
    scheduledStart = new Date(startMs).toISOString();
    scheduledEnd = new Date(endMs).toISOString();
  } else {
    if (startRaw.length > 64 || endRaw.length > 64)
      throw new CalendarUnavailableError("Invalid calendar event time");
    const startMs = Date.parse(startRaw);
    const endMs = Date.parse(endRaw);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs)
      throw new CalendarUnavailableError("Invalid calendar event time");
    scheduledStart = startRaw;
    scheduledEnd = endRaw;
  }
  const event: CalendarSnapshotEvent = {
    id,
    title: value.title.slice(0, maxTitleLength),
    scheduledStart,
    scheduledEnd,
    allDay,
  };
  if (value.calendarId !== undefined) {
    if (typeof value.calendarId !== "string" || !value.calendarId || value.calendarId.length > 1000)
      throw new CalendarUnavailableError("Invalid calendar event");
    event.calendarId = value.calendarId;
  }
  if (value.notificationEligible !== undefined)
    event.notificationEligible = value.notificationEligible === true;
  const joinUrl = safeJoinUrl(value.joinUrl);
  if (joinUrl) event.joinUrl = joinUrl;
  if (typeof value.location === "string")
    event.location = value.location.slice(0, maxLocationLength);
  if (
    typeof value.documentId === "string" &&
    value.documentId &&
    value.documentId.length <= maxDocumentIdLength
  )
    event.documentId = value.documentId;
  const attendees = parseAttendees(value.attendees);
  if (attendees) event.attendees = attendees;
  return event;
}

export async function readMeetingCalendarSnapshot<S extends Session>(options: {
  session(): S;
  identity(session: S): Promise<string>;
  origin: string;
  now(): number;
  signal?: AbortSignal;
}): Promise<CalendarSnapshot> {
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
  const endAfter = new Date(now).toISOString();
  const startBeforeDate = new Date(now);
  startBeforeDate.setHours(0, 0, 0, 0);
  startBeforeDate.setDate(startBeforeDate.getDate() + 2);
  const startBefore = startBeforeDate.toISOString();
  if (Date.parse(startBefore) - Date.parse(endAfter) > maxWindowMs)
    throw new CalendarUnavailableError("Invalid calendar window");
  const meetings = new Map<string, CalendarSnapshotEvent>();
  let providerState: CalendarProviderState | null = null;
  for (let page = 0; page < snapshotMaxPages; page++) {
    await valid();
    check();
    const url = new URL("/_agent-native/actions/list-meeting-calendar-events", options.origin);
    url.searchParams.set("includeConnected", "true");
    url.searchParams.set("endAfter", endAfter);
    url.searchParams.set("startBefore", startBefore);
    url.searchParams.set("limit", String(snapshotPageSize));
    url.searchParams.set("offset", String(page * snapshotPageSize));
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
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new CalendarUnavailableError("Invalid calendar response");
    }
    await valid();
    check();
    if (!isRecord(payload)) throw new CalendarUnavailableError("Invalid calendar response");
    const state = parseProviderState(payload.providerState);
    if (
      providerState &&
      (providerState.connectionCount !== state.connectionCount ||
        providerState.needsConnection !== state.needsConnection)
    )
      throw new CalendarUnavailableError("Calendar connection changed during paging");
    providerState ??= state;
    providerState.partial ||= state.partial;
    if (
      !Array.isArray(payload.events) ||
      payload.events.length > snapshotPageSize ||
      typeof payload.hasMore !== "boolean"
    )
      throw new CalendarUnavailableError("Invalid calendar response");
    for (const item of payload.events) {
      const event = parseSnapshotEvent(item);
      meetings.set(event.id, event);
    }
    if (!payload.hasMore) {
      if (!providerState) throw new CalendarUnavailableError("Invalid calendar response");
      const events = [...meetings.values()]
        .filter((meeting) => Date.parse(meeting.scheduledEnd) > now)
        .sort(
          (a, b) =>
            Date.parse(a.scheduledStart) - Date.parse(b.scheduledStart) || a.id.localeCompare(b.id),
        )
        .slice(0, snapshotMaxPages * snapshotPageSize);
      return { events, providerState, endAfter, startBefore };
    }
    if (page === snapshotMaxPages - 1)
      throw new CalendarUnavailableError("Calendar exceeds the supported page limit");
  }
  throw new CalendarUnavailableError("Calendar unavailable");
}

export async function openCalendarMeetingNote<S extends Session>(options: {
  session(): S;
  identity(session: S): Promise<string>;
  origin: string;
  eventId: string;
  expectedStart?: string;
  endAfter: string;
  startBefore: string;
  signal?: AbortSignal;
}): Promise<string> {
  const session = options.session();
  const check = () => {
    if (options.signal?.aborted || options.session() !== session)
      throw new CalendarUnavailableError("Calendar session changed");
  };
  check();
  if (!options.eventId || options.eventId.length > maxEventIdLength)
    throw new CalendarUnavailableError("Invalid calendar event");
  const endMs = Date.parse(options.endAfter);
  const startMs = Date.parse(options.startBefore);
  if (
    !Number.isFinite(endMs) ||
    !Number.isFinite(startMs) ||
    startMs <= endMs ||
    startMs - endMs > maxWindowMs
  )
    throw new CalendarUnavailableError("Invalid calendar window");
  const identity = await options.identity(session);
  check();
  if (!identity) throw new CalendarUnavailableError("Calendar session unavailable");
  const valid = async () => {
    check();
    const current = await options.identity(session);
    check();
    if (current !== identity) throw new CalendarUnavailableError("Calendar session changed");
  };
  const request = async (expectedStart?: string) => {
    await valid();
    check();
    const response = await session.fetch(
      new URL("/_agent-native/actions/open-calendar-meeting-note", options.origin).href,
      {
        method: "POST",
        credentials: "include",
        redirect: "error",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          "X-Agent-Native-CSRF": "1",
        },
        body: JSON.stringify({
          eventId: options.eventId,
          expectedStart,
          endAfter: options.endAfter,
          startBefore: options.startBefore,
        }),
        ...(options.signal ? { signal: options.signal } : {}),
      },
    );
    await valid();
    check();
    if (expectedStart !== undefined && (response.status === 400 || response.status === 422)) return;
    if (!response.ok) throw new CalendarUnavailableError("Calendar note request failed");
    const payload: unknown = await response.json().catch(() => undefined);
    await valid();
    check();
    if (expectedStart !== undefined) {
      if (!isRecord(payload) || !("expectedStart" in payload)) return;
      if (
        typeof payload.expectedStart !== "string" ||
        Date.parse(payload.expectedStart) !== Date.parse(expectedStart)
      )
        throw new CalendarUnavailableError("Calendar event changed");
    }
    const id = isRecord(payload) && isRecord(payload.note) ? payload.note.id : undefined;
    if (typeof id !== "string" || !id || id.length > maxDocumentIdLength)
      throw new CalendarUnavailableError("Invalid calendar note response");
    return id;
  };
  const id =
    (await request(options.expectedStart)) ??
    (options.expectedStart === undefined ? undefined : await request());
  if (!id) throw new CalendarUnavailableError("Invalid calendar note response");
  return id;
}
