import { T3_APP_NAME } from "@agent-native/shell/appNames";
import { useEffect, useState } from "react";
import { useGT } from "gt-react";
import { Button } from "../ui/button";
import { source, type SourceStatus } from "./sourceClient";
import { BackgroundChat } from "./BackgroundChat";
import { requestConfirmDialog } from "~/confirmDialog";
import { requestT3Update } from "./t3Update";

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
      busy ||
      !(await requestConfirmDialog(
        gt("Update {appName} and replay your mods? This restarts the open app.", {
          appName: T3_APP_NAME,
        }),
      ))
    )
      return;
    setBusy(true);
    setIssue(false);
    const outcome = await requestT3Update("confirmed");
    setIssue(outcome.status !== "ok" && outcome.status !== "declined");
    await source({ action: "status" }).then(setStatus, () => setIssue(true));
    setBusy(false);
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The app menu lives elsewhere in the tree and asks this updater to run.
  useEffect(() => {
    if (!menuOnly) return;
    const onRequest = () => void update();
    window.addEventListener(GET_LATEST_EVENT, onRequest);
    return () => window.removeEventListener(GET_LATEST_EVENT, onRequest);
  });
  if (!status.updatePending && !issue)
    return menuOnly ? null : <BackgroundChat appId="t3" action="update" />;
  if (busy || status.updating)
    return (
      <div className="flex w-full flex-wrap items-center gap-2">
        <p className="flex-1 text-xs text-muted-foreground" role="status">
          {gt("Replaying your mods…")}
        </p>
        <BackgroundChat appId="t3" action="update" />
      </div>
    );
  return (
    <div className="flex w-full flex-wrap items-center gap-2">
      <p className="min-w-40 flex-1 text-xs text-muted-foreground" role="status">
        {issue || status.updateError
          ? gt("Couldn’t update {name}", { name: T3_APP_NAME })
          : gt("Update available")}
      </p>
      <BackgroundChat appId="t3" action="update" />
      {!menuOnly && (
        <Button size="sm" variant="outline" onClick={() => void update()}>
          {gt("Update with mods")}
        </Button>
      )}
    </div>
  );
}
