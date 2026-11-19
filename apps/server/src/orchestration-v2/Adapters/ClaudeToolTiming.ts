import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";

import type { ToolTimingFacts, ToolTimingPhase } from "../ToolDeliveryTiming.ts";

export interface ClaudeToolTimingStamp {
  readonly nativeItemId: string;
  readonly phase: ToolTimingPhase | null;
  readonly facts: ToolTimingFacts;
}

// Task types are SDK enumerations; anything else could carry free text, so it is not logged.
const SAFE_ENUM = /^[a-z][a-z0-9_]{0,31}$/;
const safeEnum = (value: string | undefined) =>
  value !== undefined && SAFE_ENUM.test(value) ? value : undefined;

/**
 * Boundaries one SDK frame crosses when this process first sees it. Only ids and enumerations
 * leave this function: tool input, output, prompts, summaries, and output paths stay behind.
 * Tasks the SDK reports without a launching tool call are not tool calls and are skipped.
 */
export function claudeToolTimingStamps(
  message: SDKMessage,
  kindOf: (toolName: string) => string,
): ReadonlyArray<ClaudeToolTimingStamp> {
  switch (message.type) {
    case "assistant":
      return message.message.content.flatMap((block) =>
        block.type === "tool_use" && block.name !== "Agent"
          ? [
              {
                nativeItemId: block.id,
                phase: "tool_use" as const,
                facts: { kind: kindOf(block.name) },
              },
            ]
          : [],
      );
    case "user": {
      const { content } = message.message;
      if (!Array.isArray(content)) return [];
      return content.flatMap((block) =>
        block.type === "tool_result"
          ? [{ nativeItemId: block.tool_use_id, phase: "result_received" as const, facts: {} }]
          : [],
      );
    }
    case "tool_progress":
      return [
        {
          nativeItemId: message.tool_use_id,
          phase: null,
          facts: {
            providerToolElapsedMs: Math.round(message.elapsed_time_seconds * 1000),
          },
        },
      ];
    case "system":
      if (message.subtype === "task_started" && message.tool_use_id !== undefined) {
        return [
          {
            nativeItemId: message.tool_use_id,
            phase: "task_started",
            facts: {
              taskId: message.task_id,
              ...(safeEnum(message.task_type) === undefined
                ? {}
                : { taskType: safeEnum(message.task_type)! }),
            },
          },
        ];
      }
      if (message.subtype === "task_notification" && message.tool_use_id !== undefined) {
        return [
          {
            nativeItemId: message.tool_use_id,
            phase: "task_ended",
            facts: {
              taskId: message.task_id,
              taskStatus: message.status,
              ...(message.usage === undefined
                ? {}
                : { providerTaskDurationMs: message.usage.duration_ms }),
            },
          },
        ];
      }
      return [];
    default:
      return [];
  }
}
