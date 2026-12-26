import {
  deriveNeedsYouRows,
  sameNeedsYouRows,
  type NeedsYouRow,
} from "@t3tools/client-runtime/state/needs-you";
import { ALWAYS_ON_DEFAULT_THREAD_ID } from "@t3tools/shared/alwaysOnPolicy";
import * as Atom from "effect/reactivity/Atom";

import { environmentThreadDetails, environmentThreadShells } from "./threads";
import { workspaceConnections } from "./workspace";

/**
 * Rows stay through "reconnecting": returning to the app often reconnects a closed socket, and
 * dropping them would blink the list. Offline or failed environments show none and are not read.
 */
export const needsYouRowsAtom = (() => {
  let previous: ReadonlyArray<NeedsYouRow> = [];
  return Atom.make((get) => {
    const connected = new Set(
      get(workspaceConnections.environmentsAtom)
        .filter(
          (environment) =>
            environment.isEnabled &&
            (environment.connectionState === "connected" ||
              environment.connectionState === "reconnecting"),
        )
        .map((environment) => environment.environmentId),
    );
    const next = deriveNeedsYouRows(
      get(environmentThreadShells.quietThreadShellsAtom),
      (thread) => get(environmentThreadDetails.pendingRequestsAtom(thread)),
      (shell) => connected.has(shell.environmentId) && shell.id !== ALWAYS_ON_DEFAULT_THREAD_ID,
    );
    if (sameNeedsYouRows(previous, next)) return previous;
    previous = next;
    return next;
  }).pipe(Atom.withLabel("mobile-needs-you-rows"));
})();
