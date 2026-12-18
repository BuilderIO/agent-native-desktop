import type { ScopedThreadRef } from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { flushSync } from "react-dom";
import { useSyncExternalStore, type ReactNode } from "react";
import { useGT } from "gt-react";
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  ClockIcon,
  LoaderCircleIcon,
  MinusCircleIcon,
} from "lucide-react";
import { threadSelection } from "~/launcherThreadTabs";
import { isModContext } from "~/lib/appViewContext";
import { APP_VIEW_CONTEXT_KIND } from "~/lib/composerContextRecords";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { useQuietThreadProjection } from "~/state/entities";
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

type StoreTurnMessage = {
  readonly id: string;
  readonly role: string;
  readonly runId?: string | null | undefined;
  readonly context?: { readonly records: ReadonlyArray<unknown> } | undefined;
};

function storeTurn(message: StoreTurnMessage) {
  if (message.role !== "user" || !message.runId) return null;
  const record = message.context?.records[0];
  if (
    typeof record !== "object" ||
    record === null ||
    !("kind" in record) ||
    record.kind !== APP_VIEW_CONTEXT_KIND ||
    !("payload" in record) ||
    !isModContext(record)
  )
    return null;
  const payload = record.payload;
  if (
    !payload ||
    typeof payload !== "object" ||
    !("installAppId" in payload) ||
    typeof payload.installAppId !== "string"
  )
    return null;
  const label = "label" in record && typeof record.label === "string" ? record.label : undefined;
  return { appId: payload.installAppId, label };
}

export function isStoreTurn(message: StoreTurnMessage) {
  return storeTurn(message) !== null;
}

type Snapshot = NonNullable<NonNullable<ReturnType<typeof sessionForThread>>["snapshot"]>;
type SnapshotItem = Snapshot["items"][number];

const ACTIVE_RUN = new Set(["preparing", "queued", "starting", "running", "waiting"]);
const STOPPED_RUN = new Set(["interrupted", "cancelled", "rolled_back"]);

function useSnapshot(thread: ScopedThreadRef) {
  return useSyncExternalStore(subscribeInstalls, () => sessionForThread(thread)?.snapshot);
}

// One compact line. Every state keeps the same height and icon size so the timeline never jumps.
function Line({
  icon,
  children,
  detail,
  actions,
}: {
  icon: ReactNode;
  children: ReactNode;
  detail?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div
      className="flex min-h-9 w-full min-w-0 items-center gap-2 rounded-lg border border-border/70 bg-muted/30 px-2.5 py-1 text-sm"
      role="status"
    >
      <span className="grid size-4 shrink-0 place-items-center text-muted-foreground">{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium">{children}</div>
        {detail ? <div className="truncate text-xs text-muted-foreground">{detail}</div> : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
    </div>
  );
}

function Spinner() {
  return (
    <LoaderCircleIcon
      aria-hidden
      ref={observeVisibleAnimation}
      className="size-4 motion-safe:visible-animate-spin"
    />
  );
}

function CancelButton({ name, onCancel }: { name: string; onCancel: () => void }) {
  const gt = useGT();
  return (
    <Button size="sm" variant="ghost" aria-label={gt("Cancel {name}", { name })} onClick={onCancel}>
      {gt("Cancel")}
    </Button>
  );
}

/** The install's own line in its user turn. Past turns read their outcome from the run. */
export function InstallTurnStatus({
  thread,
  message,
}: {
  thread: ScopedThreadRef;
  message: StoreTurnMessage;
}) {
  const target = storeTurn(message);
  return target ? (
    <TurnLine thread={thread} messageId={message.id} appId={target.appId} label={target.label} />
  ) : null;
}

function TurnLine({
  thread,
  messageId,
  appId,
  label,
}: {
  thread: ScopedThreadRef;
  messageId: string;
  appId: string;
  label: string | undefined;
}) {
  const gt = useGT();
  const session = useSnapshot(thread);
  const projection = useQuietThreadProjection(thread);
  const { library, tabs } = useLibrary();
  const stage = useGetStage(appId);
  const job = useModJobForThread(thread.environmentId, thread.threadId);
  const app = editors.find((candidate) => candidate.id === appId);
  const run = projection?.projection.runs.find((entry) => entry.userMessageId === messageId);
  const items = session?.appId === appId ? session.items : [];
  const working = run ? ACTIVE_RUN.has(run.status) : false;
  const owner = items.find((item) => item.messageIds?.includes(messageId));
  // A follow-up turn for the same item carries its outcome.
  if (owner && owner.messageIds?.at(-1) !== messageId) return null;
  const live = owner;
  const name = live?.name ?? label ?? app?.name ?? session?.name ?? appId;
  const visible = () => threadSelection.current === scopedThreadKey(thread);
  const installed = !!library.installed[appId];
  const state =
    live && !["queued", "connecting", "storage"].includes(live.state) ? live.state : null;

  const progress =
    live?.modId && job?.installChat && job.status === "running"
      ? job.items.find((row) => row.appId === appId && row.id === live.modId)
      : undefined;
  const step = stage?.stage ?? (progress?.phase === "building" ? "building" : undefined);

  if (state === "starting" || state === "installing" || (!state && working)) {
    const detail =
      progress && job?.repair?.phase === "applying"
        ? gt("Applying the fix")
        : progress && job?.repair?.phase === "repairing"
          ? gt("Resolving conflict with agent")
          : undefined;
    return (
      <Line
        icon={<Spinner />}
        detail={detail}
        actions={live ? <CancelButton name={name} onCancel={live.cancel} /> : null}
      >
        {step
          ? getStageLabel(gt, stage ? (session?.name ?? name) : name, step)
          : gt("Installing {name}", { name })}
      </Line>
    );
  }

  if (state === "review" && session?.imported?.preview) {
    const ready = session.imported;
    return (
      <Line
        icon={<CheckCircle2Icon className="size-4" />}
        actions={
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              if (!visible() || !ready.preview) return;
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
        }
      >
        {gt("Ready to review")}
      </Line>
    );
  }

  const done = state === "installed" || state === "reload";
  if (done) {
    return (
      <Line
        icon={<CheckCircle2Icon className="size-4" />}
        detail={
          state === "reload"
            ? gt("Changes saved. Reopen {appName} to apply them.", { appName: app?.name ?? name })
            : undefined
        }
        actions={
          // An app whose own install is not verified is not offered for use.
          items.some((item) => !item.modId && item.state === "unverified") ? null : (
            <>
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
                onClick={() => void acquireFromChat(thread, appId, "open", visible)}
              >
                {gt("Use app")}
              </Button>
            </>
          )
        }
      >
        {state === "reload"
          ? gt("Saved version") + " · " + name
          : gt("Installed {names}", { names: name })}
      </Line>
    );
  }

  if (state === "cancelled" || (!state && run && STOPPED_RUN.has(run.status))) {
    return (
      <Line icon={<MinusCircleIcon className="size-4" />}>{gt("Cancelled") + " · " + name}</Line>
    );
  }
  if (state === "unverified") {
    return (
      <Line icon={<AlertCircleIcon className="size-4" />}>{gt("Not verified") + " · " + name}</Line>
    );
  }
  if (!state && run?.status === "failed") {
    return (
      <Line icon={<AlertCircleIcon className="size-4" />}>
        {gt("Could not install {name}", { name })}
      </Line>
    );
  }
  return null;
}

/** Items with no turn yet: queued behind another install, or waiting for AI or storage. */
export function useHasPendingInstalls(thread: ScopedThreadRef | null) {
  const session = useSyncExternalStore(subscribeInstalls, () =>
    thread ? sessionForThread(thread)?.snapshot : undefined,
  );
  return !!session?.items.some((item) => waiting(item));
}

function waiting(item: SnapshotItem) {
  return item.state === "queued" || item.state === "connecting" || item.state === "storage";
}

export function PendingInstalls({ thread }: { thread: ScopedThreadRef }) {
  const gt = useGT();
  const session = useSnapshot(thread);
  const rows = session?.items.filter(waiting) ?? [];
  if (!rows.length) return null;
  return (
    <div className="chat-content-lane flex flex-col gap-1.5 py-1">
      {rows.map((item) => (
        <Line
          key={(item.modId ?? "app") + item.name}
          icon={
            item.state === "queued" ? (
              <ClockIcon className="size-4" />
            ) : (
              <AlertCircleIcon className="size-4" />
            )
          }
          detail={
            item.state === "storage" ? gt("Local storage is unavailable or full.") : undefined
          }
          actions={
            <>
              {item.proceed && (
                <Button size="sm" onClick={item.proceed}>
                  {item.state === "storage" ? gt("Continue") : gt("Connect AI")}
                </Button>
              )}
              <CancelButton name={item.name} onCancel={item.cancel} />
            </>
          }
        >
          {item.state === "connecting"
            ? gt("Connect AI to finish installing {name}", { name: item.name })
            : item.state === "storage"
              ? gt("Paused") + " · " + item.name
              : gt("Queued") + " · " + item.name}
        </Line>
      ))}
    </div>
  );
}
