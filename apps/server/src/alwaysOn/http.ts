import {
  type AlwaysOnError,
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentHttpApi,
  type EnvironmentInternalError,
  type EnvironmentRequestInvalidError,
  type EnvironmentResourceNotFoundError,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import {
  failEnvironmentInternal,
  failEnvironmentInvalidRequest,
  failEnvironmentNotFound,
  requireEnvironmentScope,
} from "../auth/http.ts";
import * as AlwaysOn from "./AlwaysOnService.ts";

const mapError = <A>(effect: Effect.Effect<A, AlwaysOnError>) =>
  effect.pipe(
    Effect.catch(
      (
        error,
      ): Effect.Effect<
        never,
        EnvironmentInternalError | EnvironmentRequestInvalidError | EnvironmentResourceNotFoundError
      > => {
        if (error.code === "notFound") return failEnvironmentNotFound("assistant_not_found");
        if (error.code === "refused") return failEnvironmentInvalidRequest("invalid_command");
        return failEnvironmentInternal("internal_error", error);
      },
    ),
  );

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "assistants",
  Effect.fnUntraced(function* (handlers) {
    const assistants = yield* AlwaysOn.AlwaysOnService;
    return handlers
      .handle(
        "list",
        Effect.fn("environment.assistants.list")(function* () {
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return { bots: yield* mapError(assistants.listBots) };
        }),
      )
      .handle(
        "save",
        Effect.fn("environment.assistants.save")(function* ({ payload }) {
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return { bot: yield* mapError(assistants.upsertBot(payload)) };
        }),
      )
      .handle(
        "remove",
        Effect.fn("environment.assistants.remove")(function* ({ params }) {
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          yield* mapError(assistants.deleteBot(params.id));
          return params;
        }),
      )
      .handle(
        "mention",
        Effect.fn("environment.assistants.mention")(function* ({ payload }) {
          yield* requireEnvironmentScope(AuthAccessWriteScope);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return { threadId: yield* mapError(assistants.receiveMention(payload)) };
        }),
      )
      .handle(
        "privateReply",
        Effect.fn("environment.assistants.privateReply")(function* ({ payload }) {
          yield* requireEnvironmentScope(AuthAccessWriteScope);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return { text: yield* mapError(assistants.privateReply(payload)) };
        }),
      );
  }),
);
