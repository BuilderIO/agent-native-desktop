/** Values must come from the authenticated shell broker, never from a model or app payload. */
export type CallerContext = Readonly<{
  authority: string;
  workspaceId: string;
  accountId: string;
  accountEpoch: string;
  sessionId: string;
  runId: string;
  target: string;
  revocation: string;
}>;
export interface CallerContextSource {
  current(): CallerContext | null;
  subscribe(listener: () => void): () => void;
}
export type ContextResult<T> =
  | { ok: true; value: T }
  | { ok: false; reason: "unavailable" | "revoked" };
const fields = [
  "authority",
  "workspaceId",
  "accountId",
  "accountEpoch",
  "sessionId",
  "runId",
  "target",
  "revocation",
] as const;
const valid = (c: CallerContext | null): c is CallerContext =>
  c !== null && fields.every((k) => typeof c[k] === "string" && c[k].trim().length > 0);
const same = (a: CallerContext | null, b: CallerContext) =>
  valid(a) && fields.every((k) => a[k] === b[k]);

/** The source is an integration trust boundary, not an authentication mechanism. */
export async function withCallerContext<T>(
  source: CallerContextSource,
  work: (context: CallerContext, signal: AbortSignal) => Promise<T>,
): Promise<ContextResult<T>> {
  const initial = source.current();
  if (!valid(initial)) return { ok: false, reason: "unavailable" };
  const context = Object.freeze({ ...initial });
  const abort = new AbortController();
  const unsubscribe = source.subscribe(() => {
    if (!same(source.current(), context)) abort.abort();
  });
  try {
    if (!same(source.current(), context)) return { ok: false, reason: "revoked" };
    try {
      const value = await work(context, abort.signal);
      if (abort.signal.aborted || !same(source.current(), context))
        return { ok: false, reason: "revoked" };
      return { ok: true, value };
    } catch (error) {
      if (abort.signal.aborted || !same(source.current(), context))
        return { ok: false, reason: "revoked" };
      throw error;
    }
  } finally {
    unsubscribe();
  }
}
