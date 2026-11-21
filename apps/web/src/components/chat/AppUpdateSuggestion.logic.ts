import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";
import type { ActionSuggestion } from "@t3tools/contracts";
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

export function latestAppActionSuggestions(
  entries: ReadonlyArray<TimelineEntry>,
  latestRun: TimelineLatestRun | null,
) {
  if (!latestRun || latestRun.status !== "completed") return null;
  const suggestions: ActionSuggestion[] = [];
  const accepted = new Set<string>();
  let answer;
  for (const entry of entries) {
    if (entry.kind === "message") {
      if (entry.message.role === "user") {
        suggestions.length = 0;
        accepted.clear();
        answer = undefined;
      } else if (
        entry.message.role === "assistant" &&
        entry.message.runId === latestRun.runId &&
        !entry.message.streaming
      ) {
        answer = entry.message;
      }
      continue;
    }
    if (entry.kind !== "work") continue;
    const item = entry.entry.projectedItem?.item ?? entry.entry.structuredPayload;
    if (
      item?.type !== "dynamic_tool" ||
      item.runId !== latestRun.runId ||
      item.status !== "completed"
    )
      continue;
    const name = item.toolName ?? item.title ?? "";
    if (
      !/(?:^|[.\s_])(?:agent_native_app_(?:open|call)|(?:propose|execute)[-_]action[-_]suggestions?)$/.test(
        name,
      )
    )
      continue;
    const output = compactDynamicToolOutput(item.output);
    if (!output || output.isError) continue;
    if (output.receipt) accepted.add(output.receipt.suggestionId);
    suggestions.push(...(output.suggestions ?? []));
  }
  const unique: ActionSuggestion[] = [];
  for (const suggestion of suggestions) {
    if (
      accepted.has(suggestion.id) ||
      unique.some(
        (other) =>
          other.id === suggestion.id ||
          (other.appId === suggestion.appId &&
            (other.label.trim().toLowerCase() === suggestion.label.trim().toLowerCase() ||
              JSON.stringify(other.execution) === JSON.stringify(suggestion.execution))),
      )
    )
      continue;
    unique.push(suggestion);
    if (unique.length === 2) break;
  }
  return answer && unique.length
    ? { messageId: answer.id, runId: latestRun.runId, suggestions: unique }
    : null;
}
