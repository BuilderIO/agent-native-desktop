// @effect-diagnostics globalTimers:off -- The inherited-descriptor protocol owns and clears cancellable request deadlines outside Effect fibers.
// @effect-diagnostics nodeBuiltinImport:off -- Descriptor frames are plain strings at the main-process boundary.
import * as NodeCrypto from "node:crypto";

/** The main→QA-launcher half of the background auth route: a broker adapter over an inherited private */

export const BROKER_MAX_FRAME = 64 * 1024;
export const BROKER_OPEN_METHOD = "target.open";
export const BROKER_CLOSE_METHOD = "target.close";
export const BROKER_LEASE_CHECK_METHOD = "lease.check";

/** One inherited descriptor pair, injected. No socket, pipe or fd is created here. */
export interface InheritedDescriptorStream {
  /** Writes one frame's text. Implementations add whatever framing they like; this adapter appends '\n'. */
  write(text: string): void;
  /** Delivers received text chunks; returns an unsubscribe. */
  subscribe(listener: (chunk: string) => void): () => void;
  onClose?(listener: () => void): () => void;
  isClosed?(): boolean;
}

export type BrokerLeaseAck =
  | Readonly<{ status: "owned"; leaseId: string }>
  | Readonly<{ status: "refused" | "unavailable" | "invalid" }>;

export type BrokerOpenAck =
  | Readonly<{ status: "opened"; targetId: string }>
  | Readonly<{ status: "refused" | "unavailable" | "invalid" }>;

export type BrokerCloseAck =
  | Readonly<{ status: "closed" }>
  | Readonly<{ status: "cleanup-failed" }>
  | Readonly<{ status: "unavailable" | "invalid" }>;

export interface BackgroundTargetBroker {
  open(url: string, signal: AbortSignal): Promise<BrokerOpenAck>;
  close(targetId: string, signal: AbortSignal): Promise<BrokerCloseAck>;
  /**
   * Asks the launcher to attest the measurement lease. The only accepted answer is exactly
   * `{status:"owned", leaseId}` with the id this process committed to; nothing else is evidence.
   */
  leaseCheck(leaseId: string, signal: AbortSignal): Promise<BrokerLeaseAck>;
  /** Targets the adapter had to close on its own after a cancelled open; the ids it failed to close. */
  settleCleanup(): Promise<readonly string[]>;
  /** Persistent: reading the report never clears it. */
  cleanupFailures(): readonly string[];
  /** Explicit consumption; returns the ids it cleared so a caller cannot silently forget them. */
  consumeCleanupFailures(): readonly string[];
  /** True once the inherited transport closed or broke; requests are then settled without waiting. */
  transportClosed(): boolean;
  dispose(): Promise<void>;
}

const TARGET_ID = /^[A-Za-z0-9_-]{1,128}$/;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const isTargetId = (value: unknown): value is string =>
  typeof value === "string" && TARGET_ID.test(value);

const openAckOf = (value: unknown): BrokerOpenAck => {
  if (!isRecord(value)) return { status: "invalid" };
  if (value.status === "opened")
    return isTargetId(value.targetId)
      ? { status: "opened", targetId: value.targetId }
      : { status: "invalid" };
  if (value.status === "refused" || value.status === "unavailable" || value.status === "invalid")
    return { status: value.status };
  // Anything else is a malformed acknowledgement, not a target.
  return { status: "invalid" };
};

const closeAckOf = (value: unknown): BrokerCloseAck => {
  if (isRecord(value)) {
    if (value.status === "closed") return { status: "closed" };
    if (value.status === "unavailable" || value.status === "invalid")
      return { status: value.status };
  }
  // A close we cannot read back is an explicit failure: never report a target as cleaned up.
  return { status: "cleanup-failed" };
};

type Pending = {
  resolve(value: unknown): void;
  /** Maps this request's acknowledgement; open, close and lease are read differently. */
  map(raw: unknown): unknown;
  cancelled: boolean;
  method: string;
  obligation?: string;
  timeout: ReturnType<typeof setTimeout>;
  detachAbort(): void;
};

export function createBuilderAuthBroker(input: {
  readonly stream: InheritedDescriptorStream | undefined;
  readonly requestTimeoutMs?: number;
}): BackgroundTargetBroker {
  const stream = input.stream;
  const requestTimeoutMs = input.requestTimeoutMs ?? 30_000;
  const pending = new Map<string, Pending>();
  const cancelledRequests = new Map<string, { method: string; obligation?: string }>();
  const orphanCleanups = new Set<Promise<readonly string[]>>();
  const cleanupFailureIds = new Set<string>();
  let buffer = "";
  let broken = false;
  let disposed = false;
  let unsubscribe: (() => void) | undefined;
  let unsubscribeClose: (() => void) | undefined;

  const settleAll = (result: unknown) => {
    for (const [id, request] of pending) {
      pending.delete(id);
      // No timeout is left behind: a request that was waiting is settled now, not later.
      clearTimeout(request.timeout);
      request.detachAbort();
      if (request.obligation) {
        cleanupFailureIds.add(request.obligation);
        cancelledRequests.set(id, { method: request.method, obligation: request.obligation });
      }
      request.resolve(result);
    }
  };
  const breakStream = () => {
    if (broken) return;
    broken = true;
    buffer = "";
    settleAll({ status: "unavailable" });
    unsubscribe?.();
    unsubscribe = undefined;
    unsubscribeClose?.();
    unsubscribeClose = undefined;
  };
  const send = (frame: Record<string, unknown>): boolean => {
    if (!stream || broken || disposed) return false;
    try {
      stream.write(JSON.stringify(frame) + "\n");
      return true;
    } catch {
      breakStream();
      return false;
    }
  };

  /** Closes a target the caller no longer waits for. Its failure is reported, never swallowed. */
  const closeOrphan = (targetId: string) => {
    const cleanup = (async (): Promise<readonly string[]> => {
      const closed = await closeTarget(targetId, new AbortController().signal);
      if (closed.status === "closed") return [];
      cleanupFailureIds.add(targetId);
      return [targetId];
    })();
    orphanCleanups.add(cleanup);
    void cleanup.finally(() => orphanCleanups.delete(cleanup)).catch(() => undefined);
  };

  const onResult = (value: Record<string, unknown>) => {
    const id = value.id;
    if (typeof id !== "string") {
      breakStream();
      return;
    }
    const request = pending.get(id);
    if (!request) {
      const cancelled = cancelledRequests.get(id);
      if (!cancelled) {
        breakStream();
        return;
      }
      cancelledRequests.delete(id);
      const ack = value.value;
      if (cancelled.method === BROKER_OPEN_METHOD) {
        if (isRecord(ack) && ack.status === "opened" && isTargetId(ack.targetId)) {
          if (cancelled.obligation) cleanupFailureIds.delete(cancelled.obligation);
          closeOrphan(ack.targetId);
        } else if (isRecord(ack) && (ack.status === "refused" || ack.status === "invalid")) {
          if (cancelled.obligation) cleanupFailureIds.delete(cancelled.obligation);
        }
      } else if (cancelled.method === BROKER_CLOSE_METHOD && closeAckOf(ack).status === "closed") {
        if (cancelled.obligation) cleanupFailureIds.delete(cancelled.obligation);
      }
      return;
    }
    pending.delete(id);
    clearTimeout(request.timeout);
    request.detachAbort();
    request.resolve(request.map(value.value));
  };

  const onFrame = (frame: Record<string, unknown>) => {
    if (frame.kind === "result") onResult(frame);
    else breakStream();
  };

  const onChunk = (chunk: string) => {
    if (broken || disposed) return;
    buffer += chunk;
    let newline: number;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      if (newline > BROKER_MAX_FRAME) {
        breakStream();
        return;
      }
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (line.length === 0) continue;
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        breakStream();
        return;
      }
      if (!isRecord(value)) {
        breakStream();
        return;
      }
      onFrame(value);
      if (broken) return;
    }
    if (buffer.length > BROKER_MAX_FRAME) breakStream();
  };

  const ensureSubscribed = (): boolean => {
    if (!stream || broken || disposed) return false;
    if (unsubscribe === undefined) {
      try {
        unsubscribe = stream.subscribe(onChunk);
        if (stream.onClose !== undefined) {
          unsubscribeClose = stream.onClose(() => breakStream());
        }
      } catch {
        breakStream();
        return false;
      }
      // A transport that was already closed before this first request cannot carry it.
      if (broken || stream.isClosed?.() === true) {
        breakStream();
        return false;
      }
    }
    return true;
  };

  const cancel = (id: string, reason: "abort" | "timeout") => {
    const request = pending.get(id);
    if (!request || request.cancelled) return;
    request.cancelled = true;
    clearTimeout(request.timeout);
    request.detachAbort();
    // Settle the caller now; a late "opened" for this id is closed as an orphan by `onResult`.
    request.resolve({ status: "unavailable" });
    pending.delete(id);
    cancelledRequests.set(id, {
      method: request.method,
      ...(request.obligation ? { obligation: request.obligation } : {}),
    });
    if (request.obligation) cleanupFailureIds.add(request.obligation);
    send({ kind: "cancel", id, reason });
  };

  const awaitResult = <T>(
    method: string,
    value: Record<string, unknown>,
    signal: AbortSignal,
    map: (raw: unknown) => T,
  ): Promise<T> => {
    if (pending.size + cancelledRequests.size >= 256 || !ensureSubscribed() || signal.aborted)
      return Promise.resolve({ status: "unavailable" } as T);
    const id = NodeCrypto.randomUUID();
    return new Promise<unknown>((resolve) => {
      const timer = setTimeout(() => cancel(id, "timeout"), requestTimeoutMs);
      const abort = () => cancel(id, "abort");
      const detachAbort = () => signal.removeEventListener("abort", abort);
      const obligation =
        method === BROKER_OPEN_METHOD
          ? `unconfirmed-open-${id}`
          : method === BROKER_CLOSE_METHOD && isTargetId(value.targetId)
            ? value.targetId
            : undefined;
      pending.set(id, {
        resolve,
        map,
        method,
        ...(obligation ? { obligation } : {}),
        cancelled: false,
        timeout: timer,
        detachAbort,
      });
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) {
        clearTimeout(timer);
        detachAbort();
        pending.delete(id);
        resolve({ status: "unavailable" });
        return;
      }
      send({ kind: "request", id, method, value });
    }) as Promise<T>;
  };

  const openTarget = async (url: string, signal: AbortSignal): Promise<BrokerOpenAck> =>
    openAckOf(await awaitResult(BROKER_OPEN_METHOD, { url, background: true }, signal, openAckOf));

  const closeTarget = async (targetId: string, signal: AbortSignal): Promise<BrokerCloseAck> => {
    if (!isTargetId(targetId)) return { status: "invalid" };
    const ack = await awaitResult(BROKER_CLOSE_METHOD, { targetId }, signal, closeAckOf);
    // A close we cannot read back is an explicit failure: never report a target as cleaned up.
    return closeAckOf(ack);
  };

  const leaseAckOf =
    (expected: string) =>
    (value: unknown): BrokerLeaseAck => {
      if (!isRecord(value) || value.status !== "owned") {
        return isRecord(value) &&
          (value.status === "refused" ||
            value.status === "unavailable" ||
            value.status === "invalid")
          ? { status: value.status }
          : { status: "invalid" };
      }
      // Exact shape only: the launcher's attestation is the id we committed to, nothing else.
      if (Object.keys(value).sort().join(",") !== "leaseId,status") return { status: "invalid" };
      return value.leaseId === expected
        ? { status: "owned", leaseId: expected }
        : { status: "refused" };
    };

  const leaseCheck = async (leaseId: string, signal: AbortSignal): Promise<BrokerLeaseAck> => {
    if (typeof leaseId !== "string" || leaseId.length === 0) return { status: "invalid" };
    return awaitResult(BROKER_LEASE_CHECK_METHOD, { leaseId }, signal, leaseAckOf(leaseId));
  };

  return Object.freeze({
    open: openTarget,
    close: closeTarget,
    leaseCheck,
    async settleCleanup() {
      const results = await Promise.all(orphanCleanups);
      for (const ids of results) for (const id of ids) cleanupFailureIds.add(id);
      return Object.freeze([...cleanupFailureIds]);
    },
    cleanupFailures() {
      return Object.freeze([...cleanupFailureIds]);
    },
    consumeCleanupFailures() {
      const outstanding = new Set(
        [...cancelledRequests.values()].flatMap((request) =>
          request.obligation ? [request.obligation] : [],
        ),
      );
      const cleared = [...cleanupFailureIds].filter((id) => !outstanding.has(id));
      for (const id of cleared) cleanupFailureIds.delete(id);
      return Object.freeze(cleared);
    },
    transportClosed() {
      return broken;
    },
    async dispose() {
      if (disposed) return;
      const cancelled = [...pending.keys()];
      for (const [id, request] of pending) {
        cancelledRequests.set(id, {
          method: request.method,
          ...(request.obligation ? { obligation: request.obligation } : {}),
        });
      }
      settleAll({ status: "unavailable" });
      for (const id of cancelled) send({ kind: "cancel", id, reason: "dispose" });
      disposed = true;
      settleAll({ status: "unavailable" });
      unsubscribe?.();
      unsubscribe = undefined;
      unsubscribeClose?.();
      unsubscribeClose = undefined;
    },
  });
}
