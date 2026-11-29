import type { AlwaysOnSettings, ProactiveUrgency } from "@t3tools/contracts";

export const ALWAYS_ON_DEDUPE_WINDOW_MS = 12 * 60 * 60 * 1000;

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const MINUTES_PER_DAY = 24 * 60;

export interface AlwaysOnRecentCard {
  readonly createdAtMs: number;
  readonly dedupeKey: string | null;
}

export interface AlwaysOnDeliveryInput {
  readonly nowMs: number;
  readonly timeZone: string;
  readonly settings: Pick<AlwaysOnSettings, "quietHours" | "limits" | "breakThrough">;
  readonly urgency: ProactiveUrgency;
  readonly dedupeKey: string | null;
  /** Cards already accepted in the last day, whether delivered or held. */
  readonly recent: ReadonlyArray<AlwaysOnRecentCard>;
}

export type AlwaysOnDropReason = "duplicate" | "hourly_limit" | "daily_limit";

export type AlwaysOnDeliveryDecision =
  | { readonly action: "deliver" }
  /** Shown in the feed now; the phone is not alerted until `releaseAtMs`. */
  | { readonly action: "hold"; readonly releaseAtMs: number }
  | { readonly action: "drop"; readonly reason: AlwaysOnDropReason; readonly retryAtMs: number };

export function parseTimeOfDayMinutes(value: string): number {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!match) throw new RangeError(`Not a HH:MM time of day: ${value}`);
  return Number(match[1]) * 60 + Number(match[2]);
}

const formatterByZone = new Map<string, Intl.DateTimeFormat>();

function zoneFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatterByZone.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hourCycle: "h23",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatterByZone.set(timeZone, formatter);
  }
  return formatter;
}

function localClock(
  nowMs: number,
  timeZone: string,
): { readonly minuteOfDay: number; readonly second: number } {
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const part of zoneFormatter(timeZone).formatToParts(nowMs)) {
    if (part.type === "hour") hour = Number(part.value);
    else if (part.type === "minute") minute = Number(part.value);
    else if (part.type === "second") second = Number(part.value);
  }
  return { minuteOfDay: hour * 60 + minute, second };
}

/** Quiet hours may wrap midnight. Equal start and end is an empty window, never a full-day mute. */
export function isInQuietHours(
  nowMs: number,
  quietHours: AlwaysOnSettings["quietHours"],
  timeZone: string,
): boolean {
  if (!quietHours.enabled) return false;
  const start = parseTimeOfDayMinutes(quietHours.start);
  const end = parseTimeOfDayMinutes(quietHours.end);
  if (start === end) return false;
  const { minuteOfDay } = localClock(nowMs, timeZone);
  return start < end
    ? minuteOfDay >= start && minuteOfDay < end
    : minuteOfDay >= start || minuteOfDay < end;
}

/** The next moment the local clock reads the window's end. */
export function nextQuietHoursEndMs(
  nowMs: number,
  quietHours: AlwaysOnSettings["quietHours"],
  timeZone: string,
): number {
  const end = parseTimeOfDayMinutes(quietHours.end);
  const wallMinute = (ms: number) => localClock(ms, timeZone).minuteOfDay;
  const { minuteOfDay, second } = localClock(nowMs, timeZone);
  const delta = (end - minuteOfDay + MINUTES_PER_DAY) % MINUTES_PER_DAY || MINUTES_PER_DAY;
  const candidate = nowMs - second * 1000 + delta * MINUTE_MS;
  // A clock change between now and then shifts the wall time; one correction lands on `end`.
  const half = MINUTES_PER_DAY / 2;
  const diff = end - wallMinute(candidate);
  const drift = ((((diff + half) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY) - half;
  return candidate + drift * MINUTE_MS;
}

function oldestWithin(
  recent: ReadonlyArray<AlwaysOnRecentCard>,
  nowMs: number,
  windowMs: number,
): { readonly count: number; readonly oldestMs: number } {
  let count = 0;
  let oldestMs = nowMs;
  for (const card of recent) {
    if (card.createdAtMs > nowMs - windowMs) {
      count += 1;
      if (card.createdAtMs < oldestMs) oldestMs = card.createdAtMs;
    }
  }
  return { count, oldestMs };
}

/**
 * Order matters: duplicates and limits drop a card before quiet hours can hold it, so a held card
 * is always one that will alert later.
 */
export function decideAlwaysOnDelivery(input: AlwaysOnDeliveryInput): AlwaysOnDeliveryDecision {
  const { nowMs, recent, settings } = input;

  if (input.dedupeKey !== null) {
    const earlier = recent.find(
      (card) =>
        card.dedupeKey === input.dedupeKey && card.createdAtMs > nowMs - ALWAYS_ON_DEDUPE_WINDOW_MS,
    );
    if (earlier) {
      return {
        action: "drop",
        reason: "duplicate",
        retryAtMs: earlier.createdAtMs + ALWAYS_ON_DEDUPE_WINDOW_MS,
      };
    }
  }

  const hour = oldestWithin(recent, nowMs, HOUR_MS);
  if (hour.count >= settings.limits.perHour) {
    return { action: "drop", reason: "hourly_limit", retryAtMs: hour.oldestMs + HOUR_MS };
  }
  const day = oldestWithin(recent, nowMs, DAY_MS);
  if (day.count >= settings.limits.perDay) {
    return { action: "drop", reason: "daily_limit", retryAtMs: day.oldestMs + DAY_MS };
  }

  if (isInQuietHours(nowMs, settings.quietHours, input.timeZone)) {
    if (input.urgency === "time_sensitive" && settings.breakThrough) return { action: "deliver" };
    return {
      action: "hold",
      releaseAtMs: nextQuietHoursEndMs(nowMs, settings.quietHours, input.timeZone),
    };
  }
  return { action: "deliver" };
}

export interface AlwaysOnAlertCard {
  readonly createdAtMs: number;
  readonly held: boolean;
  readonly releaseAtMs: number | null;
  readonly title: string;
  readonly summary: string;
}

export interface AlwaysOnAlertState {
  readonly phase: string;
  readonly headline: string;
  readonly detail?: string | undefined;
}

/**
 * A bot's runs alert the phone only for a card it shared, or when the person has to act. Without
 * this, every scheduled wake would buzz "Assistant is working" and "Assistant finished".
 */
export function gateAlwaysOnAlert<State extends AlwaysOnAlertState>(input: {
  readonly state: State | null;
  readonly runStartedAtMs: number | null;
  readonly nowMs: number;
  readonly cards: ReadonlyArray<AlwaysOnAlertCard>;
}): State | null {
  const { state } = input;
  if (state === null) return null;
  if (state.phase !== "completed") {
    return state.phase === "starting" || state.phase === "running" || state.phase === "stale"
      ? null
      : state;
  }
  let chosen: AlwaysOnAlertCard | null = null;
  for (const card of input.cards) {
    if (input.runStartedAtMs !== null && card.createdAtMs < input.runStartedAtMs) continue;
    if (card.held && (card.releaseAtMs === null || card.releaseAtMs > input.nowMs)) continue;
    if (chosen === null || card.createdAtMs > chosen.createdAtMs) chosen = card;
  }
  if (chosen === null) return null;
  return {
    ...state,
    headline: chosen.title,
    ...(chosen.summary === "" ? {} : { detail: chosen.summary }),
  };
}

/**
 * A card names a path inside one app, never a URL. A leading `//` or `/\` reads as a host to a
 * browser, so both are refused along with anything that is not plain printable path text.
 */
export function isSafeAlwaysOnAppPath(path: string): boolean {
  return (
    path.length > 0 &&
    path.length <= 512 &&
    path.startsWith("/") &&
    !path.startsWith("//") &&
    !path.includes("\\") &&
    !/[\u0000- \u007f]/.test(path)
  );
}
