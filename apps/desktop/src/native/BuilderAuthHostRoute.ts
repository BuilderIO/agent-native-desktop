/** Main-process dispatcher for the QA-only Builder background auth route. */
import type { BuilderAuthLaunchClassification } from "./BuilderAuthBackground.ts";

export type BuilderAuthRouteAck =
  | Readonly<{ status: "opened"; targetId: string }>
  | Readonly<{ status: "refused" | "unavailable" | "invalid" }>
  | Readonly<{ status: "closed" }>
  | Readonly<{ status: "cleanup-failed"; targetId: string }>;

export type BrokerOpenResult =
  | Readonly<{ status: "opened"; targetId: string }>
  | Readonly<{ status: "refused" | "unavailable" | "invalid" }>;
export type BrokerCloseResult =
  | Readonly<{ status: "closed" }>
  | Readonly<{ status: "cleanup-failed" }>
  | Readonly<{ status: "unavailable" | "invalid" }>;

export type BrokerLeaseResult =
  | Readonly<{ status: "owned"; leaseId: string }>
  | Readonly<{ status: "refused" | "unavailable" | "invalid" }>;

/** The broker surface the dispatcher drives; `BuilderAuthBroker` is its inherited-descriptor adapter. */
export interface BuilderAuthTargetBroker {
  open(url: string, signal: AbortSignal): Promise<BrokerOpenResult>;
  close(targetId: string, signal: AbortSignal): Promise<BrokerCloseResult>;
  leaseCheck(leaseId: string, signal: AbortSignal): Promise<BrokerLeaseResult>;
  settleCleanup?(): Promise<readonly string[]>;
  /** Persistent cleanup report; reading it never clears. */
  cleanupFailures?(): readonly string[];
  /** Explicit consumption of that report; returns what it cleared. */
  consumeCleanupFailures?(): readonly string[];
  dispose?(): Promise<void>;
}

export interface BuilderAuthHostRoute {
  /** Server-initiated open. Exactly one target per successful call. */
  route(
    input: Readonly<{ authUrl: unknown; callbackUrl: unknown }>,
    signal: AbortSignal,
  ): Promise<BuilderAuthRouteAck>;
  /** Closes one owned target. Idempotent for a target this route already closed. */
  release(targetId: string, signal: AbortSignal): Promise<BuilderAuthRouteAck>;
  /**
   * Closes every owned target and returns what it could not confirm. Idempotent, but *not* a silent
   * pass: a repeated call keeps reporting the same failures until the caller consumes them with
   * `consumeCleanupFailures(observed)`. `{failed: []}` therefore always means "nothing outstanding".
   */
  dispose(): Promise<Readonly<{ failed: readonly string[] }>>;
  /** Unconsumed cleanup failures from the last dispose; reading never clears. */
  pendingCleanupFailures(): readonly string[];
  /**
   * Clears the pending report only if the caller echoes exactly the ids it was given. A mismatched
   * echo leaves the report pending, so a caller cannot clear a failure it never looked at.
   */
  consumeCleanupFailures(
    observed: readonly string[],
  ): Readonly<{ status: "consumed" | "mismatch" }>;
  /** Diagnosable ownership state; ids only, never URLs. */
  ownedTargets(): readonly string[];
}

const TARGET_ID = /^[A-Za-z0-9_-]{1,128}$/;
const isTargetId = (value: unknown): value is string =>
  typeof value === "string" && TARGET_ID.test(value);

export function createBuilderAuthHostRoute(input: {
  readonly classify: () => BuilderAuthLaunchClassification;
  readonly validateMint: (
    authUrl: unknown,
    callbackUrl: unknown,
  ) => Readonly<{ authUrl: string; callbackUrl: string }>;
  readonly broker: BuilderAuthTargetBroker | undefined;
  /**
   * The launcher's immutable lease commitment, from argv. Absent or malformed is a terminal refusal
   * *before* any open; it is never substituted by a signed-in session or a target probe.
   */
  readonly leaseId: string | undefined;
}): BuilderAuthHostRoute {
  // Captured now; a caller cannot swap the broker, parser or lease out from under a live route.
  const classify = input.classify;
  const validateMint = input.validateMint;
  const broker = input.broker;
  const leaseId = input.leaseId;

  const owned = new Set<string>();
  const released = new Set<string>();
  let opening = false;
  let disposed = false;
  const activeRoutes = new Set<Promise<BuilderAuthRouteAck>>();
  /** Persistent: set by `dispose`, cleared only by an exact `consumeCleanupFailures` echo. */
  let cleanupReport: readonly string[] = Object.freeze([]);
  let disposal: Promise<Readonly<{ failed: readonly string[] }>> | undefined;

  /**
   * Asks the launcher to attest its measurement lease. Only an exact `{status:"owned", leaseId}`
   * with the commitment from argv counts; this never consults a signed-in app session or target.
   */
  const leaseHolds = async (signal: AbortSignal): Promise<boolean> => {
    if (leaseId === undefined || broker === undefined) return false;
    try {
      const ack = await broker.leaseCheck(leaseId, signal);
      return ack.status === "owned" && ack.leaseId === leaseId;
    } catch {
      return false;
    }
  };

  /** Closes one owned target. An unconfirmed close is an explicit failure, never a success. */
  const closeOwned = async (
    targetId: string,
    signal: AbortSignal,
  ): Promise<BuilderAuthRouteAck> => {
    let ack: BrokerCloseResult;
    try {
      ack = broker === undefined ? { status: "unavailable" } : await broker.close(targetId, signal);
    } catch {
      ack = { status: "unavailable" };
    }
    if (ack.status === "closed") {
      owned.delete(targetId);
      released.add(targetId);
      return { status: "closed" };
    }
    // Keep ownership on any unconfirmed close so a later release/dispose can retry.
    return { status: "cleanup-failed", targetId };
  };

  const routeRequest = async (
    mint: Readonly<{ authUrl: unknown; callbackUrl: unknown }>,
    signal: AbortSignal,
  ): Promise<BuilderAuthRouteAck> => {
    if (disposed) return { status: "unavailable" };
    // The launch gate is first: a product or half-attested launch never reaches the parser, the
    // lease or the broker, and never falls back to opening anything else.
    if (classify().kind !== "qa-background") return { status: "refused" };
    if (broker === undefined) return { status: "unavailable" };
    // No lease commitment means no authority to open anything: refuse before the parser and the
    // broker, and never substitute a signed-in session for it.
    if (leaseId === undefined) return { status: "refused" };
    if (signal.aborted) return { status: "unavailable" };
    // One target per route call. A concurrent second call cannot open a second target.
    if (opening) return { status: "refused" };

    let parsed: Readonly<{ authUrl: string; callbackUrl: string }>;
    try {
      parsed = validateMint(mint.authUrl, mint.callbackUrl);
    } catch {
      // Forged, foreign or drifted mint. The parser's message is not surfaced at all.
      return { status: "invalid" };
    }

    opening = true;
    try {
      if (!(await leaseHolds(signal)) || disposed || signal.aborted) return { status: "refused" };
      let opened: BrokerOpenResult;
      try {
        opened = await broker.open(parsed.authUrl, signal);
      } catch {
        opened = { status: "unavailable" };
      }
      if (opened.status !== "opened") {
        // Broker statuses outside the contract are a malformed acknowledgement.
        return opened.status === "refused" || opened.status === "unavailable"
          ? { status: opened.status }
          : { status: "invalid" };
      }
      if (!isTargetId(opened.targetId)) return { status: "invalid" };
      const targetId = opened.targetId;
      // Record ownership before the second check, so a lease that moved still gets a close.
      owned.add(targetId);
      // The launcher must still own the same lease after the target exists.
      const lease = await leaseHolds(new AbortController().signal);
      if (disposed || signal.aborted || !lease) {
        const closed = await closeOwned(targetId, new AbortController().signal);
        // The route did not open a target this run owns; a failed close stays explicit.
        return closed.status === "closed" ? { status: "refused" } : closed;
      }
      return { status: "opened", targetId };
    } finally {
      opening = false;
    }
  };

  return Object.freeze({
    route(mint: Readonly<{ authUrl: unknown; callbackUrl: unknown }>, signal: AbortSignal) {
      const pending = routeRequest(mint, signal);
      activeRoutes.add(pending);
      void pending.finally(() => activeRoutes.delete(pending)).catch(() => undefined);
      return pending;
    },

    async release(targetId: string, signal: AbortSignal): Promise<BuilderAuthRouteAck> {
      if (!isTargetId(targetId)) return { status: "invalid" };
      if (owned.has(targetId)) return await closeOwned(targetId, signal);
      // Idempotent for a target this route already closed; foreign ids are never reported as closed.
      if (released.has(targetId)) return { status: "closed" };
      return { status: "invalid" };
    },

    dispose() {
      if (disposal) return disposal.then(() => ({ failed: cleanupReport }));
      disposed = true;
      disposal = (async () => {
        await Promise.allSettled(activeRoutes);
        const failed: string[] = [];
        const signal = new AbortController().signal;
        for (const targetId of owned) {
          const ack = await closeOwned(targetId, signal);
          if (ack.status !== "closed") failed.push(targetId);
        }
        // A broker may also hold targets it had to close after a cancelled open; its report is a
        // cleanup obligation of this route, not something to discard.
        if (broker?.settleCleanup !== undefined) {
          try {
            for (const targetId of await broker.settleCleanup()) {
              if (isTargetId(targetId) && !failed.includes(targetId)) failed.push(targetId);
            }
          } catch {
            // An unconfirmable report is itself an unresolved cleanup obligation.
            failed.push("unconfirmed-broker-cleanup");
          }
        }
        // A broker's own persistent report survives its dispose; it is a cleanup obligation too.
        const collectBrokerFailures = () => {
          try {
            for (const targetId of broker?.cleanupFailures?.() ?? [])
              if (isTargetId(targetId) && !failed.includes(targetId)) failed.push(targetId);
          } catch {
            if (!failed.includes("unconfirmed-broker-cleanup"))
              failed.push("unconfirmed-broker-cleanup");
          }
        };
        collectBrokerFailures();
        try {
          await broker?.dispose?.();
        } catch {
          failed.push("unconfirmed-broker-disposal");
        }
        collectBrokerFailures();
        cleanupReport = Object.freeze(failed);
        return { failed: cleanupReport };
      })();
      return disposal;
    },

    pendingCleanupFailures() {
      return cleanupReport;
    },

    consumeCleanupFailures(observed: readonly string[]) {
      const pending = cleanupReport;
      const expected = [...pending].sort().join(",");
      const echoed = [...observed].sort().join(",");
      if (expected !== echoed) return { status: "mismatch" } as const;
      // The broker may refuse to consume unresolved work. Keep the host report until its
      // own persistent snapshot confirms that the obligation actually cleared.
      try {
        broker?.consumeCleanupFailures?.();
        if ((broker?.cleanupFailures?.() ?? []).length > 0) return { status: "mismatch" } as const;
      } catch {
        return { status: "mismatch" } as const;
      }
      cleanupReport = Object.freeze([]);
      return { status: "consumed" } as const;
    },

    ownedTargets() {
      return Object.freeze([...owned]);
    },
  });
}
