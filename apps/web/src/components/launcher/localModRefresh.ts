import { create } from "zustand";

// A cancelled trial is already off disk. Wait for Reopen or a new change.
export const cancelledTrial = "cancelled-trial";

// Only the mounted local drawing can acknowledge the newly saved edition.
// The tab owns this interval so opening a card or the drawer cannot restart it.
export const useLocalModRefresh = create<ReadonlySet<string> | null>(() => null);

export const localModRefreshMs = 8000;

export function trackLocalModRefresh(pending: ReadonlySet<string>, busy: boolean) {
  useLocalModRefresh.setState(pending, true);
  const finish = () => {
    if (useLocalModRefresh.getState() === pending) useLocalModRefresh.setState(null, true);
  };
  // A guest may decline to reload to protect an edit. Restore manual guidance,
  // but never clear the tab's pending changes or report a successful reload.
  const timeout = busy ? undefined : window.setTimeout(finish, localModRefreshMs);
  return () => {
    window.clearTimeout(timeout);
    finish();
  };
}
