import { CUSTOM_APPS_WS_METHODS } from "@t3tools/contracts/customApps";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { connectionAtomRuntime } from "~/connection/runtime";

export const customAppsState = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "custom-apps:state",
  tag: CUSTOM_APPS_WS_METHODS.customAppsSubscribe,
});

export const listCustomApps = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "custom-apps:list",
  tag: CUSTOM_APPS_WS_METHODS.customAppsList,
});

export const selectCustomApp = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "custom-apps:select",
  tag: CUSTOM_APPS_WS_METHODS.customAppsSelect,
});
export const resyncCustomApp = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "custom-apps:resync",
  tag: CUSTOM_APPS_WS_METHODS.customAppsResync,
});
export const revertCustomApp = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "custom-apps:revert",
  tag: CUSTOM_APPS_WS_METHODS.customAppsRevert,
});
export const customAppsGithubAuth = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "custom-apps:github-auth",
  tag: CUSTOM_APPS_WS_METHODS.customAppsGithubAuth,
});
export const customAppsGithubSignIn = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "custom-apps:github-sign-in",
  tag: CUSTOM_APPS_WS_METHODS.customAppsGithubSignIn,
});

export const prepareCustomApp = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "custom-apps:prepare",
  tag: CUSTOM_APPS_WS_METHODS.customAppsPrepare,
});
export const stopCustomApp = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "custom-apps:stop",
  tag: CUSTOM_APPS_WS_METHODS.customAppsStop,
});
export const revertCustomAppMod = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "custom-apps:revert-mod",
  tag: CUSTOM_APPS_WS_METHODS.customAppsRevertMod,
});
export const customAppCheckpoints = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "custom-apps:checkpoints",
  tag: CUSTOM_APPS_WS_METHODS.customAppsCheckpoints,
});
export const restoreCustomAppCheckpoint = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "custom-apps:restore-checkpoint",
  tag: CUSTOM_APPS_WS_METHODS.customAppsRestoreCheckpoint,
});
export const publishCustomApp = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "custom-apps:publish",
  tag: CUSTOM_APPS_WS_METHODS.customAppsPublish,
});
export const saveCustomAppMod = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "custom-apps:save-mod",
  tag: CUSTOM_APPS_WS_METHODS.customAppsSaveMod,
});
export const transferCustomAppMod = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "custom-apps:transfer-mod",
  tag: CUSTOM_APPS_WS_METHODS.customAppsTransferMod,
});
