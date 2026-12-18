// @effect-diagnostics nodeBuiltinImport:off -- Unit tests verify isolated Ghostty profile cleanup, HUD bounds, and single-use draft handoff.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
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
  extractCwdHintFromGhosttyTitle,
  parseSseEventsFromChunk,
} from "./GhosttyHud.ts";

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
    expect(centered.width).toBe(560);
    expect(centered.height).toBe(148);
    expect(centered.x).toBe(420);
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
});
