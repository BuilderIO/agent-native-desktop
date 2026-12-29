import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { type CustomAppError } from "@t3tools/contracts/customApps";
import * as Effect from "effect/Effect";
import * as CustomApps from "../../../customApps/CustomApps.ts";
import { requireHostTarget } from "../../appTurn.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { CustomAppsToolkit } from "./tools.ts";

const failure = (error: CustomAppError) =>
  new OrchestratorMcpFailure({
    code: "invalid_request",
    message:
      error.reason === "github_not_signed_in"
        ? `github_not_signed_in: ${error.message}`
        : error.message,
  });
export const layer = McpToolAccess.toLayer(CustomAppsToolkit, {
  custom_app_prepare: McpToolAccess.writesEnvironment(({ appId, previewMode }, check) =>
    Effect.gen(function* () {
      yield* requireHostTarget(yield* check);
      const apps = yield* CustomApps.CustomApps;
      return yield* apps.prepare(appId, previewMode, "background").pipe(Effect.mapError(failure));
    }),
  ),
  custom_app_stop: McpToolAccess.writesEnvironment(({ appId }) =>
    Effect.flatMap(CustomApps.CustomApps, (apps) => apps.stop(appId)).pipe(
      Effect.mapError(failure),
    ),
  ),
  custom_app_status: McpToolAccess.reads(({ appId }) =>
    Effect.flatMap(CustomApps.CustomApps, (apps) => apps.status(appId)).pipe(
      Effect.mapError(failure),
    ),
  ),
  custom_app_fork: McpToolAccess.writesEnvironment(({ appId }) =>
    Effect.flatMap(CustomApps.CustomApps, (apps) => apps.fork(appId)).pipe(
      Effect.mapError(failure),
    ),
  ),
  custom_app_publish: McpToolAccess.writesEnvironment(({ appId, summary, modTrailer }) =>
    Effect.flatMap(CustomApps.CustomApps, (apps) => apps.publish(appId, summary, modTrailer)).pipe(
      Effect.mapError(failure),
    ),
  ),
  custom_app_list_mods: McpToolAccess.reads(({ appId }) =>
    Effect.flatMap(CustomApps.CustomApps, (apps) => apps.listMods(appId)).pipe(
      Effect.mapError(failure),
    ),
  ),
  custom_app_install_mod: McpToolAccess.writesEnvironment(({ appId, modId }) =>
    Effect.flatMap(CustomApps.CustomApps, (apps) =>
      apps.installMod(appId, modId, "background"),
    ).pipe(Effect.mapError(failure)),
  ),
  custom_app_select: McpToolAccess.writesEnvironment(({ appId, mode }) =>
    Effect.flatMap(CustomApps.CustomApps, (apps) => apps.select(appId, mode)).pipe(
      Effect.mapError(failure),
    ),
  ),
  custom_app_resync: McpToolAccess.writesEnvironment(({ appId }) =>
    Effect.flatMap(CustomApps.CustomApps, (apps) => apps.resync(appId)).pipe(
      Effect.mapError(failure),
    ),
  ),
  custom_app_revert: McpToolAccess.writesEnvironment(({ appId }) =>
    Effect.flatMap(CustomApps.CustomApps, (apps) => apps.revert(appId)).pipe(
      Effect.mapError(failure),
    ),
  ),
});
