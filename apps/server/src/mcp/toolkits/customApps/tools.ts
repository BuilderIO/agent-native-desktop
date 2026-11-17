import {
  CustomAppInput,
  CustomAppStatusInput,
  CustomAppStatusResult,
  CustomAppForkResult,
  CustomAppPublishInput,
  CustomAppRecord,
  CustomAppSelectInput,
  CustomAppResyncResult,
  CustomAppRevertResult,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import { Tool, Toolkit } from "effect/ai";
import * as CustomApps from "../../../customApps/CustomApps.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";

const flow =
  "To change an app for the user: custom_app_fork(appId) → edit files under the returned appPath with your normal file tools (UI/actions only, no database migrations) → custom_app_publish(appId, summary) → poll custom_app_status until build success (about 10 minutes) → tell the user it's live; the pane switches automatically. custom_app_resync merges latest prod; custom_app_revert goes back to prod.";
const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    CustomApps.CustomApps,
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
};
export const CustomAppsToolkit = Toolkit.make(
  Tool.make("custom_app_status", {
    ...shared,
    description: `Read custom app versions and refresh deployment status. Omit appId to list all. ${flow}`,
    parameters: CustomAppStatusInput,
    success: CustomAppStatusResult,
  }).annotate(Tool.Readonly, true),
  Tool.make("custom_app_fork", {
    ...shared,
    description: `Prepare an editable custom branch and return its worktree path and appPath. Use the Labs template id, such as mail-2, calendar-2 or tasks-2. If it fails with github_not_signed_in, ask the user to sign in to GitHub from the app's versions menu and retry after they confirm; never ask for a token or password in chat. ${flow}`,
    parameters: CustomAppInput,
    success: CustomAppForkResult,
  }),
  Tool.make("custom_app_publish", {
    ...shared,
    description: `Commit local changes using summary, push without force and start a build. Resolve and stage merge conflicts first. Returns pending immediately; do not claim it is live until status reports success. ${flow}`,
    parameters: CustomAppPublishInput,
    success: CustomAppRecord,
  }),
  Tool.make("custom_app_select", {
    ...shared,
    description:
      "Choose custom or prod for this app. Custom requires a successful build. Selecting prod during a build prevents its automatic switch; a later publish starts a new automatic switch opportunity.",
    parameters: CustomAppSelectInput,
    success: CustomAppRecord,
  }),
  Tool.make("custom_app_resync", {
    ...shared,
    description:
      "Merge latest prod (origin/integrate) into the custom app and push to rebuild. Requires a clean worktree. If conflicts are returned, resolve and stage those files, then custom_app_publish. Poll custom_app_status until success before saying it is live.",
    parameters: CustomAppInput,
    success: CustomAppResyncResult,
  }),
  Tool.make("custom_app_revert", {
    ...shared,
    description:
      "Go back to prod and delete the custom branch and local worktree, including unpublished edits. Use when the user wants to discard the customization. To keep it and just switch to prod, use custom_app_select instead.",
    parameters: CustomAppInput,
    success: CustomAppRevertResult,
  }).annotate(Tool.Destructive, true),
);
