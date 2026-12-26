import { type AlwaysOnError } from "@t3tools/contracts/alwaysOn";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@t3tools/contracts/auth";
import {
  EnvironmentHttpApi,
  ImageEditBodyLimit,
  type EnvironmentInternalError,
  type EnvironmentRequestInvalidError,
  type EnvironmentResourceNotFoundError,
} from "@t3tools/contracts/environmentHttp";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import {
  failEnvironmentInternal,
  failEnvironmentInvalidRequest,
  failEnvironmentNotFound,
  requireEnvironmentScope,
} from "../auth/http.ts";
import * as ByteSize from "effect/ByteSize";
import * as Layer from "effect/Layer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import { makePhotoFill } from "./imageEdit.ts";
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

// Only this authenticated endpoint accepts two 16 MiB PNGs in base64.
const imageLimit = Layer.succeed(ImageEditBodyLimit, (effect) =>
  Effect.provideService(effect, HttpServerRequest.MaxBodySize, ByteSize.bytes(43 * 1024 * 1024)),
);

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "assistants",
  Effect.fnUntraced(function* (handlers) {
    const assistants = yield* AlwaysOn.AlwaysOnService;
    const photoFill = yield* makePhotoFill;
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
        "photoFill",
        Effect.fn("environment.assistants.photoFill")(function* ({ payload }) {
          yield* requireEnvironmentScope(AuthAccessWriteScope);
          const principal = yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* photoFill(principal.sessionId, principal.subject, payload);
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
).pipe(Layer.provide(imageLimit));
