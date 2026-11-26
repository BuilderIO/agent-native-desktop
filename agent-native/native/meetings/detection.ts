import * as NodeCrypto from "node:crypto";
import { DEFAULT_REMINDER_LEAD_SECONDS } from "./preferences.ts";
import { CaptureHelperHost } from "./host.ts";
import {
  MeetingIdentityRefusedError,
  MeetingIdentityRevokedError,
  MeetingIdentityUnavailableError,
} from "./identity.ts";

type Helper = {
  request(
    method: string,
    params: Record<string, unknown>,
    revalidate?: () => void,
  ): Promise<unknown>;
  on(event: string, listener: (event: unknown) => void): unknown;
  removeListener(event: string, listener: (event: unknown) => void): unknown;
  stop(): Promise<void>;
};
type Event = Record<string, unknown>;
type Owner<Session> = {
  session: Session;
  identity: string;
  id: string;
  helper: Helper;
  generation: number;
  callEvents: Map<string, Promise<void>>;
};
export function detectionKeyFor(e: Event): string | undefined {
  if (e.source === "calendar") {
    const m = e.meeting;
    if (!m || typeof m !== "object") return;
    const meeting = m as Event;
    if (typeof meeting.id !== "string" || !meeting.id) return;
    return `calendar:${meeting.id}:${String(meeting.scheduled_start ?? meeting.scheduledStart ?? "")}`;
  }
  if (e.source !== "native" && e.source !== "browser") return;
  const bundle =
    e.source === "browser" && typeof e.browserBundleId === "string" && e.browserBundleId
      ? e.browserBundleId.toLowerCase()
      : null;
  if (e.episodeId !== undefined) {
    if (typeof e.episodeId !== "string" || !e.episodeId) return;
    if (e.source === "browser")
      return bundle ? JSON.stringify([e.source, bundle, e.episodeId]) : undefined;
    if (typeof e.platform === "string" && e.platform && e.platform !== "unknown")
      return JSON.stringify([e.source, e.platform, e.episodeId]);
    return;
  }
  if (typeof e.platform === "string" && e.platform && e.platform !== "unknown")
    return JSON.stringify([e.source, e.platform, bundle]);
}

export function calendarSignature(meeting: Event): string {
  return JSON.stringify([
    meeting.id,
    meeting.scheduled_start ?? meeting.scheduledStart ?? null,
    meeting.title ?? null,
    meeting.scheduled_end ?? meeting.scheduledEnd ?? null,
    meeting.join_url ?? meeting.joinUrl ?? null,
    meeting.platform ?? null,
    meeting.source ?? null,
  ]);
}

type CalendarEntry = { signature: string };

export type DetectionNotice = { event: Event; authorize(): Promise<void> };
export function createMeetingDetection<Session>(options: {
  session(): Session;
  identity(session: Session): Promise<string>;
  permissionGranted(): Promise<boolean>;
  notificationLeadSeconds?(): number;
  createHelper(): Helper;
  onNotice(notice: DetectionNotice): void;
  onEnd(notice: DetectionNotice): void;
  onCallUpdate?(notice: DetectionNotice): void;
  isRecordingKey?(key: string, event: Event): boolean;
  onAbstain?(event: Event): void;
  onClear(reason: "revoked" | "unavailable"): void;
  onError?(error: Error): void;
}) {
  let generation = 0,
    disposed = false;
  let calendar = new Map<string, CalendarEntry>();
  let owner: Owner<Session> | undefined;
  let enabling: Promise<void> | undefined;
  const seen = new Map<string, number>();
  const active = new Map<string, DetectionNotice>();
  const check = (o: Owner<Session>) => {
    if (disposed || owner !== o || generation !== o.generation || options.session() !== o.session)
      throw new MeetingIdentityRevokedError();
  };
  const valid = async (o: Owner<Session>) => {
    check(o);
    let identity: string;
    try {
      identity = await options.identity(o.session);
    } catch (error) {
      check(o);
      if (error instanceof MeetingIdentityRevokedError) throw error;
      throw new MeetingIdentityUnavailableError();
    }
    check(o);
    if (!identity || identity !== o.identity) throw new MeetingIdentityRevokedError();
  };
  const report = (message: string) => {
    const error = new Error(message);
    try {
      if (options.onError) options.onError(error);
      else process.emitWarning(error);
    } catch {
      process.emitWarning(error);
    }
  };
  const clear = (reason: "revoked" | "unavailable") => {
    seen.clear();
    active.clear();
    calendar.clear();
    try {
      options.onClear(reason);
    } catch {
      report("Meeting detection callback failed");
    }
  };
  const detach = (o: Owner<Session>) => {
    o.helper.removeListener("meetings.detect.detected", detected);
    o.helper.removeListener("meetings.detect.ended", ended);
    o.helper.removeListener("meetings.detect.abstained", abstained);
    o.helper.removeListener("disconnected", disconnected);
  };
  const invalidate = (o: Owner<Session>, reason: "revoked" | "unavailable" = "revoked") => {
    if (owner !== o) return;
    owner = undefined;
    generation++;
    detach(o);
    clear(reason);
    if (reason === "unavailable") report("Meeting detection helper unavailable");
    void o.helper.stop().catch(() => report("Meeting detection helper cleanup failed"));
  };
  const invalidateIdentity = (o: Owner<Session>, error: unknown) => {
    const confirmed =
      error instanceof MeetingIdentityRevokedError &&
      !(error instanceof MeetingIdentityRefusedError);
    invalidate(o, confirmed ? "revoked" : "unavailable");
  };
  const helperFailed = async (o: Owner<Session>) => {
    if (owner !== o) return;
    try {
      await valid(o);
    } catch (error) {
      invalidateIdentity(o, error);
      return;
    }
    invalidate(o, "unavailable");
  };
  const dispatch = (event: unknown, kind: "detected" | "ended" | "abstained") => {
    const o = owner;
    if (!o || !event || typeof event !== "object") return;
    const e = event as Event;
    if (e.source === "calendar" && e.owner !== o.id) return;
    const key = detectionKeyFor(e);
    if (!key) return;
    const meeting = e.source === "calendar" ? (e.meeting as Event) : undefined;
    const entry = meeting ? calendar.get(key) : undefined;
    if (e.source === "calendar" && (!entry || entry.signature !== calendarSignature(meeting!)))
      return;
    const boundLifecycle =
      typeof e.episodeId === "string" &&
      (kind !== "detected" || e.type === "rejoined") &&
      options.isRecordingKey?.(key, e) === true;
    const deliver = async () => {
      try {
        if (boundLifecycle) check(o);
        else await valid(o);
      } catch (error) {
        invalidateIdentity(o, error);
        return;
      }
      if (e.source === "calendar" && calendar.get(key) !== entry) return;
      if (kind === "abstained") {
        if (!active.delete(key)) return;
        seen.delete(key);
        options.onAbstain?.(e);
        return;
      }
      if (kind === "ended") {
        if (!active.delete(key) && options.isRecordingKey?.(key, e) !== true) return;
        seen.delete(key);
        options.onEnd({
          event: e,
          authorize: async () => {
            try {
              await valid(o);
            } catch (error) {
              invalidateIdentity(o, error);
              throw error;
            }
          },
        });
        return;
      }
      if (e.source === "browser" && e.type === "updated") {
        const notice = active.get(key);
        if (!notice) return;
        notice.event = e;
        options.onCallUpdate?.(notice);
        return;
      }
      const now = Date.now();
      for (const [k, time] of seen) if (now - time > 8 * 60_000) seen.delete(k);
      if (seen.has(key) || active.has(key)) return;
      seen.set(key, now);
      while (seen.size > 256) seen.delete(seen.keys().next().value!);
      const notice: DetectionNotice = {
        event: e,
        authorize: async () => {
          try {
            await valid(o);
          } catch (error) {
            invalidateIdentity(o, error);
            throw error;
          }
          if (e.source === "calendar" ? calendar.get(key) !== entry : active.get(key) !== notice)
            throw new Error("Meeting notice expired");
        },
      };
      if (e.source !== "calendar") {
        active.set(key, notice);
        while (active.size > 256) active.delete(active.keys().next().value!);
      }
      if (e.source !== "calendar" && e.type === "rejoined") options.onCallUpdate?.(notice);
      else options.onNotice(notice);
    };
    const queued = boundLifecycle ? undefined : o.callEvents.get(key);
    const delivery = (queued ? queued.then(deliver) : deliver()).catch(() =>
      report("Meeting detection callback failed"),
    );
    if (typeof e.episodeId === "string") {
      o.callEvents.set(key, delivery);
      void delivery.then(() => {
        if (o.callEvents.get(key) === delivery) o.callEvents.delete(key);
      });
    }
  };
  const detected = (event: unknown) => dispatch(event, "detected");
  const ended = (event: unknown) => dispatch(event, "ended");
  const abstained = (event: unknown) => dispatch(event, "abstained");
  const disconnected = () => {
    if (owner) invalidate(owner, "unavailable");
  };
  const disable = async () => {
    generation++;
    const o = owner;
    owner = undefined;
    if (!o) return;
    detach(o);
    clear("revoked");
    await o.helper.stop();
  };
  return {
    owner: () => owner?.id,
    async enable() {
      if (disposed) throw new Error("Meeting detection disposed");
      if (owner) {
        await valid(owner);
        return;
      }
      if (enabling) return enabling;
      const current = generation;
      const work = (async () => {
        const session = options.session();
        const identity = await options.identity(session);
        if (disposed || current !== generation || session !== options.session() || !identity)
          throw new Error("Meeting session changed");
        const allowed = await options.permissionGranted();
        if (disposed || current !== generation || session !== options.session())
          throw new Error("Meeting session changed");
        if (!allowed) throw new Error("Meeting detection permission required");
        if (
          (await options.identity(session)) !== identity ||
          disposed ||
          current !== generation ||
          session !== options.session()
        )
          throw new Error("Meeting session changed");
        const o: Owner<Session> = {
          session,
          identity,
          id: NodeCrypto.randomUUID(),
          helper: options.createHelper(),
          generation: current,
          callEvents: new Map(),
        };
        owner = o;
        o.helper.on("meetings.detect.detected", detected);
        o.helper.on("meetings.detect.ended", ended);
        o.helper.on("meetings.detect.abstained", abstained);
        o.helper.on("disconnected", disconnected);
        try {
          await valid(o);
        } catch (error) {
          invalidateIdentity(o, error);
          throw error;
        }
        let result: unknown;
        try {
          result = await o.helper.request("meetings.detect.start", {}, () => check(o));
        } catch (error) {
          await helperFailed(o);
          throw error;
        }
        try {
          await valid(o);
        } catch (error) {
          invalidateIdentity(o, error);
          throw error;
        }
        if (!result || typeof result !== "object" || (result as Event).started !== true) {
          invalidate(o, "unavailable");
          throw new Error("Meeting detection unavailable");
        }
      })();
      enabling = work;
      try {
        await work;
      } finally {
        if (enabling === work) enabling = undefined;
      }
    },
    async updateCalendar(meetings: Event[]) {
      const o = owner;
      if (!o) throw new Error("Meeting detection disabled");
      if (!Array.isArray(meetings) || meetings.length > 200)
        throw new Error("Invalid calendar snapshot");
      const next = new Map<string, CalendarEntry>();
      for (const meeting of meetings) {
        if (!meeting || typeof meeting !== "object") throw new Error("Invalid calendar event");
        const key = detectionKeyFor({ source: "calendar", meeting });
        if (!key || next.has(key)) throw new Error("Invalid calendar event");
        const signature = calendarSignature(meeting);
        const previous = calendar.get(key);
        next.set(key, previous?.signature === signature ? previous : { signature });
      }
      for (const [key, previous] of calendar) {
        if (next.get(key) !== previous) seen.delete(key);
      }
      calendar = next;
      try {
        await valid(o);
      } catch (error) {
        invalidateIdentity(o, error);
        throw error;
      }
      if (calendar !== next) return;
      const superseded = new Error("Calendar snapshot changed");
      try {
        await o.helper.request(
          "meetings.detect.updateCalendar",
          {
            owner: o.id,
            meetings,
            notificationLeadSeconds:
              options.notificationLeadSeconds?.() ?? DEFAULT_REMINDER_LEAD_SECONDS,
          },
          () => {
            check(o);
            if (calendar !== next) throw superseded;
          },
        );
      } catch (error) {
        if (error === superseded) return;
        await helperFailed(o);
        throw error;
      }
      try {
        await valid(o);
      } catch (error) {
        invalidateIdentity(o, error);
        throw error;
      }
    },
    disable,
    async dispose() {
      if (disposed) return;
      disposed = true;
      await disable();
    },
  };
}

export function createDetectionHelper(executable: string, stateDir: string): CaptureHelperHost {
  return new CaptureHelperHost(executable, stateDir);
}
