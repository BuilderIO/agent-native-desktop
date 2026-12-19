// What a tool call tried to do, and what the app observed afterwards. Only closed enums leave
// here: no message, id, path or detail is read, so none can be reported.
type Fields = Readonly<Record<string, unknown>>;

export type TaskIntent =
  | "acquire_app"
  | "open_app"
  | "install_mod"
  | "remove_mod"
  | "source_edit"
  | "app_interaction"
  | "publish";

export type TaskResult =
  | "verified"
  | "saved_not_loaded"
  | "blocked"
  | "cancelled"
  | "failed"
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
  app_open_publish_mod: "publish",
  app_open_publish_app: "publish",
  app_set_setting: "app_interaction",
  agent_native_app_call: "app_interaction",
  agent_native_app_open: "app_interaction",
  agent_native_create_content: "app_interaction",
  agent_native_edit_selection: "app_interaction",
  agent_native_update_elements: "app_interaction",
  agent_native_set_canvas_background: "app_interaction",
};

// Tools that answer `applied`, which the tool itself defines as the only success.
const APPLIED_TOOLS: ReadonlySet<string> = new Set([
  "agent_native_create_content",
  "agent_native_edit_selection",
  "agent_native_update_elements",
  "agent_native_set_canvas_background",
]);

const intentOf = (tool: string, input: Fields): TaskIntent | undefined => {
  const intent = INTENT_BY_TOOL[tool];
  if (intent !== "by_action") return intent;
  return input.action === "get" ? "acquire_app" : input.action === "open" ? "open_app" : undefined;
};

const modIds = (input: Fields) =>
  Array.isArray(input.mods) ? input.mods.filter((id): id is string => typeof id === "string") : [];

// A mod is only usable once the app's own state shows it installed and enabled, with nothing
// still building and the app up. The save or queue acknowledgement says none of that.
const installedModsLive = (input: Fields, output: Fields) => {
  const state = asFields(output.state);
  const wanted = modIds(input);
  const mods = Array.isArray(state.installedMods) ? state.installedMods.map(asFields) : [];
  return (
    wanted.length > 0 &&
    Array.isArray(state.activeJobs) &&
    state.activeJobs.length === 0 &&
    !state.lastError &&
    state.health !== "down" &&
    (input.app === undefined || input.app === state.appId) &&
    wanted.every((id) =>
      mods.some((mod) => mod.id === id && mod.installed === true && mod.enabled === true),
    )
  );
};

const modsGone = (input: Fields, output: Fields) => {
  const state = asFields(output.state);
  const wanted = modIds(input);
  const mods = Array.isArray(state.installedMods) ? state.installedMods.map(asFields) : [];
  return (
    wanted.length > 0 &&
    Array.isArray(state.activeJobs) &&
    state.activeJobs.length === 0 &&
    (input.app === undefined || input.app === state.appId) &&
    wanted.every((id) => !mods.some((mod) => mod.id === id && mod.installed === true))
  );
};

const resultOf = (
  tool: string,
  intent: TaskIntent,
  input: Fields,
  output: Fields,
): TaskResult | undefined => {
  if (tool === "agent_native_apply_source") {
    if (output.applied !== true) return "failed";
    return output.loaded === true ? "verified" : "saved_not_loaded";
  }
  if (APPLIED_TOOLS.has(tool)) return output.applied === true ? "verified" : "failed";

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
          return installedModsLive(input, output) ? "verified" : "saved_not_loaded";
        case "remove_mod":
          return modsGone(input, output) ? "verified" : "unknown";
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
): { readonly taskIntent: TaskIntent; readonly taskResult: TaskResult } | undefined {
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
    return {
      taskIntent: intent,
      taskResult: call.errorCode === "capability_denied" ? "blocked" : "failed",
    };
  }
  const taskResult = resultOf(tool, intent, input, asFields(result?.structuredContent));
  return taskResult === undefined ? undefined : { taskIntent: intent, taskResult };
}
