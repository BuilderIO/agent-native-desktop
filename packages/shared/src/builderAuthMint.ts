/** Shared source export of the Builder `/cli-auth` mint parser. */
export const BACKGROUND_AUTH_ROUTE_REFUSED = "QA_BACKGROUND_AUTH_ROUTE_REFUSED";

/** Builder's sign-in page and the fixed query `buildBuilderCliAuthUrl` writes. */
const CLI_AUTH_ORIGIN = "https://builder.io";
const CLI_AUTH_PATH = "/cli-auth";
const CLI_AUTH_FIELDS = Object.freeze({
  response_type: "code",
  host: "agent-native-browser",
  client_id: "Agent-Native Browser",
  cli: "true",
  framework: "agent-native",
});
const CALLBACK_PATH_PATTERN = /^\/builder\/callback\/[A-Za-z0-9_-]+$/;
const MAX_URL_LENGTH = 4096;

const refuse = (): never => {
  // One opaque code, so a rejected mint can never echo its URL back into a receipt or a log.
  throw new Error(BACKGROUND_AUTH_ROUTE_REFUSED);
};

export type BuilderAuthRouteFailure = "refused" | "unavailable" | "invalid";

/**
 * Accepts only the exact shape `buildBuilderCliAuthUrl` produces for `callbackUrl`.
 * Foreign origin, path, duplicated or extra fields, credentials, a fragment, a callback that is not
 * this run's loopback nonce, or a non-loopback `preview_url` is refused before anything opens.
 */
export function parseBuilderCliAuthMint(
  rawAuthUrl: unknown,
  rawCallbackUrl: unknown,
): Readonly<{ authUrl: string; callbackUrl: string }> {
  if (
    typeof rawAuthUrl !== "string" ||
    typeof rawCallbackUrl !== "string" ||
    rawAuthUrl.length === 0 ||
    rawAuthUrl.length > MAX_URL_LENGTH ||
    rawCallbackUrl.length === 0 ||
    rawCallbackUrl.length > MAX_URL_LENGTH
  )
    return refuse();
  let auth: URL;
  let callback: URL;
  try {
    auth = new URL(rawAuthUrl);
    callback = new URL(rawCallbackUrl);
  } catch {
    // `refuse()` never returns; the explicit return keeps definite assignment provable.
    return refuse();
  }
  if (
    auth.origin !== CLI_AUTH_ORIGIN ||
    auth.pathname !== CLI_AUTH_PATH ||
    auth.username.length > 0 ||
    auth.password.length > 0 ||
    auth.hash.length > 0
  )
    refuse();
  if (
    callback.protocol !== "http:" ||
    callback.hostname !== "127.0.0.1" ||
    callback.port.length === 0 ||
    callback.username.length > 0 ||
    callback.password.length > 0 ||
    callback.search.length > 0 ||
    callback.hash.length > 0 ||
    !CALLBACK_PATH_PATTERN.test(callback.pathname)
  )
    refuse();

  const wanted: Readonly<Record<string, string>> = Object.freeze({
    ...CLI_AUTH_FIELDS,
    redirect_url: callback.href,
    preview_url: callback.origin,
  });
  const names = [...auth.searchParams.keys()];
  if (names.length !== Object.keys(wanted).length || new Set(names).size !== names.length) refuse();
  for (const [name, value] of Object.entries(wanted)) {
    if (auth.searchParams.getAll(name).length !== 1 || auth.searchParams.get(name) !== value)
      refuse();
  }
  return Object.freeze({ authUrl: auth.href, callbackUrl: callback.href });
}
