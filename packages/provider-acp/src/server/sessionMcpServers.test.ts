import { describe, expect, it } from "@effect/vitest";

import { selectSessionMcpServers } from "./sessionMcpServers.ts";

const stdio = [{ name: "t3-code", command: "node", args: [], env: [] }];
const http = [{ type: "http" as const, name: "t3-code", url: "http://127.0.0.1/mcp", headers: [] }];
const acp = [{ type: "acp" as const, name: "t3-code", serverId: "t3-code" }];
const choices = { acp, http, stdio, httpUnadvertised: false };

describe("selectSessionMcpServers", () => {
  it("sends the transport the agent advertises", () => {
    expect(
      selectSessionMcpServers({ ...choices, capabilities: { mcpCapabilities: { http: true } } }),
    ).toBe(http);
    expect(
      selectSessionMcpServers({ ...choices, capabilities: { mcpCapabilities: { acp: true } } }),
    ).toBe(acp);
  });

  it("falls back to stdio when nothing is advertised", () => {
    expect(selectSessionMcpServers({ ...choices, capabilities: {} })).toBe(stdio);
    expect(selectSessionMcpServers({ ...choices, capabilities: undefined })).toBe(stdio);
  });

  it("sends HTTP to an agent known to take it without advertising it", () => {
    expect(selectSessionMcpServers({ ...choices, capabilities: {}, httpUnadvertised: true })).toBe(
      http,
    );
  });

  it("keeps stdio when there are no HTTP servers to send", () => {
    expect(
      selectSessionMcpServers({ ...choices, http: [], capabilities: {}, httpUnadvertised: true }),
    ).toBe(stdio);
  });
});
