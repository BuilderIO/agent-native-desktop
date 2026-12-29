import * as Option from "effect/Option";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";

import { appAtomRegistry } from "./atom-registry";
import { environmentShell } from "./shell";

function confirmedModelSelection(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  liveOnly: boolean,
): ModelSelection | undefined {
  const shell = appAtomRegistry.get(environmentShell.stateValueAtom(environmentId));
  if (liveOnly && shell.status !== "live") return undefined;
  return Option.getOrNull(shell.snapshot)?.threads.find((thread) => thread.id === threadId)
    ?.modelSelection;
}

/** The model the server last confirmed for a chat, never the optimistic copy a pending save shows. */
export function confirmedThreadModelSelection(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): ModelSelection | undefined {
  return confirmedModelSelection(environmentId, threadId, false);
}

/** The confirmed model only from a live shell; cached or synchronizing snapshots can lag the server. */
export function liveConfirmedThreadModelSelection(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): ModelSelection | undefined {
  return confirmedModelSelection(environmentId, threadId, true);
}
