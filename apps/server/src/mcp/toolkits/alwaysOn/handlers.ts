import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as AlwaysOn from "../../../alwaysOn/AlwaysOnService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { AlwaysOnToolkit, SHARE_WITH_USER_TOOL_NAME } from "./tools.ts";

const handlers = {
  [SHARE_WITH_USER_TOOL_NAME]: McpToolAccess.actsAsCaller((card) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const alwaysOn = yield* AlwaysOn.AlwaysOnService;
      if (scope.thread === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Only an always-on bot's chat can share with the person.",
        });
      }
      const result = yield* alwaysOn
        .shareCard({ threadId: scope.thread.threadId, card })
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "invalid_request", message: error.message }),
          ),
        );
      switch (result.status) {
        case "delivered":
          return {
            status: "delivered" as const,
            itemId: result.itemId,
            message: "Shared. The card is in their feed and their phone was alerted.",
          };
        case "held":
          return {
            status: "held" as const,
            itemId: result.itemId,
            releaseAt: result.releaseAt,
            message: "Quiet hours: the card is in their feed and their phone alerts at the end.",
          };
        case "dropped":
          return {
            status: "dropped" as const,
            reason: result.reason,
            ...(result.retryAt === null ? {} : { retryAt: result.retryAt }),
            message:
              result.reason === "duplicate"
                ? "Not shared: the same card went out recently. Do not retry."
                : result.reason === "paused"
                  ? "Not shared: the person paused proactive cards. Do not retry."
                  : "Not shared: the person's limit on cards was reached. Do not retry.",
          };
      }
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof AlwaysOnToolkit.tools>;

export const layer = McpToolAccess.toLayer(AlwaysOnToolkit, handlers);
