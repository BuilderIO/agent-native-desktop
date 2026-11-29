// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - A one-shot ACP exchange with a child process, run outside the Effect runtime so its timeout can kill the child.
/**
 * Asks Hermes for a real reply over ACP. Hermes installs and starts without any model provider,
 * and then answers every prompt with a warning and a failed turn, so "installed" and "ready" say
 * nothing about whether the Agent can run on it. Only a reply counts.
 */
import * as NodeChildProcess from "node:child_process";

export type HermesEngine =
  /** A prompt got a reply: Hermes can run the Agent. `toolCalls` counts the tools it ran on the way. */
  | { readonly state: "replying"; readonly reply: string; readonly toolCalls: number }
  /** Hermes started but has no model provider connected. */
  | { readonly state: "needsProvider"; readonly detail: string }
  /** Hermes could not be started or the exchange failed for another reason. */
  | { readonly state: "failing"; readonly detail: string };

const NO_PROVIDER_PATTERN = /not connected to any ai provider/i;
const PROBE_PROMPT = "Reply with exactly: OK";
const DETAIL_LIMIT = 200;

interface JsonRpcMessage {
  readonly id?: number;
  readonly method?: string;
  readonly result?: { readonly sessionId?: string };
  readonly error?: { readonly message?: string };
  readonly params?: {
    readonly update?: {
      readonly sessionUpdate?: string;
      readonly content?: { readonly text?: string };
    };
  };
}

export interface HermesEngineCheckOptions {
  readonly command: string;
  readonly args?: ReadonlyArray<string>;
  readonly cwd: string;
  readonly env?: NodeJS.ProcessEnv;
  /** An ACP model id to switch the session to before the prompt, as the model picker does. */
  readonly model?: string;
  /** Replaces the plain "reply OK" prompt, for a check that also needs Hermes to use a tool. */
  readonly prompt?: string;
  /** ACP MCP server descriptors the session starts with. */
  readonly mcpServers?: ReadonlyArray<unknown>;
  readonly timeoutMs?: number;
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, DETAIL_LIMIT);

/** Starts `hermes acp`, sends one prompt and classifies the outcome. Never rejects. */
export function checkHermesEngine(options: HermesEngineCheckOptions): Promise<HermesEngine> {
  return new Promise((resolve) => {
    let settled = false;
    let buffer = "";
    let nextId = 1;
    const requests = new Map<number, string>();
    const messageText: string[] = [];
    let toolCalls = 0;
    const stderr: string[] = [];

    const child = NodeChildProcess.spawn(options.command, [...(options.args ?? ["acp"])], {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const finish = (engine: HermesEngine) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      resolve(engine);
    };
    const failing = (reason: string) => finish({ state: "failing", detail: oneLine(reason) });
    const timer = setTimeout(
      () => failing("Hermes did not answer in time."),
      options.timeoutMs ?? 90_000,
    );

    const request = (method: string, params: unknown) => {
      const id = nextId++;
      requests.set(id, method);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    };

    let sessionIdInUse: string | undefined;
    const sendProbePrompt = (sessionId: string) =>
      request("session/prompt", {
        sessionId,
        prompt: [{ type: "text", text: options.prompt ?? PROBE_PROMPT }],
      });

    const onResponse = (message: JsonRpcMessage, method: string) => {
      if (method === "initialize") {
        if (message.error !== undefined)
          return failing(message.error.message ?? "initialize failed");
        return request("session/new", { cwd: options.cwd, mcpServers: options.mcpServers ?? [] });
      }
      if (method === "session/new") {
        const sessionId = message.result?.sessionId;
        if (message.error !== undefined || sessionId === undefined) {
          return failing(message.error?.message ?? "Hermes did not start a session.");
        }
        sessionIdInUse = sessionId;
        return options.model === undefined
          ? sendProbePrompt(sessionId)
          : request("session/set_model", { sessionId, modelId: options.model });
      }
      if (method === "session/set_model") {
        if (message.error !== undefined || sessionIdInUse === undefined) {
          return failing(message.error?.message ?? "Hermes did not switch models.");
        }
        return sendProbePrompt(sessionIdInUse);
      }
      const text = messageText.join("");
      if (NO_PROVIDER_PATTERN.test(text))
        return finish({ state: "needsProvider", detail: oneLine(text) });
      if (message.error !== undefined) {
        return failing(text !== "" ? text : (message.error.message ?? "The prompt failed."));
      }
      return text.trim() === ""
        ? failing("Hermes ended the turn without a reply.")
        : finish({ state: "replying", reply: text.trim(), toolCalls });
    };

    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
        const line = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        if (line === "") continue;
        let message: JsonRpcMessage;
        try {
          message = JSON.parse(line) as JsonRpcMessage;
        } catch {
          continue;
        }
        if (message.method === "session/update") {
          const update = message.params?.update;
          if (update?.sessionUpdate === "tool_call") toolCalls += 1;
          if (
            update?.sessionUpdate === "agent_message_chunk" &&
            update.content?.text !== undefined
          ) {
            messageText.push(update.content.text);
          }
        } else if (message.id !== undefined && message.method === undefined) {
          const method = requests.get(message.id);
          if (method !== undefined) onResponse(message, method);
        } else if (message.id !== undefined && message.method !== undefined) {
          // Permission or file requests from the agent: this probe grants nothing.
          child.stdin.write(
            `${JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "not supported" } })}\n`,
          );
        }
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 20) stderr.push(chunk.toString("utf8"));
    });
    child.on("error", (error) => failing(error.message));
    child.on("exit", (code) => {
      failing(
        stderr.length > 0 ? (stderr.at(-1) ?? "") : `Hermes exited with code ${code ?? "unknown"}.`,
      );
    });

    request("initialize", { protocolVersion: 1, clientCapabilities: {} });
  });
}
