import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadShells } from "~/state/threads";

const isRunning = (status: string) =>
  status === "preparing" || status === "starting" || status === "running";

/**
 * How many threads are mid-turn across these environments. The update run waits on this instead of
 * asking "Update N machines?" before it restarts anything (Steve 11/4 15:13).
 */
export const runningThreadCountAtom = Atom.family((environmentIds: string) =>
  Atom.make((get) =>
    environmentIds
      .split("\n")
      .filter((id) => id !== "")
      .reduce(
        (count, id) =>
          count +
          get(environmentThreadShells.environmentThreadsAtom(EnvironmentId.make(id))).filter(
            (thread) => isRunning(thread.status),
          ).length,
        0,
      ),
  ).pipe(Atom.withLabel(`update-everything-running-threads:${environmentIds}`)),
);

/** Reads that count outside a component, for the run that must wait on it. */
export const readRunningThreadCount = (environmentIds: string): number =>
  appAtomRegistry.get(runningThreadCountAtom(environmentIds));
