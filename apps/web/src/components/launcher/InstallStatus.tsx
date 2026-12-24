import type { ScopedThreadRef } from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { flushSync } from "react-dom";
import { useSyncExternalStore, type ReactNode } from "react";
import { useGT } from "gt-react";
import { CheckCircle2Icon, XIcon } from "lucide-react";
import { threadSelection } from "~/launcherThreadTabs";
import { isStoreTurn, storeTurn, type StoreTurnMessage } from "~/lib/appViewContext";
import { Button } from "../ui/button";
import { acquireFromChat } from "./installChat";
import { sessionForThread, subscribeInstalls } from "./installSession";
import {
  forgetSavedInstall,
  savedInstalls,
  subscribeSavedInstalls,
  type SavedInstall,
} from "./savedInstalls";
import {
  editors,
  useLibrary,
  startLocalApp,
  setEditor,
  stageVerifiedLocalPreview,
} from "./library";

export { isStoreTurn };

type Snapshot = NonNullable<NonNullable<ReturnType<typeof sessionForThread>>["snapshot"]>;
type SnapshotItem = Snapshot["items"][number];

function useSnapshot(thread: ScopedThreadRef) {
  return useSyncExternalStore(subscribeInstalls, () => sessionForThread(thread)?.snapshot);
}

function Line({
  children,
  detail,
  actions,
}: {
  children: ReactNode;
  detail?: ReactNode;
  actions: ReactNode;
}) {
  return (
    <div
      className="flex min-h-9 w-full min-w-0 items-center gap-2 rounded-lg border border-border/70 bg-muted/30 px-2.5 py-1 text-sm"
      role="status"
    >
      <CheckCircle2Icon className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium">{children}</div>
        {detail ? <div className="truncate text-xs text-muted-foreground">{detail}</div> : null}
      </div>
      <div className="flex shrink-0 items-center gap-1">{actions}</div>
    </div>
  );
}

/**
 * Running progress, Stop and the outcome belong to the native tool timeline and the agent's reply.
 * A user turn keeps a line only where the user must act: reviewing an import, or reopening an
 * app after saved changes.
 */
export function InstallTurnStatus({
  thread,
  message,
}: {
  thread: ScopedThreadRef;
  message: StoreTurnMessage;
}) {
  const target = storeTurn(message);
  return target ? <TurnLines thread={thread} messageId={message.id} appId={target.appId} /> : null;
}

function TurnLines({
  thread,
  messageId,
  appId,
}: {
  thread: ScopedThreadRef;
  messageId: string;
  appId: string;
}) {
  const gt = useGT();
  const session = useSnapshot(thread);
  const { tabs } = useLibrary();
  const app = editors.find((candidate) => candidate.id === appId);
  const visible = () => threadSelection.current === scopedThreadKey(thread);
  // One turn can carry several items; a later turn for an item owns its outcome.
  const owned =
    session?.appId === appId
      ? session.items.filter((item) => item.messageIds?.at(-1) === messageId)
      : [];
  return owned.map((item) => {
    if (item.state === "review" && session?.imported?.preview) {
      const ready = session.imported;
      return (
        <Line
          key={item.modId ?? item.name}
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
              {gt`Review`}
            </Button>
          }
        >
          {gt`Ready to review`}
        </Line>
      );
    }
    if (item.state === "reload")
      return (
        <Line
          key={item.modId ?? item.name}
          detail={gt`Changes saved. Reopen ${{ appName: app?.name ?? item.name }} to apply them.`}
          actions={
            <Button
              size="sm"
              variant="outline"
              onClick={() => void acquireFromChat(thread, appId, "open", visible)}
            >
              {gt`Use app`}
            </Button>
          }
        >
          {gt`Saved version` + " · " + item.name}
        </Line>
      );
    return null;
  });
}

/** Items with no turn yet: queued behind another install, or waiting for AI or storage. */
export function useHasPendingInstalls(thread: ScopedThreadRef | null) {
  const session = useSyncExternalStore(subscribeInstalls, () =>
    thread ? sessionForThread(thread)?.snapshot : undefined,
  );
  const saved = useSyncExternalStore(subscribeSavedInstalls, savedInstalls);
  return (
    !!session?.items.some((item) => waiting(item)) ||
    (!!thread && saved.some((row) => endedIn(row, thread)))
  );
}

/** A Get that ended around a restart, where no turn is left to say so. */
function endedIn(row: SavedInstall, thread: ScopedThreadRef) {
  return (
    !!row.ended && row.environmentId === thread.environmentId && row.threadId === thread.threadId
  );
}

function waiting(item: SnapshotItem) {
  return (
    item.state === "queued" ||
    item.state === "connecting" ||
    item.state === "storage" ||
    item.state === "model"
  );
}

export function PendingInstalls({ thread }: { thread: ScopedThreadRef }) {
  const gt = useGT();
  const session = useSnapshot(thread);
  const rows = session?.items.filter(waiting) ?? [];
  const saved = useSyncExternalStore(subscribeSavedInstalls, savedInstalls);
  const ended = saved.filter((row) => endedIn(row, thread));
  if (!rows.length && !ended.length) return null;
  return (
    <div className="chat-content-lane flex flex-col gap-0.5 py-1 text-sm text-muted-foreground">
      {rows.map((item) => (
        <div
          key={(item.modId ?? "app") + item.name}
          className="flex min-h-7 min-w-0 items-center gap-2"
          role="status"
        >
          <span className="min-w-0 flex-1 truncate">
            {item.state === "connecting"
              ? gt`Connect AI to finish installing ${{ name: item.name }}`
              : item.state === "storage"
                ? gt`Local storage is unavailable or full.` + " · " + item.name
                : item.state === "model" && item.offer
                  ? gt`${{ model: item.offer.refused }} isn’t available.` + " · " + item.name
                  : gt`Queued` + " · " + item.name}
          </span>
          {item.proceed && (
            <Button size="xs" variant="outline" onClick={item.proceed}>
              {item.state === "storage"
                ? gt`Continue`
                : item.state === "model" && item.offer
                  ? gt`Use ${{ model: item.offer.model }}`
                  : gt`Connect AI`}
            </Button>
          )}
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Cancel ${{ name: item.name }}`}
            onClick={item.cancel}
          >
            <XIcon />
          </Button>
        </div>
      ))}
      {ended.map((row) => (
        <div key={row.id} className="flex min-h-7 min-w-0 items-center gap-2" role="status">
          <span className="min-w-0 flex-1 wrap-anywhere">
            {row.ended === "installed"
              ? gt`${{ name: row.name }} is installed.`
              : row.ended === "expired"
                ? gt`${{ name: row.name }} wasn’t installed because too much time passed. Choose Get to try again.`
                : row.ended === "changed"
                  ? gt`${{ name: row.name }} wasn’t installed because it changed since you chose Get. Choose Get to try again.`
                  : gt`${{ name: row.name }} wasn’t installed because Agent-Native closed. Choose Get to try again.`}
          </span>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Dismiss`}
            onClick={() => forgetSavedInstall(row.id)}
          >
            <XIcon />
          </Button>
        </div>
      ))}
    </div>
  );
}
