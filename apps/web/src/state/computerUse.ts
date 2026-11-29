import { useAtomValue } from "@effect/atom-react";
import { createComputerUseEnvironmentAtoms } from "@t3tools/client-runtime/state/computerUse";
import type {
  ComputerUseSession,
  ComputerUseState,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useServerConfigs } from "./entities";
import { useEnvironmentQuery } from "./query";

export const computerUseEnvironment = createComputerUseEnvironmentAtoms(connectionAtomRuntime);

/** Where a thread stands, coarse enough that a frame refresh does not change it. */
export type ComputerUsePhase = "unavailable" | "ready" | "armed";

const UNAVAILABLE_PHASE = "unavailable";
const phaseAtom = Atom.family((key: string) => {
  const [environmentId, threadId] = JSON.parse(key) as [EnvironmentId, ThreadId];
  return Atom.make((get): ComputerUsePhase => {
    const result = get(computerUseEnvironment.state({ environmentId, input: {} }));
    const state = AsyncResult.getOrElse(result, () => null);
    if (state === null || !state.status.enabled || state.status.availability !== "ready") {
      return UNAVAILABLE_PHASE;
    }
    const session = state.sessions.find((candidate) => candidate.threadId === threadId);
    return session?.armed === true ? "armed" : "ready";
  }).pipe(Atom.withLabel(`computer-use:phase:${key}`));
});

const pendingRequestAtom = Atom.family((key: string) => {
  const [environmentId, threadId] = JSON.parse(key) as [EnvironmentId, ThreadId];
  return Atom.make((get): string | null => {
    const state = AsyncResult.getOrElse(
      get(computerUseEnvironment.state({ environmentId, input: {} })),
      () => null,
    );
    return (
      state?.sessions.find((candidate) => candidate.threadId === threadId)?.pending?.requestId ??
      null
    );
  }).pipe(Atom.withLabel(`computer-use:pending:${key}`));
});

const NO_PENDING_ATOM = Atom.make<string | null>(null).pipe(
  Atom.withLabel("computer-use:pending:none"),
);

/** Threads whose Stop is in flight, so the strip leaves before the server answers. */
const stopRequestedAtom = Atom.make<Readonly<Record<string, true>>>({}).pipe(Atom.keepAlive);

const stopKey = (environmentId: EnvironmentId, threadId: ThreadId) =>
  JSON.stringify([environmentId, threadId]);

export function setComputerUseStopRequested(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  requested: boolean,
): void {
  const key = stopKey(environmentId, threadId);
  const current = appAtomRegistry.get(stopRequestedAtom);
  if ((current[key] === true) === requested) return;
  const { [key]: _removed, ...rest } = current;
  appAtomRegistry.set(stopRequestedAtom, requested ? { ...rest, [key]: true } : rest);
}

export function useComputerUseStopRequested(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): boolean {
  return useAtomValue(stopRequestedAtom)[stopKey(environmentId, threadId)] === true;
}

/** The request the agent is blocked on, or null. Changes only when a request starts or ends. */
export function useComputerUsePendingRequest(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): string | null {
  const supported = useComputerUseSupported(environmentId);
  return useAtomValue(
    supported ? pendingRequestAtom(JSON.stringify([environmentId, threadId])) : NO_PENDING_ATOM,
  );
}

const NO_PHASE_ATOM = Atom.make<ComputerUsePhase>(UNAVAILABLE_PHASE).pipe(
  Atom.withLabel("computer-use:phase:none"),
);

function useComputerUseSupported(environmentId: EnvironmentId | null): boolean {
  const configs = useServerConfigs();
  return (
    environmentId !== null &&
    configs.get(environmentId)?.environment.capabilities.computerUse === true
  );
}

/** Subscribes only where the environment serves computer use; null elsewhere. */
function useComputerUseState(environmentId: EnvironmentId | null): {
  readonly state: ComputerUseState | null;
  readonly refresh: () => void;
} {
  const supported = useComputerUseSupported(environmentId);
  const query = useEnvironmentQuery(
    supported && environmentId !== null
      ? computerUseEnvironment.state({ environmentId, input: {} })
      : null,
  );
  return { state: query.data, refresh: query.refresh };
}

export function useComputerUseSession(
  environmentId: EnvironmentId | null,
  threadId: ThreadId,
): ComputerUseSession | null {
  const { state } = useComputerUseState(environmentId);
  return state?.sessions.find((session) => session.threadId === threadId) ?? null;
}

/** Re-renders only when armed or availability flips, not on every frame. */
export function useComputerUsePhase(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): ComputerUsePhase {
  const supported = useComputerUseSupported(environmentId);
  return useAtomValue(
    supported ? phaseAtom(JSON.stringify([environmentId, threadId])) : NO_PHASE_ATOM,
  );
}
