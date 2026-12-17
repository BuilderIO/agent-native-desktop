import { T3_APP_NAME } from "@agent-native/shell/appNames";
import { beginReplay } from "./ModActivity";
import { modJobStore } from "./modJobs";
import { useEffect, useState } from "react";
import { useGT } from "gt-react";
import { requestConfirmDialog } from "~/confirmDialog";
import { didReloadT3 } from "./library";
import { Button } from "../ui/button";
import { source, type SourceStatus } from "./sourceClient";

export const GET_LATEST_EVENT = "launcher-t3-get-latest";

/** `menuOnly` hides the button; the app's `...` menu requests the update instead. */
export function SourceUpdate({ menuOnly = false }: { readonly menuOnly?: boolean }) {
  const gt = useGT();
  const [status, setStatus] = useState<Partial<SourceStatus>>({});
  const [issue, setIssue] = useState(false);
  const [busy, setBusy] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Refresh only while the desktop is replaying an update.
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function read(refresh: boolean) {
      try {
        const next = await source({ action: "status" });
        if (!live) return;
        setStatus(next);
        if (next.updating) timer = setTimeout(() => void read(true), 2000);
        else if (refresh) window.dispatchEvent(new Event("launcher-source-updated"));
      } catch {
        if (live) setIssue(true);
      }
    }
    void read(false);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, []);
  async function update() {
    if (
      !(await requestConfirmDialog(
        gt("Update {appName} and replay your mods? This restarts the open app.", {
          appName: T3_APP_NAME,
        }),
      ))
    )
      return;
    beginReplay();
    setBusy(true);
    setIssue(false);
    try {
      const next = await source({ action: "upgrade" });
      modJobStore.finishT3Update(
        next.setupIssue ?? (next.updateError || next.updatePending ? "failed" : "succeeded"),
      );
      if (next.setupIssue) {
        setIssue(next.setupIssue === "failed");
      } else {
        setStatus(next);
        if (!next.updatePending && !next.updating && !next.updateError) didReloadT3();
        window.dispatchEvent(new Event("launcher-source-updated"));
      }
    } catch {
      modJobStore.finishT3Update("failed");
      setIssue(true);
    }
    setBusy(false);
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The app menu lives elsewhere in the tree and asks this updater to run.
  useEffect(() => {
    if (!menuOnly) return;
    const onRequest = () => void update();
    window.addEventListener(GET_LATEST_EVENT, onRequest);
    return () => window.removeEventListener(GET_LATEST_EVENT, onRequest);
  });
  if (!status.updatePending && !issue) return null;
  if (busy || status.updating)
    return (
      <p className="w-full text-xs text-muted-foreground" role="status">
        {gt("Replaying your mods…")}
      </p>
    );
  return (
    <div className="flex w-full flex-wrap items-center gap-2">
      <p className="min-w-40 flex-1 text-xs text-muted-foreground" role="status">
        {issue || status.updateError
          ? gt(
              "Could not update. Check your draft or resolve conflicting edits before trying again.",
            )
          : gt("A reviewed version is ready. Your mods will be applied to it.")}
      </p>
      {!menuOnly && (
        <Button size="sm" variant="outline" onClick={() => void update()}>
          {gt("Update with mods")}
        </Button>
      )}
    </div>
  );
}
