// Host wiring for task-mode relevance.
//
// The desktop runtime already resolves an authenticated O24 context from a trusted
// caller source (`@agent-native/runtime/core`). This module binds that credential
// and source to the ranking adapter so a recommendation is produced against, and
// revalidated against, the current authenticated context instead of a snapshot the
// model supplied. It imports no runtime code: the source and result shapes below are
// structurally compatible with `TrustedCallerSource` and `Result`, so the integrator
// can pass the real runtime source directly.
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

/** Every O24 field counts: an abbreviated context must not replay as the full one. */
export function contextKey(context: CallerContext): string {
  return JSON.stringify([
    context.connection.authority,
    context.connection.workspaceId,
    context.connection.kind,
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
  const current = await source.resolve(credential);
  if (current.status !== "ok" || contextKey(current.value) !== contextKey(expected))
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
    rank: (context, task, candidates, signal) => ports.rank(context, task, candidates, signal),
    bm25: (task, candidates) => ports.bm25(task, candidates),
    executeAuthorized: async <T>(context, _candidate, operation) => {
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
  const resolved = await options.source.resolve(options.credential);
  if (resolved.status !== "ok")
    return { ranking: "bm25", status: "unavailable", recommendations: [] };
  return rankTask(
    resolved.value,
    options.task,
    options.candidates,
    createHostBoundaries(options),
  );
}
