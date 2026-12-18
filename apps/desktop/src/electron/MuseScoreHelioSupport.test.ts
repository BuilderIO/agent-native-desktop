// @effect-diagnostics nodeBuiltinImport:off -- Synthetic Store installs use disposable local files.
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
    await f.setMod(true);
    await f.apps.launch(id);
    await f.apps.launch(id);
    expect(f.launches).toHaveLength(1);
    expect(f.bareOpens()).toBe(0);
    expect(f.launches[0]).toEqual({
      file: NodePath.join(installed.appPath!, "Contents/MacOS", app.executableName),
      args: id === "helio" ? [] : ["--session-type", "start-with-new"],
      env: {
        HOME: f.profile,
        CFFIXED_USER_HOME: f.profile,
        TMPDIR: NodePath.join(f.profile, "tmp") + NodePath.sep,
        PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
        LANG: "en_US.UTF-8",
      },
    });
    await expect(f.setMod(false)).rejects.toThrow(/Quit/);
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
    await expect(f.setMod(true)).rejects.toThrow(/real directories/);
    await expect(NodeFSP.stat(NodePath.join(f.root, "Documents"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});

it("restores the MuseScore startup choice after the mod and rejects arbitrary arguments", async () => {
  await using f = await fixture(museScore);
  const { workspace } = await f.apps.prepareEdit("musescore");
  const path = NodePath.join(workspace, "startup.json");
  await NodeFSP.writeFile(path, '{"session":"start-empty"}');
  const args = (mods: readonly string[]) =>
    museScore.buildLaunch(f.profile, {}, undefined, mods).args;
  expect(args((await f.setMod(true)).enabledMods)).toEqual(["--session-type", "start-with-new"]);
  expect(args((await f.setMod(false)).enabledMods)).toEqual(["--session-type", "start-empty"]);
  await NodeFSP.writeFile(path, '{"session":"--factory-settings"}');
  await expect(f.setMod(true)).rejects.toThrow(/session/);
  await f.apps.rollbackEdit("musescore");
  expect(args([])).toEqual([]);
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
