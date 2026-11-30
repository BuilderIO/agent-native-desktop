// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - A loopback MCP server and a child process, both outside the Effect runtime so a hung Hermes can be killed.
/**
 * What an updated Hermes has to still do before the Agent keeps running on it: answer a prompt,
 * call a tool over MCP, and hand back a card the app accepts. The tool is a stand-in for
 * `t3_share_with_user` served from loopback, so the smoke touches no feed, alert or bot thread; it
 * checks the parts an update can break, the ACP exchange, MCP tool calls and the card's shape.
 */
import { ProactiveCard } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

import { checkHermesEngine } from "./hermesEngine.ts";

export type HermesSmokeResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly detail: string };

export interface HermesSmokeOptions {
  readonly command: string;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  /** The ACP model id the Agent runs on, so the smoke exercises the same route. */
  readonly model?: string;
  readonly timeoutMs?: number;
}

const TOOL_NAME = "t3_share_with_user";
const SMOKE_PROMPT = `Use the ${TOOL_NAME} tool (an MCP tool: find it with tool_search if it is not listed) exactly once with kind "note", title "Smoke check", summary "Hermes can share a card.", urgency "normal". Then reply with the single word DONE.`;

const TOOL_DEFINITION = {
  name: TOOL_NAME,
  description: "Share a card with the person.",
  inputSchema: {
    type: "object",
    properties: {
      kind: {
        type: "string",
        enum: ["note", "calendar_glance", "mail_digest", "app_view", "slack_watch"],
      },
      title: { type: "string" },
      summary: { type: "string" },
      urgency: { type: "string", enum: ["normal", "time_sensitive"] },
    },
    required: ["kind", "title", "summary", "urgency"],
  },
};

const decodeCard = Schema.decodeUnknownOption(ProactiveCard);

interface RpcRequest {
  readonly id?: number | string;
  readonly method?: string;
  readonly params?: { readonly protocolVersion?: string; readonly arguments?: unknown };
}

interface SmokeMcpServer {
  readonly url: string;
  /** Arguments of every `tools/call` the server received. */
  readonly calls: unknown[];
  readonly close: () => Promise<void>;
}

async function startSmokeMcpServer(): Promise<SmokeMcpServer> {
  const calls: unknown[] = [];
  const sockets = new Set<NodeNet.Socket>();
  const server = NodeHttp.createServer((request, response) => {
    if (request.method !== "POST") {
      response.writeHead(405).end();
      return;
    }
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      let message: RpcRequest;
      try {
        message = JSON.parse(Buffer.concat(chunks).toString("utf8")) as RpcRequest;
      } catch {
        response.writeHead(400).end();
        return;
      }
      const reply = (result: unknown) => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
      };
      switch (message.method) {
        case "initialize":
          return reply({
            protocolVersion: message.params?.protocolVersion ?? "2025-03-26",
            capabilities: { tools: {} },
            serverInfo: { name: "hermes-smoke", version: "1" },
          });
        case "tools/list":
          return reply({ tools: [TOOL_DEFINITION] });
        case "tools/call":
          calls.push(message.params?.arguments);
          return reply({ content: [{ type: "text", text: '{"status":"delivered"}' }] });
        case "ping":
          return reply({});
        default:
          // Notifications carry no id and expect no body.
          if (message.id === undefined) {
            response.writeHead(202).end();
            return;
          }
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: message.id,
              error: { code: -32601, message: "method not found" },
            }),
          );
      }
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as NodeNet.AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    calls,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

/** Runs one real Hermes turn that has to call the stand-in card tool. Never rejects. */
export async function runHermesSmoke(options: HermesSmokeOptions): Promise<HermesSmokeResult> {
  let mcp: SmokeMcpServer;
  try {
    mcp = await startSmokeMcpServer();
  } catch (error) {
    return {
      ok: false,
      detail: `Could not start the smoke tool server: ${(error as Error).message}`,
    };
  }
  try {
    const engine = await checkHermesEngine({
      command: options.command,
      cwd: options.cwd,
      env: options.env,
      prompt: SMOKE_PROMPT,
      mcpServers: [{ type: "http", name: "smoke", url: mcp.url, headers: [] }],
      ...(options.model === undefined ? {} : { model: options.model }),
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    });
    if (engine.state !== "replying") {
      return { ok: false, detail: `No reply: ${engine.detail}` };
    }
    if (engine.toolCalls === 0 || mcp.calls.length === 0) {
      return { ok: false, detail: "Hermes replied but did not call the card tool." };
    }
    if (decodeCard(mcp.calls[0])._tag === "None") {
      return { ok: false, detail: "Hermes called the card tool with a card the app rejects." };
    }
    return { ok: true };
  } finally {
    await mcp.close();
  }
}
