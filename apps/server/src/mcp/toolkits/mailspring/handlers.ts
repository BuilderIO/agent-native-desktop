import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as MailspringLocalMail from "../../../mailspring/MailspringLocalMail.ts";
import { callerLinkOrigin } from "../../linkOrigin.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller } from "../../threadAccess.ts";
import { MailspringToolkit } from "./tools.ts";

/** Mail is the user's own: only this environment's threads reach it, never work a link started. */
const requireOwnThread = Effect.gen(function* () {
  const caller = yield* loadCaller();
  if (callerLinkOrigin(caller) !== undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Mailspring mail is not available to work started from a linked environment.",
    });
  }
});

export const layer = McpToolAccess.toLayer(MailspringToolkit, {
  mailspring_read: McpToolAccess.readsAsCaller(({ tool, arguments: args }) =>
    Effect.gen(function* () {
      yield* requireOwnThread;
      const mail = yield* MailspringLocalMail.MailspringLocalMail;
      const result = yield* mail.read(tool, args ?? {});
      if (result.isError) {
        return yield* new OrchestratorMcpFailure({
          code: result.state === "connected" ? "invalid_request" : "capability_denied",
          message: result.text,
        });
      }
      return { text: result.text };
    }),
  ),
});
