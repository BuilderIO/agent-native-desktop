// @effect-diagnostics nodeBuiltinImport:off -- Isolated profile lifecycle tests for Zed Cursor mode.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  buildZedCursorThemeFamily,
  buildZedCursorThemeJson,
  ZED_CURSOR_MODE_DARK_THEME,
  ZED_CURSOR_MODE_KEYSTROKES,
  ZED_CURSOR_MODE_LIGHT_THEME,
  ZED_CURSOR_MODE_MOD_ID,
  zedCursorModeThemePath,
} from "./ZedCursorModeSupport.ts";
import {
  createNativeExternalApps,
  NATIVE_EXTERNAL_APP_MANIFESTS,
  type NativeExternalRunner,
} from "./NativeExternalApp.ts";
import {
  ZED_COMPARE_SYNTAX_KEYSTROKE,
  ZED_COMPARE_SYNTAX_MOD_ID,
} from "./ZedCompareSyntaxSupport.ts";
import { ZED_OPEN_WORKSPACE_KEYSTROKE, ZED_OPEN_WORKSPACE_MOD_ID } from "./ZedWorkspaceSupport.ts";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    await NodeFSP.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

async function createFakeZedBundle(bundleDir: string, version = "1.33.0") {
  await NodeFSP.mkdir(NodePath.join(bundleDir, "Contents", "MacOS"), { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(bundleDir, "Contents", "MacOS", "zed"),
    "#!/bin/sh\nexit 0\n",
    { mode: 0o755 },
  );
  await NodeFSP.writeFile(
    NodePath.join(bundleDir, "Contents", "Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>${NATIVE_EXTERNAL_APP_MANIFESTS.zed.bundleId}</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
</dict></plist>`,
  );
}

function makeZedRunner(systemApp: string): NativeExternalRunner {
  return {
    execFile: async (file, args) => {
      if (file === "codesign" && args[0] === "--verify") return { stdout: "", stderr: "" };
      if (file === "codesign" && args[0] === "-dv") {
        return {
          stdout: "",
          stderr: `Identifier=${NATIVE_EXTERNAL_APP_MANIFESTS.zed.bundleId}\nTeamIdentifier=${NATIVE_EXTERNAL_APP_MANIFESTS.zed.teamId}\n`,
        };
      }
      if (file === "ps") return { stdout: "", stderr: "" };
      throw new Error(`Unexpected execFile: ${file} ${args.join(" ")}`);
    },
    spawn: () => {
      throw new Error("spawn not expected in Zed Cursor mode profile tests");
    },
    fetchImpl: async () => {
      throw new Error("fetch not expected in Zed Cursor mode profile tests");
    },
    systemSearchPaths: { zed: [systemApp], ghostty: [], zen: [], brave: [] },
  };
}

describe("ZedCursorModeSupport", () => {
  it("builds matte obsidian Cursor Dark Midnight and crisp Cursor Light theme definitions", () => {
    const family = buildZedCursorThemeFamily();
    expect(family.$schema).toBe("https://zed.dev/schema/themes/v0.2.0.json");
    expect(family.themes.map((theme) => theme.name)).toEqual([
      ZED_CURSOR_MODE_DARK_THEME,
      ZED_CURSOR_MODE_LIGHT_THEME,
    ]);

    const dark = family.themes[0];
    const light = family.themes[1];
    expect(dark.appearance).toBe("dark");
    expect(dark.style["editor.background"]).toBe("#181818ff");
    expect(dark.style["panel.background"]).toBe("#141414ff");
    expect(dark.style["elevated_surface.background"]).toBe("#1e1e1eff");
    expect(dark.style.syntax.keyword.color).toBeTruthy();
    expect(dark.style.syntax.type.color).toBeTruthy();
    expect(dark.style.syntax.function.color).toBeTruthy();

    expect(light.appearance).toBe("light");
    expect(light.style["editor.background"]).toBe("#ffffffff");
    expect(light.style["panel.background"]).toBe("#f8f8f8ff");
    expect(light.style["elevated_surface.background"]).toBe("#ffffffff");

    expect(() => JSON.parse(buildZedCursorThemeJson())).not.toThrow();
  });

  it("installs theme, settings and VS Code/Cursor keybindings and restores prior user values on disable", async () => {
    const root = await makeTempDir("an-zed-cursor-mode-");
    const systemApp = NodePath.join(root, "Zed.app");
    await createFakeZedBundle(systemApp);
    const apps = createNativeExternalApps(root, true, makeZedRunner(systemApp));
    const configDir = NodePath.join(apps.profileDir("zed"), "config");
    await NodeFSP.mkdir(configDir, { recursive: true });

    // Seed pre-existing user JSONC settings and custom keymap
    await NodeFSP.writeFile(
      NodePath.join(configDir, "settings.json"),
      [
        "{",
        "  // Keep my personal font family",
        '  "buffer_font_family": "JetBrains Mono",',
        '  "base_keymap": "Atom",',
        '  "theme": "One Dark"',
        "}",
        "",
      ].join("\n"),
    );
    await NodeFSP.writeFile(
      NodePath.join(configDir, "keymap.json"),
      [
        "[",
        "  // Personal shortcut",
        "  {",
        '    "bindings": { "cmd-shift-y": "workspace::ToggleRightDock" }',
        "  }",
        "]",
        "",
      ].join("\n"),
    );

    const enabled = await apps.setMod("zed", ZED_CURSOR_MODE_MOD_ID, true);
    expect(enabled.enabledMods).toContain(ZED_CURSOR_MODE_MOD_ID);

    const themePath = zedCursorModeThemePath(configDir);
    const themeContent = await NodeFSP.readFile(themePath, "utf8");
    expect(themeContent).toBe(buildZedCursorThemeJson());

    const settingsRaw = await NodeFSP.readFile(NodePath.join(configDir, "settings.json"), "utf8");
    expect(settingsRaw).toContain("// Keep my personal font family");
    const settings = JSON.parse(settingsRaw.replace(/^\s*\/\/.*$/gm, "")) as Record<
      string,
      unknown
    >;
    expect(settings.buffer_font_family).toBe("JetBrains Mono");
    expect(settings.base_keymap).toBe("VSCode");
    expect(settings.theme).toEqual({
      mode: "system",
      dark: ZED_CURSOR_MODE_DARK_THEME,
      light: ZED_CURSOR_MODE_LIGHT_THEME,
    });
    expect((settings.project_panel as { dock?: string }).dock).toBe("left");
    expect((settings.agent as { dock?: string }).dock).toBe("right");

    const keymapRaw = await NodeFSP.readFile(NodePath.join(configDir, "keymap.json"), "utf8");
    expect(keymapRaw).toContain("// Personal shortcut");
    const keymaps = JSON.parse(keymapRaw.replace(/^\s*\/\/.*$/gm, "")) as Array<{
      context?: string;
      bindings: Record<string, unknown>;
    }>;
    const boundKeys = keymaps.flatMap((entry) => Object.keys(entry.bindings));
    expect(boundKeys).toContain("cmd-shift-y");
    for (const keystroke of ZED_CURSOR_MODE_KEYSTROKES) {
      expect(boundKeys).toContain(keystroke);
    }

    // Disabling restores previous theme, base_keymap, keymap.json and removes cursor-modern.json
    const disabled = await apps.setMod("zed", ZED_CURSOR_MODE_MOD_ID, false);
    expect(disabled.enabledMods).not.toContain(ZED_CURSOR_MODE_MOD_ID);
    await expect(NodeFSP.access(themePath)).rejects.toThrow();

    const restoredSettingsRaw = await NodeFSP.readFile(
      NodePath.join(configDir, "settings.json"),
      "utf8",
    );
    expect(restoredSettingsRaw).toContain("// Keep my personal font family");
    const restoredSettings = JSON.parse(restoredSettingsRaw.replace(/^\s*\/\/.*$/gm, "")) as Record<
      string,
      unknown
    >;
    expect(restoredSettings.buffer_font_family).toBe("JetBrains Mono");
    expect(restoredSettings.base_keymap).toBe("Atom");
    expect(restoredSettings.theme).toBe("One Dark");
    expect(restoredSettings.project_panel).toBeUndefined();
    expect(restoredSettings.agent).toBeUndefined();

    const restoredKeymapRaw = await NodeFSP.readFile(
      NodePath.join(configDir, "keymap.json"),
      "utf8",
    );
    expect(restoredKeymapRaw).toContain("// Personal shortcut");
    const restoredKeymaps = JSON.parse(restoredKeymapRaw.replace(/^\s*\/\/.*$/gm, "")) as Array<{
      bindings: Record<string, unknown>;
    }>;
    expect(restoredKeymaps).toEqual([
      { bindings: { "cmd-shift-y": "workspace::ToggleRightDock" } },
    ]);
  });

  it("stacks cleanly alongside Open workspace and Compare syntax without clobbering sibling keymaps", async () => {
    const root = await makeTempDir("an-zed-cursor-mode-stack-");
    const systemApp = NodePath.join(root, "Zed.app");
    await createFakeZedBundle(systemApp);
    const apps = createNativeExternalApps(root, true, makeZedRunner(systemApp));
    const configDir = NodePath.join(apps.profileDir("zed"), "config");

    await apps.setMod("zed", ZED_OPEN_WORKSPACE_MOD_ID, true);
    await apps.setMod("zed", ZED_COMPARE_SYNTAX_MOD_ID, true);
    const allEnabled = await apps.setMod("zed", ZED_CURSOR_MODE_MOD_ID, true);
    expect(allEnabled.enabledMods).toEqual(
      expect.arrayContaining([
        ZED_OPEN_WORKSPACE_MOD_ID,
        ZED_COMPARE_SYNTAX_MOD_ID,
        ZED_CURSOR_MODE_MOD_ID,
      ]),
    );

    const keymaps = JSON.parse(
      await NodeFSP.readFile(NodePath.join(configDir, "keymap.json"), "utf8"),
    ) as Array<{ bindings: Record<string, unknown> }>;
    const allKeys = keymaps.flatMap((entry) => Object.keys(entry.bindings));
    expect(allKeys).toContain(ZED_OPEN_WORKSPACE_KEYSTROKE);
    expect(allKeys).toContain(ZED_COMPARE_SYNTAX_KEYSTROKE);
    for (const keystroke of ZED_CURSOR_MODE_KEYSTROKES) {
      expect(allKeys).toContain(keystroke);
    }

    // Disabling Cursor mode leaves Open workspace and Compare syntax untouched
    await apps.setMod("zed", ZED_CURSOR_MODE_MOD_ID, false);
    const afterDisable = JSON.parse(
      await NodeFSP.readFile(NodePath.join(configDir, "keymap.json"), "utf8"),
    ) as Array<{ bindings: Record<string, unknown> }>;
    const remainingKeys = afterDisable.flatMap((entry) => Object.keys(entry.bindings));
    expect(remainingKeys).toContain(ZED_OPEN_WORKSPACE_KEYSTROKE);
    expect(remainingKeys).toContain(ZED_COMPARE_SYNTAX_KEYSTROKE);
    for (const keystroke of ZED_CURSOR_MODE_KEYSTROKES) {
      expect(remainingKeys).not.toContain(keystroke);
    }
  });

  it("preserves user manual customizations to cursor-modern.json on disable", async () => {
    const root = await makeTempDir("an-zed-cursor-mode-custom-theme-");
    const systemApp = NodePath.join(root, "Zed.app");
    await createFakeZedBundle(systemApp);
    const apps = createNativeExternalApps(root, true, makeZedRunner(systemApp));
    const configDir = NodePath.join(apps.profileDir("zed"), "config");

    await apps.setMod("zed", ZED_CURSOR_MODE_MOD_ID, true);
    const themePath = zedCursorModeThemePath(configDir);
    const customTheme = `${buildZedCursorThemeJson().replace("#181818ff", "#16161aff")}`;
    await NodeFSP.writeFile(themePath, customTheme);

    await apps.setMod("zed", ZED_CURSOR_MODE_MOD_ID, false);
    expect(await NodeFSP.readFile(themePath, "utf8")).toBe(customTheme);
  });
});
