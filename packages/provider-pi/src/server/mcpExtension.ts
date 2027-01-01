// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch, t3code/no-global-process-runtime -- Pi runs this extension in its own Node process without Effect.
import {
  stripFrontmatter,
  type AgentToolResult,
  type CompactionResult,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { Type } from "typebox";
import { piMcpConfig } from "./mcpExtensionSource.ts";

const WORKSPACE_APPS_FILE_ENV = piMcpConfig.WORKSPACE_APPS_FILE_ENV;
const STORE_INSTALL_FILE_ENV = piMcpConfig.STORE_INSTALL_FILE_ENV;
const UNATTENDED_TOOLS = new Set(
  (env(piMcpConfig.UNATTENDED_TOOLS_ENV) ?? "").split(",").filter((name) => name.length > 0),
);
const EXTENSION_PATH_ENV = piMcpConfig.EXTENSION_PATH_ENV;
const SOURCE_WORKSPACE = env(piMcpConfig.SOURCE_WORKSPACE_ENV);
const ROLE = SOURCE_WORKSPACE
  ? piMcpConfig.PULL_REQUEST_LINKING_INSTRUCTIONS +
    "\n\nYou are editing the app source code already checked out in the current directory. " +
    "First read .agent-native-mod-guide.md for the editable folders and file types. " +
    (SOURCE_WORKSPACE === "t3" ? "Edit only apps/web/src/. " : "") +
    "Use local file tools to search for the relevant UI, read its implementation and edit the source here. Do not open a live app or change a document. Check the diff before reporting a change. Leave build, preview and saving the edition to Desktop."
  : piMcpConfig.ASSISTANT_INSTRUCTIONS;
const BROWSER_TOOLS_ENV = piMcpConfig.BROWSER_TOOLS_ENV;
const BROWSER_INSTRUCTIONS = piMcpConfig.BROWSER_INSTRUCTIONS;
const ORCHESTRATION_INSTRUCTIONS = piMcpConfig.ORCHESTRATION_INSTRUCTIONS + "\n\n" + ROLE;
const DELEGATE_ONLY_INSTRUCTIONS = piMcpConfig.DELEGATE_ONLY_INSTRUCTIONS + "\n\n" + ROLE;
const SERVICE_TIER_COMMAND = piMcpConfig.SERVICE_TIER_COMMAND;
const TOOL_CALL_ID_META_KEY = piMcpConfig.TOOL_CALL_ID_META_KEY;
const PREPARED_COMPACTION_COMMAND = piMcpConfig.PREPARED_COMPACTION_COMMAND;
const COMPACTION_POINT_COMMAND = piMcpConfig.COMPACTION_POINT_COMMAND;
const ANTHROPIC_FAST_MODE_MODELS = new Set<string>(piMcpConfig.ANTHROPIC_FAST_MODE_MODELS);
const PI_SKILL_MENTION_PATTERN = new RegExp(piMcpConfig.SKILL_MENTION_PATTERN, "gu");
const PI_SKILL_TRAILING_PUNCTUATION = new Set(piMcpConfig.SKILL_TRAILING_PUNCTUATION);
const PI_CURRENCY_NAME_PATTERN = /^[0-9][0-9_]*(?:[kKmMbBtT]|[eE][0-9]+)?$/;
const PROTOCOL = "2025-06-18";
const SOURCE_SEARCH_TOOLS = ["ls", "grep"];
const READ_ONLY_TOOLS = new Set(["read", "grep", "find", "ls"]);
const FILE_CHANGE_TOOLS = new Set<string>(piMcpConfig.FILE_CHANGE_TOOLS);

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
  const value = env(piMcpConfig.RUNTIME_MODE_ENV);
  return value === "approval-required" ||
    value === "auto-accept-edits" ||
    value === "auto" ||
    value === "full-access"
    ? value
    : "full-access";
}

function isInside(root: string, target: string): boolean {
  return (
    target.startsWith(root.endsWith(NodePath.sep) ? root : root + NodePath.sep) && target !== root
  );
}

// Pi's built-in edit/write normalize these forms before resolving against cwd.
// Leave Windows shell aliases, device paths, and ambiguous names for confirmation.
function resolveEditPath(input: string, cwd: string): string | undefined {
  let path = input.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, " ");
  if (path.startsWith("@")) path = path.slice(1);
  if (path === "~") path = NodeOS.homedir();
  else if (path.startsWith("~/") || (process.platform === "win32" && path.startsWith("~\\"))) {
    path = NodePath.join(NodeOS.homedir(), path.slice(2));
  }
  if (path.startsWith("file://")) path = NodeURL.fileURLToPath(path);
  if (path.length === 0 || path.includes("\0")) return;
  if (process.platform === "win32") {
    if (path.startsWith("/") || path.startsWith("\\") || /^[a-z]:(?![\\/])/i.test(path)) return;
    const segments = path.replace(/^[a-z]:/i, "").split(/[\\/]/);
    if (
      segments.some(
        (segment) =>
          segment !== "." &&
          segment !== ".." &&
          (/[. ]$/.test(segment) ||
            /[:<>"|?*]/.test(segment) ||
            /^(con|conin\$|conout\$|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(segment)),
      )
    )
      return;
  }
  return NodePath.resolve(cwd, path);
}

async function isWorkspaceEdit(toolName: string, input: unknown, cwd: string): Promise<boolean> {
  if (
    typeof input !== "object" ||
    input === null ||
    !("path" in input) ||
    typeof input.path !== "string" ||
    typeof cwd !== "string" ||
    !NodePath.isAbsolute(cwd)
  )
    return false;
  try {
    const launchCwd = process.cwd();
    const root = await NodeFSP.realpath(launchCwd);
    if (cwd !== launchCwd && (await NodeFSP.realpath(cwd)) !== root) return false;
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
      const exists = await NodeFSP.lstat(candidate).then(
        () => true,
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return false;
          throw error;
        },
      );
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
  return (
    text.slice(0, 4_000) +
    "\n... " +
    (text.length - 4_000) +
    " more characters not shown (sha256 " +
    hash +
    ")"
  );
}

function parseSseOrJson(body: string, contentType: string): JsonRpcResponse {
  if (contentType.includes("text/event-stream")) {
    for (const line of body.split("\n")) {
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
  const unsafe = Type.Unsafe;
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
      } else if (
        part?.type === "image" &&
        typeof part.data === "string" &&
        typeof part.mimeType === "string"
      ) {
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

function mcpScriptResult(result: JsonValue) {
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
    typeof result === "object" && result !== null && "isError" in result && result.isError === true
  );
}

function createMcpClient(endpoint: string, token: string) {
  let nextId = 1;
  let sessionId: string | undefined;

  const headers = (): Record<string, string> => {
    const next: Record<string, string> = {
      accept: "application/json, text/event-stream",
      authorization: token.startsWith("Bearer ") ? token : `Bearer ${token}`,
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
      ...(signal === undefined ? {} : { signal }),
    });
    const nextSession = response.headers.get("mcp-session-id");
    if (nextSession) sessionId = nextSession;
    const body = await response.text();
    if (!response.ok) {
      throw new Error(`MCP ${method} failed (${response.status}): ${body.slice(0, 400)}`);
    }
    if (body.length === 0) return undefined;
    const parsed = parseSseOrJson(body, response.headers.get("content-type") ?? "");
    if (parsed.error) {
      throw new Error(parsed.error.message ?? `MCP ${method} returned an error`);
    }
    return parsed.result;
  };

  const notify = async (method: string, params?: unknown, signal?: AbortSignal) => {
    await fetch(endpoint, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ jsonrpc: "2.0", method, params }),
      ...(signal === undefined ? {} : { signal }),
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
    if (
      ctx.isProjectTrusted() ||
      process.argv.some((arg) => arg === "--no-approve" || arg === "-na")
    )
      return;
    ctx.ui.notify(
      `Pi did not load project settings, extensions, skills, prompts, MCP servers or system prompt files for ${ctx.cwd} because the folder is not trusted. To load them, run the configured Pi binary there with the same PI_CODING_AGENT_DIR (if set), trust the folder or its parent with /trust, then start a new thread in that same worktree. To trust every project, add --approve to Pi's launch arguments in Agent-Native settings; to keep them off without this notice, add --no-approve.`,
      "warning",
    );
  });

  // Mentions in inline handoff history are history, not this turn's skill, and `$name` in code is a
  // variable. T3 parses the code, as start and end offsets after the history. Both are for the next
  // input only, and only if no other extension changed its length, or they could hide a skill.
  let inlineContext: { length: number; promptLength: number; code: number[] } | undefined;
  pi.registerCommand(piMcpConfig.INLINE_CONTEXT_COMMAND, {
    description: "Tell Agent-Native's skill loader which parts of the next prompt name no skill",
    handler: async (args) => {
      const [length = 0, promptLength = 0, ...code] = args.trim().split(" ").map(Number);
      inlineContext = { length, promptLength, code };
    },
  });

  // Keep skill chips in the request. Pi expands only one leading /skill:
  // command, so use its own frontmatter loader for every selected chip here.
  pi.on("input", async (event, ctx) => {
    const context = inlineContext?.promptLength === event.text.length ? inlineContext : undefined;
    inlineContext = undefined;
    const ownText = event.text.slice(context?.length ?? 0);
    const code = context?.code ?? [];
    if (!/\p{Sc}/u.test(ownText)) return;
    const commands = pi.getCommands().filter((command) => command.source === "skill");
    const nativeSkill = /^\/skill:([^ ]+)(?: |$)/.exec(event.text)?.[1];
    const seen = new Set<string>(nativeSkill === undefined ? [] : [nativeSkill]);
    const blocks: string[] = [];
    let passed = 0;
    for (const match of ownText.matchAll(PI_SKILL_MENTION_PATTERN)) {
      // Inside a range, an odd number of its sorted boundaries has passed.
      while (code[passed] !== undefined && code[passed]! <= match.index) passed++;
      if (passed % 2 === 1) continue;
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
          `<skill name="${name}" location="${path}">\nReferences are relative to ${NodePath.dirname(path)}.\n\n${body}\n</skill>`,
        );
      } catch {
        ctx.ui.notify(`Could not load skill ${name} from ${path}.`, "error");
      }
    }
    if (blocks.length === 0) return;
    return {
      action: "transform",
      text: event.text + "\n\n" + blocks.join("\n\n"),
      ...(event.images === undefined ? {} : { images: event.images }),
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
  const reportCompactionPoint = (
    model: ExtensionContext["model"],
    ctx: ExtensionContext,
    cleared = false,
  ) => {
    if (!reportsCompactionPoint) return;
    const settings = typeof pi.getSettings === "function" ? pi.getSettings() : undefined;
    const compaction = settings?.compaction ?? {};
    const key = model === undefined ? undefined : model.provider + "/" + model.id;
    const reserve =
      settings === undefined || key === undefined || compaction.enabled === false
        ? undefined
        : (compaction.modelOverrides?.[key]?.reserveTokens ??
          compaction.reserveTokens ??
          piMcpConfig.DEFAULT_COMPACTION_RESERVE_TOKENS);
    const tokens = reserve === undefined ? 0 : (model?.contextWindow ?? 0) - reserve;
    ctx.ui.setStatus(
      piMcpConfig.COMPACTION_POINT_STATUS,
      tokens > 0 || cleared
        ? JSON.stringify({ model: key, tokens, cleared: cleared || undefined })
        : undefined,
    );
  };
  pi.on("agent_start", (_event, ctx) => reportCompactionPoint(ctx.model, ctx));
  const invalidateCompaction = (model: ExtensionContext["model"], ctx: ExtensionContext) => {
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
      else ctx.ui.setStatus(piMcpConfig.COMPACTION_POINT_STATUS, undefined);
    },
  });

  // A compaction T3 ran on a copy of this session while it worked. Pi keeps every entry from
  // firstKeptEntryId on, so it is used only while the copy's cut and last entry are still on the
  // branch. A later context edit can replace or remove a message the summary already covers.
  type PreparedCompaction = CompactionResult & {
    sessionFile: string;
    model: string;
    leafId: string;
    estimatedTokensAfter: number;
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
    if (
      entries
        .slice(leaf + 1)
        .some((entry) => entry.type === "compaction" || entry.type === "context_edit")
    )
      return;
    // Everything since the cut stays, so skip a copy that would leave Pi over its compaction point.
    const after =
      prepared.estimatedTokensAfter +
      Math.max(0, event.preparation.tokensBefore - prepared.tokensBefore);
    const contextWindow = ctx.model?.contextWindow;
    const reserve = event.preparation.settings?.reserveTokens;
    if (!Number.isFinite(reserve) || reserve < 0) return;
    // Written so a missing or non-numeric value never counts as fitting.
    const point = (contextWindow ?? Number.NaN) - reserve;
    const room =
      event.reason === "threshold"
        ? Math.min(event.preparation.settings.keepRecentTokens ?? 0, point / 10)
        : 0;
    if (!(after < point - room)) return;
    return {
      compaction: {
        summary: prepared.summary,
        firstKeptEntryId: prepared.firstKeptEntryId,
        tokensBefore: event.preparation.tokensBefore,
        ...(prepared.usage === undefined ? {} : { usage: prepared.usage }),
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
    if (
      startsWith([0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) ||
      startsWith([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
    )
      return "image/gif";
    if (startsWith([0x52, 0x49, 0x46, 0x46]) && startsWith([0x57, 0x45, 0x42, 0x50], 8))
      return "image/webp";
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
    // Pi reuses the previous request's token count even after a fork changes the
    // prompt. Until Pi accounts for that difference, cap output so OpenRouter
    // doesn't reject the request for exceeding the context window.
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
    // Anthropic's fast mode is the `speed` field; its `service_tier` means Priority Tier.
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

  // Only Pi's own search is known to be read-only. An extension that replaces
  // it keeps the name, and cannot discover deferred tools either.
  // OmO reports Pi's builtin search with angle brackets around the same path.
  const hasBuiltin = (name: string) => {
    const path = "builtin:" + (name === "tool_search" ? "tool-search" : name);
    return (
      typeof pi.getAllTools === "function" &&
      pi
        .getAllTools()
        .some(
          (tool) =>
            tool.name === name &&
            (tool.sourceInfo?.path === path || tool.sourceInfo?.path === "<" + path + ">"),
        )
    );
  };
  const BUILTIN_TOOL_SEARCH_PATHS = new Set(["builtin:tool-search", "<builtin:tool-search>"]);
  const hasBuiltinToolSearch = () =>
    typeof pi.getAllTools === "function" &&
    pi
      .getAllTools()
      .some(
        (tool) =>
          tool.name === "tool_search" && BUILTIN_TOOL_SEARCH_PATHS.has(tool.sourceInfo?.path ?? ""),
      );
  const isBuiltinTool = (name: string) =>
    (pi.getAllTools?.() ?? []).some(
      (tool) =>
        tool.name === name &&
        tool.sourceInfo?.source === "builtin" &&
        (tool.sourceInfo.path === "builtin:" + name ||
          tool.sourceInfo.path === "<builtin:" + name + ">"),
    );

  const withinRoot = (root: string, candidate: string) => {
    const relative = NodePath.relative(root, candidate);
    return (
      !NodePath.isAbsolute(relative) &&
      relative !== ".." &&
      !relative.startsWith(".." + NodePath.sep)
    );
  };

  const inCheckout = async (cwd: string, path: unknown = ".") => {
    // Pi expands special paths before searching. Ask for approval when we cannot
    // establish the same local target, including symlinks leaving the checkout.
    if (typeof path !== "string" || /^(?:@|~|file:)/.test(path) || /[^\S ]/.test(path))
      return false;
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
    if (path.split(/[\\/]+/).includes("..")) return false;
    const rawRelative = NodePath.isAbsolute(path)
      ? withinRoot(root, path)
        ? NodePath.relative(root, path)
        : withinRoot(cwd, path)
          ? NodePath.relative(cwd, path)
          : undefined
      : path;
    if (rawRelative === undefined) return false;
    const segments = rawRelative
      .split(/[\\/]+/)
      .filter((segment) => segment.length > 0 && segment !== ".");
    if (segments.includes("..")) return false;
    let current = root;
    for (const segment of segments) {
      const next = NodePath.join(current, segment);
      try {
        current = await NodeFSP.realpath(next);
      } catch (error) {
        if ((error as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") return false;
        const existsAsLink = await NodeFSP.lstat(next).then(
          () => true,
          () => false,
        );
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
    return pi
      .getAllTools()
      .some(
        (tool) =>
          tool.name === name &&
          typeof tool.sourceInfo?.path === "string" &&
          NodePath.resolve(tool.sourceInfo.path) === NodePath.resolve(extensionPath),
      );
  };

  const isReadOnlyMcpTool = (name: string) => readOnlyMcpTools.has(name) && isBridgeTool(name);

  // The Store has already resolved the target. A workspace lookup can only
  // discover open apps, and a negative result would mislead the model.
  let selectedInstall: string | undefined;
  let redirectDiscovery = false;
  // Clicking Get approved this one call. Everything else still asks.
  let storeInstall: { tool: string; input: Record<string, unknown> } | undefined;
  const isStoreInstallCall = (toolName: string, input: unknown) => {
    if (
      !storeInstall ||
      toolName !== "mcp__t3-code__" + storeInstall.tool ||
      !isBridgeTool(toolName)
    )
      return false;
    if (!input || typeof input !== "object" || Array.isArray(input)) return false;
    const chosen = storeInstall.input;
    const entries = Object.entries(input);
    return (
      entries.length === Object.keys(chosen).length &&
      entries.every(
        ([key, value]) =>
          Object.hasOwn(chosen, key) && JSON.stringify(value) === JSON.stringify(chosen[key]),
      )
    );
  };
  pi.on("tool_call", async (event, ctx) => {
    if (selectedInstall && redirectDiscovery && isBridgeTool(event.toolName)) {
      if (event.toolName === selectedInstall) redirectDiscovery = false;
      else if (
        ["mcp__t3-code__agent_native_app_tools", "mcp__t3-code__agent_native_apps"].includes(
          event.toolName,
        ) &&
        pi.getActiveTools().includes(selectedInstall)
      ) {
        redirectDiscovery = false;
        return {
          block: true,
          reason:
            "Workspace lookup does not list Apps & Mods items. Call " +
            selectedInstall +
            " with the supplied Apps & Mods arguments.",
        };
      }
    }
    const mode = runtimeMode();
    if (mode === "full-access") return;
    const { toolName, input } = event;
    if (SOURCE_WORKSPACE && SOURCE_SEARCH_TOOLS.includes(toolName)) {
      if (
        hasBuiltin(toolName) &&
        (await inCheckout(ctx.cwd, "path" in input ? input.path : undefined))
      )
        return;
    } else if (toolName === "tool_search" && hasBuiltinToolSearch()) {
      return;
    } else if (READ_ONLY_TOOLS.has(toolName) && isBuiltinTool(toolName)) {
      return;
    } else if (isReadOnlyMcpTool(toolName)) {
      return;
    }
    if (
      mode === "auto-accept-edits" &&
      FILE_CHANGE_TOOLS.has(toolName) &&
      isBuiltinTool(toolName) &&
      (await isWorkspaceEdit(toolName, input, ctx.cwd))
    )
      return;
    // A page read and an edit share the same bridge name. Keep the full call in the
    // confirmation and let Pi ask for the edit independently.
    const workspaceCall =
      (toolName === "mcp__t3-code__agent_native_app_call" ||
        toolName === "mcp__t3_code__agent_native_app_call") &&
      isBridgeTool(toolName);
    // The host checks the specific action against the connected app's current declarations.
    if (mode === "auto" && workspaceCall) return;
    if (UNATTENDED_TOOLS.has(toolName.replace(/^mcp__t3[-_]code__/, "")) && isBridgeTool(toolName))
      return;
    if (isStoreInstallCall(toolName, input)) return;
    const docsRead =
      workspaceCall &&
      input?.app === "content" &&
      (input.tool === "get-content-page" || input.tool === "view-screen");
    const text = toolInputSummary(input);
    const approved = await ctx.ui.confirm(
      `Allow ${toolName}?`,
      // The host words a question about its own tools. A user extension may own the same name.
      isBridgeTool(toolName)
        ? piMcpConfig.OWN_CALL_PREFIX +
            JSON.stringify({
              tool: toolName.replace(/^mcp__t3[-_]code__/, ""),
              input,
              text,
              docsRead,
            })
        : text,
      ctx.signal === undefined ? {} : { signal: ctx.signal },
    );
    if (!approved) {
      return { block: true, reason: `${event.toolName} was declined in Agent-Native.` };
    }
  });

  const endpoint = env(piMcpConfig.URL_ENV);
  const token = env(piMcpConfig.TOKEN_ENV);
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
    "agent_native_solid_model",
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
        const toolName = `${prefix}${name}`;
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
          async execute(toolCallId, params, signal): Promise<AgentToolResult<unknown>> {
            // Another extension may switch the public tool off after reconciliation.
            if (
              isAlias &&
              !followsPublicTool(
                name,
                new Set(pi.getAllTools().map((tool) => tool.name)),
                pi.getActiveTools(),
              )
            ) {
              return {
                content: [{ type: "text", text: `Tool ${toolName} not found` }],
                details: {},
                isError: true,
              };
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
            const output = (result as { structuredContent?: { status?: string } } | undefined)
              ?.structuredContent;
            if (
              name === "agent_native_app_call" &&
              input?.app === "content" &&
              input.tool === "get-content-page" &&
              output?.status === "ok" &&
              !isMcpToolError(result)
            ) {
              content.push({
                type: "text",
                text: 'When asked to append a checklist use append-content-checklist. For action items, extract only distinct assignments. Prefer the explicit owner and date in the notes over duplicate summary bullets. Omit background facts and status. Respect the requested count. Never invent details. Use mcp__t3-code__agent_native_app_call {"app":"content","tool":"append-content-checklist","arguments":{"pageId":"<id>","expectedTitle":"<title>","expectedBodyRevision":"<bodyRevision>","tasks":["<owner> - <assignment> (due <date>)"]}}',
              });
            }
            if (
              isMcpToolError(result) &&
              !content.some((part) => part.type === "text" && part.text.length > 0)
            ) {
              content.push({
                type: "text",
                text: "MCP tool t3-code/" + name + " returned an error",
              });
            }
            return {
              content,
              ...(result === undefined ? {} : { structuredContent: mcpScriptResult(result) }),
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
        ? tools.filter(
            ({ name }) =>
              name === "agent_native_screenshot" ||
              (!name.startsWith("agent_native_") && !name.startsWith("custom_app_")),
          )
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
    // Some gateways discard calls to undeclared tools. Load schemas eagerly only when
    // they fit, so small models keep room for the task and can still discover tools.
    const window = ctx?.model?.contextWindow;
    const fitsContext =
      typeof window !== "number" || window <= 0 || JSON.stringify(catalog).length / 4 <= window / 4;
    const eagerSchemas =
      ctx?.model?.api === "openai-completions" &&
      !(hasToolSearch && ctx?.model?.provider === "ollama") &&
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
    const current =
      activatedInstall && activatedInstall !== selectedInstall
        ? active.filter((name) => name !== activatedInstall)
        : active;
    if (activatedInstall !== selectedInstall) activatedInstall = undefined;
    if (
      selectedInstall &&
      !current.includes(selectedInstall) &&
      !required.includes(selectedInstall)
    ) {
      required.push(selectedInstall);
      activatedInstall = selectedInstall;
    }
    const missing = required.filter((name) => !current.includes(name));
    if (missing.length > 0 || current.length !== active.length)
      pi.setActiveTools([...current, ...missing]);
    // Pi stores active aliases in the transcript. Dropping a loaded alias re-declares
    // it in the prompt header and loses the cache on the next request.
    const registered = new Set(pi.getAllTools().map((tool) => tool.name));
    const loaded = pi.getActiveTools();
    const aliases = catalog
      .filter(
        (tool) =>
          registered.has(ALIAS_PREFIX + tool.name) &&
          followsPublicTool(tool.name, registered, loaded) &&
          (!loaded.includes("mcp__t3-code__" + tool.name) ||
            (!eagerSchemas && isDeferred(tool.name) && loaded.includes(ALIAS_PREFIX + tool.name))),
      )
      .map((tool) => ALIAS_PREFIX + tool.name);
    const kept = loaded.filter((name) => !name.startsWith(ALIAS_PREFIX) || aliases.includes(name));
    const added = aliases.filter((name) => !loaded.includes(name));
    if (added.length > 0 || kept.length !== loaded.length) pi.setActiveTools([...kept, ...added]);
  };

  // Pi runs a message's tool calls after message_end handlers replace it.
  pi.on("message_end", (event) => {
    const message = event.message;
    if (!supportsExposure || message.role !== "assistant" || !Array.isArray(message.content))
      return undefined;
    const active = pi.getActiveTools();
    let renamed = false;
    const content = message.content.map((part) => {
      if (part.type !== "toolCall") return part;
      // The editor note calls this tool by its MCP name. Resolve it before Pi
      // looks up the call, keeping the normal tool_call approval in place.
      const bare =
        part.name === "agent_native_create_content" ||
        selectedInstall === "mcp__t3-code__" + part.name;
      if (!bare && !part.name.startsWith(ALIAS_PREFIX)) return part;
      const publicName =
        "mcp__t3-code__" + (bare ? part.name : part.name.slice(ALIAS_PREFIX.length));
      if (!active.includes(publicName)) return part;
      if (
        bare &&
        (!isBridgeTool(publicName) || pi.getAllTools().some((tool) => tool.name === part.name))
      )
        return part;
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
      ctx.ui.notify(`t3-code MCP unavailable: ${message}`, "warning");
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
      workspaceApps.startsWith("<store_install>" + id + "</store_install>"),
    );
    const name = tool && "mcp__t3-code__" + tool;
    selectedInstall = supportsExposure && name && isBridgeTool(name) ? name : undefined;
    reconcileDiscovery(ctx);
    redirectDiscovery = !!selectedInstall && pi.getActiveTools().includes(selectedInstall);
    if (selectedInstall && tool) workspaceApps = workspaceApps.replace(tool, selectedInstall);
    const orchestration = pi.getActiveTools().includes("subagent")
      ? ORCHESTRATION_INSTRUCTIONS
      : DELEGATE_ONLY_INSTRUCTIONS;
    const instructions =
      orchestration +
      (env(BROWSER_TOOLS_ENV) === "1" ? "\n\n" + BROWSER_INSTRUCTIONS : "") +
      (workspaceApps ? "\n\n" + workspaceApps : "");
    const sections = event.systemPromptOptions?.sections;
    if (
      sections &&
      typeof sections === "object" &&
      event.systemPromptOptions?.forceSystemPrompt === undefined
    ) {
      // A full prompt override bypasses Pi's later section rendering.
      sections.t3_code_orchestration = instructions;
      // Pi renders its cwd section before ours, and overriding it keeps that position.
      // Each chat has its own folder, so name it last to keep the text above identical.
      const workingDirectory = sections.cwd ?? event.systemPromptOptions.cwd;
      if (typeof workingDirectory === "string" && workingDirectory.length > 0) {
        sections.cwd = "See the working_directory section.";
        sections.working_directory =
          "Current working directory: " + workingDirectory.replace(/\\/g, "/");
      }
      return undefined;
    }
    return { systemPrompt: event.systemPrompt + "\n\n" + instructions };
  });
}
