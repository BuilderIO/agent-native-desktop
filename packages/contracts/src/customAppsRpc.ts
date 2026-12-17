import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import { EnvironmentAuthorizationError } from "./auth.ts";
import {
  CUSTOM_APPS_WS_METHODS as methods,
  CustomAppError,
  CustomAppGithubAuth,
  CustomAppGithubSignIn,
  CustomAppInput,
  CustomAppModsListInput,
  CustomAppModsListResult,
  CustomAppPublishInput,
  CustomAppSaveModInput,
  CustomAppSaveModResult,
  CustomAppTransferModInput,
  CustomAppTransferModResult,
  CustomAppPrepareInput,
  CustomAppPrepareResult,
  CustomAppRecord,
  CustomAppResyncResult,
  CustomAppRevertModInput,
  CustomAppCheckpointsInput,
  CustomAppCheckpointsResult,
  CustomAppRestoreCheckpointInput,
  CustomAppRevertModResult,
  CustomAppRevertResult,
  CustomAppSelectInput,
  CustomAppStatusInput,
  CustomAppStatusResult,
} from "./customApps.ts";

const error = Schema.Union([CustomAppError, EnvironmentAuthorizationError]);
export const customAppsRpcs = [
  Rpc.make(methods.customAppsPrepare, {
    payload: CustomAppPrepareInput,
    success: CustomAppPrepareResult,
    error,
  }),
  Rpc.make(methods.customAppsStop, { payload: CustomAppInput, success: CustomAppRecord, error }),
  Rpc.make(methods.customAppsList, {
    payload: CustomAppStatusInput,
    success: CustomAppStatusResult,
    error,
  }),
  Rpc.make(methods.customAppsSubscribe, {
    payload: Schema.Struct({}),
    success: CustomAppStatusResult,
    error,
    stream: true,
  }),
  Rpc.make(methods.customAppsSelect, {
    payload: CustomAppSelectInput,
    success: CustomAppRecord,
    error,
  }),
  Rpc.make(methods.customAppsResync, {
    payload: CustomAppInput,
    success: CustomAppResyncResult,
    error,
  }),
  Rpc.make(methods.customAppsRevert, {
    payload: CustomAppInput,
    success: CustomAppRevertResult,
    error,
  }),
  Rpc.make(methods.customAppsPublish, {
    payload: CustomAppPublishInput,
    success: CustomAppRecord,
    error,
  }),
  Rpc.make(methods.customAppsSaveMod, {
    payload: CustomAppSaveModInput,
    success: CustomAppSaveModResult,
    error,
  }),
  Rpc.make(methods.customAppsTransferMod, {
    payload: CustomAppTransferModInput,
    success: CustomAppTransferModResult,
    error,
  }),
  Rpc.make(methods.customAppsListMods, {
    payload: CustomAppModsListInput,
    success: CustomAppModsListResult,
    error,
  }),
  Rpc.make(methods.customAppsRevertMod, {
    payload: CustomAppRevertModInput,
    success: CustomAppRevertModResult,
    error,
  }),
  Rpc.make(methods.customAppsCheckpoints, {
    payload: CustomAppCheckpointsInput,
    success: CustomAppCheckpointsResult,
    error,
  }),
  Rpc.make(methods.customAppsRestoreCheckpoint, {
    payload: CustomAppRestoreCheckpointInput,
    success: CustomAppRevertModResult,
    error,
  }),
  Rpc.make(methods.customAppsGithubAuth, {
    payload: Schema.Struct({}),
    success: CustomAppGithubAuth,
    error,
  }),
  Rpc.make(methods.customAppsGithubSignIn, {
    payload: Schema.Struct({}),
    success: CustomAppGithubSignIn,
    error,
  }),
] as const;
