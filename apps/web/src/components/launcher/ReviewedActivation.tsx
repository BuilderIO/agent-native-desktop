import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import { didReloadT3, isLocalBuildId, useLibrary } from "./library";
import { trackLocalModRefresh } from "./localModRefresh";
import { hasPendingGets, subscribeToGets } from "./reviewedGetQueue";
import { isLocalWebId } from "@t3tools/shared/localWebApps";
import { source } from "./sourceClient";

const attempts = new WeakSet<ReadonlySet<string>>();

// Reopen only after all selected mods for this tab have settled. The host
// checks for a loaded view, active work and the exact saved version again.
export function ReviewedActivation({
  appId,
  pending,
  onReload,
}: {
  appId: string;
  pending: ReadonlySet<string>;
  // Remounts the tab on its saved build. The frame reopens at the page the guest last reported.
  onReload?: () => void;
}) {
  const busy = useSyncExternalStore(subscribeToGets, () => hasPendingGets(appId));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the host owns the loaded guest and its document safety check.
  useEffect(() => {
    if (busy || !pending.size || attempts.has(pending)) return;
    if ((isLocalBuildId(appId) || isLocalWebId(appId)) && onReload) {
      attempts.add(pending);
      onReload();
      return;
    }
    if (appId !== "t3") return;
    attempts.add(pending);
    void source({ action: "reopenT3" })
      .then((reply) => {
        if (!reply.reopened) return;
        didReloadT3(pending);
        window.dispatchEvent(new Event("launcher-mods-changed"));
      })
      .catch(() => {
        // Leave the pending notice and manual Reopen available.
      });
  }, [appId, busy, pending, onReload]);
  return appId === "excalidraw" ? <LocalRefresh pending={pending} busy={busy} /> : null;
}

function LocalRefresh({ pending, busy }: { pending: ReadonlySet<string>; busy: boolean }) {
  const { tabs } = useLibrary();
  const local = tabs.some(
    (tab) =>
      tab.pendingMods === pending &&
      tab.url === window.location.protocol + "//excalidraw.artcraft.invalid/",
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publish the automatic refresh to both notice and cards before the first paint.
  useLayoutEffect(() => {
    if (local && pending.size) return trackLocalModRefresh(pending, busy);
  }, [local, pending, busy]);
  return null;
}
