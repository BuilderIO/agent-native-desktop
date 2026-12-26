import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as AlwaysOn from "../../../alwaysOn/AlwaysOnService.ts";
import * as AlwaysOnSlackWatch from "../../../alwaysOn/slackWatch.ts";
import * as AgentAwarenessRelay from "../../../relay/AgentAwarenessRelay.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  AlwaysOnToolkit,
  ASSISTANT_MEMORY_TOOL_NAME,
  NOTIFY_USER_TOOL_NAME,
  SHARE_WITH_USER_TOOL_NAME,
  SHARE_WORKFLOW_SUGGESTIONS_TOOL_NAME,
  SLACK_WATCH_READ_TOOL_NAME,
} from "./tools.ts";

const handlers = {
  [SHARE_WORKFLOW_SUGGESTIONS_TOOL_NAME]: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const threadId = scope.thread?.threadId;
      if (threadId === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Workflow discovery is available in the main Assistant chat.",
        });
      }
      const alwaysOn = yield* AlwaysOn.AlwaysOnService;
      const workflowCards = yield* alwaysOn
        .shareWorkflowSuggestions({ ...input, threadId })
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "invalid_request", message: error.message }),
          ),
        );
      return { workflowCards };
    }),
  ),
  [SHARE_WITH_USER_TOOL_NAME]: McpToolAccess.actsAsCaller((card) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const alwaysOn = yield* AlwaysOn.AlwaysOnService;
      if (scope.thread === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Only an always-on bot's chat can share with the person.",
        });
      }
      const result = yield* alwaysOn
        .shareCard({ threadId: scope.thread.threadId, card })
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "invalid_request", message: error.message }),
          ),
        );
      switch (result.status) {
        case "delivered":
          return {
            status: "delivered" as const,
            itemId: result.itemId,
            message: result.autoHandled
              ? "The user's auto-handle rule queued this card's follow-up. A receipt is in their feed."
              : "Shared. The card is in their feed and their phone was alerted.",
          };
        case "held":
          return {
            status: "held" as const,
            itemId: result.itemId,
            releaseAt: result.releaseAt,
            message: "Quiet hours: the card is in their feed and their phone alerts at the end.",
          };
        case "dropped":
          return {
            status: "dropped" as const,
            reason: result.reason,
            ...(result.retryAt === null ? {} : { retryAt: result.retryAt }),
            message:
              result.reason === "duplicate"
                ? "Not shared: the same card went out recently. Do not retry."
                : result.reason === "paused"
                  ? "Not shared: the person paused proactive cards. Do not retry."
                  : "Not shared: the person's limit on cards was reached. Do not retry.",
          };
      }
    }),
  ),
  [SLACK_WATCH_READ_TOOL_NAME]: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      if (scope.thread === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Only an always-on bot's chat can read subscribed Slack channels.",
        });
      }
      const settings = yield* ServerSettings.ServerSettingsService;
      const current = yield* settings.getSettings.pipe(
        Effect.mapError(
          (error) =>
            new OrchestratorMcpFailure({
              code: "invalid_request",
              message: error.message,
            }),
        ),
      );
      const channels = current.alwaysOn.slackWatch.channels;
      if (channels.length === 0) {
        return {
          rung: "read_only" as const,
          channels: [],
          message:
            "No Slack channels subscribed. Add channels in Settings → Threads → Always-on assistant.",
        };
      }
      const slackWatch = yield* AlwaysOnSlackWatch.AlwaysOnSlackWatch;
      const batches = yield* slackWatch
        .readSubscribed({ channels })
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "invalid_request", message: error.message }),
          ),
        );
      const totalMessages = batches.reduce((sum, batch) => sum + batch.messages.length, 0);
      return {
        rung: "read_only" as const,
        channels: batches.map((batch) => ({
          channelId: batch.channelId,
          messages: batch.messages,
          ...(batch.label === null ? {} : { label: batch.label }),
          ...(batch.previousCursor === null ? {} : { previousCursor: batch.previousCursor }),
          ...(batch.nextCursor === null ? {} : { nextCursor: batch.nextCursor }),
        })),
        message:
          totalMessages === 0
            ? "Subscribed channels have no new messages since the last check."
            : `Read ${totalMessages} new message(s) from ${batches.filter((batch) => batch.messages.length > 0).length} channel(s). Do not post to Slack.`,
      };
    }),
  ),
  [ASSISTANT_MEMORY_TOOL_NAME]: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const threadId = scope.thread?.threadId;
      if (threadId === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Assistant memory is available only in an Assistant chat.",
        });
      }
      const alwaysOn = yield* AlwaysOn.AlwaysOnService;
      return yield* alwaysOn
        .manageMemory({ ...input, threadId })
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "invalid_request", message: error.message }),
          ),
        );
    }),
  ),
  [NOTIFY_USER_TOOL_NAME]: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    (input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        if (!scope.thread)
          return {
            status: "not_connected" as const,
            delivered: 0,
            detail: "This tool requires a thread.",
          };
        const relay = yield* AgentAwarenessRelay.AgentAwarenessRelay;
        return yield* relay.notifyUser({
          threadId: input.threadId ?? scope.thread.threadId,
          title: input.title,
          body: input.body,
          priority: input.priority ?? "high",
        });
      }),
  ),
} satisfies McpToolAccess.Handlers<typeof AlwaysOnToolkit.tools>;

export const layer = McpToolAccess.toLayer(AlwaysOnToolkit, handlers);
