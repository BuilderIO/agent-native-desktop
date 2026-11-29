import { ComputerUseError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as ComputerUse from "../../../computerUse/ComputerUseService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  ComputerUseScreenshotToolkit,
  ComputerUseStandardToolkit,
  ComputerUseToolkit,
} from "./tools.ts";

const requireComputerUse = McpInvocationContext.requireThreadMcpCapability("computer-use").pipe(
  Effect.mapError(
    () =>
      new ComputerUseError({
        reason:
          "Computer use is turned off for this environment. Ask the user to turn it on in Settings > Labs; it applies when the agent session next starts, such as in a new thread.",
      }),
  ),
);

const handlers = {
  computer_status: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      yield* requireComputerUse;
      const computerUse = yield* ComputerUse.ComputerUse;
      return yield* computerUse.state;
    }),
  ),
  computer_run: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* requireComputerUse;
      const computerUse = yield* ComputerUse.ComputerUse;
      return yield* computerUse.run(scope.thread.threadId, input.args);
    }),
  ),
  computer_screenshot: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* requireComputerUse;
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
