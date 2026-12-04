import { describe, expect, it } from "vite-plus/test";

import {
  buildAgentNativeMcpSetupPrompt,
  DEFAULT_AGENT_NATIVE_MCP_URL,
  resolveAgentNativeMcpUrl,
} from "./connectAgent.logic";

describe("resolveAgentNativeMcpUrl", () => {
  it("falls back to the default Dispatch MCP URL when no hosted workspace is connected", () => {
    expect(resolveAgentNativeMcpUrl(undefined)).toBe(DEFAULT_AGENT_NATIVE_MCP_URL);
    expect(resolveAgentNativeMcpUrl([])).toBe(DEFAULT_AGENT_NATIVE_MCP_URL);
    expect(
      resolveAgentNativeMcpUrl([
        {
          connection: {
            authority: "http://127.0.0.1:8080",
            workspaceId: "local-1",
            kind: "local-private",
          },
        },
      ]),
    ).toBe(DEFAULT_AGENT_NATIVE_MCP_URL);
  });

  it("derives the MCP URL from the connected hosted workspace origin", () => {
    expect(
      resolveAgentNativeMcpUrl([
        {
          connection: {
            authority: "http://localhost:3000",
            workspaceId: "local-1",
            kind: "local-private",
          },
        },
        {
          connection: {
            authority: "https://workspace.agent-native.com/app/mail",
            workspaceId: "hosted-1",
            kind: "hosted",
          },
        },
      ]),
    ).toBe("https://workspace.agent-native.com/mcp");
  });

  it("normalizes bare hostnames and ignores invalid or non-https hosted authorities", () => {
    expect(
      resolveAgentNativeMcpUrl([
        {
          connection: {
            authority: "http://insecure.example.com",
            workspaceId: "hosted-insecure",
            kind: "hosted",
          },
        },
        {
          connection: {
            authority: "dispatch.agent-native.com",
            workspaceId: "hosted-bare",
            kind: "hosted",
          },
        },
      ]),
    ).toBe("https://dispatch.agent-native.com/mcp");
  });
});

describe("buildAgentNativeMcpSetupPrompt", () => {
  it("builds a clean Agent-Native setup prompt with the MCP URL and no Labs branding or em-dashes", () => {
    const prompt = buildAgentNativeMcpSetupPrompt("https://workspace.agent-native.com/mcp");
    expect(prompt).toContain("https://workspace.agent-native.com/mcp");
    expect(prompt).toContain("Agent-Native");
    expect(prompt).toContain("inline");
    expect(prompt).not.toMatch(/\blabs\b/i);
    expect(prompt).not.toContain("—");
  });

  it("falls back to the default MCP URL when given an empty string", () => {
    const prompt = buildAgentNativeMcpSetupPrompt("   ");
    expect(prompt).toContain(DEFAULT_AGENT_NATIVE_MCP_URL);
  });
});
