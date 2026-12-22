// oxlint-disable effecttsgo/node-builtin-import -- Unit tests exercise MuseScore QML mod syncing in disposable temp roots.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  buildCheckPageTurnsQml,
  buildFindParallelsQml,
  findParallelIntervals,
  findTightPageTurns,
  MUSESCORE_CHECK_PAGE_TURNS_FILENAME,
  MUSESCORE_CHECK_PAGE_TURNS_MOD_ID,
  MUSESCORE_CHECK_PAGE_TURNS_URI,
  MUSESCORE_FIND_PARALLELS_FILENAME,
  MUSESCORE_FIND_PARALLELS_MOD_ID,
  MUSESCORE_FIND_PARALLELS_URI,
  museScoreExtensionsConfigPath,
  museScorePluginsDir,
} from "./MuseScoreModsSupport.ts";
import { MUSESCORE_NATIVE_MANIFEST } from "./MuseScoreSupport.ts";
import {
  createNativeExternalApps,
  NATIVE_EXTERNAL_APP_MANIFESTS,
  type NativeExternalRunner,
} from "./NativeExternalApp.ts";

async function museScoreFixture() {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "musescore-mods-"));
  const payload = Buffer.from("synthetic musescore bundle");
  let running = false;
  const runner: NativeExternalRunner = {
    fetchImpl: async () => new Response(payload),
    execFile: async (file, args) => {
      if (file === "/usr/bin/ditto") {
        const contents = NodePath.join(args.at(-1)!, "Contents");
        await NodeFSP.mkdir(NodePath.join(contents, "MacOS"), { recursive: true });
        await NodeFSP.writeFile(
          NodePath.join(contents, "MacOS", MUSESCORE_NATIVE_MANIFEST.executableName),
          "",
        );
        await NodeFSP.writeFile(
          NodePath.join(contents, "Info.plist"),
          `<key>CFBundleIdentifier</key><string>${MUSESCORE_NATIVE_MANIFEST.bundleId}</string>
           <key>CFBundleShortVersionString</key><string>${MUSESCORE_NATIVE_MANIFEST.version}</string>`,
        );
      }
      if (file === "/bin/ps") {
        const execPath = NodePath.join(
          root,
          "musescore",
          MUSESCORE_NATIVE_MANIFEST.bundleName,
          "Contents/MacOS",
          MUSESCORE_NATIVE_MANIFEST.executableName,
        );
        return { stdout: running ? `S ${execPath}` : "", stderr: "" };
      }
      return {
        stdout: "",
        stderr: `Identifier=${MUSESCORE_NATIVE_MANIFEST.bundleId}\nTeamIdentifier=${MUSESCORE_NATIVE_MANIFEST.teamId}\n`,
      };
    },
    spawn: () => {
      running = true;
      return { pid: process.pid };
    },
  };
  const apps = createNativeExternalApps(root, true, runner, {
    ...NATIVE_EXTERNAL_APP_MANIFESTS,
    musescore: {
      ...MUSESCORE_NATIVE_MANIFEST,
      minDarwinMajor: 0,
      sha256: NodeCrypto.createHash("sha256").update(payload).digest("hex"),
      bytes: payload.length,
      maxDownloadBytes: payload.length,
    },
  });
  return {
    apps,
    root,
    profile: apps.profileDir("musescore"),
    setRunning: (value: boolean) => {
      running = value;
    },
    [Symbol.asyncDispose]: () => NodeFSP.rm(root, { recursive: true, force: true }),
  };
}

async function exists(filePath: string): Promise<boolean> {
  return NodeFSP.lstat(filePath).then(
    () => true,
    (error) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    },
  );
}

describe("MuseScore QML analysis helpers", () => {
  it("detects parallel 5ths, octaves and unisons while ignoring 3rds, contrary, oblique, rests and ties", () => {
    const findings = findParallelIntervals([
      // Parallel 3rds (clean)
      { tick: 0, measureNo: 1, pitchA: 72, pitchB: 64 },
      { tick: 480, measureNo: 1, pitchA: 74, pitchB: 65 },
      // Parallel 5th: G4(67)/C4(60) -> A4(69)/D4(62)
      { tick: 1920, measureNo: 2, pitchA: 67, pitchB: 60 },
      { tick: 2400, measureNo: 2, pitchA: 69, pitchB: 62 },
      // Contrary motion to E4(64)/G4(67) (clean)
      { tick: 2880, measureNo: 2, pitchA: 67, pitchB: 64 },
      // Parallel octave across barline: C5(72)/C4(60) -> D5(74)/D4(62)
      { tick: 3360, measureNo: 2, pitchA: 72, pitchB: 60 },
      { tick: 3840, measureNo: 3, pitchA: 74, pitchB: 62 },
      // Tied continuation should not re-trigger
      { tick: 4320, measureNo: 3, pitchA: 74, pitchB: 62, tiedA: true },
      // Oblique motion (clean)
      { tick: 4800, measureNo: 3, pitchA: 76, pitchB: 62, restAfter: true },
      // Separated by rest: C5/F4 -> D5/G4 must NOT trigger across the rest
      { tick: 5760, measureNo: 4, pitchA: 72, pitchB: 65, restAfter: true },
      { tick: 6720, measureNo: 4, pitchA: 74, pitchB: 67 },
      // Parallel unison: C4/C4 -> D4/D4
      { tick: 7200, measureNo: 5, pitchA: 60, pitchB: 60 },
      { tick: 7680, measureNo: 5, pitchA: 62, pitchB: 62 },
    ]);

    expect(findings).toEqual([
      { kind: "Parallel 5th", fromTick: 1920, toTick: 2400, fromMeasure: 2, toMeasure: 2 },
      { kind: "Parallel octave", fromTick: 3360, toTick: 3840, fromMeasure: 2, toMeasure: 3 },
      { kind: "Parallel unison", fromTick: 7200, toTick: 7680, fromMeasure: 5, toMeasure: 5 },
    ]);
  });

  it("flags tight page turns and tied page breaks while skipping comfortable rests", () => {
    const boundaries = [
      {
        pageFrom: 1,
        pageTo: 2,
        measureFrom: 20,
        measureTo: 21,
        trailingRestBeats: 0,
        leadingRestBeats: 0,
      },
      {
        pageFrom: 2,
        pageTo: 3,
        measureFrom: 40,
        measureTo: 41,
        trailingRestBeats: 4,
        leadingRestBeats: 4,
      },
      {
        pageFrom: 3,
        pageTo: 4,
        measureFrom: 52,
        measureTo: 53,
        trailingRestBeats: 1,
        leadingRestBeats: 0,
      },
      {
        pageFrom: 4,
        pageTo: 5,
        measureFrom: 64,
        measureTo: 65,
        trailingRestBeats: 4,
        leadingRestBeats: 4,
        tiedAcrossBreak: true,
      },
    ];

    expect(findTightPageTurns(boundaries, { minRestBeats: 4 })).toEqual([
      {
        pageFrom: 1,
        pageTo: 2,
        measureFrom: 20,
        measureTo: 21,
        totalRestBeats: 0,
        tiedAcrossBreak: false,
      },
      {
        pageFrom: 3,
        pageTo: 4,
        measureFrom: 52,
        measureTo: 53,
        totalRestBeats: 1,
        tiedAcrossBreak: false,
      },
      {
        pageFrom: 4,
        pageTo: 5,
        measureFrom: 64,
        measureTo: 65,
        totalRestBeats: 0,
        tiedAcrossBreak: true,
      },
    ]);

    expect(findTightPageTurns(boundaries, { minRestBeats: 4, oddToEvenOnly: true })).toEqual([
      {
        pageFrom: 1,
        pageTo: 2,
        measureFrom: 20,
        measureTo: 21,
        totalRestBeats: 0,
        tiedAcrossBreak: false,
      },
      {
        pageFrom: 3,
        pageTo: 4,
        measureFrom: 52,
        measureTo: 53,
        totalRestBeats: 1,
        tiedAcrossBreak: false,
      },
    ]);
  });

  it("generates read-only QML plugins that never mutate score colors or undo history", () => {
    const parallelsQml = buildFindParallelsQml();
    const turnsQml = buildCheckPageTurnsQml();

    for (const qml of [parallelsQml, turnsQml]) {
      expect(qml).toContain('pluginType: "dialog"');
      expect(qml).not.toContain("categoryCode:");
      expect(qml).not.toContain("startCmd");
      expect(qml).not.toContain("endCmd");
      expect(qml).not.toContain(".color =");
      expect(qml).toContain("curScore.selection.select");
    }
    expect(parallelsQml).toContain('title: "Find parallels"');
    expect(turnsQml).toContain('title: "Check page turns"');
    expect(turnsQml).toContain("curScore.pages");
  });
});

describe("MuseScore 2-mod lifecycle (A, B, both, neither, rollback, preservation)", () => {
  it("installs and removes each QML plugin independently while preserving user plugins, scores and config entries", async () => {
    await using f = await museScoreFixture();
    const installed = await f.apps.install("musescore");
    expect(installed.mods.map((m) => m.id)).toEqual([
      MUSESCORE_FIND_PARALLELS_MOD_ID,
      MUSESCORE_CHECK_PAGE_TURNS_MOD_ID,
    ]);

    const pluginsDir = museScorePluginsDir(f.profile);
    const configPath = museScoreExtensionsConfigPath(f.profile);
    const parallelsPath = NodePath.join(pluginsDir, MUSESCORE_FIND_PARALLELS_FILENAME);
    const turnsPath = NodePath.join(pluginsDir, MUSESCORE_CHECK_PAGE_TURNS_FILENAME);

    // Neither enabled initially -> zero managed files
    expect(await exists(parallelsPath)).toBe(false);
    expect(await exists(turnsPath)).toBe(false);
    expect(await exists(configPath)).toBe(false);

    // Seed a personal user plugin, user score, and existing extensions/config.json entry
    await NodeFSP.mkdir(pluginsDir, { recursive: true, mode: 0o700 });
    await NodeFSP.mkdir(NodePath.dirname(configPath), { recursive: true, mode: 0o700 });
    const personalPlugin = NodePath.join(pluginsDir, "my-personal-plugin.qml");
    const personalScore = NodePath.join(f.profile, "Documents", "symphony.mscz");
    await NodeFSP.writeFile(personalPlugin, "// user plugin\n");
    await NodeFSP.writeFile(personalScore, "score-data");
    const userConfigEntry = {
      uri: "musescore://extensions/v1/my-personal-plugin.qml",
      actions: [{ code: "main", exec_point: "manually" }],
    };
    await NodeFSP.writeFile(configPath, JSON.stringify([userConfigEntry], null, 2) + "\n");

    // A only: Find parallels
    await f.apps.setMod("musescore", MUSESCORE_FIND_PARALLELS_MOD_ID, true);
    expect(await exists(parallelsPath)).toBe(true);
    expect(await exists(turnsPath)).toBe(false);
    const configA = JSON.parse(await NodeFSP.readFile(configPath, "utf8")) as Array<{
      uri: string;
    }>;
    expect(configA.map((entry) => entry.uri)).toEqual([
      userConfigEntry.uri,
      MUSESCORE_FIND_PARALLELS_URI,
    ]);

    // Both: Find parallels + Check page turns
    await f.apps.setMod("musescore", MUSESCORE_CHECK_PAGE_TURNS_MOD_ID, true);
    expect(await exists(parallelsPath)).toBe(true);
    expect(await exists(turnsPath)).toBe(true);
    const configBoth = JSON.parse(await NodeFSP.readFile(configPath, "utf8")) as Array<{
      uri: string;
    }>;
    expect(configBoth.map((entry) => entry.uri)).toEqual([
      userConfigEntry.uri,
      MUSESCORE_FIND_PARALLELS_URI,
      MUSESCORE_CHECK_PAGE_TURNS_URI,
    ]);

    // B only: disable Find parallels, keep Check page turns
    await f.apps.setMod("musescore", MUSESCORE_FIND_PARALLELS_MOD_ID, false);
    expect(await exists(parallelsPath)).toBe(false);
    expect(await exists(turnsPath)).toBe(true);
    const configB = JSON.parse(await NodeFSP.readFile(configPath, "utf8")) as Array<{
      uri: string;
    }>;
    expect(configB.map((entry) => entry.uri)).toEqual([
      userConfigEntry.uri,
      MUSESCORE_CHECK_PAGE_TURNS_URI,
    ]);

    // Disable B -> back to neither, user plugin and config entry preserved
    await f.apps.setMod("musescore", MUSESCORE_CHECK_PAGE_TURNS_MOD_ID, false);
    expect(await exists(parallelsPath)).toBe(false);
    expect(await exists(turnsPath)).toBe(false);
    const configNone = JSON.parse(await NodeFSP.readFile(configPath, "utf8")) as Array<{
      uri: string;
    }>;
    expect(configNone).toEqual([userConfigEntry]);
    expect(await NodeFSP.readFile(personalPlugin, "utf8")).toBe("// user plugin\n");

    // Re-enable both, then remove app -> managed plugins cleaned up, user score & plugin preserved
    await f.apps.setMod("musescore", MUSESCORE_FIND_PARALLELS_MOD_ID, true);
    await f.apps.setMod("musescore", MUSESCORE_CHECK_PAGE_TURNS_MOD_ID, true);
    const removed = await f.apps.remove("musescore");
    expect(removed.installed).toBe(false);
    expect(removed.enabledMods).toEqual([]);
    expect(await exists(parallelsPath)).toBe(false);
    expect(await exists(turnsPath)).toBe(false);
    expect(await NodeFSP.readFile(personalPlugin, "utf8")).toBe("// user plugin\n");
    expect(await NodeFSP.readFile(personalScore, "utf8")).toBe("score-data");
  });

  it("removes extensions/config.json when it was created solely for managed mods", async () => {
    await using f = await museScoreFixture();
    await f.apps.install("musescore");
    const configPath = museScoreExtensionsConfigPath(f.profile);
    await f.apps.setMod("musescore", MUSESCORE_FIND_PARALLELS_MOD_ID, true);
    expect(await exists(configPath)).toBe(true);
    await f.apps.setMod("musescore", MUSESCORE_FIND_PARALLELS_MOD_ID, false);
    expect(await exists(configPath)).toBe(false);
  });

  it("rejects symlinked plugin directories and target files", async () => {
    await using f = await museScoreFixture();
    await f.apps.install("musescore");
    const outside = NodePath.join(f.root, "outside");
    await NodeFSP.mkdir(outside, { recursive: true });
    const msDocs = NodePath.join(f.profile, "Documents", "MuseScore4");
    await NodeFSP.mkdir(msDocs, { recursive: true });
    await NodeFSP.symlink(outside, NodePath.join(msDocs, "Plugins"));
    await expect(f.apps.setMod("musescore", MUSESCORE_FIND_PARALLELS_MOD_ID, true)).rejects.toThrow(
      /real directories/,
    );
  });
});
