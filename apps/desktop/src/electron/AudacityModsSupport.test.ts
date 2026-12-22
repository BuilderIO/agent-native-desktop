// oxlint-disable effecttsgo/node-builtin-import -- Unit tests exercise Audacity Nyquist mod syncing in disposable temp roots.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  AUDACITY_DETECT_PLOSIVES_FILENAME,
  AUDACITY_DETECT_PLOSIVES_MOD_ID,
  AUDACITY_TAME_SIBILANCE_FILENAME,
  AUDACITY_TAME_SIBILANCE_MOD_ID,
  audacityPluginsDir,
  buildDetectPlosivesNy,
  buildTameSibilanceNy,
} from "./AudacityModsSupport.ts";
import { AUDACITY_NATIVE_MANIFEST } from "./AudacitySupport.ts";
import {
  createNativeExternalApps,
  NATIVE_EXTERNAL_APP_MANIFESTS,
  type NativeExternalRunner,
} from "./NativeExternalApp.ts";

async function fixture() {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "audacity-mods-"));
  const payload = Buffer.from("synthetic audacity bundle");
  const m = AUDACITY_NATIVE_MANIFEST;
  const runner: NativeExternalRunner = {
    fetchImpl: async () => new Response(payload),
    execFile: async (file, args) => {
      if (file === "/usr/bin/ditto") {
        const contents = NodePath.join(args.at(-1)!, "Contents");
        await NodeFSP.mkdir(NodePath.join(contents, "MacOS"), { recursive: true });
        await NodeFSP.writeFile(NodePath.join(contents, "MacOS", m.executableName), "");
        await NodeFSP.writeFile(
          NodePath.join(contents, "Info.plist"),
          `<key>CFBundleIdentifier</key><string>${m.bundleId}</string>
           <key>CFBundleShortVersionString</key><string>${m.version}</string>`,
        );
      }
      return { stdout: "", stderr: `Identifier=${m.bundleId}\nTeamIdentifier=${m.teamId}\n` };
    },
    spawn: () => ({ pid: process.pid }),
  };
  const apps = createNativeExternalApps(root, true, runner, {
    ...NATIVE_EXTERNAL_APP_MANIFESTS,
    audacity: {
      ...m,
      minDarwinMajor: 0,
      sha256: NodeCrypto.createHash("sha256").update(payload).digest("hex"),
      bytes: payload.length,
      maxDownloadBytes: payload.length,
    },
  });
  return {
    apps,
    profile: apps.profileDir("audacity"),
    [Symbol.asyncDispose]: () => NodeFSP.rm(root, { recursive: true, force: true }),
  };
}

const exists = (path: string) =>
  NodeFSP.lstat(path).then(
    () => true,
    () => false,
  );

describe("Audacity Nyquist mods", () => {
  it("installs and removes each plug-in independently, preserving user plug-ins and projects", async () => {
    await using f = await fixture();
    const installed = await f.apps.install("audacity");
    expect(installed.mods.map((mod) => mod.id)).toEqual([
      AUDACITY_DETECT_PLOSIVES_MOD_ID,
      AUDACITY_TAME_SIBILANCE_MOD_ID,
    ]);
    const dir = audacityPluginsDir(f.profile);
    const plosives = NodePath.join(dir, AUDACITY_DETECT_PLOSIVES_FILENAME);
    const sibilance = NodePath.join(dir, AUDACITY_TAME_SIBILANCE_FILENAME);
    expect(await exists(dir)).toBe(false);

    await NodeFSP.mkdir(dir, { recursive: true });
    const personal = NodePath.join(dir, "my-effect.ny");
    const project = NodePath.join(f.profile, "Documents", "episode.aup4");
    await NodeFSP.writeFile(personal, ";nyquist plug-in\n");
    await NodeFSP.writeFile(project, "project-data");

    await f.apps.setMod("audacity", AUDACITY_DETECT_PLOSIVES_MOD_ID, true);
    expect(await NodeFSP.readFile(plosives, "utf8")).toBe(buildDetectPlosivesNy());
    expect(await exists(sibilance)).toBe(false);

    await f.apps.setMod("audacity", AUDACITY_TAME_SIBILANCE_MOD_ID, true);
    expect(await NodeFSP.readFile(sibilance, "utf8")).toBe(buildTameSibilanceNy());

    await f.apps.setMod("audacity", AUDACITY_DETECT_PLOSIVES_MOD_ID, false);
    expect(await exists(plosives)).toBe(false);
    expect(await exists(sibilance)).toBe(true);

    await f.apps.setMod("audacity", AUDACITY_TAME_SIBILANCE_MOD_ID, false);
    expect(await exists(sibilance)).toBe(false);
    expect(await NodeFSP.readFile(personal, "utf8")).toBe(";nyquist plug-in\n");
    expect(await NodeFSP.readFile(project, "utf8")).toBe("project-data");

    await f.apps.setMod("audacity", AUDACITY_TAME_SIBILANCE_MOD_ID, true);
    await f.apps.remove("audacity");
    expect(await exists(sibilance)).toBe(false);
    expect(await NodeFSP.readFile(project, "utf8")).toBe("project-data");
  });

  it("refuses a symlinked plug-in folder or managed file", async () => {
    await using f = await fixture();
    await f.apps.install("audacity");
    const outside = NodePath.join(f.profile, "..", "outside");
    await NodeFSP.mkdir(outside, { recursive: true });
    const dir = audacityPluginsDir(f.profile);
    await NodeFSP.mkdir(NodePath.dirname(dir), { recursive: true });
    await NodeFSP.symlink(outside, dir);
    await expect(f.apps.setMod("audacity", AUDACITY_TAME_SIBILANCE_MOD_ID, true)).rejects.toThrow(
      /real directories/,
    );
    await NodeFSP.rm(dir);
    await NodeFSP.mkdir(dir);
    await NodeFSP.symlink(outside, NodePath.join(dir, AUDACITY_TAME_SIBILANCE_FILENAME));
    await expect(f.apps.setMod("audacity", AUDACITY_TAME_SIBILANCE_MOD_ID, true)).rejects.toThrow(
      /regular file/,
    );
  });

  it("preserves same-name files, including edits and identical pre-existing copies", async () => {
    await using f = await fixture();
    await f.apps.install("audacity");
    const dir = audacityPluginsDir(f.profile);
    await NodeFSP.mkdir(dir, { recursive: true });
    const file = NodePath.join(dir, AUDACITY_DETECT_PLOSIVES_FILENAME);
    await NodeFSP.writeFile(file, buildDetectPlosivesNy());
    const set = (enabled: boolean) =>
      f.apps.setMod("audacity", AUDACITY_DETECT_PLOSIVES_MOD_ID, enabled);
    await expect(set(true)).rejects.toThrow(/custom Audacity/);
    await set(false);
    expect(await NodeFSP.readFile(file, "utf8")).toBe(buildDetectPlosivesNy());
    await NodeFSP.unlink(file);
    await set(true);
    await NodeFSP.writeFile(file, "; my edits");
    await set(false);
    await f.apps.remove("audacity");
    expect(await NodeFSP.readFile(file, "utf8")).toBe("; my edits");
  });

  it("does not follow a replaced parent on disable", async () => {
    await using f = await fixture();
    await f.apps.install("audacity");
    await f.apps.setMod("audacity", AUDACITY_DETECT_PLOSIVES_MOD_ID, true);
    const parent = NodePath.dirname(audacityPluginsDir(f.profile));
    const moved = parent + "-original";
    await NodeFSP.rename(parent, moved);
    await NodeFSP.symlink(moved, parent);
    await expect(f.apps.setMod("audacity", AUDACITY_DETECT_PLOSIVES_MOD_ID, false)).rejects.toThrow(
      /real directories/,
    );
    expect(
      await NodeFSP.readFile(
        NodePath.join(moved, "Plug-Ins", AUDACITY_DETECT_PLOSIVES_FILENAME),
        "utf8",
      ),
    ).toBe(buildDetectPlosivesNy());
  });

  it("keeps the sandboxed launch unchanged", async () => {
    await using f = await fixture();
    await f.apps.install("audacity");
    await f.apps.setMod("audacity", AUDACITY_DETECT_PLOSIVES_MOD_ID, true);
    const withMods = AUDACITY_NATIVE_MANIFEST.buildLaunch(f.profile, {}, undefined, [
      AUDACITY_DETECT_PLOSIVES_MOD_ID,
    ]);
    const without = AUDACITY_NATIVE_MANIFEST.buildLaunch(f.profile, {}, undefined, []);
    expect(withMods).toEqual(without);
  });

  it("ships balanced Nyquist plug-ins that match the Store patches", async () => {
    const modsRoot = NodePath.resolve(
      import.meta.dirname,
      "../../../../agent-native/upstream/mods/audacity",
    );
    for (const [dir, file, text] of [
      ["audacity-detect-plosives", AUDACITY_DETECT_PLOSIVES_FILENAME, buildDetectPlosivesNy()],
      ["audacity-tame-sibilance", AUDACITY_TAME_SIBILANCE_FILENAME, buildTameSibilanceNy()],
    ] as const) {
      const code = text
        .split("\n")
        .filter((line) => !line.startsWith(";"))
        .join("\n");
      const parens = [...code.replace(/"[^"]*"/g, "")].reduce(
        (depth, ch) => depth + (ch === "(" ? 1 : ch === ")" ? -1 : 0),
        0,
      );
      expect(parens).toBe(0);
      expect(text.startsWith(";nyquist plug-in\n;version 4\n")).toBe(true);
      const manifest = JSON.parse(
        await NodeFSP.readFile(NodePath.join(modsRoot, dir, "mod.json"), "utf8"),
      );
      expect(manifest.base).toBe(AUDACITY_NATIVE_MANIFEST.sha256);
      expect(manifest.defaultOn).toBe(false);
      const patch = await NodeFSP.readFile(NodePath.join(modsRoot, dir, "changes.patch"), "utf8");
      expect(patch).toContain(`+++ b/Plug-Ins/${file}`);
      const added = patch
        .split("\n")
        .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
        .map((line) => line.slice(1))
        .join("\n");
      expect(added + "\n").toBe(text);
    }
  });
});

describe("Audacity mod cleanup", () => {
  it("removes managed plug-ins and clears enabled mods", async () => {
    await using f = await fixture();
    await f.apps.install("audacity");
    const enabledMods = [AUDACITY_DETECT_PLOSIVES_MOD_ID];
    const state = await AUDACITY_NATIVE_MANIFEST.syncProfile(f.profile, new Set(enabledMods), {
      enabledMods,
    });
    const result = await AUDACITY_NATIVE_MANIFEST.cleanupProfile!(f.profile, state);
    expect(result.errors).toEqual([]);
    expect(result.state.enabledMods).toEqual([]);
    expect(
      await exists(NodePath.join(audacityPluginsDir(f.profile), AUDACITY_DETECT_PLOSIVES_FILENAME)),
    ).toBe(false);
  });
});
