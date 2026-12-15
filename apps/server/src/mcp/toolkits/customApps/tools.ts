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
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import { Tool, Toolkit } from "effect/ai";
import * as CustomApps from "../../../customApps/CustomApps.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";

const flow =
  "To edit an app, call custom_app_prepare(appId) first. It forks locally if needed, installs dependencies and starts a local live preview; nothing is pushed or deployed remotely. Edit files under the returned appPath with your normal file tools. Check the changes, then save locally with custom_app_publish(appId, summary). To show the finished view, call custom_app_select with mode 'custom' and verify the requested result in the pane. custom_app_stop stops local editing; custom_app_resync merges latest prod locally; custom_app_revert discards the local custom version.";
const serverSteps = `Recipe steps that add migrations or server actions cannot run in the "labs" preview. To try them, call custom_app_prepare with previewMode "local-server" (a local database and dev user, not the user's Labs data) and tell the user which steps need it; never fake them.`;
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
    description: `Prepare local editing of an app. Use a Labs catalog id such as mail-2 or social. Use it when the user wants an app to work differently or gain a view, sort, setting or screen it lacks; never hand that to the app's ask_app. After selecting the finished preview, open the changed screen with agent_native_app_open. previewMode "labs", where apps start, keeps the user's live Labs data and identity and allows UI/client edits only. For server changes (actions, tables, flags), pass "local-server": it runs the app's own server here on a local database with a dev user, without the user's Labs data. Omit previewMode to keep an open preview or start with Labs for a regular app. Regular apps stay open during editing. An already visible preview updates through HMR. ${flow}`,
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
    description:
      "Read local custom app versions and active preview URLs. Omit appId to list all. To edit, call custom_app_prepare.",
    parameters: CustomAppStatusInput,
    success: CustomAppStatusResult,
  }).annotate(Tool.Readonly, true),
  Tool.make("custom_app_fork", {
    ...shared,
    description:
      "Prepare an editable local custom branch and return its worktree path and appPath. Use the Labs template id, such as mail-2, calendar-2 or tasks-2. If it fails with github_not_signed_in, ask the user to sign in to GitHub from the app's versions menu and retry after they confirm; never ask for a token or password in chat. To edit and preview the branch, follow custom_app_prepare.",
    parameters: CustomAppInput,
    success: CustomAppForkResult,
  }),
  Tool.make("custom_app_publish", {
    ...shared,
    description: `Commit local changes on the custom branch using summary. After applying a curated mod recipe, pass the exact modTrailer custom_app_install_mod returned so the app lists the mod as installed. Resolve and stage merge conflicts first. Commits stay local on this desktop and are never pushed remotely. ${flow}`,
    parameters: CustomAppPublishInput,
    success: CustomAppRecord,
  }),
  Tool.make("custom_app_list_mods", {
    ...shared,
    description: `List curated mod recipes from Labs main, or only those for appId. Each recipe's modMd describes a feature for an agent to build into that app. To apply one, call custom_app_install_mod. ${serverSteps}`,
    parameters: CustomAppModsListInput,
    success: CustomAppModsListResult,
  }).annotate(Tool.Readonly, true),
  Tool.make("custom_app_install_mod", {
    ...shared,
    description: `Start applying a curated mod recipe to its app. Prepares the app like custom_app_prepare and returns the recipe (mod.modMd), the worktree path and appPath, and the exact modTrailer. Build what modMd describes under appPath, then call custom_app_publish(appId, summary, modTrailer) with that modTrailer. After a successful save, call custom_app_select with mode 'custom' and verify the result. ${serverSteps}`,
    parameters: CustomAppInstallModInput,
    success: CustomAppInstallModResult,
  }),
  Tool.make("custom_app_select", {
    ...shared,
    description:
      "Choose custom or prod for this app. Selecting custom starts the local preview server on this desktop if it is not already running. If the screen is blank or shows unexpected sign-in, restore mode 'prod' and report the problem.",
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
      "Switch back to prod and delete the local custom branch, worktree and local-server database, including unpublished edits. A Share as mod draft with uncommitted edits or unpushed commits is kept and returned as shareDraft (path and branch); call again once it is pushed or discarded to remove it. Use when the user wants to discard the customization. To keep local changes and just switch to prod, use custom_app_select instead.",
    parameters: CustomAppInput,
    success: CustomAppRevertResult,
  }).annotate(Tool.Destructive, true),
);
