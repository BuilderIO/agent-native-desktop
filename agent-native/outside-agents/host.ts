// Caller identity comes from the trusted O24 source, revalidated at each boundary.
import type { Boundaries, Candidate, CallerContext, Ranking, Result } from "./adapter.ts";
import { rankTask } from "./adapter.ts";

/** Structurally matches `TrustedCallerSource` / `Result<CallerContext>` in the host runtime. */
export type TrustedContextSource = {
  resolve(credential: string): Promise<{ status: "ok"; value: CallerContext } | { status: string }>;
  subscribe(listener: (affected: (context: CallerContext) => boolean) => void): () => void;
};

export type HostPorts = {
  grantedIds(
    context: CallerContext,
    candidates: readonly Candidate[],
    signal: AbortSignal,
  ): Promise<readonly string[]>;
  rank(
    context: CallerContext,
    task: string,
    candidates: readonly Candidate[],
    signal: AbortSignal,
  ): Promise<Ranking>;
  bm25(task: string, candidates: readonly Candidate[]): readonly string[];
};

/** Execution is refused when the trusted source no longer returns the exact context. */
export class ContextNotCurrent extends Error {
  constructor() {
    super("Caller context is not current");
  }
}

/**
 * A resolved value is only trusted when it is the full, internally consistent O24
 * context. Guards the field access in `contextKey` so a malformed `ok` value fails
 * closed instead of throwing past the boundary or replaying an abbreviated context.
 */
function isComplete(context: CallerContext | null | undefined): context is CallerContext {
  if (!context) return false;
  const connection = context.connection;
  const identity = context.identity;
  if (!connection || !identity) return false;
  const values = [
    connection.authority,
    connection.workspaceId,
    connection.kind,
    identity.authority,
    identity.workspaceId,
    identity.principalId,
    identity.epoch,
    identity.revocation,
    context.environmentId,
    context.sessionId,
    context.threadId,
    context.runId,
    context.target,
    context.generation,
  ];
  return (
    values.every((value) => typeof value === "string" && value.trim().length > 0) &&
    ["hosted", "local-private"].includes(connection.kind) &&
    connection.authority === identity.authority &&
    connection.workspaceId === identity.workspaceId
  );
}

/** Every O24 field counts: an abbreviated context must not replay as the full one. */
export function contextKey(context: CallerContext): string {
  return JSON.stringify([
    context.connection.authority,
    context.connection.workspaceId,
    context.connection.kind,
    context.identity.authority,
    context.identity.workspaceId,
    context.identity.principalId,
    context.identity.epoch,
    context.identity.revocation,
    context.environmentId,
    context.sessionId,
    context.threadId,
    context.runId,
    context.target,
    context.generation,
  ]);
}

async function revalidate(
  source: TrustedContextSource,
  credential: string,
  expected: CallerContext,
): Promise<void> {
  let current: Awaited<ReturnType<TrustedContextSource["resolve"]>>;
  try {
    current = await source.resolve(credential);
  } catch {
    throw new ContextNotCurrent();
  }
  if (
    current.status !== "ok" ||
    !("value" in current) ||
    !isComplete(current.value) ||
    contextKey(current.value) !== contextKey(expected)
  )
    throw new ContextNotCurrent();
}

/**
 * Revalidates the credential against the trusted source before a grant/rank and again
 * around execution, so a revoked, switched or expired context cannot act on stale rank
 * output. Grant filtering and ranking themselves stay host-owned.
 */
export function createHostBoundaries(options: {
  source: TrustedContextSource;
  credential: string;
  ports: HostPorts;
}): Boundaries {
  const { source, credential, ports } = options;
  return {
    grantedIds: async (context, candidates, signal) => {
      await revalidate(source, credential, context);
      return ports.grantedIds(context, candidates, signal);
    },
    rank: async (context, task, candidates, signal) => {
      await revalidate(source, credential, context);
      return ports.rank(context, task, candidates, signal);
    },
    bm25: (task, candidates) => ports.bm25(task, candidates),
    executeAuthorized: async <T>(
      context: CallerContext,
      _candidate: Candidate,
      operation: () => Promise<T>,
    ) => {
      await revalidate(source, credential, context);
      const value = await operation();
      await revalidate(source, credential, context);
      return value;
    },
  };
}

/**
 * Host entry point for one task-mode call: resolve the bearer to the current O24
 * context first, then rank. An unresolved credential returns a typed `unavailable`
 * result and never reaches ranking or the baseline.
 */
export async function rankForCredential(options: {
  source: TrustedContextSource;
  credential: string;
  task: string;
  candidates: readonly Candidate[];
  ports: HostPorts;
}): Promise<Result> {
  let resolved: { status: "ok"; value: CallerContext } | { status: string };
  try {
    resolved = await options.source.resolve(options.credential);
  } catch {
    return { ranking: "bm25", status: "unavailable", recommendations: [] };
  }
  if (resolved.status !== "ok" || !("value" in resolved) || !isComplete(resolved.value))
    return { ranking: "bm25", status: "unavailable", recommendations: [] };
  return rankTask(resolved.value, options.task, options.candidates, createHostBoundaries(options));
}
