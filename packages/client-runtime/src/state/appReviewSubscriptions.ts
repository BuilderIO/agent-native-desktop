import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PendingAppActionApproval } from "@t3tools/contracts/agentNativeApps";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { EnvironmentShellState } from "./shell.ts";
import type { createAppReviewCoordinator } from "./appReviewCoordinator.ts";

export function startAppReviewSubscriptions(
  registry: AtomRegistry.AtomRegistry,
  input: {
    readonly environmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>;
    readonly shellStateAtom: (id: EnvironmentId) => Atom.Atom<EnvironmentShellState>;
    readonly approvalsAtom: (
      target: ScopedThreadRef,
    ) => Atom.Atom<AsyncResult.AsyncResult<ReadonlyArray<PendingAppActionApproval>, unknown>>;
    readonly permissionAtom: (environmentId: EnvironmentId) => Atom.Atom<boolean>;
    readonly coordinate: ReturnType<typeof createAppReviewCoordinator>;
  },
): () => void {
  const { coordinate } = input;
  const environments = new Map<EnvironmentId, () => void>();
  const watch = (environmentId: EnvironmentId) => {
    const threads = new Map<string, { signature: string; dispose: () => void }>();
    const summaries = new Map<string, string>();
    const disposeShell = registry.subscribe(
      input.shellStateAtom(environmentId),
      (shell) => {
        const active = new Set<string>();
        if (shell.status === "live" && Option.isSome(shell.snapshot)) {
          for (const thread of shell.snapshot.value.threads) {
            const summary = thread.pendingAppActionApprovals ?? [];
            const summaryKey = JSON.stringify(summary);
            if (
              summaries.get(thread.id) !== summaryKey &&
              (summary.length > 0 || summaries.has(thread.id))
            ) {
              registry.refresh(input.approvalsAtom({ environmentId, threadId: thread.id }));
              if (summary.length > 0) summaries.set(thread.id, summaryKey);
              else summaries.delete(thread.id);
            }
            const ids =
              thread.pendingAppActionApprovals
                ?.filter((item) => item.preCleared)
                .map((item) => item.id) ?? [];
            if (ids.length === 0) continue;
            active.add(thread.id);
            const signature = JSON.stringify(ids);
            if (threads.get(thread.id)?.signature === signature) continue;
            threads.get(thread.id)?.dispose();
            const target = { environmentId, threadId: thread.id };
            const atom = input.approvalsAtom(target);
            const dispose = registry.subscribe(
              atom,
              (result) => {
                if (
                  !AsyncResult.isSuccess(result) ||
                  result.waiting ||
                  !registry.get(input.permissionAtom(environmentId))
                )
                  return;
                void coordinate(
                  target,
                  result.value.filter((item) => ids.includes(item.id)),
                  result,
                  () => registry.refresh(atom),
                );
              },
              { immediate: true },
            );
            threads.set(thread.id, { signature, dispose });
            registry.refresh(atom);
          }
        }
        if (shell.status !== "live") summaries.clear();
        for (const [id, entry] of threads)
          if (!active.has(id)) {
            entry.dispose();
            threads.delete(id);
          }
      },
      { immediate: true },
    );
    return () => {
      disposeShell();
      for (const entry of threads.values()) entry.dispose();
    };
  };
  const disposeEnvironments = registry.subscribe(
    input.environmentIdsAtom,
    (ids) => {
      for (const [id, dispose] of environments)
        if (!ids.includes(id)) {
          dispose();
          environments.delete(id);
        }
      for (const id of ids) if (!environments.has(id)) environments.set(id, watch(id));
    },
    { immediate: true },
  );
  return () => {
    disposeEnvironments();
    for (const dispose of environments.values()) dispose();
  };
}
