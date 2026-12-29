import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { type ComponentProps, useLayoutEffect, useSyncExternalStore } from "react";
import { useIncrementalTimelineEntries } from "../../hooks/useIncrementalTimelineEntries";
import type { TimelineEntriesInput, TimelineEntry } from "../../session-logic";
import { useThreadNodes, useTimelineVisibleTurnItems } from "../../state/entities";
import { storeTurn } from "../../lib/appViewContext";
import {
  installFailureShown,
  sessionForThread,
  subscribeInstalls,
} from "../launcher/installSession";
import { isAppInstalled } from "../launcher/library";
import { savedInstalls, subscribeSavedInstalls } from "../launcher/savedInstalls";
import {
  peekRememberedThreadTimeline,
  rememberReadyThreadTimeline,
  resolveThreadSwitchTimeline,
  timelineHasEphemeralPreviewUrls,
} from "../ChatView.logic";
import { AppUpdateSuggestionProvider } from "./AppUpdateSuggestion";
import { latestAppUpdateSuggestion } from "./AppUpdateSuggestion.logic";
import { FileLinkOpenerContext } from "../files/fileLinkOpener";
import { openFileLinkFromChat } from "../files/FilePreviewDialog";
import { MessagesTimeline } from "./MessagesTimeline";
import { SourceMessageTarget } from "./sourceMessageTarget";
import { ModMatchProvider } from "./ModMatchChips";
import { MessageAppsContext, messageAppsUsed } from "./UserMessageAppChips";

/**
 * The timeline with the streamed text. ChatView reads the thread through its quiet
 * atoms, which hold through text deltas; this reads the live turn items, so a
 * reasoning delta re-renders the timeline without re-rendering ChatView. Streamed
 * assistant text reaches only its own row, through useAssistantMessageText.
 */
export function ThreadTimeline({
  installRuns,
  threadDetailRef,
  entriesInput,
  draftEntries,
  activeThreadKey,
  syncing,
  detailLoading,
  onSendAppUpdate,
  sourceMessage = null,
  ...timelineProps
}: Omit<ComponentProps<typeof MessagesTimeline>, "timelineEntries"> & {
  installRuns?: RunId[] | undefined;
  sourceMessage?: React.ContextType<typeof SourceMessageTarget>;
  onSendAppUpdate?: (prompt: string) => Promise<void>;
  /** Null until the thread's detail may load; see resolveThreadDetailRef. */
  threadDetailRef: ScopedThreadRef | null;
  /** Without the nodes: every tool call replaces them, so the timeline reads them itself. */
  entriesInput: Omit<TimelineEntriesInput, "visibleTurnItems" | "nodes">;
  /** A local draft's optimistic rows; null for a server thread. */
  draftEntries: ReadonlyArray<TimelineEntry> | null;
  activeThreadKey: string | null;
  syncing: boolean;
  detailLoading: boolean;
}) {
  const items = useTimelineVisibleTurnItems(threadDetailRef);
  const installs = useSyncExternalStore(subscribeInstalls, () =>
    threadDetailRef ? sessionForThread(threadDetailRef)?.snapshot : undefined,
  );
  const saved = useSyncExternalStore(subscribeSavedInstalls, savedInstalls);
  // A Store run first recovers by itself. Its error shows once that is over without an install.
  const visibleTurnItems = installRuns?.length
    ? items.filter(
        ({ item }) =>
          item.type !== "error" ||
          !item.runId ||
          item.failure.class === "usage_limit" ||
          !installRuns.includes(item.runId) ||
          installFailureShown(
            installs,
            saved,
            items.find(
              ({ item: sent }) => sent.type === "user_message" && sent.runId === item.runId,
            )?.item,
            // After a restart only the timeline is left: the last Get counts, unless its app is here.
            (sent) => {
              const target =
                sent?.type === "user_message" ? storeTurn({ ...sent, role: "user" }) : null;
              return (
                item.runId === installRuns.at(-1) &&
                !(target?.appOnly && isAppInstalled(target.appId))
              );
            },
          ),
      )
    : items;
  const nodes = useThreadNodes(threadDetailRef);
  const remembered = peekRememberedThreadTimeline<ReadonlyArray<TimelineEntry>>(activeThreadKey);
  const serverEntries = useIncrementalTimelineEntries(
    activeThreadKey,
    {
      ...entriesInput,
      nodes,
      visibleTurnItems,
    },
    remembered,
  );
  const entries = draftEntries ?? serverEntries;
  const displayedEntries = resolveThreadSwitchTimeline({
    loading: entries.length === 0 && syncing,
    activeThreadKey,
    nextEntries: entries,
    rememberedForActive: remembered,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stores the committed ready timeline in the module-level cache used during thread switches
  useLayoutEffect(() => {
    if (detailLoading || entries.length === 0 || timelineHasEphemeralPreviewUrls(entries)) {
      return;
    }
    rememberReadyThreadTimeline({ threadKey: activeThreadKey, entries });
  }, [activeThreadKey, detailLoading, entries]);
  const suggestion =
    timelineProps.isWorking || !timelineProps.canOperateThread || syncing
      ? null
      : latestAppUpdateSuggestion(displayedEntries, timelineProps.latestRun);
  const latestUserMessageId = timelineProps.canOperateThread
    ? (displayedEntries.findLast(
        (entry) => entry.kind === "message" && entry.message.role === "user",
      )?.id ?? null)
    : null;
  return (
    <FileLinkOpenerContext value={openFileLinkFromChat}>
      <MessageAppsContext value={messageAppsUsed(displayedEntries)}>
        <AppUpdateSuggestionProvider suggestion={suggestion} onSend={onSendAppUpdate}>
          <ModMatchProvider latestUserMessageId={latestUserMessageId}>
            <SourceMessageTarget value={sourceMessage}>
              <MessagesTimeline
                {...timelineProps}
                syncing={syncing}
                timelineEntries={displayedEntries}
              />
            </SourceMessageTarget>
          </ModMatchProvider>
        </AppUpdateSuggestionProvider>
      </MessageAppsContext>
    </FileLinkOpenerContext>
  );
}
