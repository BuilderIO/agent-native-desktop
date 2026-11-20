import type { VoiceSession } from "../dictation/flow.ts";

export class MeetingIdentityRevokedError extends Error {
  constructor() {
    super("Meeting session changed");
    this.name = "MeetingIdentityRevokedError";
  }
}
/**
 * A refused request (401/403) is not proof the account went away: the session can be rate-limited or
 * an edge can refuse one request while the person is still there. It stays a revocation in type, so
 * callers that treat every revocation alike keep working, but a recording retries it instead of
 * throwing the call away (see flow.ts).
 */
export class MeetingIdentityRefusedError extends MeetingIdentityRevokedError {
  constructor() {
    super();
    this.name = "MeetingIdentityRefusedError";
  }
}
export class MeetingIdentityUnavailableError extends Error {
  constructor() {
    super("Meeting identity unavailable");
    this.name = "MeetingIdentityUnavailableError";
  }
}
function isTimeoutAbort(signal: AbortSignal | undefined): boolean {
  if (!signal?.aborted) return false;
  const reason: unknown = signal.reason;
  return (
    typeof reason === "object" &&
    reason !== null &&
    "name" in reason &&
    (reason as { name?: unknown }).name === "TimeoutError"
  );
}
export async function readMeetingIdentity(
  session: VoiceSession,
  origin: string,
  signal?: AbortSignal,
): Promise<string> {
  if (signal?.aborted)
    throw isTimeoutAbort(signal)
      ? new MeetingIdentityUnavailableError()
      : new MeetingIdentityRevokedError();
  try {
    const response = await session.fetch(new URL("/_agent-native/auth/session", origin).href, {
      credentials: "include",
      redirect: "error",
      cache: "no-store",
      ...(signal ? { signal } : {}),
    });
    if (signal?.aborted)
      throw isTimeoutAbort(signal)
        ? new MeetingIdentityUnavailableError()
        : new MeetingIdentityRevokedError();
    if (response.status === 401 || response.status === 403) throw new MeetingIdentityRefusedError();
    if (!response.ok) throw new MeetingIdentityUnavailableError();
    const raw: unknown = await response.json();
    if (signal?.aborted)
      throw isTimeoutAbort(signal)
        ? new MeetingIdentityUnavailableError()
        : new MeetingIdentityRevokedError();
    if (raw === null) throw new MeetingIdentityRevokedError();
    if (typeof raw !== "object" || Array.isArray(raw)) throw new MeetingIdentityUnavailableError();
    const value = raw as Record<string, unknown>;
    if (value.email === null || value.email === undefined || value.email === "")
      throw new MeetingIdentityRevokedError();
    if (typeof value.email !== "string") throw new MeetingIdentityUnavailableError();
    return JSON.stringify([value.userId ?? value.authUserId ?? value.email, value.orgId ?? null]);
  } catch (error) {
    // Keep a refusal distinguishable: a recording retries it, while a changed owner or a sign-out
    // still ends the recording at once.
    if (error instanceof MeetingIdentityRefusedError) throw error;
    if (isTimeoutAbort(signal)) throw new MeetingIdentityUnavailableError();
    if (signal?.aborted || error instanceof MeetingIdentityRevokedError)
      throw new MeetingIdentityRevokedError();
    throw new MeetingIdentityUnavailableError();
  }
}
