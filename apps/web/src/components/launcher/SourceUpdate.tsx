import { T3_APP_NAME } from "@agent-native/shell/appNames";
import { useEffect, useState } from "react";
import { useGT } from "gt-react";
import { Button } from "../ui/button";
import { hasT3Shortcut, source, type SourceStatus } from "./sourceClient";
import { BackgroundChat } from "./BackgroundChat";
import { requestConfirmDialog } from "~/confirmDialog";
import { requestT3Update } from "./t3Update";

export function useSourceUpdate() {
  const gt = useGT();
  const [issue, setIssue] = useState(false);
  const [busy, setBusy] = useState(false);
  async function update() {
    if (busy) return;
    const mac = hasT3Shortcut
      ? await source({ action: "standaloneStatus" }).catch(() => undefined)
      : undefined;
    const question = gt`Update ${{ appName: T3_APP_NAME }} and replay your mods? This restarts the open app.`;
    if (
      !(await requestConfirmDialog(
        mac?.keychainNotice ? question + "\n\n" + mac.keychainNotice : question,
      ))
    )
      return;
    setBusy(true);
    setIssue(false);
    try {
      const outcome = await requestT3Update("confirmed");
      setIssue(outcome.status !== "ok" && outcome.status !== "declined");
    } catch {
      setIssue(true);
    }
    setBusy(false);
  }
  return { update, busy, issue };
}

export function SourceUpdate() {
  const updater = useSourceUpdate();
  const [unavailable, setUnavailable] = useState(false);
  const [status, setStatus] = useState<Partial<SourceStatus>>({});
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Refresh only while the desktop is replaying an update.
  useEffect(() => {
    if (updater.busy) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function read(refresh: boolean) {
      try {
        const next = await source({ action: "status" });
        if (!live) return;
        setStatus(next);
        setUnavailable(false);
        if (next.updating) timer = setTimeout(() => void read(true), 2000);
        else if (refresh) window.dispatchEvent(new Event("launcher-source-updated"));
      } catch {
        if (live) setUnavailable(true);
      }
    }
    void read(false);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [updater.busy]);
  return <SourceUpdateStatus status={status} {...updater} issue={unavailable || updater.issue} />;
}

export function SourceUpdateStatus({
  status,
  issue,
  busy,
  update,
}: {
  status: Partial<SourceStatus>;
  issue: boolean;
  busy: boolean;
  update?: () => Promise<void>;
}) {
  const gt = useGT();
  if (!status.updatePending && !issue)
    return !update ? null : <BackgroundChat appId="t3" action="update" />;
  if (busy || status.updating)
    return (
      <div className="flex w-full flex-wrap items-center gap-2">
        <p className="flex-1 text-xs text-muted-foreground" role="status">
          {gt`Replaying your mods…`}
        </p>
        <BackgroundChat appId="t3" action="update" />
      </div>
    );
  return (
    <div className="flex w-full flex-wrap items-center gap-2">
      <p className="min-w-40 flex-1 text-xs text-muted-foreground" role="status">
        {issue || status.updateError
          ? gt`Couldn’t update ${{ name: T3_APP_NAME }}`
          : gt`Update available`}
      </p>
      <BackgroundChat appId="t3" action="update" />
      {update && (
        <Button size="sm" variant="outline" onClick={() => void update()}>
          {gt`Update with mods`}
        </Button>
      )}
    </div>
  );
}
