import { AlwaysOnMemoryDocument, ProactiveCard } from "@t3tools/contracts/alwaysOn";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  SHARE_WORKFLOW_SUGGESTIONS_TOOL_NAME,
  WorkflowCards,
} from "@t3tools/shared/workflowDiscovery";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as AlwaysOn from "../../../alwaysOn/AlwaysOnService.ts";
import * as AlwaysOnSlackWatch from "../../../alwaysOn/slackWatch.ts";
import { WorkflowSuggestion } from "../../../alwaysOn/workflowDiscovery.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as AgentAwarenessRelay from "../../../relay/AgentAwarenessRelay.ts";

export const NOTIFY_USER_TOOL_NAME = "t3_notify_user";
const NotifyUserTool = Tool.make(NOTIFY_USER_TOOL_NAME, {
  description:
    "Send an urgent or priority alert to the person’s mobile devices when they need to pay attention, especially for blockers or input needed to continue. Use high priority for an interruption (default); use normal for a non-urgent completion. Returns whether a push was sent, publishing is disabled, the server is disconnected, or no devices received it.",
  parameters: Schema.Struct({
    title: Schema.String,
    body: Schema.String,
    priority: Schema.optional(Schema.Literals(["high", "normal"])),
    threadId: Schema.optional(ThreadId),
  }),
  success: Schema.Struct({
    status: Schema.Literals(["sent", "not_connected", "disabled", "no_devices"]),
    delivered: Schema.Number,
    detail: Schema.optional(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    AgentAwarenessRelay.AgentAwarenessRelay,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Notify user on mobile")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const SHARE_WITH_USER_TOOL_NAME = "t3_share_with_user";
export const SLACK_WATCH_READ_TOOL_NAME = "t3_slack_watch_read";
export const ASSISTANT_MEMORY_TOOL_NAME = "t3_assistant_memory";
export { SHARE_WORKFLOW_SUGGESTIONS_TOOL_NAME };

const ShareWorkflowSuggestionsTool = Tool.make(SHARE_WORKFLOW_SUGGESTIONS_TOOL_NAME, {
  description:
    "Share read-only workflow discovery proposals in the main Assistant chat. Use initial for the welcome pass, weekly for the scheduled weekly pass, and requested for a person who asks. Call once per pass with up to three ranked 10/10 candidates (one for weekly), each with two distinct dated source records from the last 30 days. The person can tap the card to enable its proposed routine or inbox filter, or dismiss it. Never enable a proposal from discovery itself. An empty result means there was nothing eligible to show.",
  parameters: Schema.Struct({
    mode: Schema.Literals(["initial", "weekly", "requested"]),
    suggestions: Schema.Array(WorkflowSuggestion).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(3),
    ),
  }),
  success: Schema.Struct({
    workflowCards: WorkflowCards,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    AlwaysOn.AlwaysOnService,
  ],
})
  .annotate(Tool.Title, "Share workflow suggestions")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.mainAssistantOnly);

const AssistantMemoryTool = Tool.make(ASSISTANT_MEMORY_TOOL_NAME, {
  description:
    "Maintain this Assistant's durable local memory. Save a concise preference, person, or routine with action save; use update to replace a document after reviewing it; forget removes the exact matching line. Do not store secrets, sensitive personal data, or transient details. Memory is automatically provided to the Assistant on every turn and wake.",
  parameters: Schema.Struct({
    action: Schema.Literals(["save", "update", "forget"]),
    target: Schema.Literals(["memory", "user"]),
    text: Schema.String,
  }),
  success: AlwaysOnMemoryDocument,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    AlwaysOn.AlwaysOnService,
  ],
})
  .annotate(Tool.Title, "Manage Assistant memory")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

// Writes only this bot's feed and a phone alert, so it is no environment write; plan mode may not
// use it because a plan run is not a wake.
const ShareWithUserTool = Tool.make(SHARE_WITH_USER_TOOL_NAME, {
  description:
    "Reach the person from an always-on bot: a card in their feed and a phone alert, within quiet hours and limits. Share only what is worth interrupting for, at most once per wake. `app` shows a connected app inline in the chat with no title, so write one natural lead-in (\"Two meetings overlap this morning:\") right before this call, and never announce or restate the card after it. `summary` makes the same point in the notification; omit `details` the app shows. Point `path` at only the part that matters, never the app's home. Calendar (kind `calendar_glance`): `/?date=YYYY-MM-DD&focusHour=H` (optional `&eventId=...`, drag/resize). Mail (kind `mail_digest`): a draft `/?compose=1&to=...&subject=...&body=...`, `/?draft=<draftId>` or `/?replyTo=<threadId>&body=...` (editable, sendable); one thread `/?thread=<threadId>`; a few chosen emails `/?cv=<viewId>` (from Mail's navigate action). Slack (kind `slack_watch`): `/?channel=<channelId>&thread=<threadTs>&draft=<draftText>` (editable, sendable). Set `height` to fit: 200 for a few emails, 320 for a calendar morning, 420 for a draft or thread. Docs page: kind `app_view`, appId `content`, `/page/<pageId>` (read-only; a connected Notion page needs its Docs page id, never `/notion/...`). `actions` are follow-up prompts the person can tap; each only sends its text to this chat. Returns `delivered`, `held` (alerts later), or `dropped` (duplicate, paused or over a limit: do not retry). Only an always-on bot's chat can call it.",
  parameters: ProactiveCard,
  success: Schema.Struct({
    status: Schema.Literals(["delivered", "held", "dropped"]),
    itemId: Schema.optionalKey(Schema.String),
    releaseAt: Schema.optionalKey(Schema.String),
    reason: Schema.optionalKey(
      Schema.Literals(["duplicate", "paused", "too_soon", "daily_limit", "weekly_limit"]),
    ),
    retryAt: Schema.optionalKey(Schema.String),
    message: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    AlwaysOn.AlwaysOnService,
  ],
})
  .annotate(Tool.Title, "Share with the user")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const SlackWatchReadTool = Tool.make(SLACK_WATCH_READ_TOOL_NAME, {
  description:
    "Read-only: fetch new Slack messages from the person's subscribed channels since the stored cursor. Updates cursors only; never posts to Slack. Only an always-on bot's chat can call it.",
  success: Schema.Struct({
    rung: Schema.Literals(["read_only"]),
    channels: Schema.Array(Schema.Unknown),
    message: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ServerSettings.ServerSettingsService,
    AlwaysOnSlackWatch.AlwaysOnSlackWatch,
  ],
})
  .annotate(Tool.Title, "Read subscribed Slack channels")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const AlwaysOnToolkit = Toolkit.make(
  ShareWithUserTool,
  ShareWorkflowSuggestionsTool,
  SlackWatchReadTool,
  AssistantMemoryTool,
  NotifyUserTool,
);
