import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import { didReloadT3, isLocalBuildId, useLibrary } from "./library";
import { cancelledTrial, trackLocalModRefresh } from "./localModRefresh";
import { hasPendingGets, subscribeToGets } from "./reviewedGetQueue";
import { editorSaved } from "./editorDirty";
import { ModReopenNotice } from "./ModReopenNotice";
import { source } from "./sourceClient";

const attempts = new WeakSet<ReadonlySet<string>>();

// Reopen only after all selected mods for this tab have settled. The host
// checks for a loaded view, active work and the exact saved version again.
export function ReviewedActivation({
  appId,
  pending,
  onReload,
  notice,
}: {
  appId: string;
  pending: ReadonlySet<string>;
  // Remounts the tab on its saved build. The frame reopens at the page the guest last reported.
  onReload?: () => void;
  // Shows Reopen on the tab itself while the Mods drawer, which has its own, is closed.
  notice?: boolean | "inline";
}) {
  const busy = useSyncExternalStore(subscribeToGets, () => hasPendingGets(appId, "writes"));
  // Local web hosts apply reversible changes in place. Startup hooks and
  // unresponsive guests always need an explicit Reopen.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the host owns the loaded guest and its document safety check.
  useEffect(() => {
    if (busy || !pending.size || pending.has(cancelledTrial) || attempts.has(pending)) return;
    if (isLocalBuildId(appId) && onReload) {
      let current = true;
      void editorSaved(appId).then((saved) => {
        if (!current || hasPendingGets(appId)) return;
        attempts.add(pending);
        if (saved) onReload();
      });
      return () => {
        current = false;
      };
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
  return (
    <>
      {appId === "excalidraw" && !pending.has(cancelledTrial) && !pending.has("source-edition") && (
        <LocalRefresh pending={pending} busy={busy} />
      )}
      {/* Apps the host cannot reload safely keep unsaved work until the user chooses Reopen. */}
      {notice && appId !== "t3" && (
        <div
          className={
            notice === "inline"
              ? "flex shrink-0 justify-center px-4 [&>div:not(:empty)]:my-2"
              : "pointer-events-none absolute inset-x-0 top-4 z-30 flex justify-center px-4"
          }
        >
          <div className="pointer-events-auto w-full max-w-md rounded-lg shadow-xl ring-1 ring-border empty:hidden">
            <ModReopenNotice appId={appId} />
          </div>
        </div>
      )}
    </>
  );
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
