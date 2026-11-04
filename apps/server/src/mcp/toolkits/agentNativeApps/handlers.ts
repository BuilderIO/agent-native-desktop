import { OrchestratorMcpFailure, type PreviewAutomationError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as AgentNativeApps from "../../../agentNativeApps/AgentNativeApps.ts";
import {
  summarizeDescription,
  type AgentNativeAppError,
} from "../../../agentNativeApps/AgentNativeAppClient.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as PreviewAutomationBroker from "../../PreviewAutomationBroker.ts";
import { AgentNativeAppsToolkit } from "./tools.ts";

const failure = (error: AgentNativeAppError) =>
  new OrchestratorMcpFailure({ code: "provider_unavailable", message: error.message });

/** A pane that cannot open is a typed failure the caller can act on, never a silent false. The
 * missing-preview-capability case keeps its own code so a no-preview context is legible, and a
 * failure to identify the calling thread passes through as itself. */
const openFailure = (error: PreviewAutomationError | OrchestratorMcpFailure) =>
  error._tag === "OrchestratorMcpFailure"
    ? error
    : new OrchestratorMcpFailure({
        code:
          error._tag === "PreviewAutomationUnavailableError"
            ? "capability_denied"
            : "provider_unavailable",
        message: error.message,
      });

const findApp = Effect.fn("AgentNativeAppsToolkit.findApp")(function* (app: string) {
  const apps = yield* AgentNativeApps.AgentNativeApps;
  const entry = apps.find(app);
  if (entry === undefined)
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: `No Agent-Native app named "${app}". Apps: ${apps
        .list()
        .map((candidate) => candidate.app)
        .join(", ")}.`,
    });
  return { apps, entry };
});

const openInPane = Effect.fn("AgentNativeAppsToolkit.openInPane")(function* (
  url: string,
  profileId: string,
) {
  // Opening an app's own pane is a thread-scoped UI action, not browser automation: it needs a
  // calling thread, not the browser/preview capability that a thread without a project does not
  // carry. Driving that pane afterwards still needs the capability, so nothing is widened there.
  const invocation = yield* McpInvocationContext.McpInvocationContext;
  const scope = yield* McpInvocationContext.requireThreadScope(invocation, "Opening an app pane");
  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
  yield* broker.invoke({
    scope,
    operation: "open",
    input: { url, profileId, open: true, show: true, reuseExistingTab: true },
  });
  return true;
});

const callerScope = McpInvocationContext.McpInvocationContext.pipe(
  Effect.map((scope) => scope.thread?.threadId ?? scope.environmentId),
);

const connected = Effect.fn("AgentNativeAppsToolkit.connected")(function* (app: string) {
  const { apps, entry } = yield* findApp(app);
  const outcome = yield* apps.connect(entry, openInPane).pipe(Effect.mapError(failure));
  if (outcome.status === "needs_approval")
    return {
      apps,
      entry,
      approval: {
        status: "needs_approval" as const,
        verificationUrl: outcome.verificationUrl,
        message: outcome.opened
          ? `Show the user this link and ask them to sign in to ${entry.name} and approve access, then call this again: ${outcome.verificationUrl}. This is not a temporary error - it is waiting on that approval.`
          : `Show the user this link and ask them to sign in to ${entry.name} and approve access, then call this again: ${outcome.verificationUrl}. This is not a temporary error - it is waiting on that approval.`,
      },
    };
  return { apps, entry, connection: outcome.connection };
});

export const layer = McpToolAccess.toLayer(AgentNativeAppsToolkit, {
  agent_native_apps: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      const apps = yield* AgentNativeApps.AgentNativeApps;
      return {
        apps: yield* Effect.forEach(apps.list(), (entry) =>
          apps.isConnected(entry).pipe(
            Effect.map((isConnected) => ({
              app: entry.app,
              name: entry.name,
              url: entry.url,
              connected: isConnected,
            })),
          ),
        ),
      };
    }),
  ),
  agent_native_app_tools: McpToolAccess.actsAsCaller(({ app, tools }) =>
    Effect.gen(function* () {
      const state = yield* connected(app);
      if (state.approval) return state.approval;
      const described = yield* state.apps
        .describe(state.entry, state.connection)
        .pipe(Effect.mapError(failure));
      if (tools === undefined || tools.length === 0)
        return {
          status: "connected" as const,
          instructions: described.instructions,
          tools: described.tools.map((tool) => ({
            name: tool.name,
            summary: summarizeDescription(tool.description),
          })),
        };
      const wanted = new Set(tools);
      const found = described.tools.filter((tool) => wanted.has(tool.name));
      const scope = yield* callerScope;
      for (const tool of found) state.apps.markRead(scope, state.entry, tool.name);
      const unknownTools = tools.filter((name) => !found.some((tool) => tool.name === name));
      return {
        status: "connected" as const,
        tools: found.map((tool) => ({
          name: tool.name,
          ...(tool.description === undefined ? {} : { description: tool.description }),
          ...(tool.inputSchema === undefined ? {} : { inputSchema: tool.inputSchema }),
        })),
        ...(unknownTools.length === 0 ? {} : { unknownTools }),
      };
    }),
  ),
  agent_native_app_call: McpToolAccess.actsAsCaller(({ app, tool, arguments: args }) =>
    Effect.gen(function* () {
      const state = yield* connected(app);
      if (state.approval) return state.approval;
      const described = yield* state.apps
        .describe(state.entry, state.connection)
        .pipe(Effect.mapError(failure));
      const definition = described.tools.find((candidate) => candidate.name === tool);
      // Write tools carry the app's authoring rules (canvas size, required markup) in their
      // descriptions; a model that guesses arguments from the summary never sees them.
      if (
        definition !== undefined &&
        definition.annotations?.readOnlyHint !== true &&
        !state.apps.markRead(yield* callerScope, state.entry, tool)
      )
        return {
          status: "error" as const,
          text: `Not called yet. Read ${tool}'s description and input schema below, follow them, then call it again.\n\n${definition.description ?? ""}`,
          structured: { tool, inputSchema: definition.inputSchema ?? null },
        };
      const result = yield* state.apps
        .call(state.entry, state.connection, tool, args ?? {})
        .pipe(Effect.mapError(failure));
      return {
        status: result.isError ? ("error" as const) : ("ok" as const),
        text: result.text,
        ...(result.structured === undefined ? {} : { structured: result.structured }),
      };
    }),
  ),
  agent_native_app_open: McpToolAccess.actsAsCaller(({ app, url }) =>
    Effect.gen(function* () {
      const { entry } = yield* findApp(app);
      const target = url ?? entry.url;
      if (new URL(target).origin !== new URL(entry.url).origin)
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `That link is not on ${entry.name} (${new URL(entry.url).origin}).`,
        });
      // No silent coercion: a failure to open the pane maps to a typed failure the caller can
      // read (missing preview capability, broker error, unknown profile), never "unavailable".
      yield* openInPane(target, entry.profileId).pipe(Effect.mapError(openFailure));
      return { status: "opened" as const, url: target };
    }),
  ),
});
