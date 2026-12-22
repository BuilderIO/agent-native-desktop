// oxlint-disable effecttsgo/node-builtin-import -- Unit tests exercise synthetic temp directories for Lapce and CodeEdit manifests.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  CODEEDIT_LAYOUT_ALLOWLIST,
  CODEEDIT_NATIVE_MANIFEST,
  CODEEDIT_RELEASE,
  LAPCE_LAYOUT_ALLOWLIST,
  LAPCE_NATIVE_MANIFEST,
  LAPCE_RELEASE,
  NATIVE_CODE_EDITOR_APP_IDS,
  NATIVE_CODE_EDITOR_MANIFESTS,
  cleanupCodeEditProfile,
  cleanupLapceProfile,
  codeEditSettingsPath,
  lapceSettingsPath,
  syncCodeEditProfile,
  syncLapceProfile,
  validateCodeEditLayoutJson,
  validateLapceLayoutJson,
} from "./NativeCodeEditorsSupport.ts";
import type { NativeExternalStoredState } from "./NativeExternalApp.ts";

const cleanupDirs: string[] = [];

async function makeTempAppRoot(): Promise<{
  readonly appRoot: string;
  readonly profileDir: string;
  readonly layoutDir: string;
}> {
  const appRoot = await NodeFSP.mkdtemp(
    NodePath.join(NodeOS.tmpdir(), "native-code-editors-test-"),
  );
  cleanupDirs.push(appRoot);
  return {
    appRoot,
    profileDir: NodePath.join(appRoot, "profile"),
    layoutDir: NodePath.join(appRoot, "layout"),
  };
}

afterEach(async () => {
  while (cleanupDirs.length > 0) {
    await NodeFSP.rm(cleanupDirs.pop()!, { recursive: true, force: true }).catch(() => {});
  }
});

describe("NativeCodeEditorsSupport manifests", () => {
  it("exports pinned official signed DMGs, hashes, team IDs, and Gatekeeper requirements for Lapce and CodeEdit", () => {
    expect(NATIVE_CODE_EDITOR_APP_IDS).toEqual(["lapce", "codeedit"]);
    expect(Object.keys(NATIVE_CODE_EDITOR_MANIFESTS)).toEqual(["lapce", "codeedit"]);

    for (const id of NATIVE_CODE_EDITOR_APP_IDS) {
      const manifest = NATIVE_CODE_EDITOR_MANIFESTS[id];
      expect(manifest.id).toBe(id);
      expect(manifest.urls.length).toBeGreaterThan(0);
      for (const url of manifest.urls) {
        expect(url.startsWith("https://github.com/")).toBe(true);
        expect(url.endsWith(".dmg")).toBe(true);
      }
      expect(manifest.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(manifest.bytes).toBeGreaterThan(10_000_000);
      expect(manifest.maxDownloadBytes).toBeGreaterThan(manifest.bytes);
      expect(manifest.teamId).toMatch(/^[A-Z0-9]{10}$/);
      expect(manifest.stripCopyMetadataPreserveQuarantine).toBe(true);
      expect(manifest.verifyGatekeeper).toBe(true);
      expect(manifest.preserveLiveManagedStateOnRollback).toBe(true);
      expect(manifest.guardWhileRunning).toBe(true);
      expect(manifest.editableRelativeDir).toBe("../layout");
      expect(manifest.editableFiles).toEqual(["layout.json"]);
      expect(manifest.mods.length).toBeGreaterThanOrEqual(3);
    }

    expect(LAPCE_NATIVE_MANIFEST.bundleId).toBe("io.lapce");
    expect(LAPCE_NATIVE_MANIFEST.teamId).toBe("CYSGAZFR8D");
    expect(LAPCE_NATIVE_MANIFEST.version).toBe(LAPCE_RELEASE.version);
    expect(CODEEDIT_NATIVE_MANIFEST.bundleId).toBe("app.codeedit.CodeEdit");
    expect(CODEEDIT_NATIVE_MANIFEST.teamId).toBe("9VS2VKC5LQ");
    expect(CODEEDIT_NATIVE_MANIFEST.version).toBe(CODEEDIT_RELEASE.version);
  });

  it("builds isolated launch arguments and environments containing profileDir without touching personal homes", async () => {
    const { profileDir } = await makeTempAppRoot();
    const baseEnv: NodeJS.ProcessEnv = {
      HOME: "/Users/personal-home-must-not-leak",
      PATH: "/usr/bin:/bin",
    };

    const lapceLaunch = LAPCE_NATIVE_MANIFEST.buildLaunch(profileDir, baseEnv);
    expect(lapceLaunch.args).toContain("--wait");
    expect(lapceLaunch.args).toContain("--new");
    expect(lapceLaunch.args.join(" ")).toContain(profileDir);
    expect(lapceLaunch.env.HOME).toBe(NodePath.join(profileDir, "home"));
    expect(lapceLaunch.env.CFFIXED_USER_HOME).toBe(NodePath.join(profileDir, "home"));
    expect(lapceLaunch.env.XDG_CONFIG_HOME).toBe(NodePath.join(profileDir, "xdg"));

    const codeEditLaunch = CODEEDIT_NATIVE_MANIFEST.buildLaunch(profileDir, baseEnv);
    expect(codeEditLaunch.args).toContain("-ApplePersistenceIgnoreState");
    expect(codeEditLaunch.args).toContain("-SUEnableAutomaticChecks");
    expect(codeEditLaunch.args).toContain("-SUHasLaunchedBefore");
    expect(codeEditLaunch.args.join(" ")).toContain(profileDir);
    expect(codeEditLaunch.env.HOME).toBe(NodePath.join(profileDir, "home"));
    expect(codeEditLaunch.env.CFFIXED_USER_HOME).toBe(NodePath.join(profileDir, "home"));
    expect(codeEditLaunch.env.XDG_CONFIG_HOME).toBe(NodePath.join(profileDir, "xdg"));
  });
});

describe("Lapce layout validation and reversible TOML sync", () => {
  it("validates allowlisted layout.json keys and rejects unknown, duplicate, or out-of-range values", () => {
    expect(
      validateLapceLayoutJson(
        JSON.stringify({
          modal: true,
          colorTheme: "Lapce Light",
          fontSize: 15,
          tabWidth: 2,
          renderWhitespace: "trailing",
          wrapStyle: "editor-width",
          openEditorsVisible: false,
        }),
      ),
    ).toEqual({
      modal: true,
      colorTheme: "Lapce Light",
      fontSize: 15,
      tabWidth: 2,
      renderWhitespace: "trailing",
      wrapStyle: "editor-width",
      openEditorsVisible: false,
    });

    expect(() => validateLapceLayoutJson('{"terminalCommand": "/bin/sh"}')).toThrow(
      /unsupported key/i,
    );
    expect(() => validateLapceLayoutJson('{"modal": true, "modal": false}')).toThrow(
      /duplicate key/i,
    );
    expect(() => validateLapceLayoutJson('{"fontSize": 99}')).toThrow(/between 8 and 32/i);
    expect(() => validateLapceLayoutJson('{"renderWhitespace": "spaces"}')).toThrow(
      /must be one of/i,
    );
    expect(Object.keys(LAPCE_LAYOUT_ALLOWLIST).length).toBeGreaterThan(10);
  });

  it("applies mods and layout overrides to isolated settings.toml, preserves user edits and comments, and cleanly reverts", async () => {
    const { profileDir, layoutDir } = await makeTempAppRoot();
    const settingsPath = lapceSettingsPath(profileDir);
    await NodeFSP.mkdir(NodePath.dirname(settingsPath), { recursive: true });
    await NodeFSP.writeFile(
      settingsPath,
      [
        "# User Lapce preferences",
        "[editor]",
        "font-size = 16 # keep my font size",
        'files-exclude = "**/.git"',
        "",
        "[terminal]",
        "font-size = 12",
        "args = [",
        '  "-l",',
        "]",
        "",
      ].join("\n"),
    );

    let state: NativeExternalStoredState = { enabledMods: ["focused-defaults", "modal-editing"] };
    state = await syncLapceProfile(profileDir, new Set(state.enabledMods), state);

    const afterMods = await NodeFSP.readFile(settingsPath, "utf8");
    expect(afterMods).toContain("# User Lapce preferences");
    expect(afterMods).toContain("font-size = 16 # keep my font size");
    expect(afterMods).toContain("format-on-save = true");
    expect(afterMods).toContain("autosave-interval = 1000");
    expect(afterMods).toContain("bracket-pair-colorization = true");
    expect(afterMods).toContain('render-whitespace = "trailing"');
    expect(afterMods).toContain("[core]\nmodal = true");
    expect(afterMods).toContain("[terminal]");

    // Apply layout override that temporarily overrides user's font-size.
    await NodeFSP.writeFile(
      NodePath.join(layoutDir, "layout.json"),
      JSON.stringify({ fontSize: 18, openEditorsVisible: false }, null, 2),
    );
    state = await syncLapceProfile(profileDir, new Set(state.enabledMods), state);
    const afterOverride = await NodeFSP.readFile(settingsPath, "utf8");
    expect(afterOverride).toContain("font-size = 18 # keep my font size");
    expect(afterOverride).toContain("[ui]\nopen-editors-visible = false");

    // Simulate manual edit in settings.toml on modal; cleanup should preserve manual edit
    // while restoring unmodified managed keys and removing created [ui] section.
    await NodeFSP.writeFile(settingsPath, afterOverride.replace("modal = true", "modal = false"));
    await NodeFSP.rm(NodePath.join(layoutDir, "layout.json"));
    const cleaned = await cleanupLapceProfile(profileDir, state);
    expect(cleaned.errors).toEqual([]);

    const afterCleanup = await NodeFSP.readFile(settingsPath, "utf8");
    expect(afterCleanup).toContain("font-size = 16 # keep my font size");
    expect(afterCleanup).not.toContain("format-on-save");
    expect(afterCleanup).not.toContain("autosave-interval");
    expect(afterCleanup).not.toContain("[ui]");
    expect(afterCleanup).toContain("modal = false");
    expect(afterCleanup).toContain("[terminal]");
  });

  it("removes settings.toml on cleanup when created from scratch and rejects symlinks", async () => {
    const { profileDir, layoutDir } = await makeTempAppRoot();
    const settingsPath = lapceSettingsPath(profileDir);

    let state: NativeExternalStoredState = { enabledMods: ["minimal-chrome"] };
    state = await syncLapceProfile(profileDir, new Set(state.enabledMods), state);
    expect(await NodeFSP.readFile(settingsPath, "utf8")).toContain("show-bread-crumbs = false");

    const cleaned = await cleanupLapceProfile(profileDir, state);
    expect(cleaned.errors).toEqual([]);
    await expect(NodeFSP.stat(settingsPath)).rejects.toMatchObject({ code: "ENOENT" });

    // Symlink layout.json must be rejected.
    const decoy = NodePath.join(profileDir, "decoy.json");
    await NodeFSP.writeFile(decoy, '{"modal": true}');
    await NodeFSP.symlink(decoy, NodePath.join(layoutDir, "layout.json"));
    await expect(syncLapceProfile(profileDir, new Set(), { enabledMods: [] })).rejects.toThrow(
      /regular file, not a symlink/i,
    );
  });
});

describe("CodeEdit layout validation and reversible JSON sync", () => {
  it("validates allowlisted layout.json keys and rejects unknown, duplicate, or out-of-range values", () => {
    expect(
      validateCodeEditLayoutJson(
        JSON.stringify({
          appAppearance: "dark",
          showMinimap: false,
          defaultTabWidth: 2,
          reformatAtColumn: 100,
          navigationStyle: "openInTabs",
          terminalCursorStyle: "bar",
        }),
      ),
    ).toEqual({
      appAppearance: "dark",
      showMinimap: false,
      defaultTabWidth: 2,
      reformatAtColumn: 100,
      navigationStyle: "openInTabs",
      terminalCursorStyle: "bar",
    });

    expect(() => validateCodeEditLayoutJson('{"accounts": {}}')).toThrow(/unsupported key/i);
    expect(() => validateCodeEditLayoutJson('{"showMinimap": false, "showMinimap": true}')).toThrow(
      /duplicate key/i,
    );
    expect(() => validateCodeEditLayoutJson('{"reformatAtColumn": 20}')).toThrow(
      /between 40 and 200/i,
    );
    expect(() => validateCodeEditLayoutJson('{"appAppearance": "sepia"}')).toThrow(
      /must be one of/i,
    );
    expect(Object.keys(CODEEDIT_LAYOUT_ALLOWLIST).length).toBeGreaterThan(15);
  });

  it("syncs mods and layout overrides into isolated CodeEdit settings.json and cleanly reverts on cleanup", async () => {
    const { profileDir, layoutDir } = await makeTempAppRoot();
    const settingsPath = codeEditSettingsPath(profileDir);
    await NodeFSP.mkdir(NodePath.dirname(settingsPath), { recursive: true });
    await NodeFSP.writeFile(
      settingsPath,
      JSON.stringify(
        {
          general: { showEditorJumpBar: true, customKeep: "yes" },
          textEditing: { showMinimap: true },
        },
        null,
        2,
      ),
    );

    let state: NativeExternalStoredState = {
      enabledMods: ["focused-defaults", "minimal-chrome", "terminal-comfort"],
    };
    state = await syncCodeEditProfile(profileDir, new Set(state.enabledMods), state);

    const afterMods = JSON.parse(await NodeFSP.readFile(settingsPath, "utf8")) as {
      general: Record<string, unknown>;
      textEditing: Record<string, unknown>;
      terminal: Record<string, unknown>;
    };
    expect(afterMods.general.showEditorJumpBar).toBe(false);
    expect(afterMods.general.dimEditorsWithoutFocus).toBe(true);
    expect(afterMods.general.fileIconStyle).toBe("monochrome");
    expect(afterMods.general.projectNavigatorSize).toBe("small");
    expect(afterMods.general.isAutoSaveOn).toBe(true);
    expect(afterMods.general.customKeep).toBe("yes");
    expect(afterMods.textEditing.showMinimap).toBe(false);
    expect(afterMods.textEditing.showReformattingGuide).toBe(true);
    expect(afterMods.textEditing.reformatAtColumn).toBe(80);
    expect(afterMods.terminal.optionAsMeta).toBe(true);

    // Apply layout override and verify precedence over mod default.
    await NodeFSP.writeFile(
      NodePath.join(layoutDir, "layout.json"),
      JSON.stringify({ reformatAtColumn: 120, navigationStyle: "openInPlace" }),
    );
    state = await syncCodeEditProfile(profileDir, new Set(state.enabledMods), state);
    const afterOverride = JSON.parse(await NodeFSP.readFile(settingsPath, "utf8")) as {
      textEditing: Record<string, unknown>;
      navigation: Record<string, unknown>;
    };
    expect(afterOverride.textEditing.reformatAtColumn).toBe(120);
    expect(afterOverride.navigation.navigationStyle).toBe("openInPlace");

    // Cleanup reverts previous values and prunes created sections (terminal, navigation).
    await NodeFSP.rm(NodePath.join(layoutDir, "layout.json"));
    const cleaned = await cleanupCodeEditProfile(profileDir, state);
    expect(cleaned.errors).toEqual([]);

    const afterCleanup = JSON.parse(await NodeFSP.readFile(settingsPath, "utf8")) as Record<
      string,
      unknown
    >;
    expect(afterCleanup).toEqual({
      general: { showEditorJumpBar: true, customKeep: "yes" },
      textEditing: { showMinimap: true },
    });
  });

  it("deletes settings.json on cleanup when created from scratch and rejects symlink settings.json", async () => {
    const { profileDir } = await makeTempAppRoot();
    const settingsPath = codeEditSettingsPath(profileDir);

    let state: NativeExternalStoredState = { enabledMods: ["focused-defaults"] };
    state = await syncCodeEditProfile(profileDir, new Set(state.enabledMods), state);
    const written = JSON.parse(await NodeFSP.readFile(settingsPath, "utf8")) as {
      textEditing: { showMinimap: boolean };
    };
    expect(written.textEditing.showMinimap).toBe(false);

    const cleaned = await cleanupCodeEditProfile(profileDir, state);
    expect(cleaned.errors).toEqual([]);
    await expect(NodeFSP.stat(settingsPath)).rejects.toMatchObject({ code: "ENOENT" });

    // Symlink settings.json must be rejected.
    const decoy = NodePath.join(profileDir, "decoy.json");
    await NodeFSP.writeFile(decoy, "{}");
    await NodeFSP.symlink(decoy, settingsPath);
    await expect(
      syncCodeEditProfile(profileDir, new Set(["focused-defaults"]), { enabledMods: [] }),
    ).rejects.toThrow(/regular file, not a symlink/i);
  });
});
