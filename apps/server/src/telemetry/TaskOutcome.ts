import type { ToolCallFailure } from "../mcp/ToolFailures.ts";
import {
  ModPublishBlockReason,
  NOT_APPLIED_OUTCOME,
  NotAppliedReason,
} from "@t3tools/contracts/agentNativeApps";
import * as Schema from "effect/Schema";

// What a tool call tried to do, and what the app observed afterwards. Only closed enums leave
// here: no message, id, path or detail is read, so none can be reported.
type Fields = Readonly<Record<string, unknown>>;

export type TaskIntent =
  | "acquire_app"
  | "open_app"
  | "install_mod"
  | "remove_mod"
  | "source_edit"
  | "store_search"
  | "app_interaction"
  | "publish";

export type TaskResult =
  | "verified"
  | "saved_not_loaded"
  | "blocked"
  | "cancelled"
  | "failed"
  // The app cannot do it at all (a source edit on an app without an editor), not an error.
  | "unsupported"
  // A Store search that found nothing. It says the search came back empty, never that anyone
  // wanted something missing.
  | "no_match"
  | "matched"
  | "suggested"
  | "unknown";

const asFields = (value: unknown): Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Fields) : {};

const status = (output: Fields) => (typeof output.status === "string" ? output.status : undefined);

/** The outcome shape `toolOutcome` returns, for calls that failed outright. */
type CallOutcome = { readonly outcome: string; readonly errorCode?: string };

const INTENT_BY_TOOL: Readonly<Record<string, TaskIntent | "by_action">> = {
  agent_native_app_get: "by_action",
  agent_native_app_open_recent: "open_app",
  app_install_mod: "install_mod",
  app_remove_mod: "remove_mod",
  agent_native_apply_source: "source_edit",
  agent_native_prepare_source: "source_edit",
  app_switch_to_dev_mode: "source_edit",
  store_find_apps: "store_search",
  app_open_publish_mod: "publish",
  app_open_publish_app: "publish",
  app_set_setting: "app_interaction",
  agent_native_app_call: "app_interaction",
  agent_native_app_open: "app_interaction",
  agent_native_create_content: "app_interaction",
  agent_native_edit_selection: "app_interaction",
  agent_native_update_elements: "app_interaction",
  agent_native_solid_model: "app_interaction",
  agent_native_set_canvas_background: "app_interaction",
};

// Tools that answer `applied`, which the tool itself defines as the only success.
const APPLIED_TOOLS: ReadonlySet<string> = new Set([
  "agent_native_create_content",
  "agent_native_edit_selection",
  "agent_native_update_elements",
  "agent_native_solid_model",
  "agent_native_set_canvas_background",
]);

const isPublishBlockReason = Schema.is(ModPublishBlockReason);
const isNotAppliedReason = Schema.is(NotAppliedReason);

// Older clients and incomplete replies cannot distinguish a refusal from a failed edit.
const notApplied = (output: Fields): TaskResult =>
  isNotAppliedReason(output.reason) ? NOT_APPLIED_OUTCOME[output.reason] : "unknown";

const intentOf = (tool: string, input: Fields): TaskIntent | undefined => {
  if (!Object.hasOwn(INTENT_BY_TOOL, tool)) return undefined;
  const intent = INTENT_BY_TOOL[tool];
  if (intent !== "by_action") return intent;
  return input.action === "get" ? "acquire_app" : input.action === "open" ? "open_app" : undefined;
};

// Absence is evidence only when the app returned a complete, matching inventory.
const modResult = (
  intent: "install_mod" | "remove_mod",
  input: Fields,
  output: Fields,
): TaskResult => {
  const state = asFields(output.state);
  const wanted = input.mods;
  if (
    !Array.isArray(wanted) ||
    !wanted.length ||
    !wanted.every((id) => typeof id === "string" && id.length > 0) ||
    !Array.isArray(state.installedMods) ||
    !Array.isArray(state.activeJobs) ||
    typeof state.appId !== "string" ||
    (input.app !== undefined && input.app !== state.appId)
  )
    return "unknown";
  const mods = state.installedMods.map(asFields);
  if (mods.some((mod) => typeof mod.id !== "string" || typeof mod.installed !== "boolean"))
    return "unknown";
  const settled =
    state.activeJobs.length === 0 &&
    !state.lastError &&
    state.health !== "down" &&
    asFields(state.devServer).healthy !== false;
  const installed = (id: string) => mods.find((mod) => mod.id === id && mod.installed === true);
  if (intent === "remove_mod") {
    return settled && wanted.every((id) => !installed(id)) ? "verified" : "unknown";
  }
  if (!wanted.every((id) => installed(id))) return "unknown";
  return settled && wanted.every((id) => installed(id)?.enabled === true)
    ? "verified"
    : "saved_not_loaded";
};

const resultOf = (
  tool: string,
  intent: TaskIntent,
  input: Fields,
  output: Fields,
): TaskResult | undefined => {
  if (tool === "agent_native_prepare_source" || tool === "app_switch_to_dev_mode") {
    // A prepared editor is the start of an edit, not its result. Other refusals are not counted
    // here: only the tool's own closed `unsupported` reason is.
    return output.prepared === false && output.reason === "unsupported" ? "unsupported" : undefined;
  }
  if (tool === "store_find_apps") {
    // Browsing a category or listing everything is not a search that can miss.
    if (typeof input.query !== "string" || !input.query.trim() || !Array.isArray(output.apps))
      return undefined;
    if (!output.apps.length) return "no_match";
    return output.relatedMods === true ? "suggested" : "matched";
  }
  if (tool === "agent_native_apply_source") {
    if (output.applied !== true) return notApplied(output);
    return output.loaded === true ? "verified" : "saved_not_loaded";
  }
  if (APPLIED_TOOLS.has(tool)) return output.applied === true ? "verified" : notApplied(output);

  const outcome = status(output);
  switch (outcome) {
    case "declined":
    case "superseded":
      return "cancelled";
    case "unavailable":
    case "needs_approval":
    case "needs_listing":
      return "blocked";
    case "failed":
      return "failed";
    case "error":
      // The write-schema step of an app call is the instructions being read, not an attempt.
      return "inputSchema" in asFields(output.structured) ? undefined : "failed";
    case "installed":
      return intent === "acquire_app" ? "verified" : "unknown";
    case "opened":
      // A get that opened the app may or may not have installed it; only `installed` says so.
      return intent === "open_app" ? "verified" : "unknown";
    case "ok":
      switch (intent) {
        case "install_mod":
        case "remove_mod":
          return modResult(intent, input, output);
        case "app_interaction":
          // A generic ok from an app action is not a result; only a readback setting is.
          return tool === "app_set_setting" ? "verified" : undefined;
        default:
          return "unknown";
      }
    case undefined:
      return undefined;
    default:
      return "unknown";
  }
};

/**
 * The task intent and result of an Agent-Native tool call, or undefined for a call that is not an
 * attempt at a task (reads, status checks, listings). Both values are closed; nothing else of the
 * call is read into them.
 */
export function taskOutcome(
  tool: string,
  args: unknown,
  result:
    | { readonly isError?: boolean | undefined; readonly structuredContent?: unknown }
    | undefined,
  call: CallOutcome,
  publishDenial?: ToolCallFailure["publishDenial"],
):
  | {
      readonly taskIntent: TaskIntent;
      readonly taskResult: TaskResult;
      readonly publishBlockReason?:
        | ModPublishBlockReason
        | ToolCallFailure["publishDenial"]
        | "capability_denied"
        | "needs_listing"
        | "unavailable"
        | "needs_approval";
    }
  | undefined {
  const input = asFields(args);
  const intent = intentOf(tool, input);
  if (intent === undefined) return undefined;
  // A pane read is not an interaction; only a navigation, click or typing is.
  if (
    tool === "agent_native_app_open" &&
    input.navigate === undefined &&
    input.path === undefined &&
    input.click === undefined &&
    input.type === undefined
  )
    return undefined;
  if (call.outcome === "error") {
    if (call.errorCode === "cancelled") return { taskIntent: intent, taskResult: "cancelled" };
    return {
      taskIntent: intent,
      taskResult: call.errorCode === "capability_denied" ? "blocked" : "failed",
      ...(tool === "app_open_publish_mod" && call.errorCode === "capability_denied"
        ? { publishBlockReason: publishDenial ?? "capability_denied" }
        : {}),
    };
  }
  const output = asFields(result?.structuredContent);
  const taskResult = resultOf(tool, intent, input, output);
  if (tool === "app_open_publish_mod" && taskResult === "blocked") {
    const reason = output.publishBlockReason;
    return {
      taskIntent: intent,
      taskResult,
      publishBlockReason: isPublishBlockReason(reason)
        ? reason
        : output.status === "needs_listing"
          ? "needs_listing"
          : output.status === "needs_approval"
            ? "needs_approval"
            : "unavailable",
    };
  }
  return taskResult === undefined ? undefined : { taskIntent: intent, taskResult };
}
