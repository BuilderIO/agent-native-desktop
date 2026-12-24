import type { AgentFeedbackMode } from "@t3tools/contracts";
import type { V2TurnStartParams__AdditionalContextEntry } from "effect-codex-app-server/schema";
import { buildRuntimeInstructions } from "@t3tools/provider-core/server/runtimeInstructions";

import {
  T3_CODE_BROWSER_TOOL_INSTRUCTIONS,
  T3_CODE_COMPUTER_USE_INSTRUCTIONS,
  T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
  t3CodeOrchestrationSections,
} from "@t3tools/provider-core/server/orchestrationInstructions";

/** Codex silently truncates additionalContext values over 1,000 tokens, counted as UTF-8 bytes / 4. */
export const CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES = 4_000;

export interface T3CodeToolAvailability {
  readonly browser: boolean;
  readonly device: boolean;
  readonly computerUse?: boolean;
  readonly nativeSubagents?: boolean;
  readonly homeWidgets?: boolean;
}

const normalizeAvailability = (
  availability: boolean | T3CodeToolAvailability,
): T3CodeToolAvailability =>
  typeof availability === "boolean" ? { browser: availability, device: false } : availability;

/** Instructions for unavailable tools would steer the model away from its remaining automation. */
const toolInstructions = (tools: T3CodeToolAvailability): string =>
  [
    tools.browser ? T3_CODE_BROWSER_TOOL_INSTRUCTIONS : "",
    tools.device ? T3_CODE_DEVICE_TOOL_INSTRUCTIONS : "",
    tools.computerUse ? T3_CODE_COMPUTER_USE_INSTRUCTIONS : "",
  ]
    .filter(Boolean)
    .join("\n\n");

const WORKSPACE_APP_BINDINGS = `Workspace app functions are already callable in exec. Prefer app actions over pane navigation and use these bindings directly with the workspace guide without separate ALL_TOOLS discovery first.
tools.mcp__t3_code__agent_native_app_call({app: string, tool: string, arguments: object, show?: string, suggest?: {label: string, prompt: string}})
tools.mcp__t3_code__agent_native_app_open({app: string, navigate?: Record<string, unknown>, path?: string, click?: string, type?: string, suggest?: {label: string, prompt: string}})
Await the call and text(result.structuredContent ?? result). Read status and pane before answering. If a binding is unavailable, discover it once.`;

export interface CodexRuntimeInfo {
  readonly agentFeedback?: AgentFeedbackMode;
  readonly model: string;
  readonly workspaceApps?: string | undefined;
  readonly modelName?: string | undefined;
  readonly reasoningEffort?: string | undefined;
}

/** Keep this outside collaboration mode; model-catalog mode text overrides client developer_instructions. */
export function buildCodexAdditionalContext(
  runtime: CodexRuntimeInfo,
  toolsAvailable: boolean | T3CodeToolAvailability = true,
): Record<string, V2TurnStartParams__AdditionalContextEntry> {
  const availability = normalizeAvailability(toolsAvailable);
  const tools = toolInstructions(availability);
  // Split values to fit per-entry caps; number keys because Codex emits them in key order.
  const context: Record<string, V2TurnStartParams__AdditionalContextEntry> = {
    ...Object.fromEntries(
      t3CodeOrchestrationSections(availability.nativeSubagents, {
        themeRouting: true,
        widgetRouting: availability.homeWidgets === true,
      }).map((section, index) => [
        `t3_code_orchestration_${String(index + 1).padStart(2, "0")}`,
        { kind: "application" as const, value: section },
      ]),
    ),
    t3_code_runtime: {
      kind: "application",
      value: buildRuntimeInstructions({ harness: "Codex", ...runtime, workspaceApps: undefined }),
    },
    ...(runtime.workspaceApps
      ? {
          t3_code_workspace_app_bindings: {
            kind: "application" as const,
            value: WORKSPACE_APP_BINDINGS,
          },
          t3_code_workspace_apps: { kind: "application" as const, value: runtime.workspaceApps },
        }
      : {}),
    ...(tools ? { t3_code_tools: { kind: "application", value: tools } } : {}),
  };
  return Object.fromEntries(
    Object.entries(context).flatMap(([key, entry]) => {
      const chunks: string[] = [];
      let chunk = "";
      let bytes = 0;
      for (const character of entry.value) {
        const size = Buffer.byteLength(character, "utf8");
        if (bytes + size > CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES) {
          chunks.push(chunk);
          chunk = "";
          bytes = 0;
        }
        chunk += character;
        bytes += size;
      }
      chunks.push(chunk);
      return chunks.map((value, index) => [
        index === 0 ? key : `${key}_${String(index + 1).padStart(2, "0")}`,
        { ...entry, value },
      ]);
    }),
  );
}
