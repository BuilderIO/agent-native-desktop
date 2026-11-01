import * as NodeCrypto from "node:crypto";

/** Supplied by the authenticated host, never by the provider or model. */
export type RunContext = Readonly<{
  authority: string;
  workspaceId: string;
  accountId: string;
  accountEpoch: string;
  sessionId: string;
  runId: string;
  target: string;
  revocation: string;
}>;
export interface ContextSource {
  current(context: RunContext): RunContext | null;
  subscribe(listener: () => void): () => void;
}
export type LeaseResult<T> =
  | { ok: true; value: T }
  | { ok: false; reason: "unavailable" | "revoked" };
const keys = [
  "authority",
  "workspaceId",
  "accountId",
  "accountEpoch",
  "sessionId",
  "runId",
  "target",
  "revocation",
] as const;
function valid(value: RunContext | null): value is RunContext {
  return (
    value !== null &&
    keys.every((key) => typeof value[key] === "string" && value[key].trim().length > 0)
  );
}
function matches(a: RunContext | null, b: RunContext): boolean {
  return valid(a) && keys.every((key) => a[key] === b[key]);
}
type Lease = { context: RunContext; abort: AbortController; unsubscribe: () => void };

/** One host-owned broker lives for the process; handles are passed over a trusted run channel. */
export class RunLeaseBroker {
  #leases = new Map<string, Lease>();
  private readonly source: ContextSource;
  constructor(source: ContextSource) {
    this.source = source;
  }

  issue(context: RunContext | null): LeaseResult<string> {
    if (!valid(context)) return { ok: false, reason: "unavailable" };
    const snapshot = Object.freeze({ ...context });
    if (!matches(this.source.current(snapshot), snapshot)) return { ok: false, reason: "revoked" };
    const handle = NodeCrypto.randomBytes(32).toString("base64url");
    const lease: Lease = { context: snapshot, abort: new AbortController(), unsubscribe: () => {} };
    this.#leases.set(handle, lease);
    lease.unsubscribe = this.source.subscribe(() => {
      if (!matches(this.source.current(snapshot), snapshot)) this.release(handle);
    });
    // A source may change while the subscription is installed.
    if (!matches(this.source.current(snapshot), snapshot)) this.release(handle);
    if (!this.#leases.has(handle)) {
      lease.unsubscribe();
      return { ok: false, reason: "revoked" };
    }
    return { ok: true, value: handle };
  }

  async execute<T>(
    handle: string,
    work: (context: RunContext, signal: AbortSignal) => Promise<T>,
  ): Promise<LeaseResult<T>> {
    const lease = this.#leases.get(handle);
    if (!lease) return { ok: false, reason: "unavailable" };
    if (!matches(this.source.current(lease.context), lease.context)) {
      this.release(handle);
      return { ok: false, reason: "revoked" };
    }
    try {
      const value = await work(lease.context, lease.abort.signal);
      if (
        lease.abort.signal.aborted ||
        !matches(this.source.current(lease.context), lease.context)
      ) {
        this.release(handle);
        return { ok: false, reason: "revoked" };
      }
      return { ok: true, value };
    } catch (error) {
      if (
        lease.abort.signal.aborted ||
        !matches(this.source.current(lease.context), lease.context)
      ) {
        this.release(handle);
        return { ok: false, reason: "revoked" };
      }
      throw error;
    }
  }

  release(handle: string): void {
    const lease = this.#leases.get(handle);
    if (!lease) return;
    this.#leases.delete(handle);
    lease.abort.abort();
    lease.unsubscribe();
  }
  close(): void {
    for (const handle of this.#leases.keys()) this.release(handle);
  }
}
