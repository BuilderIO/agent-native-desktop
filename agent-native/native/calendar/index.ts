/** Calendar desktop integration. Fetch must use the Calendar window's authenticated Electron session. */
export type CalendarEvent = {
  id: string;
  calendarId: string;
  title: string;
  startAt: string;
  endAt: string;
  allDay?: boolean;
  calendarVisible?: boolean;
  status?: string;
  titleMissing?: boolean;
  attendees?: unknown[];
  description?: string;
  location?: string;
  htmlLink?: string;
  hangoutLink?: string;
  conferenceLinks?: { url?: string; uri?: string }[];
};
export type CalendarSettings = {
  enabled: boolean;
  eventHorizonDays: number;
  includeAllDayEvents: boolean;
  includeEventsWithoutParticipants: boolean;
  includeEventsWithoutDetails: boolean;
  previewMinutesBeforeEvent: string;
  showEventTitle: boolean;
  showEventTime: boolean;
  upcomingMeetingMinutes: "none" | "start" | 1 | 2 | 3 | 5;
  upcomingMeetingSound: "none" | "blip" | "bell" | "tap";
  shortcut: string | null;
  startAtLogin: boolean;
};
export const defaults: CalendarSettings = {
  enabled: false,
  eventHorizonDays: 3,
  includeAllDayEvents: false,
  includeEventsWithoutParticipants: true,
  includeEventsWithoutDetails: true,
  previewMinutesBeforeEvent: "720",
  showEventTitle: true,
  showEventTime: true,
  upcomingMeetingMinutes: "none",
  upcomingMeetingSound: "blip",
  shortcut: null,
  startAtLogin: false,
};
type Timer = ReturnType<typeof setTimeout>;
export type CalendarHost = {
  fetch: (url: string) => Promise<{ ok: boolean; status?: number; json: () => Promise<unknown> }>;
  openCalendar: (event?: CalendarEvent) => void;
  notify: (event: CalendarEvent, sound: CalendarSettings["upcomingMeetingSound"]) => void;
  onError: (error: Error) => void;
  now?: () => number;
  setTimeout?: (fn: () => void, ms: number) => Timer;
  clearTimeout?: (timer: Timer) => void;
  onEvents?: (events: CalendarEvent[]) => void;
};
function readEvents(payload: unknown): CalendarEvent[] {
  if (
    !payload ||
    typeof payload !== "object" ||
    !("events" in payload) ||
    !Array.isArray(payload.events)
  )
    throw new Error("Calendar list-events returned an invalid payload");
  return payload.events.filter((value: unknown): value is CalendarEvent => {
    if (!value || typeof value !== "object") return false;
    const event = value as Record<string, unknown>;
    return (
      typeof event.id === "string" &&
      typeof event.calendarId === "string" &&
      typeof event.title === "string" &&
      typeof event.startAt === "string" &&
      typeof event.endAt === "string"
    );
  });
}
export class CalendarNative {
  private settings: CalendarSettings;
  private host: CalendarHost;
  private timers = new Map<string, Timer>();
  private notified = new Map<string, number>();
  private generation = 0;
  private active = true;
  private poll: Timer | undefined;
  constructor(host: CalendarHost, settings: Partial<CalendarSettings> = {}) {
    this.host = host;
    this.settings = { ...defaults, ...settings };
  }
  private now() {
    return this.host.now?.() ?? Date.now();
  }
  private setTimer(fn: () => void, ms: number) {
    return (this.host.setTimeout ?? setTimeout)(fn, ms);
  }
  private clearTimer(timer: Timer) {
    (this.host.clearTimeout ?? clearTimeout)(timer);
  }
  private clear() {
    for (const timer of this.timers.values()) this.clearTimer(timer);
    this.timers.clear();
  }
  async refresh(): Promise<void> {
    if (!this.active) return;
    const generation = ++this.generation;
    const now = this.now();
    const params = new URLSearchParams({
      from: new Date(now).toISOString(),
      to: new Date(now + Math.max(1, this.settings.eventHorizonDays) * 86400000).toISOString(),
    });
    try {
      const response = await this.host.fetch(`/_agent-native/actions/list-events?${params}`);
      if (!response.ok)
        throw new Error(`Calendar list-events failed (${response.status ?? "network"})`);
      const payload = readEvents(await response.json());
      if (!this.active || generation !== this.generation) return;
      const events: CalendarEvent[] = payload.filter(
        (event: CalendarEvent) =>
          event &&
          event.id &&
          event.calendarId &&
          event.status !== "cancelled" &&
          event.calendarVisible !== false &&
          Number.isFinite(Date.parse(event.startAt)) &&
          Date.parse(event.startAt) >= now,
      );
      this.host.onEvents?.(events);
      this.clear();
      for (const [key, end] of this.notified) if (end < now) this.notified.delete(key);
      if (this.settings.upcomingMeetingMinutes === "none") return;
      const lead =
        this.settings.upcomingMeetingMinutes === "start"
          ? 0
          : this.settings.upcomingMeetingMinutes * 60000;
      for (const event of events) {
        if (event.allDay) continue;
        const start = Date.parse(event.startAt);
        const key = `${event.calendarId}\0${event.id}\0${start}`;
        if (this.notified.has(key)) continue;
        const delay = Math.max(0, start - lead - now);
        this.timers.set(
          key,
          this.setTimer(() => {
            this.timers.delete(key);
            void this.confirmAndNotify(event, key);
          }, delay),
        );
      }
    } catch (error) {
      if (this.active && generation === this.generation) {
        this.clear();
        this.host.onError(error instanceof Error ? error : new Error(String(error)));
      }
    }
  }
  private async confirmAndNotify(event: CalendarEvent, key: string) {
    const generation = this.generation;
    const start = Date.parse(event.startAt);
    const params = new URLSearchParams({
      from: new Date(Math.max(0, start - 1)).toISOString(),
      to: new Date(start + 1).toISOString(),
    });
    try {
      const response = await this.host.fetch(`/_agent-native/actions/list-events?${params}`);
      if (!response.ok)
        throw new Error(`Calendar reminder verification failed (${response.status ?? "network"})`);
      const payload = readEvents(await response.json());
      if (!this.active || generation !== this.generation) return;
      const current = payload.find(
        (e: CalendarEvent) =>
          e.id === event.id &&
          e.calendarId === event.calendarId &&
          e.startAt === event.startAt &&
          e.status !== "cancelled" &&
          e.calendarVisible !== false,
      );
      if (current && this.now() <= start + 60000 && !this.notified.has(key)) {
        this.notified.set(key, Date.parse(current.endAt) || start + 86400000);
        this.host.notify(current, this.settings.upcomingMeetingSound);
      }
    } catch (error) {
      if (this.active) this.host.onError(error instanceof Error ? error : new Error(String(error)));
    }
  }
  start() {
    if (this.poll || !this.active) return;
    const tick = async () => {
      await this.refresh();
      if (this.active) this.poll = this.setTimer(tick, 60000);
    };
    void tick();
  }
  updateSettings(patch: Partial<CalendarSettings>) {
    this.settings = { ...this.settings, ...patch };
    void this.refresh();
  }
  logout() {
    this.active = false;
    ++this.generation;
    this.clear();
    if (this.poll) this.clearTimer(this.poll);
    this.poll = undefined;
    this.notified.clear();
    this.host.onEvents?.([]);
  }
  dispose() {
    this.logout();
  }
}
