// The caller supplies this context from an authenticated host connection, never from an app frame.
export type Context = Readonly<{
  authority: string;
  workspace: string;
  accountEpoch: string;
  revocation: number;
}>;
export type Pending = Readonly<{ nonce: string; context: Context; createdAt: number }>;
export type Session = Readonly<{ context: Context; chatUrl: string; expiresAt: number }>;
export type Capability = "clipboard-write";
export type App = Readonly<{
  id: string;
  name: string;
  url: string;
  capabilities: readonly Capability[];
}>;
export type Inventory = Readonly<{ context: Context; apps: readonly App[] }>;
const TTL = 120_000;
const identifier = (x: unknown): x is string =>
  typeof x === "string" && x.length > 0 && x.length <= 256;
function origin(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const u = new URL(value);
    return (u.protocol === "https:" ||
      (u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname))) &&
      !u.username &&
      !u.password &&
      u.origin === value
      ? u.origin
      : null;
  } catch {
    return null;
  }
}
export function validContext(c: Context): boolean {
  return (
    !!c &&
    !!origin(c.authority) &&
    identifier(c.workspace) &&
    identifier(c.accountEpoch) &&
    Number.isSafeInteger(c.revocation) &&
    c.revocation >= 0
  );
}
export function sameContext(a: Context, b: Context): boolean {
  return (
    validContext(a) &&
    validContext(b) &&
    a.authority === b.authority &&
    a.workspace === b.workspace &&
    a.accountEpoch === b.accountEpoch &&
    a.revocation === b.revocation
  );
}
export function beginPairing(context: Context, now = Date.now()): Pending {
  if (!validContext(context)) throw new Error("Invalid authenticated context");
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  return Object.freeze({ nonce, context: Object.freeze({ ...context }), createdAt: now });
}
function pathUrl(path: unknown, authority: string): string | null {
  if (
    typeof path !== "string" ||
    !path.startsWith("/") ||
    path.startsWith("//") ||
    path.includes("\\") ||
    /%(?:2e|2f|5c)/i.test(path) ||
    path.split(/[/?#]/).includes("..")
  )
    return null;
  try {
    const u = new URL(path, authority);
    return u.origin === authority && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}
export function acceptPairing(
  pending: Pending,
  response: { nonce: string; context: Context; chatPath: string; expiresAt: number },
  senderOrigin: string,
  current: Context,
  now = Date.now(),
): Session | null {
  if (
    !pending ||
    !response ||
    !sameContext(pending.context, current) ||
    !sameContext(response.context, current) ||
    senderOrigin !== current.authority ||
    response.nonce !== pending.nonce ||
    now < pending.createdAt ||
    now - pending.createdAt > TTL ||
    !Number.isFinite(response.expiresAt) ||
    response.expiresAt <= now ||
    response.expiresAt > now + TTL
  )
    return null;
  const chatUrl = pathUrl(response.chatPath, current.authority);
  return chatUrl
    ? Object.freeze({
        context: Object.freeze({ ...current }),
        chatUrl,
        expiresAt: response.expiresAt,
      })
    : null;
}
export function sessionValid(session: Session | null, current: Context, now = Date.now()): boolean {
  if (
    !session ||
    !sameContext(session.context, current) ||
    !Number.isFinite(session.expiresAt) ||
    session.expiresAt <= now ||
    session.expiresAt > now + TTL
  )
    return false;
  try {
    const u = new URL(session.chatUrl);
    return u.origin === current.authority && !u.username && !u.password;
  } catch {
    return false;
  }
}
export function parseInventory(raw: unknown, current: Context): Inventory | null {
  if (!validContext(current) || !raw || typeof raw !== "object") return null;
  const input = raw as { context?: Context; apps?: unknown };
  if (
    !input.context ||
    !sameContext(input.context, current) ||
    !Array.isArray(input.apps) ||
    input.apps.length > 200
  )
    return null;
  const seen = new Set<string>();
  const apps: App[] = [];
  for (const item of input.apps) {
    if (!item || typeof item !== "object") return null;
    const a = item as Record<string, unknown>;
    if (
      !identifier(a.id) ||
      !identifier(a.name) ||
      seen.has(a.id) ||
      a.firstParty !== true ||
      !Array.isArray(a.capabilities) ||
      a.capabilities.some((c) => c !== "clipboard-write") ||
      new Set(a.capabilities).size !== a.capabilities.length
    )
      return null;
    const url = pathUrl(a.path, current.authority);
    if (!url) return null;
    seen.add(a.id);
    apps.push(
      Object.freeze({
        id: a.id,
        name: a.name,
        url,
        capabilities: Object.freeze([...a.capabilities]) as readonly Capability[],
      }),
    );
  }
  return Object.freeze({ context: Object.freeze({ ...current }), apps: Object.freeze(apps) });
}
