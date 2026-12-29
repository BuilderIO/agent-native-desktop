import {
  BROWSER_ORIGIN_APP,
  type PreviewAutomationOperation,
} from "@t3tools/contracts/previewAutomation";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as ServerSettings from "../../../serverSettings.ts";
import type { McpThreadInvocationScope } from "../../McpInvocationContext.ts";

/** What the agent may do with the browser when the user has turned its control off: look, not touch. */
const LOOKING: ReadonlySet<PreviewAutomationOperation> = new Set(["status", "snapshot", "waitFor"]);

const AGENT_CONTROL_OFF_MESSAGE =
  "The user turned off agent control of the browser in Labs, so you can read the page but not click, type, navigate or open tabs. Tell the user what you would do and let them do it.";

/**
 * Applies the Labs switch for agent control to the browser chat. Other chats' previews are not the
 * browser's to gate, so they never read the setting. A setting that cannot be read denies the
 * action rather than allowing it.
 */
export const requireBrowserAgentControl = Effect.fn("PreviewToolkit.requireBrowserAgentControl")(
  function* (scope: McpThreadInvocationScope, operation: PreviewAutomationOperation) {
    if (scope.thread.originApp !== BROWSER_ORIGIN_APP || LOOKING.has(operation)) return;
    const settings = yield* ServerSettings.ServerSettingsService;
    const allowed = yield* settings.getSettings.pipe(
      Effect.map((current) => current.aiBrowserAgentControl),
      Effect.orElseSucceed(() => false),
    );
    if (!allowed) {
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message: AGENT_CONTROL_OFF_MESSAGE,
      });
    }
  },
);
