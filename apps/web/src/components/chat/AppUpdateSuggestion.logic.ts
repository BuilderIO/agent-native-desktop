import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";
import type { TimelineEntry } from "../../session-logic";
import type { TimelineLatestRun } from "./MessagesTimeline.logic";

export function latestAppUpdateSuggestion(
  entries: ReadonlyArray<TimelineEntry>,
  latestRun: TimelineLatestRun | null,
) {
  if (!latestRun || latestRun.status !== "completed") return null;
  let suggestion;
  let answer;
  for (const entry of entries) {
    if (entry.kind === "message") {
      if (entry.message.role === "user") {
        suggestion = undefined;
        answer = undefined;
      } else if (
        entry.message.role === "assistant" &&
        entry.message.runId === latestRun.runId &&
        !entry.message.streaming
      ) {
        answer = entry.message;
      }
    } else if (entry.kind === "work") {
      const item = entry.entry.projectedItem?.item ?? entry.entry.structuredPayload;
      if (
        item?.type === "dynamic_tool" &&
        item.runId === latestRun.runId &&
        item.status === "completed" &&
        /(?:^|[.\s_])agent_native_app_(?:open|call)$/.test(item.toolName ?? item.title ?? "")
      ) {
        const next = compactDynamicToolOutput(item.output)?.suggest;
        if (next) suggestion = next;
      }
    }
  }
  return suggestion && answer ? { ...suggestion, messageId: answer.id } : null;
}
