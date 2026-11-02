import type { VoiceSession } from "../dictation/flow.ts";

export class MeetingIdentityRevokedError extends Error {
  constructor() {
    super("Meeting session changed");
    this.name = "MeetingIdentityRevokedError";
  }
}
export class MeetingIdentityUnavailableError extends Error {
  constructor() {
    super("Meeting identity unavailable");
    this.name = "MeetingIdentityUnavailableError";
  }
}
export async function readMeetingIdentity(
  session: VoiceSession,
  origin: string,
  signal?: AbortSignal,
): Promise<string> {
  if (signal?.aborted) throw new MeetingIdentityRevokedError();
  try {
    const response = await session.fetch(new URL("/_agent-native/auth/session", origin).href, {
      credentials: "include",
      redirect: "error",
      cache: "no-store",
      ...(signal ? { signal } : {}),
    });
    if (signal?.aborted) throw new MeetingIdentityRevokedError();
    if (response.status === 401 || response.status === 403) throw new MeetingIdentityRevokedError();
    if (!response.ok) throw new MeetingIdentityUnavailableError();
    const raw: unknown = await response.json();
    if (signal?.aborted) throw new MeetingIdentityRevokedError();
    if (raw === null) throw new MeetingIdentityRevokedError();
    if (typeof raw !== "object" || Array.isArray(raw)) throw new MeetingIdentityUnavailableError();
    const value = raw as Record<string, unknown>;
    if (value.email === null || value.email === undefined || value.email === "")
      throw new MeetingIdentityRevokedError();
    if (typeof value.email !== "string") throw new MeetingIdentityUnavailableError();
    return JSON.stringify([value.userId ?? value.authUserId ?? value.email, value.orgId ?? null]);
  } catch (error) {
    if (signal?.aborted || error instanceof MeetingIdentityRevokedError)
      throw new MeetingIdentityRevokedError();
    throw new MeetingIdentityUnavailableError();
  }
}
