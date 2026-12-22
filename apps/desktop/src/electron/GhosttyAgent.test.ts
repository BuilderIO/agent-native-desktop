// oxlint-disable effecttsgo/node-builtin-import -- Unit tests verify isolated Ghostty profile cleanup, HUD bounds, and single-use draft handoff.
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import { describe, expect, it } from "vite-plus/test";
import {
  GHOSTTY_AGENT_MOD_IDS,
  GHOSTTY_AGENT_MOD_SPECS,
  GHOSTTY_DRAFT_TTL_MS,
  GHOSTTY_HUD_SHORTCUT_FIX_ERROR,
  GHOSTTY_HUD_SHORTCUT_NATURAL_LANGUAGE,
  MAX_GHOSTTY_DRAFT_PROMPT_CHARS,
  MAX_GHOSTTY_PENDING_DRAFTS,
  buildGhosttyDraftDeepLink,
  cleanupGhosttyAgentMods,
  consumeGhosttyDraft,
  enabledGhosttyAgentModes,
  formatGhosttyDraftPrompt,
  ghosttyAgentDraftsDir,
  parseGhosttyDraftDeepLink,
  redactSensitiveTerminalText,
  resolveGhosttyDesktopScheme,
  resolveGhosttyDraftDeepLink,
  sanitizeGhosttyInsertCommand,
  sweepExpiredGhosttyDrafts,
  syncGhosttyAgentMods,
  writeGhosttyDraftFile,
} from "./GhosttyAgent.ts";
import {
  computeGhosttyHudBounds,
  createLoopbackGhosttyHudBackendBridge,
  extractCwdHintFromGhosttyTitle,
  parseSseEventsFromChunk,
  type GhosttyHudStreamEvent,
} from "./GhosttyHud.ts";
import {
  detectLocalCliProviders,
  parseLocalCliOutput,
  streamLocalCliSuggestion,
  type LocalCliDeps,
  type LocalCliStreamEvent,
} from "./GhosttyStandaloneCli.ts";

describe("Ghostty 1.4 macOS floating HUD mods", () => {
  it("exposes floating overlay specs and shortcuts without requiring shell integration", () => {
    expect(GHOSTTY_AGENT_MOD_IDS).toEqual(["fix-this-error", "natural-language-terminal"]);
    expect(GHOSTTY_AGENT_MOD_SPECS.map((spec) => spec.id)).toEqual([
      "fix-this-error",
      "natural-language-terminal",
    ]);
    expect(GHOSTTY_HUD_SHORTCUT_NATURAL_LANGUAGE).toBe("⌘I");
    expect(GHOSTTY_HUD_SHORTCUT_FIX_ERROR).toBe("⇧⌘I");
    expect(enabledGhosttyAgentModes(["toggle-tabs", "assistant-handoff"])).toEqual([]);
    expect(enabledGhosttyAgentModes(["natural-language-terminal", "toggle-tabs"])).toEqual([
      "natural-language-terminal",
    ]);
    expect(
      enabledGhosttyAgentModes(["fix-this-error", "natural-language-terminal", "fix-this-error"]),
    ).toEqual(["fix-this-error", "natural-language-terminal"]);
  });

  it("sanitizes inserted commands so pasting into Ghostty can never auto-execute", () => {
    expect(sanitizeGhosttyInsertCommand("lsof -i :3000 -nP\n")).toBe("lsof -i :3000 -nP");
    expect(sanitizeGhosttyInsertCommand("\u001b[32mgit status\u001b[0m\r\n")).toBe("git status");
    expect(sanitizeGhosttyInsertCommand("cd apps/web\npnpm test\n")).toBe(
      "cd apps/web && pnpm test",
    );
    expect(sanitizeGhosttyInsertCommand("   \n\r  ")).toBe("");
  });

  it("anchors the floating HUD cleanly over Ghostty and clamps within display workArea", () => {
    const workArea = { x: 0, y: 25, width: 1512, height: 957 };
    const ghostty = { x: 200, y: 120, width: 1000, height: 640 };
    const centered = computeGhosttyHudBounds(ghostty, workArea, 148);
    expect(centered.width).toBe(540);
    expect(centered.height).toBe(148);
    expect(centered.x).toBe(430);
    expect(centered.y).toBe(210);

    // Ghostty near right/bottom edge clamps safely inside the display workArea.
    const clamped = computeGhosttyHudBounds(
      { x: 1300, y: 900, width: 400, height: 300 },
      workArea,
      260,
    );
    expect(clamped.x + clamped.width).toBeLessThanOrEqual(workArea.x + workArea.width - 12);
    expect(clamped.y + clamped.height).toBeLessThanOrEqual(workArea.y + workArea.height - 12);
    expect(clamped.x).toBeGreaterThanOrEqual(workArea.x + 12);
    expect(clamped.y).toBeGreaterThanOrEqual(workArea.y + 12);
  });

  it("extracts working directory hints from Ghostty window titles and parses SSE streams", () => {
    expect(extractCwdHintFromGhosttyTitle("zsh - ~/Projects/demo-app")).toBe("~/Projects/demo-app");
    expect(extractCwdHintFromGhosttyTitle("/tmp/synthetic-workspace")).toBe(
      "/tmp/synthetic-workspace",
    );
    expect(extractCwdHintFromGhosttyTitle("Ghostty")).toBe("");

    const chunk1 = parseSseEventsFromChunk(
      'data: {"type":"delta","command":"lsof -i :3000","explanation":"Lists open sockets"}\n\n: ping\n\ndata: {"type":"done"',
    );
    expect(chunk1.events).toHaveLength(1);
    expect(chunk1.events[0]?.command).toBe("lsof -i :3000");
    expect(chunk1.remainder).toContain('{"type":"done"');

    const chunk2 = parseSseEventsFromChunk(
      `${chunk1.remainder},"command":"lsof -i :3000 -nP","explanation":"Lists processes on port 3000."}\n\n`,
    );
    expect(chunk2.events).toHaveLength(1);
    expect(chunk2.events[0]?.type).toBe("done");
    expect(chunk2.events[0]?.command).toBe("lsof -i :3000 -nP");
  });

  it("resolves desktop schemes safely and enforces strictly opaque deep links", () => {
    expect(resolveGhosttyDesktopScheme({ VITE_DEV_SERVER_URL: "http://127.0.0.1:5173" })).toBe(
      "t3code-dev",
    );
    expect(resolveGhosttyDesktopScheme({ AGENT_NATIVE_PROOF_MODE: "1" })).toBe(
      "agent-native-proof",
    );
    expect(resolveGhosttyDesktopScheme({ AGENT_NATIVE_DESKTOP_SCHEME: "javascript" })).toBe(
      "t3code",
    );

    const id = "0123456789abcdef0123456789abcdef";
    const prod = buildGhosttyDraftDeepLink(id);
    const dev = buildGhosttyDraftDeepLink(id, "t3code-dev");
    const proof = buildGhosttyDraftDeepLink(id, "agent-native-proof");

    expect(prod).toBe(`t3code://ghostty-draft?id=${id}`);
    expect(parseGhosttyDraftDeepLink(prod)).toEqual({ scheme: "t3code", draftId: id });
    expect(parseGhosttyDraftDeepLink(dev)).toEqual({ scheme: "t3code-dev", draftId: id });
    expect(parseGhosttyDraftDeepLink(proof)).toEqual({
      scheme: "agent-native-proof",
      draftId: id,
    });

    expect(parseGhosttyDraftDeepLink(`t3code://ghostty-draft?id=${id}&prompt=secret`)).toBeNull();
    expect(parseGhosttyDraftDeepLink(`t3code://ghostty-draft?id=${id}&id=${id}`)).toBeNull();
    expect(parseGhosttyDraftDeepLink(`t3code://ghostty-draft?id=${id}#frag`)).toBeNull();
    expect(parseGhosttyDraftDeepLink(`t3code://user:pass@ghostty-draft?id=${id}`)).toBeNull();
    expect(parseGhosttyDraftDeepLink(`https://ghostty-draft?id=${id}`)).toBeNull();
    expect(parseGhosttyDraftDeepLink(`t3code://new?prompt=hi`)).toBeNull();
    expect(parseGhosttyDraftDeepLink(`t3code://ghostty-draft?id=../../etc/passwd`)).toBeNull();
    expect(() => buildGhosttyDraftDeepLink("not-hex", "t3code")).toThrow();
    expect(() => buildGhosttyDraftDeepLink(id, "https")).toThrow();
  });

  it("strips ANSI/hidden chars, redacts secrets, and safely frames formatted draft prompts", () => {
    const raw = [
      "\u001b[31mError:\u001b[0m request failed\u200B",
      "Authorization: Bearer super_secret_bearer_token_12345",
      "Cookie: session=abc123def456",
      "https://deploy:topsecretpass@registry.example.com/pkg",
      "OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwxyz123456",
      "GITHUB_TOKEN=ghp_1234567890abcdefghij1234567890abcd",
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA\n-----END RSA PRIVATE KEY-----",
      "```sh\necho keep-fence-safe\n```",
    ].join("\n");

    const redacted = redactSensitiveTerminalText(raw);
    expect(redacted.redactedCount).toBeGreaterThanOrEqual(6);
    expect(redacted.text).not.toContain("\u001b");
    expect(redacted.text).not.toContain("\u200B");
    expect(redacted.text).not.toContain("super_secret_bearer_token_12345");
    expect(redacted.text).not.toContain("abc123def456");
    expect(redacted.text).not.toContain("topsecretpass");
    expect(redacted.text).not.toContain("sk-proj-");
    expect(redacted.text).not.toContain("ghp_");
    expect(redacted.text).not.toContain("MIIEpAIBAAKCAQEA");
    expect(redacted.text).toContain("[REDACTED PRIVATE KEY]");
    expect(redacted.text).toContain("Authorization: Bearer [REDACTED]");

    const prompt = formatGhosttyDraftPrompt({
      mode: "fix-this-error",
      cwd: "/Users/alice/repo",
      request: "Why did publish fail?",
      selectedError: redacted.text,
      exitCode: 1,
      redactedCount: redacted.redactedCount,
    });
    expect(prompt).toContain("Working directory: /Users/alice/repo");
    expect(prompt).toContain("Exit status: 1");
    expect(prompt).toContain("````text");
    expect(prompt).toContain("sensitive values redacted");
    expect(prompt.length).toBeLessThanOrEqual(MAX_GHOSTTY_DRAFT_PROMPT_CHARS);
  });

  it("removes legacy ZDOTDIR shell integration files and keeps user.ghostty intact", async () => {
    await using temp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "ghostty-agent-cleanup-"),
    );
    const profileDir = temp.path;
    const userConfig = NodePath.join(profileDir, "user.ghostty");
    const legacyShellDir = NodePath.join(profileDir, "shell", "zsh");
    const legacyHelper = NodePath.join(profileDir, "bin", "an-ghostty-agent.sh");
    const legacyRuntime = NodePath.join(profileDir, "bin", "an-ghostty-agent.cjs");

    await NodeFSP.mkdir(legacyShellDir, { recursive: true });
    await NodeFSP.mkdir(NodePath.dirname(legacyHelper), { recursive: true });
    await NodeFSP.writeFile(userConfig, "font-size = 14\n");
    await NodeFSP.writeFile(NodePath.join(legacyShellDir, ".zshenv"), "# old\n");
    await NodeFSP.writeFile(legacyHelper, "#!/bin/sh\n");
    await NodeFSP.writeFile(legacyRuntime, "// old\n");

    await syncGhosttyAgentMods(profileDir, new Set(["natural-language-terminal"]));

    expect(await NodeFSP.stat(NodePath.join(profileDir, "shell")).catch(() => null)).toBeNull();
    expect(await NodeFSP.stat(legacyHelper).catch(() => null)).toBeNull();
    expect(await NodeFSP.stat(legacyRuntime).catch(() => null)).toBeNull();
    expect((await NodeFSP.stat(ghosttyAgentDraftsDir(profileDir))).isDirectory()).toBe(true);
    expect(await NodeFSP.readFile(userConfig, "utf8")).toBe("font-size = 14\n");

    await cleanupGhosttyAgentMods(profileDir);
    expect(await NodeFSP.stat(ghosttyAgentDraftsDir(profileDir)).catch(() => null)).toBeNull();
    expect(await NodeFSP.readFile(userConfig, "utf8")).toBe("font-size = 14\n");
  });

  it("consumes single-use reviewed drafts once and rejects expired or tampered files", async () => {
    await using temp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "ghostty-agent-drafts-"),
    );
    const profileDir = temp.path;
    const baseNow = 1_700_000_000_000;

    const staged = await writeGhosttyDraftFile(profileDir, {
      mode: "fix-this-error",
      cwd: "/Users/alice/project",
      request: "Fix build failure",
      selectedError: "TypeError: x is not a function\nTOKEN=ghp_1234567890abcdefghij1234567890abcd",
      exitCode: 2,
      reviewed: true,
      nowMs: baseNow,
    });
    const deepLink = buildGhosttyDraftDeepLink(staged.draftId, "t3code");
    expect(deepLink).not.toContain("TypeError");
    expect(deepLink).not.toContain("ghp_");

    const consumed = await resolveGhosttyDraftDeepLink(deepLink, profileDir, baseNow + 1_000);
    expect(consumed?.ok).toBe(true);
    if (consumed?.ok) {
      expect(consumed.draft.autoSend).toBe(false);
      expect(consumed.draft.autoRun).toBe(false);
      expect(consumed.draft.mode).toBe("fix-this-error");
      expect(consumed.draft.exitCode).toBe(2);
      expect(consumed.draft.selectedError).toContain("[REDACTED]");
      expect(consumed.draft.selectedError).not.toContain("ghp_");
      expect(consumed.draft.prompt).toContain("Fix build failure");
    }

    expect(await consumeGhosttyDraft(profileDir, staged.draftId, baseNow + 2_000)).toEqual({
      ok: false,
      reason: "not-found",
    });

    const race = await writeGhosttyDraftFile(profileDir, {
      mode: "natural-language-terminal",
      cwd: "/tmp",
      request: "list files",
      reviewed: true,
      nowMs: baseNow,
    });
    const deliveries = await Promise.all(
      Array.from({ length: 4 }, () => consumeGhosttyDraft(profileDir, race.draftId, baseNow)),
    );
    expect(deliveries.filter((entry) => entry.ok)).toHaveLength(1);

    const expired = await writeGhosttyDraftFile(profileDir, {
      mode: "natural-language-terminal",
      cwd: "/tmp",
      request: "show open ports",
      reviewed: true,
      nowMs: baseNow,
    });
    expect(
      await consumeGhosttyDraft(profileDir, expired.draftId, baseNow + GHOSTTY_DRAFT_TTL_MS + 1),
    ).toEqual({ ok: false, reason: "expired" });

    // Cap pending drafts and sweep expired drafts cleanly.
    for (let i = 0; i < MAX_GHOSTTY_PENDING_DRAFTS + 4; i += 1) {
      await writeGhosttyDraftFile(profileDir, {
        mode: "natural-language-terminal",
        cwd: "/tmp",
        request: `task ${i}`,
        reviewed: true,
        nowMs: baseNow + i,
      });
    }
    const remainingFiles = (await NodeFSP.readdir(ghosttyAgentDraftsDir(profileDir))).filter((f) =>
      f.endsWith(".json"),
    );
    expect(remainingFiles.length).toBeLessThanOrEqual(MAX_GHOSTTY_PENDING_DRAFTS);

    const swept = await sweepExpiredGhosttyDrafts(profileDir, baseNow + GHOSTTY_DRAFT_TTL_MS + 100);
    expect(swept).toBe(remainingFiles.length);
  });

  it("detects authenticated local claude and codex CLIs without Desktop", async () => {
    await using temp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "ghostty-local-cli-detect-"),
    );
    const homeDir = temp.path;
    await NodeFSP.mkdir(NodePath.join(homeDir, ".claude"), { recursive: true });
    await NodeFSP.mkdir(NodePath.join(homeDir, ".codex"), { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(homeDir, ".claude", ".credentials.json"),
      JSON.stringify({ claudeAiOauth: { accessToken: "fake-token" } }),
    );
    await NodeFSP.writeFile(
      NodePath.join(homeDir, ".codex", "auth.json"),
      JSON.stringify({ tokens: { access_token: "fake-codex" } }),
    );

    const detected = await detectLocalCliProviders({
      env: {},
      homeDir,
      platform: "darwin",
      resolveBinary: async (name) => `/opt/homebrew/bin/${name}`,
      checkClaudeKeychain: async () => false,
    });
    expect(detected.defaultProvider).toBe("claude");
    expect(detected.providers.find((p) => p.provider === "claude")?.connected).toBe(true);
    expect(detected.providers.find((p) => p.provider === "chatgpt")?.connected).toBe(true);

    const disconnected = await detectLocalCliProviders({
      env: {},
      homeDir: NodePath.join(homeDir, "empty-home"),
      platform: "linux",
      resolveBinary: async () => null,
      checkClaudeKeychain: async () => false,
    });
    expect(disconnected.defaultProvider).toBeNull();
    expect(disconnected.providers.every((p) => !p.connected)).toBe(true);
  });

  it("streams standalone local claude and codex CLI responses and parses COMMAND/EXPLANATION", async () => {
    const parsed = parseLocalCliOutput(
      "COMMAND: `lsof -i :3000 -nP -sTCP:LISTEN`\nEXPLANATION: Lists listening TCP processes on port 3000.\nNEEDS_EDITOR: false\n",
    );
    expect(parsed.command).toBe("lsof -i :3000 -nP -sTCP:LISTEN");
    expect(parsed.explanation).toBe("Lists listening TCP processes on port 3000.");

    const makeFakeChild = (lines: readonly string[]) => {
      const proc = new NodeEvents.EventEmitter() as NodeChildProcess.ChildProcess;
      const stdin = new NodeStream.PassThrough();
      const stdout = new NodeStream.PassThrough();
      let capturedStdin = "";
      stdin.on("data", (chunk) => {
        capturedStdin += chunk.toString();
      });
      stdin.on("finish", () => {
        for (const line of lines) {
          stdout.write(`${line}\n`);
        }
        stdout.end();
        proc.emit("close", 0);
      });
      (proc as unknown as { stdin: NodeStream.PassThrough; stdout: NodeStream.PassThrough }).stdin =
        stdin;
      (
        proc as unknown as { stdin: NodeStream.PassThrough; stdout: NodeStream.PassThrough }
      ).stdout = stdout;
      (proc as unknown as { kill: () => boolean }).kill = () => true;
      return { proc, getStdin: () => capturedStdin };
    };

    const claudeEvents: LocalCliStreamEvent[] = [];
    let claudeSpawnedArgs: readonly string[] = [];
    const claudeChild = makeFakeChild([
      JSON.stringify({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          delta: {
            type: "text_delta",
            text: "COMMAND: lsof -i :3000 -nP\n",
          },
        },
      }),
      JSON.stringify({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          delta: {
            type: "text_delta",
            text: "EXPLANATION: Lists processes bound to port 3000.\nNEEDS_EDITOR: false",
          },
        },
      }),
    ]);

    await streamLocalCliSuggestion(
      {
        mode: "natural-language-terminal",
        provider: "claude",
        request: "find what is running on port 3000",
        selectedError: null,
        cwd: "~/demo",
      },
      (event) => claudeEvents.push(event),
      new AbortController().signal,
      {
        env: { ANTHROPIC_API_KEY: "test-key" },
        homeDir: "/tmp/nonexistent-home",
        platform: "linux",
        resolveBinary: async (name) => (name === "claude" ? "/usr/local/bin/claude" : null),
        checkClaudeKeychain: async () => false,
        spawnProcess: (_cmd, args) => {
          claudeSpawnedArgs = args;
          return claudeChild.proc;
        },
      },
    );

    expect(claudeSpawnedArgs).toContain("-p");
    expect(claudeSpawnedArgs).toContain("stream-json");
    expect(claudeChild.getStdin()).toContain("find what is running on port 3000");
    expect(claudeEvents.at(-1)).toEqual({
      type: "done",
      command: "lsof -i :3000 -nP",
      explanation: "Lists processes bound to port 3000.",
      needsEditor: false,
    });

    const codexEvents: LocalCliStreamEvent[] = [];
    let codexSpawnedArgs: readonly string[] = [];
    const codexChild = makeFakeChild([
      JSON.stringify({
        type: "item.completed",
        item: {
          type: "agent_message",
          text: "COMMAND: kill -9 $(lsof -ti :3000 -sTCP:LISTEN)\nEXPLANATION: Stops the process listening on port 3000.\nNEEDS_EDITOR: false",
        },
      }),
    ]);

    await streamLocalCliSuggestion(
      {
        mode: "fix-this-error",
        provider: "chatgpt",
        request: "",
        selectedError: "Error: listen EADDRINUSE :::3000",
        cwd: "~/demo",
      },
      (event) => codexEvents.push(event),
      new AbortController().signal,
      {
        env: { OPENAI_API_KEY: "test-key" },
        homeDir: "/tmp/nonexistent-home",
        platform: "linux",
        resolveBinary: async (name) => (name === "codex" ? "/usr/local/bin/codex" : null),
        checkClaudeKeychain: async () => false,
        spawnProcess: (_cmd, args) => {
          codexSpawnedArgs = args;
          return codexChild.proc;
        },
      },
    );

    expect(codexSpawnedArgs[0]).toBe("exec");
    expect(codexChild.getStdin()).toContain("EADDRINUSE");
    expect(codexEvents.at(-1)).toEqual({
      type: "done",
      command: "kill -9 $(lsof -ti :3000 -sTCP:LISTEN)",
      explanation: "Stops the process listening on port 3000.",
      needsEditor: false,
    });
  });

  it("uses Agent Native Desktop bridge when reachable and falls back to standalone local CLI when offline", async () => {
    const makeLocalDeps = (commandOut: string): LocalCliDeps => ({
      env: { ANTHROPIC_API_KEY: "local-key" },
      homeDir: "/tmp/nonexistent-home",
      platform: "linux",
      resolveBinary: async (name) => (name === "claude" ? "/usr/local/bin/claude" : null),
      checkClaudeKeychain: async () => false,
      spawnProcess: () => {
        const proc = new NodeEvents.EventEmitter() as NodeChildProcess.ChildProcess;
        const stdin = new NodeStream.PassThrough();
        const stdout = new NodeStream.PassThrough();
        stdin.on("finish", () => {
          stdout.write(
            `${JSON.stringify({
              type: "result",
              subtype: "success",
              is_error: false,
              result: `COMMAND: ${commandOut}\nEXPLANATION: Generated locally via CLI.\nNEEDS_EDITOR: false`,
            })}\n`,
          );
          stdout.end();
          proc.emit("close", 0);
        });
        (
          proc as unknown as { stdin: NodeStream.PassThrough; stdout: NodeStream.PassThrough }
        ).stdin = stdin;
        (
          proc as unknown as { stdin: NodeStream.PassThrough; stdout: NodeStream.PassThrough }
        ).stdout = stdout;
        (proc as unknown as { kill: () => boolean }).kill = () => true;
        return proc;
      },
    });

    // 1) Desktop reachable: uses /api/terminal-assist/providers and /api/terminal-assist/stream seamlessly.
    const desktopBridge = createLoopbackGhosttyHudBackendBridge({
      getServerAuth: async () => ({ httpBaseUrl: "http://127.0.0.1:4321", token: "tok" }),
      openConnectProvider: async () => {},
      localCliDeps: makeLocalDeps("echo should-not-run"),
      fetchImpl: (async (url: string | URL) => {
        const href = String(url);
        if (href.endsWith("/api/terminal-assist/providers")) {
          return new Response(
            JSON.stringify({
              providers: [
                {
                  provider: "claude",
                  displayName: "Claude",
                  connected: true,
                  model: "claude-sonnet-4-6",
                },
                { provider: "chatgpt", displayName: "ChatGPT", connected: true, model: "gpt-5.4" },
              ],
              defaultProvider: "claude",
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(
          'data: {"type":"done","command":"git status -sb","explanation":"Shows branch and compact status."}\n\n',
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      }) as typeof fetch,
    });

    const desktopProviders = await desktopBridge.getProviders();
    expect(desktopProviders.defaultProvider).toBe("claude");
    expect(desktopProviders.providers.find((p) => p.provider === "claude")?.model).toBe(
      "claude-sonnet-4-6",
    );
    const desktopEvents: GhosttyHudStreamEvent[] = [];
    await desktopBridge.streamSuggestion(
      {
        mode: "natural-language-terminal",
        provider: "claude",
        request: "compact git status",
        selectedError: null,
        cwd: "",
      },
      (event) => desktopEvents.push(event),
      new AbortController().signal,
    );
    expect(desktopEvents.at(-1)?.command).toBe("git status -sb");

    // 2) Desktop not running (getServerAuth returns null): falls back cleanly to local CLI!
    const standaloneBridge = createLoopbackGhosttyHudBackendBridge({
      getServerAuth: async () => null,
      openConnectProvider: async () => {},
      localCliDeps: makeLocalDeps("find . -size +50M"),
    });

    const localProviders = await standaloneBridge.getProviders();
    expect(localProviders.defaultProvider).toBe("claude");
    expect(localProviders.providers.find((p) => p.provider === "claude")?.model).toBe("local-cli");

    const standaloneEvents: GhosttyHudStreamEvent[] = [];
    await standaloneBridge.streamSuggestion(
      {
        mode: "natural-language-terminal",
        provider: "claude",
        request: "find large files",
        selectedError: null,
        cwd: "",
      },
      (event) => standaloneEvents.push(event),
      new AbortController().signal,
    );
    expect(standaloneEvents.at(-1)).toEqual({
      type: "done",
      command: "find . -size +50M",
      explanation: "Generated locally via CLI.",
      needsEditor: false,
    });
  });
});
