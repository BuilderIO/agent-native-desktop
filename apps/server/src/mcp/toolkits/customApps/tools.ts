import {
  CustomAppInput,
  CustomAppStatusInput,
  CustomAppStatusResult,
  CustomAppForkResult,
  CustomAppPrepareResult,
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
  "To edit an app, call custom_app_prepare(appId) first. It forks locally if needed, installs the frontend and starts local live preview against live production APIs (nothing is pushed or deployed remotely). Edit files under the returned appPath with your normal file tools (UI/client code only, no database migrations). Changes appear in the pane immediately through HMR. Call custom_app_publish(appId, summary) afterwards to save a local commit on the custom branch. custom_app_stop stops local editing; custom_app_resync merges latest prod locally; custom_app_revert discards the local custom version.";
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
  Tool.make("custom_app_prepare", {
    ...shared,
    description: `Prepare local frontend editing, preserving the user's live Labs data and identity. Use a Labs catalog id such as mail-2 or social. Use it when the user wants an app to work differently or gain a view, sort, setting or screen it lacks; never hand that to the app's ask_app. After editing, open the changed screen with agent_native_app_open. ${flow}`,
    parameters: CustomAppInput,
    success: CustomAppPrepareResult,
  }),
  Tool.make("custom_app_stop", {
    ...shared,
    description:
      "Stop local editing and switch back to production. Keeps saved local commits and edits on this desktop.",
    parameters: CustomAppInput,
    success: CustomAppRecord,
  }),
  Tool.make("custom_app_status", {
    ...shared,
    description: `Read local custom app versions and active preview URLs. Omit appId to list all. ${flow}`,
    parameters: CustomAppStatusInput,
    success: CustomAppStatusResult,
  }).annotate(Tool.Readonly, true),
  Tool.make("custom_app_fork", {
    ...shared,
    description: `Prepare an editable local custom branch and return its worktree path and appPath. Use the Labs template id, such as mail-2, calendar-2 or tasks-2. If it fails with github_not_signed_in, ask the user to sign in to GitHub from the app's versions menu and retry after they confirm; never ask for a token or password in chat. ${flow}`,
    parameters: CustomAppInput,
    success: CustomAppForkResult,
  }),
  Tool.make("custom_app_publish", {
    ...shared,
    description: `Commit local changes on the custom branch using summary (and optional modTrailer like 'mail-triage-lanes@1.0.0' when applying a curated mod recipe). Resolve and stage merge conflicts first. Commits stay local on this desktop and are never pushed remotely. ${flow}`,
    parameters: CustomAppPublishInput,
    success: CustomAppRecord,
  }),
  Tool.make("custom_app_select", {
    ...shared,
    description:
      "Choose custom or prod for this app. Selecting custom starts the local preview server on this desktop if it is not already running.",
    parameters: CustomAppSelectInput,
    success: CustomAppRecord,
  }),
  Tool.make("custom_app_resync", {
    ...shared,
    description:
      "Merge latest prod (origin/main) into the local custom branch. Requires a clean worktree. If conflicts are returned, resolve and stage those files, then call custom_app_publish.",
    parameters: CustomAppInput,
    success: CustomAppResyncResult,
  }),
  Tool.make("custom_app_revert", {
    ...shared,
    description:
      "Switch back to prod and delete the local custom branch and worktree, including unpublished edits. Use when the user wants to discard the customization. To keep local changes and just switch to prod, use custom_app_select instead.",
    parameters: CustomAppInput,
    success: CustomAppRevertResult,
  }).annotate(Tool.Destructive, true),
);
