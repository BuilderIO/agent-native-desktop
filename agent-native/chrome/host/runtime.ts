import {
  snapshot,
  type CallerContext,
  type Credential,
  type TrustedCallerSource,
} from "@agent-native/runtime/core";
import type { Context, Result, RunContext, TrustedBroker } from "./transport.ts";

export type RuntimeHostOptions = Readonly<{
  source?: TrustedCallerSource;
  credential: Credential;
  expected: CallerContext;
}>;

let nextGeneration = 0;

/** A host-owned invocation; neither credentials nor invocation handles cross the transport. */
export function createRuntimeHostTrust(options: RuntimeHostOptions) {
  const invocation = Object.freeze({});
  const listeners = new Set<() => void>();
  let expected: CallerContext;
  try {
    expected = snapshot(options.expected);
  } catch {
    return undefined;
  }
  const fingerprint = JSON.stringify(expected);
  let generation = ++nextGeneration;
  let revoked = false;
  let pinned: Context | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  const cancelled = Symbol("revoked");
  let cancel!: (value: typeof cancelled) => void;
  const cancellation = new Promise<typeof cancelled>((resolve) => {
    cancel = resolve;
  });
  const invalidate = () => {
    revoked = true;
    generation = ++nextGeneration;
    pinned = undefined;
    cancel(cancelled);
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        /* A subscriber cannot prevent revocation. */
      }
    }
  };
  let unsubscribe: (() => void) | undefined;
  try {
    unsubscribe = options.source?.subscribe((affected) => {
      try {
        if (affected(expected)) invalidate();
      } catch {
        invalidate();
      }
    });
  } catch {
    return undefined;
  }
  const broker: TrustedBroker<object> = {
    async resolve(candidate): Promise<Result<RunContext>> {
      if (!options.source) return { status: "unavailable" };
      if (candidate !== invocation || revoked) return { status: "revoked" };
      const before = generation;
      try {
        const result = await Promise.race([
          options.source.resolve(options.credential),
          cancellation,
        ]);
        if (result === cancelled) return { status: "revoked" };
        if (before !== generation || revoked) return { status: "revoked" };
        if (result.status !== "ok") {
          invalidate();
          return { status: result.status === "unavailable" ? "unavailable" : "unauthenticated" };
        }
        const verified = snapshot(result.value);
        if (JSON.stringify(verified) !== fingerprint) {
          invalidate();
          return { status: "revoked" };
        }
        return {
          status: "ok",
          value: Object.freeze({
            connection: verified.connection,
            identity: verified.identity,
            sessionId: verified.sessionId,
            runId: verified.runId,
            target: verified.target,
            bridge: Object.freeze({
              authority: verified.connection.authority,
              workspace: verified.connection.workspaceId,
              accountEpoch: verified.identity.epoch,
              revocation: generation,
            }),
          }),
        };
      } catch {
        invalidate();
        return { status: "unavailable" };
      }
    },
    isCurrent: (candidate) => candidate === invocation && !revoked,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return Object.freeze({
    invocation,
    broker,
    currentContext: () => pinned,
    withVerified<T>(operation: () => Promise<T>): Promise<Result<T>> {
      const run = async (): Promise<Result<T>> => {
        const before = await broker.resolve(invocation);
        if (before.status !== "ok") return before;
        if (
          revoked ||
          !broker.isCurrent(invocation) ||
          before.value.bridge.revocation !== generation
        )
          return { status: "revoked" };
        pinned = before.value.bridge;
        try {
          const pending = operation();
          pinned = undefined;
          const value = await Promise.race([pending, cancellation]);
          if (value === cancelled) return { status: "revoked" };
          const after = await broker.resolve(invocation);
          if (after.status !== "ok") return after;
          return revoked ||
            !broker.isCurrent(invocation) ||
            after.value.bridge.revocation !== generation
            ? { status: "revoked" }
            : { status: "ok", value };
        } finally {
          pinned = undefined;
        }
      };
      const result = queue.then(run);
      queue = result.catch(() => undefined);
      return result;
    },
    close() {
      invalidate();
      unsubscribe?.();
      listeners.clear();
    },
  });
}
