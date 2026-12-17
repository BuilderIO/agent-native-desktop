import { groupActionReceipts } from "@t3tools/client-runtime/work-log/action-receipt";
import { useLocale, useMessages } from "gt-react";
import { useState } from "react";
import { hideAlwaysOnWakeNoise, showMentionComments } from "../components/alwaysOn/hideWakeNoise";
import {
  deriveTimelineEntriesFromVisibleTurnItemsWithState,
  type TimelineEntriesInput,
  type TimelineEntriesProjection,
} from "../session-logic";

function sameInput(left: TimelineEntriesInput, right: TimelineEntriesInput): boolean {
  return (
    left.visibleTurnItems === right.visibleTurnItems &&
    left.optimisticMessages === right.optimisticMessages &&
    left.anchoredMessages === right.anchoredMessages &&
    left.attachmentUrlById === right.attachmentUrlById &&
    left.attempts === right.attempts &&
    left.nodes === right.nodes &&
    left.plans === right.plans
  );
}

const presentedEntries = new WeakMap<
  TimelineEntriesProjection["entries"],
  TimelineEntriesProjection["entries"]
>();

function presentEntries(projection: TimelineEntriesProjection) {
  const entries = showMentionComments(hideAlwaysOnWakeNoise(projection.entries));
  const cached = presentedEntries.get(entries);
  if (cached !== undefined) return cached;
  const grouped = groupActionReceipts(entries, (entry) =>
    entry.kind === "action-receipt" ? entry : null,
  );
  presentedEntries.set(entries, grouped);
  return grouped;
}

export function useIncrementalTimelineEntries(
  threadKey: string | null,
  timelineInput: TimelineEntriesInput,
): TimelineEntriesProjection["entries"] {
  // Keyed on the locale: without a GTProvider, useMessages() returns a new function every render.
  const locale = useLocale();
  const resolve = useMessages();
  const input = { ...timelineInput, resolve: timelineInput.resolve ?? resolve };
  const [state, setState] = useState(() => ({
    threadKey,
    locale,
    projection: deriveTimelineEntriesFromVisibleTurnItemsWithState(input),
  }));
  const reusable = state.threadKey === threadKey && state.locale === locale;
  if (reusable && sameInput(state.projection.input, input)) {
    return presentEntries(state.projection);
  }
  const projection = deriveTimelineEntriesFromVisibleTurnItemsWithState(
    input,
    reusable ? state.projection : null,
  );
  setState({ threadKey, locale, projection });
  return presentEntries(projection);
}
