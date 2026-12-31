// oxlint-disable effecttsgo/node-builtin-import -- Synthetic Store installs use disposable local files.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { CATALOG_NATIVE_MANIFESTS } from "./CatalogNativeSupport.ts";
import {
  createNativeExternalApps,
  isNativeExternalAppId,
  NATIVE_EXTERNAL_APP_MANIFESTS,
  type NativeExternalManifest,
  type NativeExternalRunner,
} from "./NativeExternalApp.ts";

async function fixture(
  manifest: NativeExternalManifest,
  signingTeam = manifest.teamId,
  build = manifest.bundleVersion,
) {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), `${manifest.id}-store-`));
  const id = manifest.id;
  const payload = Buffer.from(`synthetic ${id} dmg`);
  const launches: Array<{ file: string; args: readonly string[]; env: NodeJS.ProcessEnv }> = [];
  let running = false;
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
           <key>CFBundleVersion</key><string>${build ?? manifest.version}</string>
           <key>CFBundleShortVersionString</key><string>${manifest.version}</string>`,
        );
      }
      if (file === "/usr/bin/osascript") return { stdout: "1\n", stderr: "" };
      if (file === "/bin/ps") {
        const last = launches.at(-1);
        const command =
          last?.file === "/usr/bin/sandbox-exec"
            ? last.args.slice(2).join(" ")
            : last
              ? [last.file, ...last.args].join(" ")
              : "";
        return { stdout: running ? `S ${command}` : "", stderr: "" };
      }
      return {
        stdout: "",
        stderr: `Identifier=${manifest.bundleId}\nTeamIdentifier=${signingTeam}\n`,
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
      minDarwinMinor: undefined,
      sha256: NodeCrypto.createHash("sha256").update(payload).digest("hex"),
      bytes: payload.length,
      maxDownloadBytes: payload.length,
    },
  });
  return {
    apps,
    profile: apps.profileDir(id),
    launches,
    quit() {
      running = false;
    },
    [Symbol.asyncDispose]: () => NodeFSP.rm(root, { recursive: true, force: true }),
  };
}

describe("Catalog native apps", () => {
  it.each(Object.values(CATALOG_NATIVE_MANIFESTS))(
    "installs $id in a dedicated profile, blocks removal while running and removes cleanly",
    async (manifest) => {
      const { id } = manifest;
      expect(isNativeExternalAppId(id)).toBe(true);
      expect(manifest.systemAppNames).toEqual([]);
      expect(manifest.verifyGatekeeper).toBe(true);
      expect(manifest.teamId).toMatch(/^[A-Z0-9]{10}$/);
      await using f = await fixture(manifest);
      const installed = await f.apps.install(id);
      expect(installed).toMatchObject({ verified: true, source: "managed", enabledMods: [] });
      await f.apps.launch(id);
      expect(await f.apps.status(id)).toMatchObject({ running: true });
      expect(f.launches).toHaveLength(1);
      const launch = f.launches[0]!;
      if (id === "jan") {
        expect(launch.file).toBe("/usr/bin/sandbox-exec");
        expect(launch.env).toMatchObject({
          JAN_DATA_ROOT: NodePath.join(f.profile, "app-data"),
          JAN_DATA_FOLDER: NodePath.join(f.profile, "data"),
        });
      } else if (id === "cap") {
        expect(launch.file).toBe("/usr/bin/sandbox-exec");
        expect(launch.env).toMatchObject({
          CAP_GPUI_APP_DATA_DIR: NodePath.join(f.profile, "data"),
          CAP_GPUI_RECORDINGS_DIR: NodePath.join(f.profile, "recordings"),
        });
      } else {
        expect(launch.args).toContain(`--user-data-dir=${NodePath.join(f.profile, "data")}`);
      }
      await expect(f.apps.remove(id)).rejects.toThrow(/Quit/);
      f.quit();
      expect((await f.apps.remove(id)).installed).toBe(false);
    },
  );

  const blood = CATALOG_NATIVE_MANIFESTS["blood-browser"];

  it("refuses a Blood Browser bundle signed by another team", async () => {
    await using f = await fixture(blood, "OTHERTEAM1");
    await expect(f.apps.install(blood.id)).rejects.toThrow(/Developer ID/);
    expect((await f.apps.status(blood.id)).installed).toBe(false);
    expect(f.launches).toHaveLength(0);
  });

  it("refuses a different testing build with the same short version and signing team", async () => {
    await using f = await fixture(blood, blood.teamId, "1");
    await expect(f.apps.install(blood.id)).rejects.toThrow(/verification/);
    expect((await f.apps.status(blood.id)).installed).toBe(false);
  });

  it("isolates Blood Browser layouts, preserves activation order and never inherits credentials", async () => {
    expect(blood).toMatchObject({
      minDarwinMajor: 24,
      bundleId: "com.builder.blood-browser-local",
      verifyGatekeeper: true,
      systemAppNames: [],
      urls: [
        "https://github.com/BuilderIO/agent-native/releases/download/blood-browser-local-v0.1.14-test.2/Blood-Browser-Local-0.1.14-test.2-arm64.dmg",
      ],
    });
    await using f = await fixture(blood);
    const { id } = blood;
    const data = NodePath.join(f.profile, "data");
    const launch = blood.buildLaunch(f.profile, { PRIVATE_VALUE: "synthetic" }, undefined, [
      "outside",
    ]);
    expect(launch.env).not.toHaveProperty("PRIVATE_VALUE");
    expect(launch.env.BLOOD_STORE_MODS).toBe("");
    await f.apps.install(id);
    await f.apps.setMod(id, "arc-sidebar", true);
    await f.apps.setMod(id, "chrome", true);
    await f.apps.launch(id);
    expect(f.launches[0]).toMatchObject({
      args: [`--user-data-dir=${data}`],
      env: { HOME: f.profile, BLOOD_STORE_PROFILE: data, BLOOD_STORE_MODS: "arc-sidebar,chrome" },
    });
    await expect(f.apps.setMod(id, "chrome", false)).rejects.toThrow(/Quit/);
    f.quit();
    await f.apps.setMod(id, "chrome", false);
    await f.apps.launch(id);
    expect(f.launches[1]?.env.BLOOD_STORE_MODS).toBe("arc-sidebar");
    f.quit();
    await f.apps.setMod(id, "arc-sidebar", false);
    await f.apps.launch(id);
    expect(f.launches[2]?.env.BLOOD_STORE_MODS).toBe("");
  });

  it("rejects a redirected Blood Browser profile before launch", async () => {
    await using f = await fixture(blood);
    await f.apps.install(blood.id);
    const data = NodePath.join(f.profile, "data");
    await NodeFSP.rename(data, data + ".original");
    await NodeFSP.symlink(data + ".original", data);
    await expect(f.apps.launch(blood.id)).rejects.toThrow(/real directories/);
    expect(f.launches).toHaveLength(0);
  });
});
