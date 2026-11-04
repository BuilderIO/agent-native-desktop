import { describe, expect, it } from "vite-plus/test";

import {
  callAppTool,
  describeApp,
  mcpUrlFor,
  pollDeviceAuthorization,
  startDeviceAuthorization,
} from "./AgentNativeAppClient.ts";

const MCP = "https://beta.slides.agent-native.com/mcp";

function fakeFetch(
  respond: (url: string, body: Record<string, unknown>) => Response,
): (input: string, init?: RequestInit) => Promise<Response> {
  return async (input, init) =>
    respond(input, init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {});
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("mcpUrlFor", () => {
  it("appends /mcp under the app's base path", () => {
    expect(mcpUrlFor("https://beta.slides.agent-native.com/")).toBe(MCP);
    expect(mcpUrlFor("https://labs.agent-native.com/mail-2")).toBe(
      "https://labs.agent-native.com/mail-2/mcp",
    );
  });
});

describe("device authorization", () => {
  it("refuses an approval page on another origin", async () => {
    const fetch = fakeFetch(() =>
      json({ device_code: "d", verification_uri_complete: "https://evil.test/mcp/connect?x=1" }),
    );
    await expect(startDeviceAuthorization(MCP, fetch)).rejects.toMatchObject({ kind: "protocol" });
  });

  it("turns an approved token into a bearer header, and a local owner header into headers", async () => {
    const token = await pollDeviceAuthorization(
      MCP,
      "d",
      fakeFetch(() => json({ status: "approved", token: "signed" })),
    );
    expect(token).toEqual({
      status: "approved",
      connection: { mcpUrl: MCP, headers: { Authorization: "Bearer signed" } },
    });
    const local = await pollDeviceAuthorization(
      MCP,
      "d",
      fakeFetch(() =>
        json({
          status: "approved",
          token: "",
          mcpServerEntry: { headers: { "X-Agent-Native-Owner-Email": "dev@local.test" } },
        }),
      ),
    );
    expect(local).toMatchObject({
      status: "approved",
      connection: { headers: { "X-Agent-Native-Owner-Email": "dev@local.test" } },
    });
  });

  it("does not report an approval that carries no credential as connected", async () => {
    const result = await pollDeviceAuthorization(
      MCP,
      "d",
      fakeFetch(() => json({ status: "approved", token: "" })),
    );
    expect(result.status).toBe("failed");
  });
});

describe("app calls", () => {
  const connection = { mcpUrl: MCP, headers: { Authorization: "Bearer t" } };

  it("reads a JSON-RPC reply sent as an event stream", async () => {
    const fetch = fakeFetch((_url, body) =>
      body.method === "initialize"
        ? new Response(
            `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { instructions: "Use create-deck." } })}\n\n`,
            { headers: { "content-type": "text/event-stream" } },
          )
        : json({ jsonrpc: "2.0", id: 2, result: { tools: [{ name: "create-deck" }, { bad: 1 }] } }),
    );
    expect(await describeApp(connection, fetch)).toEqual({
      instructions: "Use create-deck.",
      tools: [{ name: "create-deck" }],
    });
  });

  it("marks a revoked credential unauthorized and keeps tool errors as results", async () => {
    await expect(
      callAppTool(
        connection,
        "list-decks",
        {},
        fakeFetch(() => json({}, 401)),
      ),
    ).rejects.toMatchObject({ kind: "unauthorized" });
    const failed = await callAppTool(
      connection,
      "create-deck",
      { title: 1 },
      fakeFetch(() =>
        json({
          jsonrpc: "2.0",
          id: 1,
          result: { isError: true, content: [{ type: "text", text: "title: expected string" }] },
        }),
      ),
    );
    expect(failed).toEqual({ isError: true, text: "title: expected string" });
  });
});
