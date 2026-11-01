export type { CalendarEvent } from "./index.ts";
import { sessionIdentity, type VoiceSession } from "../dictation/flow.ts";
import { bootCalendarElectron } from "./electron.ts";

type BootOptions = Parameters<typeof bootCalendarElectron>[0];

/** Binds every read to one authenticated session, account and organization. */
export function createCalendarSessionFetch(options: {
  session: () => VoiceSession;
  origin: string;
  invalidate: () => void;
}) {
  let owner: { session: VoiceSession; identity: string } | undefined;
  let invalidated = false;
  const fail = () => {
    if (!invalidated) {
      invalidated = true;
      options.invalidate();
    }
    throw new Error("Calendar session changed or expired");
  };
  return async (path: string) => {
    if (invalidated) return fail();
    const url = new URL(path, options.origin);
    if (
      url.origin !== new URL(options.origin).origin ||
      url.pathname !== "/_agent-native/actions/list-events"
    ) {
      throw new Error("Calendar host only permits list-events reads");
    }
    const session = options.session();
    let identity: string;
    try {
      identity = await sessionIdentity(session, options.origin);
    } catch {
      return fail();
    }
    if (
      invalidated ||
      options.session() !== session ||
      (owner && (owner.session !== session || owner.identity !== identity))
    )
      return fail();
    owner ??= { session, identity };
    let response: Response;
    try {
      response = await session.fetch(url.href, {
        method: "GET",
        credentials: "include",
        redirect: "error",
        cache: "no-store",
      });
      if (response.status === 401 || response.status === 403) return fail();
      const payload: unknown = await response.json();
      const after = await sessionIdentity(session, options.origin);
      if (
        invalidated ||
        options.session() !== session ||
        owner.session !== session ||
        owner.identity !== after
      )
        return fail();
      return { ok: response.ok, status: response.status, json: async () => payload };
    } catch (error) {
      if (invalidated) throw error;
      // Failure to verify the owner after the read must discard all pending reminders.
      try {
        if (
          options.session() !== session ||
          (await sessionIdentity(session, options.origin)) !== owner.identity
        )
          return fail();
      } catch {
        return fail();
      }
      throw error;
    }
  };
}

/** Create a Calendar instance bound to the same Electron session as its hosted app. */
export function bootCalendarForSession(
  options: Omit<BootOptions, "fetch"> & { session: () => VoiceSession; origin: string },
) {
  let calendar: ReturnType<typeof bootCalendarElectron> | undefined;
  let invalidated = false;
  const fetch = createCalendarSessionFetch({
    session: options.session,
    origin: options.origin,
    invalidate: () => {
      invalidated = true;
      calendar?.logout();
    },
  });
  calendar = bootCalendarElectron({ ...options, fetch });
  if (invalidated) calendar.logout();
  return calendar;
}
