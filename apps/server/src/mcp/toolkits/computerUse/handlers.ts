import { ComputerUseError } from "@t3tools/contracts/computerUse";
import * as Effect from "effect/Effect";

import * as ComputerUse from "../../../computerUse/ComputerUseService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { currentUserMessages } from "../../appTurn.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  ComputerUseScreenshotToolkit,
  ComputerUseStandardToolkit,
  ComputerUseToolkit,
} from "./tools.ts";

const requireComputerUse = McpInvocationContext.requireThreadMcpCapability("computer-use").pipe(
  Effect.mapError(
    (cause) =>
      new ComputerUseError({
        reason:
          "Computer use is turned off for this environment. Ask the user to turn it on in Settings > Labs; it applies when the agent session next starts, such as in a new thread.",
        cause,
      }),
  ),
);

// A launcher chat with no editor or pane carries only its app's live state: still a desktop turn.
const isAppStateOnly = (record: { readonly payload?: unknown }) =>
  typeof record.payload === "object" &&
  record.payload !== null &&
  "liveAppState" in record.payload &&
  !("note" in record.payload);

// Sessions can outlive an app turn. Recheck its actual user message before
// requesting OS access, even when a previous turn already armed the thread.
const requireDesktopTurn = Effect.gen(function* () {
  const scope = yield* requireComputerUse;
  const { threadId } = scope.thread;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const denied = new ComputerUseError({
    reason:
      "Use the app’s own tools for this request. Computer control is unavailable in an app chat.",
  });
  const shell = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(() => denied));
  if (!shell?.activeRunId || shell.originApp || scope.thread.originApp) return yield* denied;
  const messages = yield* currentUserMessages(threads, shell).pipe(Effect.mapError(() => denied));
  if (
    messages.length === 0 ||
    messages.some(
      (message) =>
        message.originApp ||
        message.context?.appChat ||
        message.context?.records.some(
          (record) =>
            record.kind === "app-view" && !("payload" in record && isAppStateOnly(record)),
        ),
    )
  )
    return yield* denied;
  return scope;
});

const handlers = {
  computer_status: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      yield* requireDesktopTurn;
      const computerUse = yield* ComputerUse.ComputerUse;
      return yield* computerUse.state;
    }),
  ),
  computer_run: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* requireDesktopTurn;
      const computerUse = yield* ComputerUse.ComputerUse;
      return yield* computerUse.run(scope.thread.threadId, input.args);
    }),
  ),
  computer_screenshot: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* requireDesktopTurn;
      const computerUse = yield* ComputerUse.ComputerUse;
      const shot = yield* computerUse.screenshot(scope.thread.threadId, { app: input.app });
      // A refusal is a failure here: an image result has no place to say why there is no image.
      if ("status" in shot) return yield* new ComputerUseError({ reason: shot.output });
      return {
        screenshot: {
          mimeType: shot.mimeType,
          data: Buffer.from(shot.data).toString("base64"),
          width: shot.width,
          height: shot.height,
        },
      };
    }),
  ),
  computer_release: McpToolAccess.actsAsCaller(() =>
    Effect.gen(function* () {
      const scope = yield* requireComputerUse;
      const computerUse = yield* ComputerUse.ComputerUse;
      yield* computerUse.release(scope.thread.threadId);
      return { released: true };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof ComputerUseToolkit.tools>;

const { computer_screenshot, ...standardHandlers } = handlers;

export const layerStandard = McpToolAccess.toLayer(ComputerUseStandardToolkit, standardHandlers);

export const layerScreenshot = McpToolAccess.toLayer(ComputerUseScreenshotToolkit, {
  computer_screenshot,
});
