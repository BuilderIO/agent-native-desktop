import { useWorkspaceAppEntries } from "@agent-native/shell";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { type ComponentProps, useLayoutEffect } from "react";
import { useIncrementalTimelineEntries } from "../../hooks/useIncrementalTimelineEntries";
import type { TimelineEntriesInput, TimelineEntry } from "../../session-logic";
import { useTimelineVisibleTurnItems } from "../../state/entities";
import {
  peekRememberedThreadTimeline,
  rememberReadyThreadTimeline,
  resolveThreadSwitchTimeline,
  timelineHasEphemeralPreviewUrls,
} from "../ChatView.logic";
import { AppUpdateSuggestionProvider } from "./AppUpdateSuggestion";
import { latestAppUpdateSuggestion } from "./AppUpdateSuggestion.logic";
import { MessagesTimeline } from "./MessagesTimeline";
import { PostTurnAppViewProvider } from "./PostTurnAppView";
import { postTurnAppViewsByMessage } from "./PostTurnAppView.logic";

/**
 * The timeline with the streamed text. ChatView reads the thread through its quiet
 * atoms, which hold through text deltas; this reads the live turn items, so a
 * reasoning delta re-renders the timeline without re-rendering ChatView. Streamed
 * assistant text reaches only its own row, through useAssistantMessageText.
 */
export function ThreadTimeline({
  threadDetailRef,
  entriesInput,
  draftEntries,
  activeThreadKey,
  syncing,
  detailLoading,
  onSendAppUpdate,
  ...timelineProps
}: Omit<ComponentProps<typeof MessagesTimeline>, "timelineEntries"> & {
  /** Null until the thread's detail may load; see resolveThreadDetailRef. */
  onSendAppUpdate?: (prompt: string) => Promise<void>;
  threadDetailRef: ScopedThreadRef | null;
  entriesInput: Omit<TimelineEntriesInput, "visibleTurnItems">;
  /** A local draft's optimistic rows; null for a server thread. */
  draftEntries: ReadonlyArray<TimelineEntry> | null;
  activeThreadKey: string | null;
  syncing: boolean;
  detailLoading: boolean;
}) {
  const visibleTurnItems = useTimelineVisibleTurnItems(threadDetailRef);
  const serverEntries = useIncrementalTimelineEntries(activeThreadKey, {
    ...entriesInput,
    visibleTurnItems,
  });
  const entries = draftEntries ?? serverEntries;
  const displayedEntries = resolveThreadSwitchTimeline({
    loading: entries.length === 0 && syncing,
    activeThreadKey,
    nextEntries: entries,
    rememberedForActive: peekRememberedThreadTimeline<typeof entries>(activeThreadKey),
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stores the committed ready timeline in the module-level cache used during thread switches
  useLayoutEffect(() => {
    if (detailLoading || entries.length === 0 || timelineHasEphemeralPreviewUrls(entries)) {
      return;
    }
    rememberReadyThreadTimeline({ threadKey: activeThreadKey, entries });
  }, [activeThreadKey, detailLoading, entries]);
  const workspaceAppEntries = useWorkspaceAppEntries();
  const latestRun = timelineProps.latestRun;
  // Failed, cancelled and interrupted runs are finished too; only an unfinished run has no final answer.
  const activeRunId = latestRun && latestRun.completedAt === null ? latestRun.runId : null;
  const postTurnAppViews = postTurnAppViewsByMessage(
    displayedEntries,
    workspaceAppEntries,
    activeRunId,
  );
  const suggestion =
    timelineProps.isWorking || !timelineProps.canOperateThread || syncing
      ? null
      : latestAppUpdateSuggestion(displayedEntries, timelineProps.latestRun);
  return (
    <PostTurnAppViewProvider views={postTurnAppViews}>
      <AppUpdateSuggestionProvider suggestion={suggestion} onSend={onSendAppUpdate}>
        <MessagesTimeline {...timelineProps} syncing={syncing} timelineEntries={displayedEntries} />
      </AppUpdateSuggestionProvider>
    </PostTurnAppViewProvider>
  );
}
