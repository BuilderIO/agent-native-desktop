/**
 * The desktop renderer is cross-site (app scheme calling loopback), and browsers drop a SameSite=Lax
 * cookie in a cross-site context, so its bootstrap session never sticks: the exchange answers 200 and
 * the next session check is still unauthenticated. A cross-site caller needs SameSite=None; Secure
 * (loopback is trustworthy, so Secure is accepted); the trusted-origin allowlist still gates access.
 */
export type SessionCookieAttributes = {
  readonly httpOnly: true;
  readonly path: "/";
  readonly sameSite: "lax" | "none";
  readonly secure: boolean;
};

function hostOf(origin: string): string | null {
  try {
    const host = new URL(origin).host.toLowerCase();
    return host.length > 0 ? host : null;
  } catch {
    return null;
  }
}

/** Same-site or non-browser callers keep the restrictive cookie; a cross-site desktop renderer gets
 * `SameSite=None; Secure` so its session can actually be stored and sent. */
export function resolveSessionCookieAttributes(input: {
  readonly origin: string | undefined;
  readonly host: string | undefined;
}): SessionCookieAttributes {
  const originHost = input.origin === undefined ? null : hostOf(input.origin);
  if (originHost === null) return { httpOnly: true, path: "/", sameSite: "lax", secure: false };
  const requestHost = input.host?.split(",")[0]?.trim().toLowerCase();
  if (requestHost !== undefined && originHost === requestHost) {
    return { httpOnly: true, path: "/", sameSite: "lax", secure: false };
  }
  return { httpOnly: true, path: "/", sameSite: "none", secure: true };
}
