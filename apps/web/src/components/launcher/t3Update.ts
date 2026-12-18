import { requestConfirmDialog } from "~/confirmDialog";
import { didReloadT3 } from "./library";
import { beginReplay } from "./ModActivity";
import { modJobStore } from "./modJobs";
import { source, type SourceStatus } from "./sourceClient";

export type T3UpdateOutcome =
  | { readonly declined: true }
  | {
      readonly declined: false;
      readonly failed: boolean;
      readonly status?: Partial<SourceStatus> & { applied?: boolean };
    };

/** The saved edition's update with mods: one confirmation, then the desktop replays the mods. */
export async function runT3Update(
  confirmText: string,
  onStart?: () => void,
): Promise<T3UpdateOutcome> {
  if (!(await requestConfirmDialog(confirmText))) return { declined: true };
  beginReplay();
  onStart?.();
  try {
    const next = await source({ action: "upgrade" });
    modJobStore.finishT3Update(
      next.setupIssue ?? (next.updateError || next.updatePending ? "failed" : "succeeded"),
    );
    if (next.setupIssue) return { declined: false, failed: next.setupIssue === "failed" };
    if (!next.updatePending && !next.updating && !next.updateError) didReloadT3();
    window.dispatchEvent(new Event("launcher-source-updated"));
    return { declined: false, failed: false, status: next };
  } catch {
    modJobStore.finishT3Update("failed");
    return { declined: false, failed: true };
  }
}
