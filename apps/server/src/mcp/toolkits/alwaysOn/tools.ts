import { OrchestratorMcpFailure, ProactiveCard } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as AlwaysOn from "../../../alwaysOn/AlwaysOnService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

export const SHARE_WITH_USER_TOOL_NAME = "t3_share_with_user";

// Writes only this bot's feed and a phone alert, so it is no environment write; plan mode may not
// use it because a plan run is not a wake.
const ShareWithUserTool = Tool.make(SHARE_WITH_USER_TOOL_NAME, {
  description:
    "Reach the person from an always-on bot: a card in their feed and a phone alert, within quiet hours and limits. Share only what is worth interrupting for, at most once per wake. `app` shows a live view of a connected app (Calendar, Mail) at a path inside it. `actions` are follow-up prompts the person can tap; each only sends its text to this chat. Returns `delivered`, `held` (alerts later), or `dropped` (duplicate, paused or over a limit: do not retry). Only an always-on bot's chat can call it.",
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

export const AlwaysOnToolkit = Toolkit.make(ShareWithUserTool);
