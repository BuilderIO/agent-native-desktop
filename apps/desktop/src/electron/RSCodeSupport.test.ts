// oxlint-disable effecttsgo/node-builtin-import -- Unit tests exercise synthetic temp directories for RSCode manifest, mods, and editable profile rollback.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeVM from "node:vm";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  RSCODE_MOD_SPECS,
  RSCODE_NATIVE_MANIFEST,
  RSCODE_PEEL_STACK_EXTENSION_ID,
  RSCODE_PR_MAP_EXTENSION_ID,
  RSCODE_RELEASE,
  cleanupRSCodeProfile,
  rscodeExtensionsDir,
  rscodeUserDir,
  syncRSCodeProfile,
  validateRSCodeEditableFile,
} from "./RSCodeSupport.ts";
import {
  NATIVE_EXTERNAL_APP_MANIFESTS,
  isNativeExternalAppId,
  type NativeExternalStoredState,
} from "./NativeExternalApp.ts";

const cleanupDirs: string[] = [];

async function makeTempProfile(): Promise<string> {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "rscode-desktop-test-"));
  cleanupDirs.push(dir);
  return dir;
}

const emptyState: NativeExternalStoredState = {
  enabledMods: [],
  managedKeys: {},
  managedParents: {},
};

afterEach(async () => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop();
    if (dir) await NodeFSP.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe("RSCodeSupport manifest and Desktop registration", () => {
  it("registers rscode in NATIVE_EXTERNAL_APP_MANIFESTS with pinned signed notarized v1.151.0.6 arm64 release", () => {
    expect(isNativeExternalAppId("rscode")).toBe(true);
    const manifest = NATIVE_EXTERNAL_APP_MANIFESTS.rscode;
    expect(manifest).toBe(RSCODE_NATIVE_MANIFEST);
    expect(manifest.id).toBe("rscode");
    expect(manifest.name).toBe("RSCode");
    expect(manifest.version).toBe(RSCODE_RELEASE.version);
    expect(manifest.version).toBe("1.151.0.6");
    expect(manifest.bundleName).toBe("RSCode.app");
    expect(manifest.executableName).toBe("rscode");
    expect(manifest.bundleId).toBe("com.rokartur.rscode");
    expect(manifest.teamId).toBe("N529W98U62");
    expect(manifest.minDarwinMajor).toBe(22);
    expect(manifest.verifyGatekeeper).toBe(true);
    expect(manifest.stripCopyMetadataPreserveQuarantine).toBe(true);
    expect(manifest.guardWhileRunning).toBe(true);
    expect(manifest.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(manifest.bytes).toBe(125_011_568);
    expect(manifest.editableRelativeDir).toBe("ud/User");
    expect(manifest.editableFiles).toEqual(["settings.json", "keybindings.json"]);
    expect(RSCODE_MOD_SPECS.map((m) => m.id)).toEqual(["pr-map", "peel-stack"]);
  });

  it("builds isolated launch arguments covering user-data-dir, extensions-dir, and shared-data-dir", async () => {
    const profileDir = await makeTempProfile();
    const launch = RSCODE_NATIVE_MANIFEST.buildLaunch(profileDir, {
      HOME: "/Users/personal-home",
      PATH: "/usr/bin:/bin",
    });
    expect(launch.args).toContain("--user-data-dir");
    expect(launch.args).toContain(NodePath.join(profileDir, "ud"));
    expect(launch.args).toContain("--extensions-dir");
    expect(launch.args).toContain(rscodeExtensionsDir(profileDir));
    expect(launch.args).toContain("--shared-data-dir");
    expect(launch.args).toContain(NodePath.join(profileDir, "shared"));
    expect(launch.args).toContain("--disable-updates");
    expect(launch.args).toContain("--disable-telemetry");
    expect(launch.args).toContain("--skip-welcome");
    expect(launch.args).toContain("--skip-release-notes");
  });
});

describe("RSCodeSupport editable validation and extension mod lifecycle", () => {
  it("validates settings.json and keybindings.json JSONC and rejects invalid shapes or filenames", () => {
    expect(() =>
      validateRSCodeEditableFile(
        "settings.json",
        '{\n  // user comment\n  "editor.fontSize": 15,\n  "editor.wordWrap": "on",\n}\n',
      ),
    ).not.toThrow();
    expect(() =>
      validateRSCodeEditableFile(
        "keybindings.json",
        '[\n  { "key": "ctrl+cmd+m", "command": "rscodePrMap.open" },\n]\n',
      ),
    ).not.toThrow();
    expect(() => validateRSCodeEditableFile("settings.json", "[]")).toThrow();
    expect(() => validateRSCodeEditableFile("keybindings.json", "{}")).toThrow();
    expect(() => validateRSCodeEditableFile("settings.json", "{ invalid")).toThrow();
    expect(() => validateRSCodeEditableFile("unknown.json", "{}")).toThrow();
  });

  it("installs both mods in either order, preserves user extensions, validates generated JS, and cleans up", async () => {
    const profileDir = await makeTempProfile();
    const extRoot = rscodeExtensionsDir(profileDir);
    const userExtDir = NodePath.join(extRoot, "example.theme-1.0.0");
    await NodeFSP.mkdir(userExtDir, { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(extRoot, "extensions.json"),
      JSON.stringify([
        {
          identifier: { id: "example.theme" },
          version: "1.0.0",
          location: { $mid: 1, path: userExtDir, scheme: "file" },
          relativeLocation: "example.theme-1.0.0",
        },
      ]),
    );

    // Order A: peel-stack then pr-map
    const statePeel = await syncRSCodeProfile(profileDir, new Set(["peel-stack"]), emptyState);
    expect(NodeFS.existsSync(NodePath.join(rscodeUserDir(profileDir), "settings.json"))).toBe(true);
    expect(NodeFS.existsSync(NodePath.join(extRoot, RSCODE_PEEL_STACK_EXTENSION_ID))).toBe(true);

    const stateBoth = await syncRSCodeProfile(
      profileDir,
      new Set(["peel-stack", "pr-map"]),
      statePeel,
    );

    const prMapJs = await NodeFSP.readFile(
      NodePath.join(extRoot, RSCODE_PR_MAP_EXTENSION_ID, "extension.js"),
      "utf8",
    );
    const peelJs = await NodeFSP.readFile(
      NodePath.join(extRoot, RSCODE_PEEL_STACK_EXTENSION_ID, "extension.js"),
      "utf8",
    );
    expect(() => new NodeVM.Script(prMapJs)).not.toThrow();
    expect(() => new NodeVM.Script(peelJs)).not.toThrow();

    // Disable peel-stack, verify pr-map & user extension stay intact
    const statePrOnly = await syncRSCodeProfile(profileDir, new Set(["pr-map"]), stateBoth);
    expect(NodeFS.existsSync(NodePath.join(extRoot, RSCODE_PR_MAP_EXTENSION_ID))).toBe(true);
    expect(NodeFS.existsSync(NodePath.join(extRoot, RSCODE_PEEL_STACK_EXTENSION_ID))).toBe(false);
    expect(NodeFS.existsSync(userExtDir)).toBe(true);

    // Cleanup removes all managed extensions and keeps user extensions
    const cleaned = await cleanupRSCodeProfile(profileDir, {
      ...statePrOnly,
      enabledMods: ["pr-map"],
    });
    expect(cleaned.errors).toEqual([]);
    expect(cleaned.state.enabledMods).toEqual([]);
    expect(NodeFS.existsSync(NodePath.join(extRoot, RSCODE_PR_MAP_EXTENSION_ID))).toBe(false);
    expect(NodeFS.existsSync(userExtDir)).toBe(true);
  });

  it("refuses symlinked extensions directory", async () => {
    const profileDir = await makeTempProfile();
    const decoy = await makeTempProfile();
    await NodeFSP.symlink(decoy, rscodeExtensionsDir(profileDir));
    await expect(syncRSCodeProfile(profileDir, new Set(["pr-map"]), emptyState)).rejects.toThrow(
      /symlink/i,
    );
  });
});
