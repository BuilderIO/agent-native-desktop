// No T3 imports inside the string; resolve Pi and typebox from the user's Pi install.
import {
  T3_CODE_BROWSER_TOOL_INSTRUCTIONS,
  T3_CODE_ORCHESTRATION_INSTRUCTIONS,
  t3CodeOrchestrationSections,
} from "@t3tools/provider-core/server/orchestrationInstructions";
import {
  AGENT_NATIVE_ASSISTANT_INSTRUCTIONS,
  PULL_REQUEST_LINKING_INSTRUCTIONS,
} from "@t3tools/provider-core/server/runtimeInstructions";
import { SKILL_TRAILING_PUNCTUATION } from "@t3tools/shared/composerInlineTokens";
import { SCRIPT_PUNCTUATION } from "@t3tools/shared/markdownLinks";

export const PI_T3_MCP_EXTENSION_FILENAME = "pi-t3-mcp-extension.ts";

export const T3_MCP_BROWSER_TOOLS_ENV = "T3_MCP_BROWSER_TOOLS";

export const T3_MCP_URL_ENV = "T3_MCP_URL";
export const T3_MCP_BEARER_ENV = "T3_MCP_BEARER_TOKEN";
export const T3_PI_WORKSPACE_APPS_FILE_ENV = "T3_PI_WORKSPACE_APPS_FILE";
export const T3_PI_STORE_INSTALL_FILE_ENV = "T3_PI_STORE_INSTALL_FILE";
export const T3_PI_SOURCE_WORKSPACE_ENV = "T3_PI_SOURCE_WORKSPACE";
export const T3_PI_RUNTIME_MODE_ENV = "T3_PI_RUNTIME_MODE";
export const T3_PI_UNATTENDED_TOOLS_ENV = "T3_PI_UNATTENDED_TOOLS";
export const T3_PI_MCP_EXTENSION_PATH_ENV = "T3_PI_MCP_EXTENSION_PATH";
/** Request `_meta` key naming the Pi tool call behind a T3 tool request. */
export const PI_TOOL_CALL_ID_META_KEY = "agent-native/piToolCallId";
export const PI_T3_SERVICE_TIER_COMMAND = "t3-service-tier";
export const PI_T3_PREPARED_COMPACTION_COMMAND = "t3-prepared-compaction";
// Pi reports no compaction settings over RPC, so the extension reports its model's compaction
// point as this status whenever a turn starts or the model changes.
export const PI_T3_COMPACTION_POINT_STATUS = "t3-compaction-point";
// Turns that status on; T3 sends it before each turn while background compaction is on.
export const PI_T3_COMPACTION_POINT_COMMAND = "t3-compaction-point";
// Pi's built-in compaction.reserveTokens.
const PI_DEFAULT_COMPACTION_RESERVE_TOKENS = 16_384;
// Anthropic models with fast mode (the \`speed\` field, no beta header); Pi's catalog lists no tiers for them.
export const PI_ANTHROPIC_FAST_MODE_MODELS = [
  "claude-fable-5-2",
  "claude-mythos-5-2",
  "claude-opus-5-5",
] as const;

// These tools trigger file-change approvals, bypassed by Auto-accept edits.
export const PI_FILE_CHANGE_TOOLS = ["edit", "write"] as const;

// Pi exposes the MCP names verbatim. A short tool name in the instructions can
// make local models emit a call that the provider drops before it reaches Pi.
const piAssistantInstructions = AGENT_NATIVE_ASSISTANT_INSTRUCTIONS.replace(
  /\bagent_native_app_(?:call|tools|open)\b/g,
  "mcp__t3-code__$&",
);

// Pi serializes the first 2,000 characters of a tool result. Keep that prefix intact
// and show a bounded continuation only to the summarizer on the copy.
export const T3_PI_CACHE_SESSION_ID_ENV = "T3_PI_CACHE_SESSION_ID";

/**
 * Loaded into a prompt-suggestion copy of a session: nothing the prediction asks for may run,
 * and requests carry the live session's id, which providers like OpenAI key their cache on.
 */
export const PI_T3_SUGGESTION_GUARD_EXTENSION_SOURCE = `\
const LIVE_SESSION_ID = process.env[${JSON.stringify("T3_PI_CACHE_SESSION_ID")}];

export default function t3SuggestionGuard(pi) {
  pi.on("tool_call", () => ({
    block: true,
    reason: "Tools are unavailable while predicting the next prompt.",
  }));
  if (!LIVE_SESSION_ID) return;
  const own = (ctx) => ctx.sessionManager.getSessionId();
  pi.on("before_provider_request", (event, ctx) =>
    event.payload?.prompt_cache_key === own(ctx)
      ? { ...event.payload, prompt_cache_key: LIVE_SESSION_ID }
      : undefined,
  );
  pi.on("before_provider_headers", (event, ctx) => {
    for (const [name, value] of Object.entries(event.headers)) {
      if (value === own(ctx)) event.headers[name] = LIVE_SESSION_ID;
    }
  });
}
`;

export const PI_T3_COMPACTION_EXTENSION_SOURCE = `\
import * as Pi from "@earendil-works/pi-coding-agent";

function preserveToolOutput(preparation) {
  const withTail = (message) => {
    if (message.role !== "toolResult" || !Array.isArray(message.content) ||
        !message.content.every((part) => part?.type === "text" && typeof part.text === "string")) return [message];
    const output = message.content.map((part) => part.text).join("");
    if (output.length <= 2000 || Pi.serializeConversation?.([message])?.includes(output)) return [message];
    const tail = output.slice(Math.max(2000, output.length - 750)).toWellFormed();
    const text = "[end of preceding tool result]\\n" + tail;
    return [message, { ...message, content: [{ type: "text", text }] }];
  };
  preparation.messagesToSummarize = preparation.messagesToSummarize.flatMap(withTail);
  preparation.turnPrefixMessages = preparation.turnPrefixMessages.flatMap(withTail);
}

export default function t3Compaction(pi: Pi.ExtensionAPI) {
  pi.on("session_before_compact", ({ preparation }) => {
    const { messagesToSummarize, turnPrefixMessages, settings, tokensBefore } = preparation;
    const messages = [...messagesToSummarize, ...turnPrefixMessages];
    // With a large new prompt Pi may only be summarizing a tiny preceding turn.
    // Wait until the cut advances past enough history to leave space for another step.
    const minimum = Math.min(settings?.keepRecentTokens ?? 0, tokensBefore / 10);
    if (Pi.estimateTokens && messages.reduce((sum, message) => sum + Pi.estimateTokens(message), 0) < minimum) {
      return { cancel: true };
    }
    preserveToolOutput(preparation);
  });
}
`;

export const PI_T3_MCP_EXTENSION_SOURCE = `\
import { stripFrontmatter, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { Type } from "typebox";

const URL_ENV = ${JSON.stringify(T3_MCP_URL_ENV)};
const TOKEN_ENV = ${JSON.stringify(T3_MCP_BEARER_ENV)};
const WORKSPACE_APPS_FILE_ENV = ${JSON.stringify(T3_PI_WORKSPACE_APPS_FILE_ENV)};
const STORE_INSTALL_FILE_ENV = ${JSON.stringify(T3_PI_STORE_INSTALL_FILE_ENV)};
const RUNTIME_MODE_ENV = ${JSON.stringify(T3_PI_RUNTIME_MODE_ENV)};
const UNATTENDED_TOOLS = new Set(
  (env(${JSON.stringify(T3_PI_UNATTENDED_TOOLS_ENV)}) ?? "").split(",").filter((name) => name.length > 0),
);
const EXTENSION_PATH_ENV = ${JSON.stringify(T3_PI_MCP_EXTENSION_PATH_ENV)};
const SOURCE_WORKSPACE = env(${JSON.stringify(T3_PI_SOURCE_WORKSPACE_ENV)});
const ROLE = SOURCE_WORKSPACE
  ? ${JSON.stringify(PULL_REQUEST_LINKING_INSTRUCTIONS)} + "\\n\\nYou are editing the app source code already checked out in the current directory. " +
    "First read .agent-native-mod-guide.md for the editable folders and file types. " +
    (SOURCE_WORKSPACE === "t3" ? "Edit only apps/web/src/. " : "") +
    "Use local file tools to search for the relevant UI, read its implementation and edit the source here. Do not open a live app or change a document. Check the diff before reporting a change. Leave build, preview and saving the edition to Desktop."
  : ${JSON.stringify(piAssistantInstructions)};
const BROWSER_TOOLS_ENV = ${JSON.stringify(T3_MCP_BROWSER_TOOLS_ENV)};
const BROWSER_INSTRUCTIONS = ${JSON.stringify(T3_CODE_BROWSER_TOOL_INSTRUCTIONS.trim())};
const ORCHESTRATION_INSTRUCTIONS = ${JSON.stringify(T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim())} + "\\n\\n" + ROLE;
const DELEGATE_ONLY_INSTRUCTIONS = ${JSON.stringify(t3CodeOrchestrationSections(false).join("\n\n"))} + "\\n\\n" + ROLE;
const SERVICE_TIER_COMMAND = ${JSON.stringify(PI_T3_SERVICE_TIER_COMMAND)};
const TOOL_CALL_ID_META_KEY = ${JSON.stringify(PI_TOOL_CALL_ID_META_KEY)};
const PREPARED_COMPACTION_COMMAND = ${JSON.stringify(PI_T3_PREPARED_COMPACTION_COMMAND)};
const COMPACTION_POINT_STATUS = ${JSON.stringify(PI_T3_COMPACTION_POINT_STATUS)};
const COMPACTION_POINT_COMMAND = ${JSON.stringify(PI_T3_COMPACTION_POINT_COMMAND)};
const DEFAULT_COMPACTION_RESERVE_TOKENS = ${PI_DEFAULT_COMPACTION_RESERVE_TOKENS};
const ANTHROPIC_FAST_MODE_MODELS = new Set(${JSON.stringify(PI_ANTHROPIC_FAST_MODE_MODELS)});
const PI_SKILL_MENTION_PATTERN = new RegExp(${JSON.stringify(String.raw`(?<=(?:^|\s|${SCRIPT_PUNCTUATION.source})[*~]*)\p{Sc}((?:(?!${SCRIPT_PUNCTUATION.source})\S)+)`)}, "gu");
const PI_SKILL_TRAILING_PUNCTUATION = new Set(${JSON.stringify([...SKILL_TRAILING_PUNCTUATION])});
const PI_CURRENCY_NAME_PATTERN = /^[0-9][0-9_]*(?:[kKmMbBtT]|[eE][0-9]+)?$/;
const PROTOCOL = "2025-06-18";
const SOURCE_SEARCH_TOOLS = ["ls", "grep"];
const READ_ONLY_TOOLS = new Set(["read", "grep", "find", "ls"]);
const FILE_CHANGE_TOOLS = new Set(${JSON.stringify(PI_FILE_CHANGE_TOOLS)});

type RuntimeMode = "approval-required" | "auto-accept-edits" | "auto" | "full-access";

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

type JsonRpcResponse = {
  readonly id?: number | string;
  readonly result?: JsonValue;
  readonly error?: { readonly message?: string };
};

type McpTool = {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema?: Record<string, unknown>;
  readonly annotations?: { readonly readOnlyHint?: boolean };
  readonly outputSchema?: Record<string, unknown>;
};

function env(name: string): string | undefined {
  const value = process.env[name];
  return value && value.length > 0 ? value : undefined;
}

// Anthropic reuses a prompt only up to a cache marker, and Pi puts the system marker after text that
// differs per thread. Move it to the end of the fixed guidance so new threads share that prefix.
function cacheFixedGuidance(system: unknown): unknown[] | undefined {
  if (!Array.isArray(system)) return undefined;
  for (const [index, block] of system.entries()) {
    if (block?.type !== "text" || typeof block.text !== "string" || !block.cache_control) continue;
    const fixed = block.text.includes(ORCHESTRATION_INSTRUCTIONS)
      ? ORCHESTRATION_INSTRUCTIONS
      : block.text.includes(DELEGATE_ONLY_INSTRUCTIONS)
        ? DELEGATE_ONLY_INSTRUCTIONS
        : undefined;
    if (!fixed) continue;
    const start = block.text.lastIndexOf(fixed);
    const end = start + fixed.length;
    if (block.text.slice(end).trim() === "") return undefined;
    const { cache_control: _marker, ...rest } = block;
    return [
      ...system.slice(0, index),
      { ...block, text: block.text.slice(0, end) },
      { ...rest, text: block.text.slice(end) },
      ...system.slice(index + 1),
    ];
  }
  return undefined;
}

function runtimeMode(): RuntimeMode {
  const value = env(RUNTIME_MODE_ENV);
  return value === "approval-required" ||
    value === "auto-accept-edits" ||
    value === "auto" ||
    value === "full-access"
    ? value
    : "full-access";
}

function isInside(root: string, target: string): boolean {
  return target.startsWith(root.endsWith(NodePath.sep) ? root : root + NodePath.sep) &&
    target !== root;
}

// Pi's built-in edit/write normalize these forms before resolving against cwd.
// Leave Windows shell aliases, device paths, and ambiguous names for confirmation.
function resolveEditPath(input: string, cwd: string): string | undefined {
  let path = input.replace(/[\\u00A0\\u2000-\\u200A\\u202F\\u205F\\u3000]/g, " ");
  if (path.startsWith("@")) path = path.slice(1);
  if (path === "~") path = NodeOS.homedir();
  else if (path.startsWith("~/") || (process.platform === "win32" && path.startsWith("~\\\\"))) {
    path = NodePath.join(NodeOS.homedir(), path.slice(2));
  }
  if (path.startsWith("file://")) path = NodeURL.fileURLToPath(path);
  if (path.length === 0 || path.includes("\\0")) return;
  if (process.platform === "win32") {
    if (path.startsWith("/") || path.startsWith("\\\\") || /^[a-z]:(?![\\\\/])/i.test(path)) return;
    const segments = path.replace(/^[a-z]:/i, "").split(/[\\\\/]/);
    if (segments.some((segment) => segment !== "." && segment !== ".." &&
      (/[. ]$/.test(segment) || /[:<>"|?*]/.test(segment) ||
        /^(con|conin\\$|conout\\$|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\\.|$)/i.test(segment)))) return;
  }
  return NodePath.resolve(cwd, path);
}

async function isWorkspaceEdit(toolName: string, input: unknown, cwd: string): Promise<boolean> {
  if (typeof input !== "object" || input === null || !("path" in input) ||
    typeof input.path !== "string" || typeof cwd !== "string" || !NodePath.isAbsolute(cwd)) return false;
  try {
    const launchCwd = process.cwd();
    const root = await NodeFSP.realpath(launchCwd);
    if (cwd !== launchCwd && await NodeFSP.realpath(cwd) !== root) return false;
    const target = resolveEditPath(input.path, cwd);
    if (target === undefined || (!isInside(cwd, target) && !isInside(root, target))) return false;
    let candidate = target;
    for (;;) {
      const real = await NodeFSP.realpath(candidate).catch((error: NodeJS.ErrnoException) => {
        if (toolName === "write" && error.code === "ENOENT") return undefined;
        throw error;
      });
      if (real !== undefined) {
        if (candidate === target) {
          if (!isInside(root, real)) return false;
          const file = await NodeFSP.stat(real);
          return file.isFile() && file.nlink === 1;
        }
        return (real === root || isInside(root, real)) && (await NodeFSP.stat(real)).isDirectory();
      }
      // A dangling symlink is an existing entry even though realpath returned ENOENT.
      const exists = await NodeFSP.lstat(candidate).then(() => true, (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return false;
        throw error;
      });
      const parent = NodePath.dirname(candidate);
      if (exists || parent === candidate) return false;
      candidate = parent;
    }
  } catch {
    return false;
  }
}

// T3 keys "Always allow this session" on this text, so a cut summary ends with the
// full input's hash: calls that differ only past the cut get separate grants.
function toolInputSummary(input: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(input, null, 2) ?? String(input);
  } catch {
    text = String(input);
  }
  if (text.length <= 4_000) return text;
  const hash = NodeCrypto.createHash("sha256").update(text, "utf16le").digest("hex");
  return text.slice(0, 4_000) + "\\n... " + (text.length - 4_000) +
    " more characters not shown (sha256 " + hash + ")";
}

function summarizeAgentNativeApproval(toolName: string, input: unknown): string | undefined {
  const short = toolName.startsWith("mcp__t3-code__")
    ? toolName.slice("mcp__t3-code__".length)
    : toolName.startsWith("mcp__t3_code__")
      ? toolName.slice("mcp__t3_code__".length)
      : undefined;
  const record = typeof input === "object" && input !== null && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};
  if (short === "app_install_mod") {
    // Derive the label from this exact bridge call, never the active selection:
    // a sibling can already be queued when Pi asks for permission.
    const { app, mods } = record;
    const slug = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
    if (Object.keys(record).length !== 2 || typeof app !== "string" || !slug.test(app) ||
        !Array.isArray(mods) || mods.length !== 1 || typeof mods[0] !== "string") return undefined;
    const id = mods[0].startsWith(app + ":") ? mods[0].slice(app.length + 1) : mods[0];
    if (!slug.test(id)) return undefined;
    const label = (value: string) => value.charAt(0).toUpperCase() + value.slice(1).replace(/[-_]/g, " ");
    return "Install " + label(id) + " in " + label(app) + ".";
  }
  if (!short || !short.startsWith("agent_native_") || short === "agent_native_app_call") return undefined;
  const plural = (n: number, one: string, many = one + "s") => n + " " + (n === 1 ? one : many);
  const clip = (s: string, max = 40) => {
    const clean = s.replace(/\\s+/g, " ").trim();
    return clean.length > max ? clean.slice(0, max) + "…" : clean;
  };
  if (short === "agent_native_create_content") {
    const elements = Array.isArray(record.elements) ? record.elements : [];
    if (elements.length === 0) return "Create editable content in the open app.";
    const counts = new Map<string, number>();
    let frames = 0;
    const frameNames: string[] = [];
    const itemNames: string[] = [];
    for (const item of elements) {
      if (typeof item !== "object" || item === null) continue;
      const el = item as Record<string, unknown>;
      const type = typeof el.type === "string" ? el.type.toLowerCase() : "";
      const label = typeof el.name === "string" && el.name.trim()
        ? clip(el.name)
        : typeof el.text === "string" && el.text.trim()
          ? clip(el.text)
          : "";
      if (type === "frame") {
        frames++;
        if (label && frameNames.length < 3 && !frameNames.includes(label)) frameNames.push(label);
        continue;
      }
      if (label && itemNames.length < 3 && !itemNames.includes(label)) itemNames.push(label);
      const kind = type === "ellipse" && el.width !== undefined && el.width === el.height
        ? "circle"
        : type === "rectangle" || type === "ellipse" || type === "text" ||
            type === "arrow" || type === "diamond" || type === "triangle"
          ? type
          : "object";
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
    }
    const parts = Array.from(counts, ([k, c]) => k === "text" ? plural(c, "text item") : plural(c, k));
    if (frames > 0) {
      const names = frameNames.length ? " (" + frameNames.join(", ") + ")" : "";
      const withShapes = parts.length ? " with " + parts.join(", ") : "";
      return "Create " + plural(frames, "frame") + names + withShapes + " in the open app.";
    }
    const total = Array.from(counts.values()).reduce((sum, n) => sum + n, 0);
    const breakdown = parts.length ? " (" + parts.join(", ") + ")" : "";
    const sample = itemNames.length ? ": " + itemNames.join(", ") : "";
    return "Add " + plural(total || elements.length, "editable object") + breakdown + " to the canvas" + sample + ".";
  }
  if (short === "agent_native_edit_selection") {
    const changes: string[] = [];
    if (typeof record.name === "string" && record.name.trim()) changes.push('rename to "' + clip(record.name, 50) + '"');
    if (typeof record.fill === "string" && record.fill.trim()) changes.push("fill " + clip(record.fill, 30));
    if (typeof record.opacity === "number" && Number.isFinite(record.opacity)) changes.push("opacity " + Math.round(record.opacity * 100) + "%");
    return changes.length > 0
      ? "Edit the selected object (" + changes.join(", ") + ")."
      : "Edit the selected object in the open app.";
  }
  if (short === "agent_native_update_elements") {
    const updates = Array.isArray(record.updates) ? record.updates : [];
    return updates.length > 0
      ? "Update " + plural(updates.length, "element") + " in the open app."
      : "Update elements in the open app.";
  }
  if (short === "agent_native_set_canvas_background") {
    const color = typeof record.color === "string" ? clip(record.color, 30) : "";
    return color ? "Change the canvas background to " + color + "." : "Change the canvas background in the open app.";
  }
  if (short === "agent_native_apply_source") return "Build and apply your source edits to the open app.";
  if (short === "agent_native_prepare_source") return "Prepare the open app's source files for editing.";
  if (short === "agent_native_app_open") {
    const app = typeof record.app === "string" && record.app.trim() ? clip(record.app, 50) : "";
    return app ? "Open " + app + "." : "Open an app.";
  }
  if (short === "agent_native_app_get" || short === "agent_native_app_pin_to_dock") {
    const app = typeof record.query === "string" && record.query.trim()
      ? clip(record.query, 60)
      : typeof record.app === "string" && record.app.trim()
        ? clip(record.app, 60)
        : "";
    if (short === "agent_native_app_pin_to_dock") return "Pin " + (app || "an app") + " to the Dock.";
    const verb = record.action === "open" ? "Open" : "Install";
    return app ? verb + " " + app + "." : verb + " an app.";
  }
  if (short === "agent_native_app_import_github") {
    const repo = typeof record.repo === "string" && record.repo.trim()
      ? clip(record.repo, 80)
      : typeof record.url === "string" && record.url.trim()
        ? clip(record.url, 80)
        : "";
    return repo ? "Import " + repo + " from GitHub." : "Import an app from GitHub.";
  }
  if (short === "agent_native_app_verify_import") return "Verify the imported local app preview.";
  if (short === "agent_native_app_open_recent") {
    const query = typeof record.query === "string" && record.query.trim() ? clip(record.query, 60) : "";
    return query ? 'Open recent item "' + query + '".' : "Open a recent item.";
  }
  if (short === "agent_native_manage_app") {
    if (record.target === "personal") {
      const app = typeof record.app === "string" ? clip(record.app, 80) : "the app";
      if (record.action === "install") return "Sync " + app + " privately across Macs.";
      if (record.action === "restore") return "Restore " + app + " from your account.";
      if (record.action === "uninstall") return "Delete only the private copy of " + app + " from your account.";
      return "Check private sync for " + app + ".";
    }
    if (record.target === "installed") {
      const verb = record.action === "status" ? "Check version history for" : record.action === "uninstall" ? "Uninstall" : record.action === "restore" ? "Restore" : "Update";
      return verb + " " + (typeof record.app === "string" ? clip(record.app, 80) : "the installed app") + (typeof record.modId === "string" ? " (" + clip(record.modId, 80) + ")" : "") + ".";
    }
    const target = record.target === "mac_app" ? "the Mac app" : record.target === "t3" ? "T3" : "Desktop";
    const verb = record.action === "install" ? "Install" : record.action === "update" ? "Update" : "Check for updates to";
    return verb + " " + target + ".";
  }
  if (short === "agent_native_dbeaver_script") return "Write a SQL script in DBeaver.";
  if (short === "agent_native_tabs") return "Manage open app tabs.";
  return undefined;
}

function parseSseOrJson(body: string, contentType: string): JsonRpcResponse {
  if (contentType.includes("text/event-stream")) {
    for (const line of body.split("\\n")) {
      const trimmed = line.startsWith("data:") ? line.slice(5).trim() : "";
      if (trimmed.length === 0) continue;
      const parsed = JSON.parse(trimmed) as JsonRpcResponse;
      if (parsed.id !== undefined || parsed.result !== undefined || parsed.error !== undefined) {
        return parsed;
      }
    }
    throw new Error("MCP SSE response had no JSON-RPC payload.");
  }
  return JSON.parse(body) as JsonRpcResponse;
}

function jsonSchemaToTypebox(schema: Record<string, unknown> | undefined) {
  const unsafe = (Type as { Unsafe?: (value: unknown) => unknown }).Unsafe;
  if (typeof unsafe === "function" && schema !== undefined) {
    // Zero-argument MCP tools may omit "properties", which some OpenAI-compatible
    // servers reject. Declare it, as Pi does for its own MCP tools.
    return unsafe({
      ...schema,
      type: schema.type ?? "object",
      ...(schema.properties === undefined ? { properties: {} } : {}),
    });
  }
  return Type.Object({}, { additionalProperties: true });
}

type ModelContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

function mcpModelContent(result: unknown): ModelContent[] {
  if (result === null || result === undefined) return [];
  if (typeof result !== "object") return [{ type: "text", text: String(result) }];
  const record = result as {
    readonly content?: ReadonlyArray<{
      readonly type?: string;
      readonly text?: string;
      readonly data?: string;
      readonly mimeType?: string;
    }>;
    readonly structuredContent?: unknown;
  };
  const content: ModelContent[] = [];
  if (Array.isArray(record.content)) {
    for (const part of record.content) {
      if (part?.type === "text" && typeof part.text === "string") {
        content.push({ type: "text", text: part.text });
      } else if (part?.type === "image" && typeof part.data === "string" && typeof part.mimeType === "string") {
        content.push({ type: "image", data: part.data, mimeType: part.mimeType });
      }
    }
  }
  // Structured output belongs to scripts. Only use it as model text when
  // the server supplied no model-facing blocks, matching Pi's native MCP tools.
  if (content.length === 0) {
    content.push({ type: "text", text: JSON.stringify(record.structuredContent ?? result) });
  }
  return content;
}

function mcpScriptResult(result: JsonValue | undefined) {
  if (typeof result !== "object" || result === null || Array.isArray(result)) return result;
  const { _meta: _ignored, ...scriptResult } = result;
  return scriptResult;
}

function mcpOutputSchema(tool: McpTool) {
  return jsonSchemaToTypebox({
    type: "object",
    properties: {
      content: { type: "array", items: { type: "object" } },
      ...(tool.outputSchema === undefined ? {} : { structuredContent: tool.outputSchema }),
      isError: { type: "boolean" },
      _meta: { type: "object" },
    },
    required: ["content"],
  });
}

function isMcpToolError(result: unknown): boolean {
  return (
    typeof result === "object" &&
    result !== null &&
    "isError" in result &&
    result.isError === true
  );
}

function createMcpClient(endpoint: string, token: string) {
  let nextId = 1;
  let sessionId: string | undefined;

  const headers = (): Record<string, string> => {
    const next: Record<string, string> = {
      accept: "application/json, text/event-stream",
      authorization: token.startsWith("Bearer ") ? token : \`Bearer \${token}\`,
      "content-type": "application/json",
      // Effect's HTTP MCP rejects post-initialize requests without this
      // (400). The worktree client in McpHttpServer tests sends the same
      // header; initialize itself does not require it.
      "mcp-protocol-version": PROTOCOL,
    };
    if (sessionId !== undefined) next["mcp-session-id"] = sessionId;
    return next;
  };

  const request = async (method: string, params?: unknown, signal?: AbortSignal) => {
    const id = nextId++;
    const response = await fetch(endpoint, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      signal,
    });
    const nextSession = response.headers.get("mcp-session-id");
    if (nextSession) sessionId = nextSession;
    const body = await response.text();
    if (!response.ok) {
      throw new Error(\`MCP \${method} failed (\${response.status}): \${body.slice(0, 400)}\`);
    }
    if (body.length === 0) return undefined;
    const parsed = parseSseOrJson(body, response.headers.get("content-type") ?? "");
    if (parsed.error) {
      throw new Error(parsed.error.message ?? \`MCP \${method} returned an error\`);
    }
    return parsed.result;
  };

  const notify = async (method: string, params?: unknown, signal?: AbortSignal) => {
    await fetch(endpoint, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ jsonrpc: "2.0", method, params }),
      signal,
    });
  };

  return {
    async connect(signal?: AbortSignal) {
      await request(
        "initialize",
        {
          protocolVersion: PROTOCOL,
          capabilities: {},
          clientInfo: { name: "t3-pi-mcp", version: "1.0.0" },
        },
        signal,
      );
      await notify("notifications/initialized", {}, signal).catch(() => undefined);
    },
    async listTools(signal?: AbortSignal) {
      const tools: McpTool[] = [];
      let cursor: string | undefined;
      do {
        const result = (await request(
          "tools/list",
          cursor === undefined ? {} : { cursor },
          signal,
        )) as { tools?: McpTool[]; nextCursor?: string } | undefined;
        tools.push(...(result?.tools ?? []));
        cursor = result?.nextCursor;
      } while (cursor);
      return tools;
    },
    async callTool(
      toolCallId: string,
      name: string,
      args: Record<string, unknown>,
      signal?: AbortSignal,
    ) {
      return request(
        "tools/call",
        { name, arguments: args, _meta: { [TOOL_CALL_ID_META_KEY]: toolCallId } },
        signal,
      );
    },
  };
}

export default async function t3McpExtension(pi: ExtensionAPI) {
  // RPC has no trust prompt, so Pi skips an untrusted folder's protected resources. Session
  // replacement reruns this factory without project_trust, and T3 drops notices outside a turn,
  // so check each session's first turn. An explicit --no-approve is deliberate and stays quiet.
  let projectTrustChecked = false;
  pi.on("before_agent_start", (_event, ctx) => {
    if (projectTrustChecked) return;
    projectTrustChecked = true;
    if (ctx.isProjectTrusted() || process.argv.some((arg) => arg === "--no-approve" || arg === "-na")) return;
    ctx.ui.notify(
      \`Pi did not load project settings, extensions, skills, prompts, MCP servers or system prompt files for \${ctx.cwd} because the folder is not trusted. To load them, run the configured Pi binary there with the same PI_CODING_AGENT_DIR (if set), trust the folder or its parent with /trust, then start a new thread in that same worktree. To trust every project, add --approve to Pi's launch arguments in Agent-Native settings; to keep them off without this notice, add --no-approve.\`,
      "warning",
    );
  });

  // Keep skill chips in the request. Pi expands only one leading /skill:
  // command, so use its own frontmatter loader for every selected chip here.
  pi.on("input", async (event, ctx) => {
    if (!/\\p{Sc}/u.test(event.text)) return;
    const commands = pi.getCommands().filter((command) => command.source === "skill");
    const nativeSkill = /^\\/skill:([^ ]+)(?: |$)/.exec(event.text)?.[1];
    const seen = new Set<string>(nativeSkill === undefined ? [] : [nativeSkill]);
    const blocks: string[] = [];
    for (const match of event.text.matchAll(PI_SKILL_MENTION_PATTERN)) {
      // Trim prose punctuation in one pass; a regex boundary here rescans long punctuation runs.
      const token = match[1] ?? "";
      let end = token.length;
      while (end > 0 && PI_SKILL_TRAILING_PUNCTUATION.has(token.charAt(end - 1))) end--;
      const name = token.slice(0, end);
      if (name === "" || seen.has(name) || PI_CURRENCY_NAME_PATTERN.test(name)) continue;
      const command = commands.find((candidate) => candidate.name === "skill:" + name);
      if (command === undefined) continue;
      seen.add(name);
      const path = command.sourceInfo.path;
      try {
        const body = stripFrontmatter(await NodeFSP.readFile(path, "utf8")).trim();
        blocks.push(
          \`<skill name="\${name}" location="\${path}">\\nReferences are relative to \${NodePath.dirname(path)}.\\n\\n\${body}\\n</skill>\`,
        );
      } catch {
        ctx.ui.notify(\`Could not load skill \${name} from \${path}.\`, "error");
      }
    }
    if (blocks.length === 0) return;
    return {
      action: "transform",
      text: event.text + "\\n\\n" + blocks.join("\\n\\n"),
      images: event.images,
    };
  });

  // Pi has no service tier setting, so T3 sets one through this command before each turn.
  // Only a tier the active model offers is sent; Standard sends none.
  let serviceTier: string | undefined;
  pi.registerCommand(SERVICE_TIER_COMMAND, {
    description: "Set the service tier Agent-Native sends with provider requests",
    handler: async (args) => {
      serviceTier = args.trim() || undefined;
    },
  });

  // Off until T3 asks, so the status exists only while background compaction is on.
  let reportsCompactionPoint = false;
  const reportCompactionPoint = (model, ctx, cleared = false) => {
    if (!reportsCompactionPoint) return;
    const settings = typeof pi.getSettings === "function" ? pi.getSettings() : undefined;
    const compaction = settings?.compaction ?? {};
    const key = model === undefined ? undefined : model.provider + "/" + model.id;
    const reserve = settings === undefined || key === undefined || compaction.enabled === false
      ? undefined
      : compaction.modelOverrides?.[key]?.reserveTokens ??
        compaction.reserveTokens ?? DEFAULT_COMPACTION_RESERVE_TOKENS;
    const tokens = reserve === undefined ? 0 : (model.contextWindow ?? 0) - reserve;
    ctx.ui.setStatus(
      COMPACTION_POINT_STATUS,
      tokens > 0 || cleared ? JSON.stringify({ model: key, tokens, cleared: cleared || undefined }) : undefined,
    );
  };
  pi.on("agent_start", (_event, ctx) => reportCompactionPoint(ctx.model, ctx));
  const invalidateCompaction = (model, ctx) => {
    const cleared = preparedCompaction !== undefined;
    preparedCompaction = undefined;
    reportCompactionPoint(model, ctx, cleared);
  };
  pi.on("model_select", (event, ctx) => invalidateCompaction(event.model, ctx));
  pi.on("session_shutdown", (event, ctx) => {
    // A reload replaces the extension but keeps the same session and model.
    if (event.reason === "reload") invalidateCompaction(undefined, ctx);
  });
  pi.registerCommand(COMPACTION_POINT_COMMAND, {
    description: "Report where Pi compacts, for Agent-Native's background compaction",
    handler: async (args, ctx) => {
      reportsCompactionPoint = args.trim() !== "off";
      if (reportsCompactionPoint) reportCompactionPoint(ctx.model, ctx);
      else ctx.ui.setStatus(COMPACTION_POINT_STATUS, undefined);
    },
  });

  // A compaction T3 ran on a copy of this session while it worked. Pi keeps every entry from
  // firstKeptEntryId on, so it is used only while the copy's cut and last entry are still on the
  // branch. A later context edit can replace or remove a message the summary already covers.
  type PreparedCompaction = {
    sessionFile: string;
    model: string;
    leafId: string;
    summary: string;
    firstKeptEntryId: string;
    tokensBefore: number;
    estimatedTokensAfter: number;
    usage?: unknown;
    details?: unknown;
  };
  let preparedCompaction: PreparedCompaction | undefined;
  pi.registerCommand(PREPARED_COMPACTION_COMMAND, {
    description: "Hand Pi a compaction Agent-Native prepared on a copy of this session",
    handler: async (args) => {
      const encoded = args.trim();
      preparedCompaction = encoded
        ? JSON.parse(Buffer.from(encoded, "base64").toString("utf8"))
        : undefined;
    },
  });
  pi.on("session_compact", () => {
    preparedCompaction = undefined;
  });
  pi.on("session_before_compact", (event, ctx) => {
    if (event.customInstructions) return;
    const prepared = preparedCompaction;
    if (prepared === undefined) return;
    if (ctx.model?.provider + "/" + ctx.model?.id !== prepared.model) return;
    if (ctx.sessionManager.getSessionFile() !== prepared.sessionFile) return;
    const entries = event.branchEntries;
    const leaf = entries.findIndex((entry) => entry.id === prepared.leafId);
    const kept = entries.findIndex((entry) => entry.id === prepared.firstKeptEntryId);
    if (leaf === -1 || kept === -1 || kept > leaf) return;
    if (entries.slice(leaf + 1).some((entry) =>
      entry.type === "compaction" || entry.type === "context_edit"
    )) return;
    // Everything since the cut stays, so skip a copy that would leave Pi over its compaction point.
    const after =
      prepared.estimatedTokensAfter +
      Math.max(0, event.preparation.tokensBefore - prepared.tokensBefore);
    const contextWindow = ctx.model?.contextWindow;
    const reserve = event.preparation.settings?.reserveTokens;
    if (!Number.isFinite(reserve) || reserve < 0) return;
    // Written so a missing or non-numeric value never counts as fitting.
    const point = (contextWindow ?? Number.NaN) - reserve;
    const room = event.reason === "threshold"
      ? Math.min(event.preparation.settings.keepRecentTokens ?? 0, point / 10)
      : 0;
    if (!(after < point - room)) return;
    return {
      compaction: {
        summary: prepared.summary,
        firstKeptEntryId: prepared.firstKeptEntryId,
        tokensBefore: event.preparation.tokensBefore,
        usage: prepared.usage,
        details: prepared.details,
      },
    };
  });

  // An image whose declared type disagrees with its bytes makes Anthropic reject the request, and it
  // stays in history. Relabel every image from its bytes before each model call, including older ones.
  const imageMimeType = (data: string): string | undefined => {
    const bytes = Buffer.from(data.slice(0, 16), "base64");
    const startsWith = (signature: readonly number[], offset = 0) =>
      signature.every((byte, index) => bytes[offset + index] === byte);
    if (startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
    if (startsWith([0xff, 0xd8, 0xff])) return "image/jpeg";
    if (startsWith([0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || startsWith([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))
      return "image/gif";
    if (startsWith([0x52, 0x49, 0x46, 0x46]) && startsWith([0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
    return undefined;
  };
  pi.on("context", (event) => {
    let changed = false;
    const messages = event.messages.map((message) => {
      const content = (message as { content?: unknown }).content;
      if (!Array.isArray(content)) return message;
      let relabelled = false;
      const next = content.map((block) => {
        if (block?.type !== "image" || typeof block.data !== "string") return block;
        const mimeType = imageMimeType(block.data);
        if (mimeType === undefined || mimeType === block.mimeType) return block;
        relabelled = true;
        return { ...block, mimeType };
      });
      if (!relabelled) return message;
      changed = true;
      return { ...message, content: next };
    });
    if (changed) return { messages };
  });

  pi.on("before_provider_request", (event, ctx) => {
    const payload = event.payload;
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return;
    const replacement = { ...payload } as Record<string, unknown>;
    let changed = false;
    // Workaround for an upstream Pi context-budgeting bug: pi-ai reuses the
    // previous response's usage even when a fork's instructions/tools differ,
    // then reserves almost all remaining context for output. OpenRouter can
    // reject even a short conversation. Remove this cap when Pi accounts for
    // the current request prefix reliably (api/simple-options + utils/estimate).
    if (ctx.model?.provider === "openrouter") {
      for (const key of ["max_tokens", "max_completion_tokens"]) {
        const limit = replacement[key];
        if (typeof limit === "number" && Number.isFinite(limit) && limit > 32_768) {
          replacement[key] = 32_768;
          changed = true;
        }
      }
    }
    const tiers = (ctx.model as { serviceTiers?: unknown } | undefined)?.serviceTiers;
    const advertised =
      serviceTier !== undefined &&
      Array.isArray(tiers) &&
      tiers.some((tier) => tier?.id === serviceTier);
    // Anthropic's fast mode is the \`speed\` field; its \`service_tier\` means Priority Tier.
    if (serviceTier === "fast" && ctx.model?.api === "anthropic-messages") {
      if (advertised || (tiers == null && ANTHROPIC_FAST_MODE_MODELS.has(ctx.model.id))) {
        replacement.speed = "fast";
        changed = true;
      }
    } else if (advertised) {
      replacement.service_tier = serviceTier;
      changed = true;
    }
    const system = cacheFixedGuidance(replacement.system);
    if (system !== undefined) {
      replacement.system = system;
      changed = true;
    }
    if (changed) return replacement;
  });

  // Pi deliberately leaves permission policy to extensions. T3's injected
  // bridge uses Pi's public blocking tool hook so the shared runtime modes
  // keep their normal meaning without replacing or shadowing Pi's runtime.
  // Only Pi's own search is known to be read-only. An extension that replaces
  // it keeps the name, and cannot discover deferred tools either.
  // OmO reports Pi's builtin search with angle brackets around the same path.
  const hasBuiltin = (name: string) => {
    const path = "builtin:" + (name === "tool_search" ? "tool-search" : name);
    return typeof pi.getAllTools === "function" && pi.getAllTools().some((tool) =>
      tool.name === name && (tool.sourceInfo?.path === path || tool.sourceInfo?.path === "<" + path + ">"));
  };
  const BUILTIN_TOOL_SEARCH_PATHS = new Set(["builtin:tool-search", "<builtin:tool-search>"]);
  const hasBuiltinToolSearch = () =>
    typeof pi.getAllTools === "function" &&
    pi.getAllTools().some((tool) => tool.name === "tool_search" && BUILTIN_TOOL_SEARCH_PATHS.has(tool.sourceInfo?.path ?? ""));
  const isBuiltinTool = (name: string) =>
    (pi.getAllTools?.() ?? []).some((tool) => tool.name === name && tool.sourceInfo?.source === "builtin" &&
      (tool.sourceInfo.path === "builtin:" + name || tool.sourceInfo.path === "<builtin:" + name + ">"));

  const withinRoot = (root: string, candidate: string) => {
    const relative = NodePath.relative(root, candidate);
    return !NodePath.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + NodePath.sep);
  };

  const inCheckout = async (cwd: string, path: unknown = ".") => {
    // Pi expands special paths before searching. Ask for approval when we cannot
    // establish the same local target, including symlinks leaving the checkout.
    if (typeof path !== "string" || /^(?:@|~|file:)/.test(path) || /[^\\S ]/.test(path)) return false;
    let root: string;
    try {
      root = await NodeFSP.realpath(cwd);
    } catch {
      return false;
    }
    try {
      return withinRoot(root, await NodeFSP.realpath(NodePath.resolve(cwd, path)));
    } catch (error) {
      if ((error as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") return false;
    }
    // Let missing paths inside the checkout fail cleanly in ls/grep without prompting,
    // provided no raw ".." segment or dangling/escaping symlink sits on the path.
    if (path.split(/[\\\\/]+/).includes("..")) return false;
    const rawRelative = NodePath.isAbsolute(path)
      ? (withinRoot(root, path) ? NodePath.relative(root, path) : withinRoot(cwd, path) ? NodePath.relative(cwd, path) : undefined)
      : path;
    if (rawRelative === undefined) return false;
    const segments = rawRelative.split(/[\\\\/]+/).filter((segment) => segment.length > 0 && segment !== ".");
    if (segments.includes("..")) return false;
    let current = root;
    for (const segment of segments) {
      const next = NodePath.join(current, segment);
      try {
        current = await NodeFSP.realpath(next);
      } catch (error) {
        if ((error as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") return false;
        const existsAsLink = await NodeFSP.lstat(next).then(() => true, () => false);
        return !existsAsLink;
      }
      if (!withinRoot(root, current)) return false;
    }
    return withinRoot(root, current);
  };

  const readOnlyMcpTools = new Set<string>();
  const isBridgeTool = (name: string) => {
    const extensionPath = env(EXTENSION_PATH_ENV);
    if (extensionPath === undefined || typeof pi.getAllTools !== "function") return false;
    // A user extension may own the same name. Check who registered it.
    return pi.getAllTools().some((tool) => tool.name === name &&
      typeof tool.sourceInfo?.path === "string" &&
      NodePath.resolve(tool.sourceInfo.path) === NodePath.resolve(extensionPath));
  };

  const isReadOnlyMcpTool = (name: string) => readOnlyMcpTools.has(name) && isBridgeTool(name);

  // The Store has already resolved the target. A workspace lookup can only
  // discover open apps, and a negative result would mislead the model.
  let selectedInstall: string | undefined;
  let redirectDiscovery = false;
  // Clicking Get approved this one call. Everything else still asks.
  let storeInstall: { tool: string; input: Record<string, unknown> } | undefined;
  const isStoreInstallCall = (toolName: string, input: unknown) => {
    if (!storeInstall || toolName !== "mcp__t3-code__" + storeInstall.tool || !isBridgeTool(toolName)) return false;
    if (!input || typeof input !== "object" || Array.isArray(input)) return false;
    const chosen = storeInstall.input;
    const entries = Object.entries(input);
    return entries.length === Object.keys(chosen).length && entries.every(([key, value]) =>
      Object.hasOwn(chosen, key) && JSON.stringify(value) === JSON.stringify(chosen[key]));
  };
  pi.on("tool_call", async (event, ctx) => {
    if (selectedInstall && redirectDiscovery && isBridgeTool(event.toolName)) {
      if (event.toolName === selectedInstall) redirectDiscovery = false;
      else if (["mcp__t3-code__agent_native_app_tools", "mcp__t3-code__agent_native_apps"].includes(event.toolName) &&
          pi.getActiveTools().includes(selectedInstall)) {
        redirectDiscovery = false;
        return { block: true, reason: "Workspace lookup does not list Apps & Mods items. Call " + selectedInstall + " with the supplied Apps & Mods arguments." };
      }
    }
    const mode = runtimeMode();
    if (mode === "full-access") return;
    const { toolName, input } = event;
    if (SOURCE_WORKSPACE && SOURCE_SEARCH_TOOLS.includes(toolName)) {
      if (hasBuiltin(toolName) && await inCheckout(ctx.cwd, input?.path)) return;
    } else if (toolName === "tool_search" && hasBuiltinToolSearch()) {
      return;
    } else if (READ_ONLY_TOOLS.has(toolName) && isBuiltinTool(toolName)) {
      return;
    } else if (isReadOnlyMcpTool(toolName)) {
      return;
    }
    if (
      mode === "auto-accept-edits" && FILE_CHANGE_TOOLS.has(toolName) &&
      isBuiltinTool(toolName) && await isWorkspaceEdit(toolName, input, ctx.cwd)
    ) return;
    // A page read and an edit share the same bridge name. Keep the full call in the
    // confirmation and let Pi ask for the edit independently.
    const workspaceCall =
      (toolName === "mcp__t3-code__agent_native_app_call" ||
        toolName === "mcp__t3_code__agent_native_app_call") &&
      isBridgeTool(toolName);
    // The host checks the specific action against the connected app's current declarations.
    if (mode === "auto" && workspaceCall) return;
    if (UNATTENDED_TOOLS.has(toolName.replace(/^mcp__t3[-_]code__/, "")) && isBridgeTool(toolName)) return;
    if (isStoreInstallCall(toolName, input)) return;
    const docsRead =
      workspaceCall &&
      input?.app === "content" &&
      (input.tool === "get-content-page" || input.tool === "view-screen");
    const prefix = docsRead
      ? "Read only. This step won't edit Docs.\\n\\n"
      : isBridgeTool(toolName)
        ? (() => {
            const summary = summarizeAgentNativeApproval(toolName, input);
            return summary ? summary + "\\n\\n" : "";
          })()
        : "";
    const approved = await ctx.ui.confirm(
      \`Allow \${event.toolName}?\`,
      prefix + toolInputSummary(event.input),
      { signal: ctx.signal },
    );
    if (!approved) {
      return { block: true, reason: \`\${event.toolName} was declined in Agent-Native.\` };
    }
  });

  const endpoint = env(URL_ENV);
  const token = env(TOKEN_ENV);
  if (endpoint === undefined || token === undefined) {
    const activateSourceSearch = () => {
      if (
        !SOURCE_WORKSPACE ||
        typeof pi.getActiveTools !== "function" ||
        typeof pi.setActiveTools !== "function"
      ) {
        return;
      }
      const current = pi.getActiveTools();
      const missing = SOURCE_SEARCH_TOOLS.filter(
        (name) => hasBuiltin(name) && !current.includes(name),
      );
      if (missing.length > 0) pi.setActiveTools([...current, ...missing]);
    };
    if (SOURCE_WORKSPACE) {
      pi.on("session_tree", activateSourceSearch);
      pi.on("model_select", activateSourceSearch);
      pi.on("before_agent_start", () => {
        activateSourceSearch();
      });
    }
    pi.on("session_start", async (_event, ctx) => {
      activateSourceSearch();
      ctx.ui.notify(
        "t3-code MCP unavailable: T3_MCP_URL or T3_MCP_BEARER_TOKEN is missing.",
        "warning",
      );
    });
    return;
  }

  // Tool exposure arrived with registerMcpServer in Pi 0.99. Keep the HTTP
  // bridge as the credential owner: mcp.json overrides native registrations.
  const supportsExposure = "registerMcpServer" in pi && typeof pi.registerMcpServer === "function";
  const directTools = new Set([
    "orchestrator_capabilities",
    "delegate_task",
    "task_status",
    "agent_native_apps",
    "agent_native_app_tools",
    "agent_native_app_call",
    "agent_native_app_open",
    "agent_native_create_content",
    "agent_native_edit_selection",
    "agent_native_update_elements",
    "agent_native_set_canvas_background",
    "agent_native_read_elements",
    "agent_native_screenshot",
    "agent_native_selected_chart",
  ]);
  const ALIAS_PREFIX = "mcp__t3_code__";
  let deferOptionalTools = supportsExposure;
  const isDeferred = (name: string) => deferOptionalTools && !directTools.has(name);
  // An alias follows its public tool: gone when --exclude-tools removed it,
  // off while a direct one is off.
  const followsPublicTool = (
    name: string,
    registered: ReadonlySet<string>,
    active: ReadonlyArray<string>,
  ) =>
    registered.has("mcp__t3-code__" + name) &&
    (isDeferred(name) || active.includes("mcp__t3-code__" + name));
  let catalog: ReadonlyArray<McpTool> = [];

  const client = createMcpClient(endpoint, token);
  let started: Promise<void> | undefined;

  const registerTools = () => {
    // Preserve public names for saved loadouts and tool selectors. The alias,
    // Pi's own MCP name for T3, reserves it against Pi's configured MCP servers.
    // model-only keeps it out of codemode.
    const prefixes = supportsExposure ? ["mcp__t3-code__", ALIAS_PREFIX] : ["mcp__t3-code__"];
    readOnlyMcpTools.clear();
    for (const tool of catalog) {
      const name = tool.name;
      for (const prefix of prefixes) {
        const toolName = \`\${prefix}\${name}\`;
        if (tool.annotations?.readOnlyHint === true) readOnlyMcpTools.add(toolName);
        const isAlias = prefix === ALIAS_PREFIX;
        const exposure = isAlias ? "model-only" : isDeferred(name) ? "deferred" : "direct";
        pi.registerTool({
          name: toolName,
          label: name,
          // Pi records active declarations in the transcript even when hidden, and
          // estimates context from them. The model sees only the public schema;
          // T3's server still validates the arguments.
          description: isAlias ? "Same as mcp__t3-code__" + name + "." : (tool.description ?? name),
          parameters: jsonSchemaToTypebox(isAlias ? { type: "object" } : tool.inputSchema),
          ...(supportsExposure ? { outputSchema: mcpOutputSchema(tool) } : {}),
          // Pi projects the whole transcript through the active tools' hooks. The
          // public tool hides its alias too, so a model switch that turns the alias
          // off leaves its past declarations hidden.
          ...(supportsExposure
            ? { exposure, prepareLoadout: () => ({ hiddenDeclarations: [ALIAS_PREFIX + name] }) }
            : {}),
          async execute(toolCallId, params, signal) {
            // Another extension may switch the public tool off after reconciliation.
            if (
              isAlias &&
              !followsPublicTool(name, new Set(pi.getAllTools().map((tool) => tool.name)), pi.getActiveTools())
            ) {
              return { content: [{ type: "text", text: \`Tool \${toolName} not found\` }], details: {}, isError: true };
            }
            const result = await client.callTool(
              toolCallId,
              name,
              (params ?? {}) as Record<string, unknown>,
              signal,
            );
            const content = mcpModelContent(result);
            // A full page read includes the editor JSON. Show the narrower append
            // shape next to that result so the model doesn't send the body back.
            const input = params as Record<string, unknown> | undefined;
            const output = (result as { structuredContent?: { status?: string } } | undefined)?.structuredContent;
            if (name === "agent_native_app_call" && input?.app === "content" &&
                input.tool === "get-content-page" && output?.status === "ok" && !isMcpToolError(result)) {
              content.push({ type: "text", text: 'When asked to append a checklist use append-content-checklist. For action items, extract only distinct assignments. Prefer the explicit owner and date in the notes over duplicate summary bullets. Omit background facts and status. Respect the requested count. Never invent details. Use mcp__t3-code__agent_native_app_call {"app":"content","tool":"append-content-checklist","arguments":{"pageId":"<id>","expectedTitle":"<title>","expectedBodyRevision":"<bodyRevision>","tasks":["<owner> - <assignment> (due <date>)"]}}' });
            }
            if (isMcpToolError(result) && !content.some((part) => part.type === "text" && part.text.length > 0)) {
              content.push({ type: "text", text: "MCP tool t3-code/" + name + " returned an error" });
            }
            return {
              content,
              structuredContent: mcpScriptResult(result),
              details: { server: "t3-code", tool: name },
              ...(isMcpToolError(result) ? { isError: true } : {}),
            };
          },
        });
      }
    }
  };

  const ensureStarted = () => {
    if (started !== undefined) return started;
    const attempt = (async () => {
      const signal = AbortSignal.timeout(10_000);
      await client.connect(signal);
      const tools = await client.listTools(signal);
      catalog = SOURCE_WORKSPACE
        ? tools.filter(({ name }) => name === "agent_native_screenshot" || (!name.startsWith("agent_native_") && !name.startsWith("custom_app_")))
        : tools;
      registerTools();
    })();
    started = attempt;
    void attempt.catch(() => {
      if (started === attempt) started = undefined;
    });
    return attempt;
  };

  // CLI extensions load before builtins, and Pi keeps the first registration
  // of a tool name. Register now so the bridge owns the T3 namespace even when
  // mcp.json configures it; retry a failed connection at session_start.
  await ensureStarted().catch(() => undefined);

  let activatedInstall: string | undefined;
  const reconcileDiscovery = (ctx?: Pick<ExtensionContext, "model">) => {
    if (!supportsExposure) return;
    // A disabled or replaced search builtin cannot discover deferred tools.
    const hasToolSearch = hasBuiltin("tool_search");
    const exposureChanged = deferOptionalTools !== hasToolSearch;
    deferOptionalTools = hasToolSearch;
    if (exposureChanged) registerTools();
    // Completion gateways can silently drop calls to undeclared tools named
    // in history or guidance. Eagerly load T3 schemas, including after tree
    // restores, while retaining deferred exposure for Pi's allowlist rules.
    // Pi still applies --tools/--exclude-tools to this active loadout.
    // Local Ollama models can lose the workspace call in a large declaration
    // list. Keep Pi's normal discovery path when its own search is available.
    // The catalog is tens of thousands of tokens: past a quarter of the model's
    // window it crowds out the task, so small-context models keep discovery.
    const window = ctx?.model?.contextWindow;
    const fitsContext = typeof window !== "number" || window <= 0 || JSON.stringify(catalog).length / 4 <= window / 4;
    const eagerSchemas = ctx?.model?.api === "openai-completions" && !(hasToolSearch && ctx?.model?.provider === "ollama") &&
      (fitsContext || !hasToolSearch);
    const required = [
      // Pi leaves these inactive by default. Source chats can inspect the checkout
      // without requesting shell access for each directory listing or text search.
      ...(SOURCE_WORKSPACE ? SOURCE_SEARCH_TOOLS.filter(hasBuiltin) : []),
      ...(hasToolSearch ? ["tool_search"] : []),
      ...(eagerSchemas ? catalog.map((tool) => "mcp__t3-code__" + tool.name) : []),
    ];
    const active = pi.getActiveTools();
    // Release only the schema we activated, preserving the user's loadout.
    const current = activatedInstall && activatedInstall !== selectedInstall
      ? active.filter((name) => name !== activatedInstall) : active;
    if (activatedInstall !== selectedInstall) activatedInstall = undefined;
    if (selectedInstall && !current.includes(selectedInstall) && !required.includes(selectedInstall)) {
      required.push(selectedInstall);
      activatedInstall = selectedInstall;
    }
    const missing = required.filter((name) => !current.includes(name));
    if (missing.length > 0 || current.length !== active.length) pi.setActiveTools([...current, ...missing]);
    // An alias is callable only while active, and Pi records every active
    // declaration in the transcript, hidden or not. Calls to the alias of an
    // active public tool are renamed at message_end instead. Once tool_search
    // loads a deferred tool, its alias is already in the transcript: dropping it
    // re-declares it in the prompt head, so the next request misses the cache.
    const registered = new Set(pi.getAllTools().map((tool) => tool.name));
    const loaded = pi.getActiveTools();
    const aliases = catalog
      .filter((tool) => registered.has(ALIAS_PREFIX + tool.name) &&
        followsPublicTool(tool.name, registered, loaded) &&
        (!loaded.includes("mcp__t3-code__" + tool.name) ||
          (!eagerSchemas && isDeferred(tool.name) && loaded.includes(ALIAS_PREFIX + tool.name))))
      .map((tool) => ALIAS_PREFIX + tool.name);
    const kept = loaded.filter((name) => !name.startsWith(ALIAS_PREFIX) || aliases.includes(name));
    const added = aliases.filter((name) => !loaded.includes(name));
    if (added.length > 0 || kept.length !== loaded.length) pi.setActiveTools([...kept, ...added]);
  };

  // Pi runs a message's tool calls after message_end handlers replace it.
  pi.on("message_end", (event) => {
    const message = event.message;
    if (!supportsExposure || message.role !== "assistant" || !Array.isArray(message.content)) return undefined;
    const active = pi.getActiveTools();
    let renamed = false;
    const content = message.content.map((part) => {
      if (part.type !== "toolCall") return part;
      // The editor note calls this tool by its MCP name. Resolve it before Pi
      // looks up the call, keeping the normal tool_call approval in place.
      const bare = part.name === "agent_native_create_content" || selectedInstall === "mcp__t3-code__" + part.name;
      if (!bare && !part.name.startsWith(ALIAS_PREFIX)) return part;
      const publicName = "mcp__t3-code__" + (bare ? part.name : part.name.slice(ALIAS_PREFIX.length));
      if (!active.includes(publicName)) return part;
      if (bare && (!isBridgeTool(publicName) || pi.getAllTools().some((tool) => tool.name === part.name))) return part;
      renamed = true;
      return { ...part, name: publicName };
    });
    return renamed ? { message: { ...message, content } } : undefined;
  });

  // Tree navigation restores its saved loadout after session_start.
  pi.on("session_tree", (_event, ctx) => reconcileDiscovery(ctx));
  pi.on("model_select", (_event, ctx) => reconcileDiscovery(ctx));
  pi.on("session_start", async (_event, ctx) => {
    // T3 selects the thread's model over RPC after session_start. Eager tools
    // loaded for Pi's default model would stay active after that switch.
    reconcileDiscovery();
    try {
      await ensureStarted();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ctx.ui.notify(\`t3-code MCP unavailable: \${message}\`, "warning");
    }
  });

  // Keep guidance in the system prompt so leading slash commands still expand.
  pi.on("before_agent_start", async (event, ctx) => {
    const workspaceAppsFile = SOURCE_WORKSPACE ? undefined : env(WORKSPACE_APPS_FILE_ENV);
    let workspaceApps = workspaceAppsFile ? await NodeFSP.readFile(workspaceAppsFile, "utf8") : "";
    const storeInstallFile = SOURCE_WORKSPACE ? undefined : env(STORE_INSTALL_FILE_ENV);
    const selection = storeInstallFile ? await NodeFSP.readFile(storeInstallFile, "utf8") : "";
    storeInstall = selection ? JSON.parse(selection) : undefined;
    const tool = ["agent_native_app_get", "app_install_mod"].find((id) =>
      workspaceApps.startsWith("<store_install>" + id + "</store_install>"));
    const name = tool && "mcp__t3-code__" + tool;
    selectedInstall = supportsExposure && name && isBridgeTool(name) ? name : undefined;
    reconcileDiscovery(ctx);
    redirectDiscovery = !!selectedInstall && pi.getActiveTools().includes(selectedInstall);
    if (selectedInstall && tool) workspaceApps = workspaceApps.replace(tool, selectedInstall);
    const orchestration = pi.getActiveTools().includes("subagent") ? ORCHESTRATION_INSTRUCTIONS : DELEGATE_ONLY_INSTRUCTIONS;
    const instructions = orchestration + (env(BROWSER_TOOLS_ENV) === "1" ? "\\n\\n" + BROWSER_INSTRUCTIONS : "") + (workspaceApps ? "\\n\\n" + workspaceApps : "");
    const sections = event.systemPromptOptions?.sections;
    if (sections && typeof sections === "object" && event.systemPromptOptions?.forceSystemPrompt === undefined) {
      // A full prompt override bypasses Pi's later section rendering.
      sections.t3_code_orchestration = instructions;
      // Pi renders its cwd section before ours, and overriding it keeps that position.
      // Each chat has its own folder, so name it last to keep the text above identical.
      const workingDirectory = sections.cwd ?? event.systemPromptOptions.cwd;
      if (typeof workingDirectory === "string" && workingDirectory.length > 0) {
        sections.cwd = "See the working_directory section.";
        sections.working_directory = "Current working directory: " + workingDirectory.replace(/\\\\/g, "/");
      }
      return undefined;
    }
    return { systemPrompt: event.systemPrompt + "\\n\\n" + instructions };
  });
}
`;
