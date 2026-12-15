// Synthetic loopback proof only. This is not a real Builder authentication integration.
import * as NodePath from "node:path";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";

export default async function register(pi: any) {
  const cli = NodeURL.pathToFileURL(NodeFS.realpathSync(process.argv[1]));
  const manifest = NodeModule.findPackageJSON(cli);
  if (!manifest) throw new Error("Cannot locate the Pi CLI package");
  const { dependencies } = JSON.parse(NodeFS.readFileSync(manifest, "utf8"));
  const name = Object.keys(dependencies ?? {}).find((key) => key.endsWith("/pi-ai"));
  const aiManifest = name && NodeModule.findPackageJSON(name, cli);
  if (!aiManifest) throw new Error("Cannot locate the Pi CLI's pi-ai dependency");
  const ai = await import(
    NodeURL.pathToFileURL(NodePath.join(NodePath.dirname(aiManifest), "dist/index.js")).href
  );
  const baseUrl = process.env.T3_PROOF_GATEWAY_URL;
  if (baseUrl) validateOrigin(baseUrl);
  pi.registerProvider("builder-proof", {
    baseUrl: baseUrl ?? "http://127.0.0.1:1/",
    apiKey: "synthetic",
    api: "builder-jsonl-proof",
    models: [
      {
        id: "fixture",
        name: "Fixture",
        reasoning: true,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 32000,
        maxTokens: 4096,
      },
    ],
    streamSimple(model: any, context: any, options: any = {}) {
      const stream = ai.createAssistantMessageEventStream();
      const output: any = {
        role: "assistant",
        content: [],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "pending",
        timestamp: Date.now(),
      };
      (async () => {
        try {
          const transcript = ai.collapseSystemMessages(context);
          const messages = transcript.messages
            .filter((m: any) => m.role !== "system")
            .map((m: any) => {
              if (m.role === "user") return { role: "user", content: m.content };
              if (m.role === "toolResult")
                return {
                  role: "user",
                  content: [
                    {
                      type: "tool_result",
                      tool_use_id: m.toolCallId,
                      content: m.content,
                      is_error: m.isError,
                    },
                  ],
                };
              if (m.role !== "assistant") throw new Error("Unsupported transcript role");
              return {
                role: "assistant",
                content: m.content.map((part: any) => {
                  if (part.type === "text") return { type: "text", text: part.text };
                  if (part.type === "thinking" && part.thinkingSignature)
                    return {
                      type: "thinking",
                      thinking: part.thinking,
                      signature: part.thinkingSignature,
                    };
                  if (part.type === "toolCall")
                    return {
                      type: "tool_use",
                      id: part.id,
                      name: part.name,
                      input: part.arguments,
                    };
                  throw new Error(`Unsupported assistant block ${part.type}`);
                }),
              };
            });
          let payload: any = {
            model: model.id,
            messages,
            system: ai.getCurrentSystemPrompt(transcript.messages),
            tools: ai.getCurrentTools(transcript.messages).map((t: any) => ({
              name: t.name,
              description: t.description,
              input_schema: t.parameters,
            })),
            max_tokens: options.maxTokens ?? model.maxTokens,
          };
          payload = (await options.onPayload?.(payload, model)) ?? payload;
          const locatorPath = process.env.AN_BUILDER_CONFIG;
          const token = process.env.T3_MCP_BEARER_TOKEN;
          const locator = locatorPath
            ? JSON.parse(await NodeFSP.readFile(locatorPath, "utf8"))
            : null;
          const origin = locator ? locator.origin : baseUrl;
          if (!origin || (locator && (locator.version !== 1 || !token)))
            throw new Error("Gateway unavailable");
          validateOrigin(origin);
          const response = await fetch(new URL("/messages", origin), {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${locator ? token : "synthetic"}`,
            },
            body: JSON.stringify(payload),
            signal: options.signal,
          });
          await options.onResponse?.(
            { status: response.status, headers: Object.fromEntries(response.headers.entries()) },
            model,
          );
          if (!response.ok || !response.body) throw new Error(`Gateway HTTP ${response.status}`);
          stream.push({ type: "start", partial: output });
          let buffer = "",
            terminal = false,
            current: any = null;
          const close = () => {
            if (!current) return;
            const { kind, index, block } = current;
            if (kind === "text")
              stream.push({
                type: "text_end",
                contentIndex: index,
                content: block.text,
                partial: output,
              });
            if (kind === "thinking")
              stream.push({
                type: "thinking_end",
                contentIndex: index,
                content: block.thinking,
                partial: output,
              });
            current = null;
          };
          const event = async (line: string) => {
            if (terminal) throw new Error("Event after terminal stop");
            const e = JSON.parse(line);
            await options.onProviderStreamEvent?.(e, model);
            if (e.type === "heartbeat") return;
            if (
              e.type === "text-delta" ||
              e.type === "thinking-delta" ||
              e.type === "reasoning-delta"
            ) {
              const kind = e.type === "text-delta" ? "text" : "thinking";
              if (typeof e.text !== "string") throw new Error("Invalid delta");
              if (current?.kind !== kind) {
                close();
                const block =
                  kind === "text" ? { type: "text", text: "" } : { type: "thinking", thinking: "" };
                const index = output.content.push(block) - 1;
                current = { kind, index, block };
                stream.push({ type: `${kind}_start`, contentIndex: index, partial: output });
              }
              current.block[kind === "text" ? "text" : "thinking"] += e.text;
              if (e.signature) current.block.thinkingSignature = e.signature;
              stream.push({
                type: `${kind}_delta`,
                contentIndex: current.index,
                delta: e.text,
                partial: output,
              });
              return;
            }
            if (e.type === "tool-call-delta") return; // Complete tool-call is authoritative; no partial tool execution.
            if (e.type === "tool-call") {
              close();
              if (
                !e.id ||
                !e.name ||
                !e.input ||
                typeof e.input !== "object" ||
                Array.isArray(e.input)
              )
                throw new Error("Invalid tool call");
              const block = { type: "toolCall", id: e.id, name: e.name, arguments: e.input };
              const index = output.content.push(block) - 1;
              stream.push({ type: "toolcall_start", contentIndex: index, partial: output });
              stream.push({
                type: "toolcall_end",
                contentIndex: index,
                toolCall: block,
                partial: output,
              });
              return;
            }
            if (e.type === "usage") {
              for (const k of [
                "inputTokens",
                "outputTokens",
                "cacheInputTokens",
                "cacheCreatedTokens",
                "cacheCreated1hTokens",
              ])
                if (e[k] !== undefined && (!Number.isSafeInteger(e[k]) || e[k] < 0))
                  throw new Error("Invalid usage");
              const read = e.cacheInputTokens ?? 0,
                write = (e.cacheCreatedTokens ?? 0) + (e.cacheCreated1hTokens ?? 0),
                input = e.inputTokens ?? 0;
              if (input < read + write) throw new Error("Ambiguous gateway input usage");
              Object.assign(output.usage, {
                input: input - read - write,
                output: e.outputTokens ?? 0,
                cacheRead: read,
                cacheWrite: write,
                totalTokens: input + (e.outputTokens ?? 0),
              });
              return;
            }
            if (e.type === "stop") {
              close();
              terminal = true;
              if (
                e.reason === "error" ||
                e.reason === "invalid_request" ||
                e.reason === "rate_limited"
              )
                throw new Error(`Gateway ${e.reason}: ${e.error ?? e.message ?? "unknown"}`);
              const reason =
                e.reason === "tool_use"
                  ? "toolUse"
                  : e.reason === "max_tokens"
                    ? "length"
                    : e.reason === "end_turn"
                      ? "stop"
                      : null;
              if (!reason) throw new Error(`Unsupported stop reason ${e.reason}`);
              output.stopReason = reason;
              return;
            }
            throw new Error(`Unsupported gateway event ${e.type}`);
          };
          const decoder = new TextDecoder();
          for await (const chunk of response.body as any) {
            buffer += decoder.decode(chunk, { stream: true });
            let newline;
            while ((newline = buffer.indexOf("\n")) !== -1) {
              const line = buffer.slice(0, newline).trim();
              buffer = buffer.slice(newline + 1);
              if (line) await event(line);
            }
          }
          buffer += decoder.decode();
          if (buffer.trim()) await event(buffer.trim());
          if (!terminal) throw new Error("Gateway stream ended without stop");
          stream.push({ type: "done", reason: output.stopReason, message: output });
        } catch (error) {
          output.stopReason = options.signal?.aborted ? "aborted" : "error";
          output.errorMessage = error instanceof Error ? error.message : String(error);
          stream.push({ type: "error", reason: output.stopReason, error: output });
        } finally {
          stream.end();
        }
      })();
      return stream;
    },
  });
}

function validateOrigin(origin: string) {
  const url = new URL(origin);
  if (
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    !url.port ||
    url.pathname !== "/" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error("Gateway must be an explicit IPv4 loopback origin");
}
