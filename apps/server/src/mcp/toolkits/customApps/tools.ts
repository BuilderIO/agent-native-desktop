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
  "To edit an app, call custom_app_prepare(appId) first. It forks if needed, installs the frontend and starts local live preview. Inspect the existing UI first; preserve its typography, spacing, keyboard access and error states. Edit files under the returned appPath (UI/actions only, no database migrations). While localPreview is running, changes appear in the pane immediately through HMR. After preview verification and user authorization, call custom_app_publish(appId, summary) to persist the changes; deployment builds in the background and the pane stays local. Without localPreview, poll custom_app_status until build success before saying a deployed change is live. custom_app_stop ends local editing; custom_app_resync merges latest prod; custom_app_revert returns to prod and retains the custom version.";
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
      "Stop local editing and fall back to the deployed My version, or production if none exists. Keeps unpublished files.",
    parameters: CustomAppInput,
    success: CustomAppRecord,
  }),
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
    description: `Publish only when the user has authorized publication. Verify before/after interaction in the narrow pane, populated, empty and error states, and a saved task with independent read-back. Apply the shared preview acceptance rubric: mean at least 4, every row at least 3, no automatic failures; missing proof stays pending. Record the revision and resolved app route. Commit local changes using summary, push without force and start a build. Resolve and stage merge conflicts first. Returns pending immediately; The deployment is live only when status reports success; a running localPreview already shows edits through HMR. ${flow}`,
    parameters: CustomAppPublishInput,
    success: CustomAppRecord,
  }),
  Tool.make("custom_app_select", {
    ...shared,
    description:
      "Choose custom or prod for this app. Custom requires a running local preview or a successful build. Selecting prod during a build prevents its automatic switch; a later publish starts a new automatic switch opportunity.",
    parameters: CustomAppSelectInput,
    success: CustomAppRecord,
  }),
  Tool.make("custom_app_resync", {
    ...shared,
    description:
      "Merge latest prod (origin/main) into the custom app and push to rebuild. Requires a clean worktree. If conflicts are returned, resolve and stage those files, then custom_app_publish. Poll custom_app_status until success before saying it is live.",
    parameters: CustomAppInput,
    success: CustomAppResyncResult,
  }),
  Tool.make("custom_app_revert", {
    ...shared,
    description:
      "Go back to prod and stop local preview. The custom branch, worktree and unpublished edits are retained.",
    parameters: CustomAppInput,
    success: CustomAppRevertResult,
  }),
);
