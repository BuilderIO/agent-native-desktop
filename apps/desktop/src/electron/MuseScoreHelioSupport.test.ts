// oxlint-disable effecttsgo/node-builtin-import -- Synthetic Store installs use disposable local files.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { HELIO_NATIVE_MANIFEST as helio } from "./HelioSupport.ts";
import { MUSESCORE_NATIVE_MANIFEST as museScore } from "./MuseScoreSupport.ts";
import {
  createNativeExternalApps,
  NATIVE_EXTERNAL_APP_MANIFESTS,
  type NativeExternalManifest,
  type NativeExternalRunner,
} from "./NativeExternalApp.ts";

async function fixture(manifest: NativeExternalManifest) {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "music store-"));
  const id = manifest.id;
  const payload = Buffer.from("synthetic music app");
  const launches: Array<{ file: string; args: readonly string[]; env: NodeJS.ProcessEnv }> = [];
  let allowed = false;
  let running = false;
  let bareOpens = 0;
  const runner: NativeExternalRunner = {
    fetchImpl: async () => new Response(payload),
    execFile: async (file, args) => {
      if (file === "/usr/bin/ditto") {
        const contents = NodePath.join(args.at(-1)!, "Contents");
        await NodeFSP.mkdir(NodePath.join(contents, "MacOS"), { recursive: true });
        await NodeFSP.writeFile(NodePath.join(contents, "MacOS", manifest.executableName), "");
        await NodeFSP.writeFile(
          NodePath.join(contents, "Info.plist"),
          `<key>CFBundleIdentifier</key><string>${manifest.bundleId}</string>
           <key>CFBundleShortVersionString</key><string>${manifest.version}</string>`,
        );
      }
      if (file === "/usr/sbin/spctl" && !allowed) throw new Error("Rejected");
      if (file === "/usr/bin/open") bareOpens++;
      if (file === "/usr/bin/osascript") return { stdout: "1", stderr: "" };
      if (file === "/bin/ps") {
        const last = launches.at(-1);
        const stdout = running && last ? `S ${last.file} ${last.args.join(" ")}` : "";
        return { stdout, stderr: "" };
      }
      return {
        stdout: "",
        stderr: `Identifier=${manifest.bundleId}\nTeamIdentifier=${manifest.teamId}\n`,
      };
    },
    spawn(file, args, env) {
      running = true;
      launches.push({ file, args, env });
      return { pid: process.pid };
    },
  };
  const apps = createNativeExternalApps(root, true, runner, {
    ...NATIVE_EXTERNAL_APP_MANIFESTS,
    [id]: {
      ...manifest,
      minDarwinMajor: 0,
      sha256: NodeCrypto.createHash("sha256").update(payload).digest("hex"),
      bytes: payload.length,
      maxDownloadBytes: payload.length,
    },
  });
  const profile = apps.profileDir(id);
  return {
    apps,
    profile,
    launches,
    root,
    allow() {
      allowed = true;
    },
    quit() {
      running = false;
    },
    bareOpens: () => bareOpens,
    setMod: (enabled: boolean) => apps.setMod(id, manifest.mods[0]!.id, enabled),
    [Symbol.asyncDispose]: () => NodeFSP.rm(root, { recursive: true, force: true }),
  };
}

describe.each([museScore, helio])("$name", (app) => {
  it("requires Gatekeeper, guards the managed executable and preserves music on removal", async () => {
    await using f = await fixture(app);
    const id = app.id;
    await expect(f.apps.install(id)).rejects.toThrow(/verification/);
    f.allow();
    const installed = await f.apps.install(id);
    expect(installed).toMatchObject({ verified: true, source: "managed", enabledMods: [] });
    const project = NodePath.join(
      f.profile,
      "Documents",
      id === "helio" ? "song.helio" : "score.mscz",
    );
    await NodeFSP.writeFile(project, "music");
    if (id === "helio") await f.setMod(true);
    else
      expect(installed.mods.map((mod) => mod.id)).toEqual(["find-parallels", "check-page-turns"]);
    await f.apps.launch(id);
    await f.apps.launch(id);
    expect(f.launches).toHaveLength(1);
    expect(f.bareOpens()).toBe(0);
    expect(f.launches[0]).toEqual({
      file: NodePath.join(installed.appPath!, "Contents/MacOS", app.executableName),
      args: [],
      env: {
        HOME: f.profile,
        CFFIXED_USER_HOME: f.profile,
        TMPDIR: NodePath.join(f.profile, "tmp") + NodePath.sep,
        PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
        LANG: "en_US.UTF-8",
      },
    });
    if (id === "helio") await expect(f.setMod(false)).rejects.toThrow(/Quit/);
    await expect(f.apps.remove(id)).rejects.toThrow(/Quit/);
    f.quit();
    expect((await f.apps.remove(id)).installed).toBe(false);
    expect(await NodeFSP.readFile(project, "utf8")).toBe("music");
    if (id === "helio") {
      await expect(
        NodeFSP.stat(NodePath.join(f.profile, "Documents/Helio/scales.json")),
      ).rejects.toMatchObject({ code: "ENOENT" });
    }
  });

  it("rejects a redirected profile before writing preferences", async () => {
    await using f = await fixture(app);
    await NodeFSP.mkdir(NodePath.dirname(f.profile));
    await NodeFSP.symlink(f.root, f.profile);
    await expect(f.apps.prepareEdit(app.id)).rejects.toThrow(/must be|real directories/);
    await expect(NodeFSP.stat(NodePath.join(f.root, "Documents"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});

it("applies and undoes MuseScore startup preferences while rejecting arbitrary arguments", async () => {
  await using f = await fixture(museScore);
  const { workspace } = await f.apps.prepareEdit("musescore");
  const path = NodePath.join(workspace, "startup.json");
  await NodeFSP.writeFile(path, '{"session":"start-empty"}');
  const args = () => museScore.buildLaunch(f.profile, {}).args;
  expect(args()).toEqual(["--session-type", "start-empty"]);
  await NodeFSP.writeFile(path, '{"session":"--factory-settings"}');
  expect(args).toThrow(/session/);
  await f.apps.rollbackEdit("musescore");
  expect(args()).toEqual([]);
});

it("updates and undoes a Helio scale while preserving native edits", async () => {
  await using f = await fixture(helio);
  await f.setMod(true);
  const path = NodePath.join(f.profile, "Documents/Helio/scales.json");
  const initial = await NodeFSP.readFile(path, "utf8");
  const { workspace } = await f.apps.prepareEdit("helio");
  const input = NodePath.join(workspace, "scale.json");
  await NodeFSP.writeFile(input, '{"name":"Test","intervals":[3,4,5]}');
  await f.setMod(true);
  expect(JSON.parse(await NodeFSP.readFile(path, "utf8"))).toEqual({
    scales: { scale: [{ name: "Test", period: 12, intervals: "3 4 5" }] },
  });
  await NodeFSP.writeFile(input, '{"name":"Bad","intervals":[3,4,4]}');
  await expect(f.setMod(true)).rejects.toThrow(/12/);
  await f.apps.rollbackEdit("helio");
  expect(await NodeFSP.readFile(path, "utf8")).toBe(initial);
  await NodeFSP.writeFile(path, "native changes");
  await f.setMod(false);
  await expect(f.setMod(true)).rejects.toThrow(/already has custom scales/);
  expect(await NodeFSP.readFile(path, "utf8")).toBe("native changes");
  await NodeFSP.rename(path, NodePath.join(f.profile, "Library/Helio/scales.json"));
  await expect(f.setMod(true)).rejects.toThrow(/already has custom scales/);
  await expect(NodeFSP.stat(path)).rejects.toMatchObject({ code: "ENOENT" });
});

it("adds playable Helio arpeggios, keeps the scale mod independent and preserves native collections", async () => {
  await using f = await fixture(helio);
  const documents = NodePath.join(f.profile, "Documents/Helio");
  const arps = NodePath.join(documents, "arpeggiators.json");
  const scales = NodePath.join(documents, "scales.json");
  const toggle = (id: string, enabled: boolean) => f.apps.setMod("helio", id, enabled);

  await toggle("arpeggio-patterns", true);
  await expect(NodeFSP.stat(scales)).rejects.toMatchObject({ code: "ENOENT" });
  const { arpeggiators } = JSON.parse(await NodeFSP.readFile(arps, "utf8")) as {
    arpeggiators: {
      arpeggiator: Array<{
        name: string;
        sequence: {
          key: Array<{ key: number; period: number; ts: number; len: number; barStart?: boolean }>;
        };
      }>;
    };
  };
  expect(arpeggiators.arpeggiator.map((a) => a.name)).toEqual([
    "Up",
    "Down",
    "Up and down",
    "Alberti",
    "Sparkle",
  ]);
  const pitches = arpeggiators.arpeggiator.map(({ sequence }) =>
    sequence.key.map(({ key, period }) => [60, 64, 67][key / 2]! + period * 12),
  );
  expect(pitches[0]).toEqual([60, 64, 67, 72, 60, 64, 67, 72]);
  expect(pitches[1]).toEqual(pitches[0]!.toReversed());
  expect(new Set(pitches.map((notes) => notes.join(","))).size).toBe(5);
  for (const { sequence } of arpeggiators.arpeggiator) {
    const keys = sequence.key;
    // One bar of four beats (16 ticks each), gapless, and every key maps onto a chord of 3 or more notes.
    expect(keys.filter((k) => k.barStart)).toHaveLength(1);
    expect(keys[0]?.barStart).toBe(true);
    keys.forEach((k, i) => {
      expect([0, 2, 4]).toContain(k.key);
      expect([0, 1]).toContain(k.period);
      expect(k.ts).toBe(i === 0 ? 0 : keys[i - 1]!.ts + keys[i - 1]!.len);
    });
    const last = keys.at(-1)!;
    expect(last.ts + last.len).toBe(64);
  }

  await toggle("custom-scale", true);
  await toggle("arpeggio-patterns", false);
  await expect(NodeFSP.stat(arps)).rejects.toMatchObject({ code: "ENOENT" });
  expect(JSON.parse(await NodeFSP.readFile(scales, "utf8")).scales.scale[0].name).toBe(
    "Studio Blues",
  );

  // A collection the user saved from Helio is never replaced or removed.
  await NodeFSP.writeFile(arps, '{"arpeggiators":{"arpeggiator":[]}}');
  await expect(toggle("arpeggio-patterns", true)).rejects.toThrow(
    /already has custom arpeggiators/,
  );
  await toggle("arpeggio-patterns", false);
  expect(await NodeFSP.readFile(arps, "utf8")).toBe('{"arpeggiators":{"arpeggiator":[]}}');
  await NodeFSP.rename(arps, NodePath.join(f.profile, "Library/Helio/arpeggiators.json"));
  await expect(toggle("arpeggio-patterns", true)).rejects.toThrow(
    /already has custom arpeggiators/,
  );
  await expect(NodeFSP.stat(arps)).rejects.toMatchObject({ code: "ENOENT" });
});

it("leaves a Helio arpeggio file the user saved after enabling in place on disable", async () => {
  await using f = await fixture(helio);
  const arps = NodePath.join(f.profile, "Documents/Helio/arpeggiators.json");
  await f.apps.setMod("helio", "arpeggio-patterns", true);
  await NodeFSP.writeFile(arps, '{"arpeggiators":{"arpeggiator":[{"name":"Mine"}]}}');
  await f.apps.setMod("helio", "custom-scale", true);
  await f.apps.setMod("helio", "custom-scale", false);
  await f.apps.setMod("helio", "arpeggio-patterns", false);
  expect(await NodeFSP.readFile(arps, "utf8")).toContain("Mine");
});
