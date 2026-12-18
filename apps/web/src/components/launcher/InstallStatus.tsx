import type { OrchestrationV2ConversationMessage, ScopedThreadRef } from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { flushSync } from "react-dom";
import { useSyncExternalStore } from "react";
import { useGT } from "gt-react";
import { CheckCircle2Icon, PackageIcon, XIcon } from "lucide-react";
import { threadSelection } from "~/launcherThreadTabs";
import { isModContext } from "~/lib/appViewContext";
import { APP_VIEW_CONTEXT_KIND } from "~/lib/composerContextRecords";
import { Button } from "../ui/button";
import { getStageLabel, useGetStage } from "./getProgress";
import { acquireFromChat } from "./installChat";
import { sessionForThread, subscribeInstalls } from "./installSession";
import {
  editors,
  openEditorMods,
  useLibrary,
  startLocalApp,
  setEditor,
  stageVerifiedLocalPreview,
} from "./library";
import { useModJobForThread } from "./modJobs";
import { ReviewedProgress } from "./ReviewedProgress";
import { AppTile } from "./StoreArt";

export function isStoreTurn(message: OrchestrationV2ConversationMessage) {
  if (message.role !== "user" || !message.runId) return false;
  const record = message.context?.records[0];
  if (record?.kind !== APP_VIEW_CONTEXT_KIND || !("payload" in record) || !isModContext(record))
    return false;
  const payload = record.payload;
  return (
    !!payload &&
    typeof payload === "object" &&
    "installAppId" in payload &&
    typeof payload.installAppId === "string"
  );
}

export function InstallStatus({ thread }: { thread: ScopedThreadRef }) {
  const session = useSyncExternalStore(subscribeInstalls, () => sessionForThread(thread)?.snapshot);
  return session ? <InstallChip thread={thread} session={session} /> : null;
}

function InstallChip({
  thread,
  session,
}: {
  thread: ScopedThreadRef;
  session: NonNullable<NonNullable<ReturnType<typeof sessionForThread>>["snapshot"]>;
}) {
  const gt = useGT();
  const app = editors.find((candidate) => candidate.id === session.appId);
  const stage = useGetStage(session.appId);
  const { library, tabs } = useLibrary();
  const pending = session.items.filter(
    (item) => !["installed", "review", "reload", "cancelled", "unverified"].includes(item.state),
  );
  const current = pending[0];
  const job = useModJobForThread(thread.environmentId, thread.threadId);
  const progress =
    current?.modId && job?.installChat && job.status === "running"
      ? job.items.find((row) => row.appId === session.appId && row.id === current.modId)
      : undefined;
  const step = stage?.stage ?? (progress?.phase === "building" ? "building" : undefined);
  const detail =
    current?.state === "storage"
      ? gt("Local storage is unavailable or full.")
      : progress && job?.repair?.phase === "applying"
        ? gt("Applying the fix")
        : progress && job?.repair?.phase === "repairing"
          ? gt("Resolving conflict with agent")
          : undefined;
  const finished = session.items.filter(
    (item) => item.state === "installed" || item.state === "reload",
  );
  const reload = finished.some((item) => item.state === "reload");
  const visible = () => threadSelection.current === scopedThreadKey(thread);
  const ready =
    session.imported?.preview && session.items.some((item) => item.state === "review")
      ? session.imported
      : null;
  const unverified = session.items
    .filter((item) => item.state === "unverified")
    .map((item) => item.name);
  if (!current && !finished.length && !ready && !unverified.length) return null;
  const incomplete = gt("Not verified") + " · " + unverified.join(", ");
  const canOpen =
    finished.length > 0 &&
    !session.items.some((item) => !item.modId && item.state === "unverified");
  const installed = !!library.installed[session.appId];
  const labels = finished.map((item) => item.name).join(", ");
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-2">
      <div
        className="flex flex-wrap items-center gap-2 rounded-xl border border-border/70 bg-muted/30 px-3 py-2 text-sm"
        role="status"
      >
        {app ? <AppTile small app={app} /> : <PackageIcon className="size-5" />}
        <div className="min-w-0 flex-1">
          <div className="font-medium wrap-anywhere">
            {current
              ? current.state === "connecting"
                ? gt("Connect AI to finish installing {name}", { name: current.name })
                : current.state === "storage"
                  ? gt("Paused") + " · " + current.name
                  : step
                    ? getStageLabel(gt, stage ? session.name : current.name, step)
                    : gt("Installing {name}", { name: current.name })
              : ready
                ? gt("Ready to review")
                : !finished.length
                  ? incomplete
                  : reload
                    ? gt("Saved version") + " · " + labels
                    : gt("Installed {names}", { names: labels })}
          </div>
          {unverified.length > 0 && (current || ready || finished.length > 0) && (
            <div className="text-xs text-muted-foreground">{incomplete}</div>
          )}
          {detail && <div className="text-xs text-muted-foreground">{detail}</div>}
          {pending.slice(1).map((item) => (
            <div
              className="flex items-center gap-1 text-xs text-muted-foreground"
              key={item.modId ?? item.name}
            >
              <span>{gt("Queued")}</span>
              <span>{item.name}</span>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt("Cancel {name}", { name: item.name })}
                onClick={item.cancel}
              >
                <XIcon />
              </Button>
            </div>
          ))}
          {!current && canOpen && (
            <div className="text-xs text-muted-foreground">
              {reload
                ? gt("Changes saved. Reopen {appName} to apply them.", { appName: session.name })
                : gt("What would you like to do next?")}
            </div>
          )}
        </div>
        {current ? (
          <>
            {current.proceed ? (
              <Button size="sm" onClick={current.proceed}>
                {current.state === "storage" ? gt("Continue") : gt("Connect AI")}
              </Button>
            ) : (
              <ReviewedProgress
                name={current.name}
                label={gt("Installing")}
                onCancel={current.cancel}
              />
            )}
            {current.proceed && (
              <Button size="sm" variant="ghost" onClick={current.cancel}>
                {gt("Cancel")}
              </Button>
            )}
          </>
        ) : ready ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              if (!visible()) return;
              if (!ready.preview) return;
              flushSync(() => {
                if (tabs.some((tab) => tab.app.id === "local:" + ready.id))
                  setEditor("local:" + ready.id, true);
                else startLocalApp(ready.id, undefined, ready.name);
              });
              stageVerifiedLocalPreview({ id: ready.id, ...ready.preview });
            }}
          >
            {gt("Review")}
          </Button>
        ) : canOpen ? (
          <>
            <CheckCircle2Icon className="size-4 text-muted-foreground" />
            {app && installed && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  if (visible()) void openEditorMods(app, "compose");
                }}
              >
                {gt("Edit app")}
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              onClick={() => void acquireFromChat(thread, session.appId, "open", visible)}
            >
              {gt("Use app")}
            </Button>
          </>
        ) : null}
      </div>
    </div>
  );
}
