import { useEffect } from "react";
import { hasSource, source } from "./sourceClient";

// Mods reviewed since this Desktop shipped appear in the open Store. It shows the mods it already
// has and never waits for this check.
export function useLiveStoreMods(open: boolean) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The network check belongs to the open Store, not to a user event.
  useEffect(() => {
    if (!open || !hasSource) return;
    void source({ action: "modRefresh" }).then(
      (reply) => {
        if (reply.modsChanged) window.dispatchEvent(new Event("launcher-mods-changed"));
      },
      // Offline, the Store keeps the mods it has.
      () => undefined,
    );
  }, [open]);
}
