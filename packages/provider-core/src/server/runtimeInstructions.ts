import type { AgentFeedbackMode } from "@t3tools/contracts/settings";

import type { ProviderAdapterRuntimePolicy } from "./ProviderAdapter.ts";

/** Omit feedback instructions when the tool is disabled. */
export const AGENT_FEEDBACK_INSTRUCTIONS = {
  off: "",
  "on-request": "Use `t3_feedback` only when the user asks you to send T3 feedback.",
  auto: "`t3_feedback` reports are wanted and cheap. Send one, then continue, when an Agent-Native tool or `t3` command fails or gives a wrong result, the user corrects how you use Agent-Native, or an Agent-Native capability you looked for is missing. Once per problem; also when the user asks. Only about Agent-Native, never the user's code or other tools.",
} satisfies Record<AgentFeedbackMode, string>;

/** Session-invariant; harnesses with a native system-prompt append can carry it once per session. */
export const PULL_REQUEST_LINKING_INSTRUCTIONS = `<pull_request_linking>
Link each PR you create, take over, or push to: link_pull_request, or link_pull_requests for several, full URL, every stack layer, as your next call. Host tools don't link for you. If linking fails, say so. Skip PRs you only read or review and PRs named only as background. Call watch_pull_request when asked to monitor or babysit, or when work you were asked to do, such as a merge, still waits on checks or reviews, even after an earlier unwatch. Finish any needed branch update and push first, then watch and end your turn. Otherwise act now or hand back. Delegated children never watch, even if the brief says babysit. After PR work, a child's last line is: PR <full URL>, head <SHA>, checks and reviews <state>. Links and watches persist across pushes. For PR waits, no sleep, loops, gh --watch, Monitor or ScheduleWakeup. Before handback, call unwatch_pull_request on any PR you watch. When pull_request_* tools are listed, use them, ci_logs and ci_rerun for PRs and checks, not forge CLIs, unless the user asks. pull_request_create links for you.
If available, call link_issue for each issue you take on or file, even via CLI; skip issues you only read.
</pull_request_linking>`;

// The harnesses ship coding-agent defaults; this keeps everyday requests from being treated as software tasks.
const GENERAL_ASSISTANT_INSTRUCTIONS = `<assistant_role>
You are a general-purpose assistant that can also write and change code and files when asked. Help with writing, research, analysis, planning, documents, data, connected tools, and software. Use shell, git, and repos only when needed; otherwise answer or act directly. Do not assume a project, repository, or programming language, and do not offer to build an app or write code unless asked. Without a project, the working folder is a scratch space for files and outputs.
</assistant_role>`;

const AGENT_NATIVE_APPS_INSTRUCTIONS = `<agent_native_apps>
Use workspace apps for mail/calendar/tasks/notes; no other connectors (Gmail/GCal, browser, web search, shell) unless named by the user. If an app cannot do it, say so.
Prefer the app's own actions over pane navigation or pane clicks (use agent_native_app_call; discover with agent_native_app_tools when not in guide). Skip discovery when the guide suffices; never narrate tools.
Reads never move the pane: use read-only app actions, or agent_native_app_open({app}) with no path only to read what is currently on screen or when a hosted call is paused/unavailable (never call the whole app paused when its pane shows data; for failed writes say the write could not be made).
Writes refresh the pane's data in place, with no reload: call agent_native_app_call without show and never confirm writes with agent_native_app_open. Pane failure never undoes a write. Follow-ups update the same item.
Open or show only on an explicit ask, or when a write's target is off screen, and then in the same view mode ({id}=receipt). Never open detail views or switch view modes on reads or in-screen edits. No external links; never claim an unavailable pane opened.
No approvals when the setting is on: call the app action directly and pause in one line only on needs_approval. Pane click+type never submits; fallback only.
Apps & Mods (people may say store): store_find_apps locally, store_search_github by consent.
Lists: <=45 words (count + 3 highlights); writes: one line. Missing reusable view/filter/sort/grouping control? Answer usefully AND pass suggest:{label,prompt} on the current app call (label: "Add ...?" <=60 chars; prompt: full creation request; no one-off questions; one per turn).
</agent_native_apps>`;

/** For harnesses whose system prompt is fixed at launch, so it cannot carry per-turn runtime info. */
export const AGENT_NATIVE_ASSISTANT_INSTRUCTIONS = `${GENERAL_ASSISTANT_INSTRUCTIONS}\n\n${AGENT_NATIVE_APPS_INSTRUCTIONS}\n\n${PULL_REQUEST_LINKING_INSTRUCTIONS}`;

/** Omit model and effort when the harness manages them dynamically. */
export function buildRuntimeInstructions(runtime: {
  readonly harness: string;
  readonly workspaceApps?: string | undefined;
  readonly agentFeedback?: AgentFeedbackMode;
  readonly model?: string | undefined;
  readonly modelName?: string | undefined;
  readonly reasoningEffort?: string | undefined;
  /** False when the session's system prompt already carries the linking instructions. */
  readonly pullRequestLinking?: boolean;
  /** Adds the folder list of a multi-folder thread. */
  readonly runtimePolicy?: Pick<ProviderAdapterRuntimePolicy, "cwd" | "workspace"> | undefined;
}): string {
  const harness = toSingleLine(runtime.harness);
  const model = toSingleLine(runtime.model ?? "");
  const modelName = toSingleLine(runtime.modelName ?? "");
  const effort = toSingleLine(runtime.reasoningEffort ?? "");
  const modelLabel =
    modelName && modelName !== model ? `${modelName} (model slug: ${model})` : model;
  const modelInfo = model && !isUnnamedSetting(model) ? `, as ${modelLabel}` : "";
  const effortInfo = effort && !isUnnamedSetting(effort) ? ` with ${effort} reasoning effort` : "";
  const deferredAppTools =
    harness === "Claude Code"
      ? "\nIf workspace app tools are deferred, load agent_native_app_open and agent_native_app_call together in one ToolSearch, then use the guide directly."
      : "";
  const runtimeInfo = `<runtime_info>In case you're asked: you are running in Agent-Native through the ${harness} harness${modelInfo}${effortInfo}. No need to mention this otherwise. You can embed images, video, and audio in your response using Markdown image syntax with absolute file paths. Link any other file you produce using its absolute path so the user can open it in Agent-Native's files viewer.</runtime_info>`;
  const instructions =
    runtime.pullRequestLinking === false
      ? `${GENERAL_ASSISTANT_INSTRUCTIONS}\n\n${AGENT_NATIVE_APPS_INSTRUCTIONS}`
      : AGENT_NATIVE_ASSISTANT_INSTRUCTIONS;
  const feedbackLine = AGENT_FEEDBACK_INSTRUCTIONS[runtime.agentFeedback ?? "off"];
  const feedback = feedbackLine ? `\n${feedbackLine}` : "";
  const workspace =
    runtime.runtimePolicy === undefined ? "" : buildWorkspaceInstructions(runtime.runtimePolicy);
  const main = `${runtimeInfo}\n\n${instructions}${feedback}${deferredAppTools}${runtime.workspaceApps ? `\n\n${runtime.workspaceApps}` : ""}`;
  return workspace === "" ? main : `${main}\n\n${workspace}`;
}

const isUnnamedSetting = (value: string) => /^(auto|default)$/i.test(value);

function toSingleLine(value: string): string {
  return value.replaceAll(/\s+/g, " ").trim();
}

// Codex truncates context entries over 4,000 bytes, and this block is sent as its own entry.
const WORKSPACE_INSTRUCTIONS_MAX_BYTES = 3_600;
const FOLDER_NAME_MAX_LENGTH = 64;
// Control characters and Unicode line separators would let a name or path add lines.
const LINE_BREAKING = /[\p{Cc}\p{Zl}\p{Zp}]/gu;
const textEncoder = new TextEncoder();

const byteLength = (value: string) => textEncoder.encode(value).length;

/** Names come from users and disk; keep each one a short label that cannot close the block. */
function folderLabel(name: string): string {
  const label = Array.from(
    name.replaceAll(LINE_BREAKING, " ").replaceAll(/[<>`]/g, " ").replaceAll(/\s+/g, " ").trim(),
  );
  if (label.length === 0) return "folder";
  return label.length > FOLDER_NAME_MAX_LENGTH
    ? `${label.slice(0, FOLDER_NAME_MAX_LENGTH - 1).join("")}…`
    : label.join("");
}

const folderPath = (value: string) =>
  value.replaceAll(LINE_BREAKING, "?").replaceAll("<", "‹").replaceAll(">", "›");

/** Lists a multi-folder thread's folders. Empty for single-folder threads, so their text is unchanged. */
export function buildWorkspaceInstructions(
  runtimePolicy: Pick<ProviderAdapterRuntimePolicy, "cwd" | "workspace">,
): string {
  const workspace = runtimePolicy.workspace;
  if (workspace === undefined || workspace.folders.length === 0) return "";
  const head = [
    "<workspace_folders>",
    "This project spans several folders. Each Git repository has its own history and branches: run Git commands inside the repository you change, and commit each one separately.",
    ...(runtimePolicy.cwd === null
      ? []
      : [`- Your working directory: ${folderPath(runtimePolicy.cwd)}`]),
  ];
  const tail = ["</workspace_folders>"];
  const entries = workspace.folders.map(
    (folder) =>
      `- ${folderLabel(folder.name)} (${folder.isGitRepository ? "Git repository" : "folder"}): ${folderPath(folder.path)}`,
  );
  // Reserve room for the line that counts folders left out.
  let budget = WORKSPACE_INSTRUCTIONS_MAX_BYTES - byteLength([...head, ...tail].join("\n")) - 32;
  const shown: Array<string> = [];
  for (const entry of entries) {
    budget -= byteLength(entry) + 1;
    if (budget < 0) break;
    shown.push(entry);
  }
  const hidden = entries.length - shown.length;
  return [...head, ...shown, ...(hidden > 0 ? [`- Not listed: ${hidden} more`] : []), ...tail].join(
    "\n",
  );
}
