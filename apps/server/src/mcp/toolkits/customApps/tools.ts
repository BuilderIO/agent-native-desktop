import {
  CustomAppInput,
  CustomAppInstallModInput,
  CustomAppInstallModResult,
  CustomAppModsListInput,
  CustomAppModsListResult,
  CustomAppStatusInput,
  CustomAppStatusResult,
  CustomAppForkResult,
  CustomAppPrepareInput,
  CustomAppPrepareResult,
  CustomAppPublishInput,
  CustomAppRecord,
  CustomAppSelectInput,
  CustomAppResyncResult,
  CustomAppRevertResult,
} from "@t3tools/contracts/customApps";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as CustomApps from "../../../customApps/CustomApps.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";

const editAccess =
  "Requires local app editing and environment write access. If unavailable, explain and stop.";
const flow =
  "For authorized edits, start with custom_app_prepare(appId). It forks locally if needed, installs dependencies and starts a local live preview; nothing is pushed or deployed remotely. Edit files under the returned appPath with your normal file tools. Check the changes, then save locally with custom_app_publish(appId, summary). To show the finished view, call custom_app_select with mode 'custom' and verify the requested result in the pane. custom_app_stop stops local editing; custom_app_resync merges latest prod locally; custom_app_revert discards the local custom version.";
const hostedEdits =
  'Keep frontend edits on "labs" for the same account, data and APIs. For JSON preferences or record metadata, use callAction from @agent-native/core/client/hooks. With key {modId, collection, itemId}, callAction("get-mod-data", key, {method: "GET"}) returns {found, data?}. Save with callAction("set-mod-data", {...key, data}). Default scope is private. Shared scope "org" requires an admin or owner to write.';
const serverSteps =
  'Only for new backend logic or migrations, test with custom_app_prepare and previewMode "local-server". Explain which steps use its separate development account and database.';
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
    description: `${editAccess} Prepare a feature, view or setting change using the Labs catalog id, such as mail-2. Never delegate app customization to ask_app. Omit previewMode to keep an open preview or start a regular app on "labs". Regular apps stay open while you edit. ${hostedEdits} ${serverSteps} ${flow} After selecting the finished version, open the changed screen with agent_native_app_open.`,
    parameters: CustomAppPrepareInput,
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
    description: "Read local custom app versions and active preview URLs. Omit appId to list all.",
    parameters: CustomAppStatusInput,
    success: CustomAppStatusResult,
  }).annotate(Tool.Readonly, true),
  Tool.make("custom_app_fork", {
    ...shared,
    description: `${editAccess} Fork the Labs template (e.g. mail-2) locally and return its worktree and appPath. On github_not_signed_in, direct the user to the app's More (…) > Custom versions > Sign in with GitHub. Retry after sign-in. Never ask for credentials in chat. Use custom_app_prepare to edit and preview.`,
    parameters: CustomAppInput,
    success: CustomAppForkResult,
  }),
  Tool.make("custom_app_publish", {
    ...shared,
    description: `${editAccess} Commit local changes on the custom branch using summary. After applying a curated mod recipe, pass the exact modTrailer custom_app_install_mod returned so the app lists the mod as installed. Resolve and stage merge conflicts first. Commits stay local on this desktop and are never pushed remotely.`,
    parameters: CustomAppPublishInput,
    success: CustomAppRecord,
  }),
  Tool.make("custom_app_list_mods", {
    ...shared,
    description:
      "List curated mod recipes from main, or only those for appId. Each recipe's modMd describes the feature it adds.",
    parameters: CustomAppModsListInput,
    success: CustomAppModsListResult,
  }).annotate(Tool.Readonly, true),
  Tool.make("custom_app_install_mod", {
    ...shared,
    description: `${editAccess} Prepare a curated mod and return mod.modMd, worktree path, appPath and modTrailer. Implement the recipe under appPath. ${hostedEdits} ${serverSteps} Save with custom_app_publish(appId, summary, modTrailer) using the exact returned trailer. Then call custom_app_select with mode 'custom' and verify the result.`,
    parameters: CustomAppInstallModInput,
    success: CustomAppInstallModResult,
  }),
  Tool.make("custom_app_select", {
    ...shared,
    description: `${editAccess} Select custom (start locally) or prod. Verify the selected URL and requested change with agent_native_app_open before claiming success in the active pane. For a blank screen or unexpected sign-in, restore prod and report the problem. For manual switching use app More (…) > Custom versions > My version or Production.`,
    parameters: CustomAppSelectInput,
    success: CustomAppRecord,
  }),
  Tool.make("custom_app_resync", {
    ...shared,
    description: `${editAccess} Merge latest prod (origin/main) into the local custom branch. Requires a clean worktree. If conflicts are returned, resolve and stage those files, then call custom_app_publish.`,
    parameters: CustomAppInput,
    success: CustomAppResyncResult,
  }),
  Tool.make("custom_app_revert", {
    ...shared,
    description: `${editAccess} Switch back to prod and delete the local custom branch, worktree and local-server database, including unpublished edits. A Share as mod draft with uncommitted edits or unpushed commits is kept and returned as shareDraft (path and branch); call again once it is pushed or discarded to remove it. Use when the user wants to discard the customization. To keep local changes and just switch to prod, use custom_app_select instead.`,
    parameters: CustomAppInput,
    success: CustomAppRevertResult,
  }).annotate(Tool.Destructive, true),
);
