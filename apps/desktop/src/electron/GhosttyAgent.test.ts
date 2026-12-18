// @effect-diagnostics nodeBuiltinImport:off -- Unit tests verify isolated Ghostty profile files, permissions and helper execution.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  GHOSTTY_AGENT_MOD_IDS,
  GHOSTTY_AGENT_MOD_SPECS,
  GHOSTTY_CSI_FIX_ERROR,
  GHOSTTY_CSI_NATURAL_LANGUAGE,
  GHOSTTY_DRAFT_TTL_MS,
  MAX_GHOSTTY_DRAFT_PROMPT_CHARS,
  MAX_GHOSTTY_PENDING_DRAFTS,
  buildGhosttyDraftDeepLink,
  cleanupGhosttyAgentMods,
  consumeGhosttyDraft,
  formatGhosttyDraftPrompt,
  ghosttyAgentDraftsDir,
  ghosttyAgentHelperPath,
  ghosttyAgentLaunchEnv,
  ghosttyAgentModLines,
  ghosttyAgentRuntimePath,
  ghosttyAgentShellDir,
  parseGhosttyDraftDeepLink,
  redactSensitiveTerminalText,
  resolveGhosttyDesktopScheme,
  resolveGhosttyDraftDeepLink,
  sweepExpiredGhosttyDrafts,
  syncGhosttyAgentMods,
  writeGhosttyDraftFile,
} from "./GhosttyAgent.ts";

function runHelper(
  runtimePath: string,
  args: readonly string[],
  stdinText: string,
  extraEnv: NodeJS.ProcessEnv = {},
): Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn(process.execPath, [runtimePath, ...args], {
      env: {
        PATH: "/usr/bin:/bin",
        ELECTRON_RUN_AS_NODE: "1",
        AGENT_NATIVE_GHOSTTY_TEST_STDIO: "1",
        AGENT_NATIVE_GHOSTTY_SKIP_OPEN: "1",
        ...extraEnv,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(stdinText);
  });
}

describe("Ghostty 1.4 macOS agent mods", () => {
  it("preserves Cmd+K and Cmd+Option+I while binding free Cmd+I and Cmd+Shift+I shortcuts", () => {
    expect(GHOSTTY_AGENT_MOD_IDS).toEqual(["fix-this-error", "natural-language-terminal"]);
    expect(GHOSTTY_AGENT_MOD_SPECS.map((spec) => spec.id)).toEqual([
      "fix-this-error",
      "natural-language-terminal",
    ]);

    const profileDir = "/tmp/an-ghostty-profile";
    const nlLines = ghosttyAgentModLines(profileDir, "natural-language-terminal") ?? [];
    const fixLines = ghosttyAgentModLines(profileDir, "fix-this-error") ?? [];

    expect(nlLines.join("\n")).toContain(`keybind = super+i=csi:${GHOSTTY_CSI_NATURAL_LANGUAGE}`);
    expect(nlLines.join("\n")).toContain("command-palette-entry =");
    expect(nlLines.join("\n")).not.toMatch(
      /super\+k|cmd\+k|super\+opt\+i|write_scrollback_file|write_screen_file/i,
    );

    expect(fixLines.join("\n")).toContain(`keybind = super+shift+i=csi:${GHOSTTY_CSI_FIX_ERROR}`);
    expect(fixLines.join("\n")).toContain("keybind = chain=write_selection_file:paste");
    expect(fixLines.join("\n")).toContain("command-palette-entry =");
    expect(fixLines.join("\n")).not.toMatch(
      /super\+k|cmd\+k|super\+opt\+i|write_scrollback_file|write_screen_file/i,
    );

    expect(ghosttyAgentModLines(profileDir, "assistant-handoff")).toBeUndefined();
    expect(() => ghosttyAgentModLines("/tmp/bad\npath", "fix-this-error")).toThrow();
  });

  it("injects isolated shell env only when an agent mod is enabled and preserves user ZDOTDIR", () => {
    const profileDir = "/tmp/an-ghostty-profile";
    expect(ghosttyAgentLaunchEnv(profileDir, { HOME: "/Users/alice" }, [])).toEqual({});
    expect(
      ghosttyAgentLaunchEnv(profileDir, { HOME: "/Users/alice" }, ["assistant-handoff"]),
    ).toEqual({});

    const withExisting = ghosttyAgentLaunchEnv(
      profileDir,
      {
        HOME: "/Users/alice",
        ZDOTDIR: "/Users/alice/.config/zsh",
        XDG_DATA_DIRS: "/opt/local/share",
        VITE_DEV_SERVER_URL: "http://127.0.0.1:5173",
      },
      ["natural-language-terminal"],
    );
    expect(withExisting.ZDOTDIR).toBe(NodePath.join(profileDir, "shell", "zsh"));
    expect(withExisting.AGENT_NATIVE_HAD_ORIG_ZDOTDIR).toBe("1");
    expect(withExisting.AGENT_NATIVE_ORIG_ZDOTDIR).toBe("/Users/alice/.config/zsh");
    expect(withExisting.XDG_DATA_DIRS).toBe(
      `${NodePath.join(profileDir, "shell", "fish")}:/opt/local/share`,
    );
    expect(withExisting.AGENT_NATIVE_DESKTOP_SCHEME).toBe("t3code-dev");

    // Re-entering with already-wrapped ZDOTDIR must not clobber saved original ZDOTDIR.
    const reentered = ghosttyAgentLaunchEnv(profileDir, withExisting, ["fix-this-error"]);
    expect(reentered.AGENT_NATIVE_HAD_ORIG_ZDOTDIR).toBe("1");
    expect(reentered.AGENT_NATIVE_ORIG_ZDOTDIR).toBe("/Users/alice/.config/zsh");
    expect(reentered.XDG_DATA_DIRS).toBe(withExisting.XDG_DATA_DIRS);

    const withoutOrig = ghosttyAgentLaunchEnv(
      profileDir,
      { HOME: "/Users/alice", AGENT_NATIVE_PROOF_MODE: "1" },
      ["fix-this-error"],
    );
    expect(withoutOrig.AGENT_NATIVE_HAD_ORIG_ZDOTDIR).toBe("0");
    expect(withoutOrig.AGENT_NATIVE_ORIG_ZDOTDIR).toBe("");
    expect(withoutOrig.AGENT_NATIVE_DESKTOP_SCHEME).toBe("agent-native-proof");
    expect(resolveGhosttyDesktopScheme({ AGENT_NATIVE_DESKTOP_SCHEME: "javascript" })).toBe(
      "t3code",
    );
  });

  it("enforces strictly opaque deep links with no prompt text or secrets in URLs", () => {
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

    // Reject extra parameters, fragments, credentials, bad schemes, or malformed IDs.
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

  it("consumes single-use reviewed drafts once and rejects expired, unreviewed, tampered, or symlinked files", async () => {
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

    // Second consume fails because drafts are single-use.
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
    expect(deliveries.filter((result) => result.ok)).toHaveLength(1);

    // Expired draft is rejected and removed.
    const expiring = await writeGhosttyDraftFile(profileDir, {
      mode: "natural-language-terminal",
      cwd: "/Users/alice/project",
      request: "list largest files",
      reviewed: true,
      nowMs: baseNow,
    });
    expect(
      await consumeGhosttyDraft(profileDir, expiring.draftId, baseNow + GHOSTTY_DRAFT_TTL_MS + 1),
    ).toEqual({
      ok: false,
      reason: "expired",
    });

    // Unreviewed or autosend-tampered draft file is rejected.
    const draftsDir = ghosttyAgentDraftsDir(profileDir);
    const unreviewedId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    await NodeFSP.writeFile(
      NodePath.join(draftsDir, `${unreviewedId}.json`),
      JSON.stringify({
        version: 1,
        draftId: unreviewedId,
        mode: "natural-language-terminal",
        reviewed: false,
        autoSend: false,
        autoRun: false,
        createdAt: baseNow,
        expiresAt: baseNow + GHOSTTY_DRAFT_TTL_MS,
        cwd: "/tmp",
        request: "list files",
        selectedError: null,
        exitCode: null,
        redactedCount: 0,
      }),
    );
    expect(await consumeGhosttyDraft(profileDir, unreviewedId, baseNow + 100)).toEqual({
      ok: false,
      reason: "not-reviewed",
    });

    const autoSendId = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    await NodeFSP.writeFile(
      NodePath.join(draftsDir, `${autoSendId}.json`),
      JSON.stringify({
        version: 1,
        draftId: autoSendId,
        mode: "natural-language-terminal",
        reviewed: true,
        autoSend: true,
        autoRun: false,
        createdAt: baseNow,
        expiresAt: baseNow + GHOSTTY_DRAFT_TTL_MS,
        cwd: "/tmp",
        request: "list files",
        selectedError: null,
        exitCode: null,
        redactedCount: 0,
      }),
    );
    expect(await consumeGhosttyDraft(profileDir, autoSendId, baseNow + 100)).toEqual({
      ok: false,
      reason: "invalid-payload",
    });

    // Symlinked draft file is rejected without reading its target.
    const secretFile = NodePath.join(profileDir, "secret.txt");
    await NodeFSP.writeFile(secretFile, "sensitive");
    const symlinkId = "cccccccccccccccccccccccccccccccc";
    await NodeFSP.symlink(secretFile, NodePath.join(draftsDir, `${symlinkId}.json`));
    expect(await consumeGhosttyDraft(profileDir, symlinkId, baseNow + 100)).toEqual({
      ok: false,
      reason: "invalid-payload",
    });
    expect(await NodeFSP.readFile(secretFile, "utf8")).toBe("sensitive");

    // Pending draft cap evicts oldest files and sweep clears expired files.
    for (let i = 0; i < MAX_GHOSTTY_PENDING_DRAFTS + 3; i += 1) {
      await writeGhosttyDraftFile(profileDir, {
        mode: "natural-language-terminal",
        cwd: "/Users/alice/project",
        request: `task ${i}`,
        reviewed: true,
        nowMs: baseNow + i * 100,
      });
    }
    const remainingFiles = (await NodeFSP.readdir(draftsDir)).filter((f) => f.endsWith(".json"));
    expect(remainingFiles.length).toBeLessThanOrEqual(MAX_GHOSTTY_PENDING_DRAFTS);
    const swept = await sweepExpiredGhosttyDrafts(
      profileDir,
      baseNow + GHOSTTY_DRAFT_TTL_MS + 10_000,
    );
    expect(swept).toBe(remainingFiles.length);
  });

  it("syncs reversible shell shims and removes only managed agent files on cleanup", async () => {
    await using temp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "ghostty-agent-sync-"),
    );
    const profileDir = temp.path;
    const userConfig = NodePath.join(profileDir, "user.ghostty");
    const handoffHelper = NodePath.join(profileDir, "bin", "an-ghostty-handoff.sh");
    await NodeFSP.mkdir(NodePath.dirname(handoffHelper), { recursive: true });
    await NodeFSP.writeFile(userConfig, "font-size = 15\n");
    await NodeFSP.writeFile(handoffHelper, "#!/bin/sh\n");

    await syncGhosttyAgentMods(profileDir, new Set(["natural-language-terminal"]));
    const zshWidgetsNlOnly = await NodeFSP.readFile(
      NodePath.join(ghosttyAgentShellDir(profileDir), "zsh", "agent-native-ghostty.zsh"),
      "utf8",
    );
    expect(zshWidgetsNlOnly).toContain("_an_ghostty_nl_widget");
    expect(zshWidgetsNlOnly).not.toContain("_an_ghostty_fix_error_widget");

    await syncGhosttyAgentMods(
      profileDir,
      new Set(["natural-language-terminal", "fix-this-error"]),
    );
    const zshWidgetsBoth = await NodeFSP.readFile(
      NodePath.join(ghosttyAgentShellDir(profileDir), "zsh", "agent-native-ghostty.zsh"),
      "utf8",
    );
    expect(zshWidgetsBoth).toContain("_an_ghostty_nl_widget");
    expect(zshWidgetsBoth).toContain("_an_ghostty_fix_error_widget");

    const zshenv = await NodeFSP.readFile(
      NodePath.join(ghosttyAgentShellDir(profileDir), "zsh", ".zshenv"),
      "utf8",
    );
    expect(zshenv).toContain("AGENT_NATIVE_ORIG_ZDOTDIR");
    expect(zshenv).toContain("precmd_functions");

    await cleanupGhosttyAgentMods(profileDir);
    expect(await NodeFSP.stat(ghosttyAgentHelperPath(profileDir)).catch(() => null)).toBeNull();
    expect(await NodeFSP.stat(ghosttyAgentRuntimePath(profileDir)).catch(() => null)).toBeNull();
    expect(await NodeFSP.stat(ghosttyAgentShellDir(profileDir)).catch(() => null)).toBeNull();
    expect(await NodeFSP.stat(ghosttyAgentDraftsDir(profileDir)).catch(() => null)).toBeNull();
    expect(await NodeFSP.readFile(userConfig, "utf8")).toBe("font-size = 15\n");
    expect(await NodeFSP.readFile(handoffHelper, "utf8")).toBe("#!/bin/sh\n");
  });

  it("requires explicit review in the CLI helper, supports opt-in selection, and emits only an opaque deep link", async () => {
    await using temp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "ghostty-agent-cli-"),
    );
    const profileDir = temp.path;
    await syncGhosttyAgentMods(
      profileDir,
      new Set(["natural-language-terminal", "fix-this-error"]),
    );
    const runtimePath = ghosttyAgentRuntimePath(profileDir);
    const urlOut = NodePath.join(profileDir, "opened-url.txt");

    // 1. Declining confirmation stages nothing and opens no deep link.
    const cancelled = await runHelper(
      runtimePath,
      ["natural-language-terminal"],
      "list files\nn\n",
      { AGENT_NATIVE_GHOSTTY_TEST_URL_OUT: urlOut },
    );
    expect(cancelled.code).toBe(2);
    expect(cancelled.stdout).toContain("Cancelled.");
    expect(await NodeFSP.stat(urlOut).catch(() => null)).toBeNull();

    // 2. Confirming fix-this-error with an opt-in selection file redacts secrets, cleans up temp file,
    //    emits only an opaque deep link, and consumes cleanly into a non-autosent composer draft.
    const selectionDir = NodePath.join(temp.path, "abcdefghijklmnopqrstuv");
    await NodeFSP.mkdir(selectionDir);
    const selectionFile = NodePath.join(selectionDir, "selection.txt");
    await NodeFSP.writeFile(
      selectionFile,
      "FAIL src/app.ts\nAuthorization: Bearer top_secret_token_99999\n",
      { mode: 0o600 },
    );
    const confirmed = await runHelper(
      runtimePath,
      ["fix-this-error", "--selection-file", selectionFile, "--exit-code", "1"],
      "y\n",
      {
        TMPDIR: temp.path,
        AGENT_NATIVE_DESKTOP_SCHEME: "t3code-dev",
        AGENT_NATIVE_GHOSTTY_TEST_URL_OUT: urlOut,
      },
    );
    expect(confirmed.code).toBe(0);
    expect(await NodeFSP.stat(selectionFile).catch(() => null)).toBeNull();

    const openedUrl = (await NodeFSP.readFile(urlOut, "utf8")).trim();
    expect(openedUrl).toMatch(/^t3code-dev:\/\/ghostty-draft\?id=[a-f0-9]{32}$/);
    expect(openedUrl).not.toContain("top_secret_token_99999");
    expect(openedUrl).not.toContain("FAIL");

    const consumed = await resolveGhosttyDraftDeepLink(openedUrl, profileDir);
    expect(consumed?.ok).toBe(true);
    if (consumed?.ok) {
      expect(consumed.draft.mode).toBe("fix-this-error");
      expect(consumed.draft.autoSend).toBe(false);
      expect(consumed.draft.autoRun).toBe(false);
      expect(consumed.draft.selectedError).toContain("FAIL src/app.ts");
      expect(consumed.draft.selectedError).toContain("[REDACTED]");
      expect(consumed.draft.selectedError).not.toContain("top_secret_token_99999");
      expect(consumed.draft.exitCode).toBe(1);
    }

    // A pasted path outside Ghostty’s selection directory must never be read or removed.
    const declinedSelFile = NodePath.join(temp.path, "ghostty-sel-decline.txt");
    await NodeFSP.writeFile(declinedSelFile, "DO_NOT_INCLUDE_THIS_ERROR\n", { mode: 0o600 });
    await NodeFSP.rm(urlOut, { force: true });
    const withoutSel = await runHelper(
      runtimePath,
      ["fix-this-error", "--selection-file", declinedSelFile],
      "Explain exit code 127\ny\n",
      { AGENT_NATIVE_GHOSTTY_TEST_URL_OUT: urlOut },
    );
    expect(withoutSel.code).toBe(0);
    expect(await NodeFSP.readFile(declinedSelFile, "utf8")).toContain("DO_NOT_INCLUDE");
    const secondUrl = (await NodeFSP.readFile(urlOut, "utf8")).trim();
    const secondConsumed = await resolveGhosttyDraftDeepLink(secondUrl, profileDir);
    expect(secondConsumed?.ok).toBe(true);
    if (secondConsumed?.ok) {
      expect(secondConsumed.draft.selectedError).toBeNull();
      expect(secondConsumed.draft.prompt).not.toContain("DO_NOT_INCLUDE_THIS_ERROR");
      expect(secondConsumed.draft.request).toBe("Explain exit code 127");
    }
  });
});
