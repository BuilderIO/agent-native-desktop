import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { type ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";
import { extractClaudeStreamDelta } from "../textGeneration/ClaudeTerminalAssist.ts";
import { extractCodexStreamText } from "../textGeneration/CodexTerminalAssist.ts";
import {
  buildTerminalAssistUserPrompt,
  parseTerminalAssistOutput,
} from "../textGeneration/TerminalAssistPrompt.ts";
import { summarizeTerminalAssistProviders } from "./http.ts";

function makeProvider(
  driver: "claudeAgent" | "codex",
  instanceId: string,
  authenticated: boolean,
  slug: string,
): ServerProvider {
  return {
    instanceId: instanceId as ServerProvider["instanceId"],
    driver: ProviderDriverKind.make(driver),
    displayName: driver === "claudeAgent" ? "Claude" : "ChatGPT",
    enabled: true,
    installed: true,
    status: authenticated ? "ready" : "warning",
    auth: {
      status: authenticated ? "authenticated" : "unauthenticated",
    },
    models: [
      {
        slug,
        name: slug,
        isCustom: false,
        isDefault: true,
        isLegacy: false,
        capabilities: { optionDescriptors: [] },
      },
    ],
    skills: [],
    slashCommands: [],
    usageLimits: { status: "unavailable", windows: [] },
  } as unknown as ServerProvider;
}

describe("TerminalAssist prompt, parsers, and provider summary", () => {
  it("parses structured COMMAND / EXPLANATION / NEEDS_EDITOR output and strips fences", () => {
    const parsed = parseTerminalAssistOutput(
      [
        "COMMAND: `lsof -i :3000 -nP`",
        "EXPLANATION: Lists processes listening on port 3000 without DNS or port-name lookups.",
        "NEEDS_EDITOR: false",
      ].join("\n"),
    );
    expect(parsed).toEqual({
      command: "lsof -i :3000 -nP",
      explanation: "Lists processes listening on port 3000 without DNS or port-name lookups.",
      needsEditor: false,
    });

    const fix = parseTerminalAssistOutput(
      [
        "COMMAND: pnpm --filter @t3tools/web typecheck",
        "EXPLANATION: Runs TypeScript checks on the web workspace to locate the missing import.",
        "NEEDS_EDITOR: true",
      ].join("\n"),
    );
    expect(fix.needsEditor).toBe(true);
    expect(fix.command).toBe("pnpm --filter @t3tools/web typecheck");

    const prompt = buildTerminalAssistUserPrompt({
      mode: "fix-this-error",
      request: "Fix build",
      selectedError: "ERR_MODULE_NOT_FOUND: Cannot find package 'zod'",
      cwd: "~/Projects/demo",
    });
    expect(prompt).toContain("Selected terminal error:");
    expect(prompt).toContain("ERR_MODULE_NOT_FOUND");
  });

  it("extracts Claude stream-json deltas and rejects non-isolated init payloads", () => {
    expect(
      extractClaudeStreamDelta(
        JSON.stringify({
          type: "system",
          subtype: "init",
          tools: [],
          mcp_servers: [],
          skills: [],
          slash_commands: [],
        }),
      ),
    ).toEqual({ kind: "init", isolated: true });

    expect(
      extractClaudeStreamDelta(
        JSON.stringify({
          type: "system",
          subtype: "init",
          tools: ["Bash"],
          mcp_servers: [],
        }),
      ),
    ).toEqual({ kind: "init", isolated: false });

    expect(
      extractClaudeStreamDelta(
        JSON.stringify({
          type: "stream_event",
          event: {
            type: "content_block_delta",
            delta: { type: "text_delta", text: "COMMAND: git status" },
          },
        }),
      ),
    ).toEqual({ kind: "delta", text: "COMMAND: git status" });
  });

  it("extracts Codex JSONL stream deltas and snapshots", () => {
    expect(
      extractCodexStreamText(
        JSON.stringify({ type: "item.agentMessage.delta", delta: "COMMAND: df -h" }),
      ),
    ).toEqual({ kind: "delta", text: "COMMAND: df -h" });

    expect(
      extractCodexStreamText(
        JSON.stringify({
          type: "item.completed",
          item: { type: "agent_message", text: "COMMAND: df -h\nEXPLANATION: Shows disk usage." },
        }),
      ),
    ).toEqual({
      kind: "snapshot",
      text: "COMMAND: df -h\nEXPLANATION: Shows disk usage.",
    });
  });

  it("summarizes connected Claude and ChatGPT providers and respects Desktop default", () => {
    const claude = makeProvider("claudeAgent", "claudeAgent", true, "claude-sonnet-4-6");
    const codex = makeProvider("codex", "codex", true, "gpt-5.4");

    const preferCodex = summarizeTerminalAssistProviders([claude, codex], "codex");
    expect(preferCodex.defaultProvider).toBe("chatgpt");
    expect(preferCodex.providers.map((p) => [p.provider, p.connected, p.model])).toEqual([
      ["claude", true, "claude-sonnet-4-6"],
      ["chatgpt", true, "gpt-5.4"],
    ]);

    const none = summarizeTerminalAssistProviders(
      [
        makeProvider("claudeAgent", "claudeAgent", false, "claude-sonnet-4-6"),
        makeProvider("codex", "codex", false, "gpt-5.4"),
      ],
      null,
    );
    expect(none.defaultProvider).toBeNull();
    expect(none.providers.every((p) => !p.connected)).toBe(true);
  });
});
