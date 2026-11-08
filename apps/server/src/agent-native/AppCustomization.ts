import * as Schema from "effect/Schema";
import { customizationBuildTarget } from "@agent-native/customizations/context";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { AppCompiler } from "@agent-native/customizations/compiler";
import {
  AppCustomizationError,
  type AppCustomizationInput,
  type AppCustomizationStatus,
  CommandId,
  ProjectId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Crypto from "effect/Crypto";
import * as Path from "effect/Path";
import * as ServerConfig from "../config.ts";
import * as ProjectService from "../project/ProjectService.ts";

export class AppCustomization extends Context.Service<
  AppCustomization,
  {
    readonly execute: (
      input: AppCustomizationInput,
    ) => Effect.Effect<AppCustomizationStatus, AppCustomizationError>;
  }
>()("t3/agent-native/AppCustomization") {}

const isCustomizationError = Schema.is(AppCustomizationError);

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  const projects = yield* ProjectService.ProjectService;
  const projections = yield* ThreadManagement.ThreadManagementService;
  const crypto = yield* Crypto.Crypto;
  const nodePath = yield* HostProcess.ExecutablePath;
  const platform = yield* HostProcess.Platform;
  const pnpmManifest = yield* path.fromFileUrl(new URL(import.meta.resolve("pnpm/package.json")));
  const compiler = new AppCompiler(
    path.join(config.stateDir, "app-customizations"),
    nodePath,
    platform,
    pnpmManifest,
  );
  const execute = Effect.fn("AppCustomization.execute")(function* (input: AppCustomizationInput) {
    if (config.mode !== "desktop")
      return yield* new AppCustomizationError({
        message: "App customization currently requires the desktop's local environment.",
      });
    const fromPromise = <A>(run: (signal: AbortSignal) => Promise<A>) =>
      Effect.tryPromise({
        try: run,
        catch: (cause) =>
          new AppCustomizationError({
            message: cause instanceof Error ? cause.message : "App source operation failed",
            cause,
          }),
      });
    let state = yield* fromPromise(() => compiler.status(input.appId));
    if (input.operation === "select-thread") {
      if (!input.threadId)
        return yield* new AppCustomizationError({ message: "Choose a customization thread first" });
      const threadId = input.threadId;
      return yield* fromPromise(() => compiler.selectThread(input.appId, threadId));
    }
    let target: { threadId: NonNullable<typeof state.threadId>; editableRoot: string } | undefined;
    if (input.operation === "apply" || input.operation === "sync") {
      const threadId = input.threadId ?? state.threadId;
      if (!threadId)
        return yield* new AppCustomizationError({
          message: "Start a customization turn before applying",
        });
      const thread = yield* projections.getThreadShell(threadId).pipe(
        Effect.mapError(
          (cause) =>
            new AppCustomizationError({
              message: "Could not read the customization thread",
              cause,
            }),
        ),
      );
      const selection = customizationBuildTarget(state.projectId, thread);
      if (isCustomizationError(selection)) return yield* selection;
      target = selection;
    }
    const operation = input.operation;
    if (operation !== "status")
      state = yield* fromPromise((signal) =>
        compiler.execute(input.appId, operation, input.sourceRoot, signal, target),
      );
    if (state.workspaceRoot && !state.projectId) {
      const id = yield* crypto.randomUUIDv4().pipe(
        Effect.mapError(
          (cause) =>
            new AppCustomizationError({
              message: "Could not identify the customization project",
              cause,
            }),
        ),
      );
      const result = yield* projects
        .bootstrap({
          commandId: CommandId.make(`customize-app:${id}`),
          projectId: ProjectId.make(id),
          title: `My ${input.appId.replace(/-2$/, "").replaceAll("-", " ")}`,
          workspaceRoot: state.workspaceRoot,
        })
        .pipe(
          Effect.mapError((cause) => new AppCustomizationError({ message: cause.message, cause })),
        );
      state = yield* Effect.tryPromise({
        try: () => compiler.registerProject(input.appId, result.project.id),
        catch: (cause) =>
          new AppCustomizationError({
            message: "Could not retain the customization project",
            cause,
          }),
      });
    }
    return state;
  });
  return AppCustomization.of({ execute });
});
export const layer = Layer.effect(AppCustomization, make);
