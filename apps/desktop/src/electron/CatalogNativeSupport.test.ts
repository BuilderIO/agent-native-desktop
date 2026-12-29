// oxlint-disable effecttsgo/node-builtin-import -- Synthetic Store installs use disposable local files.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { CATALOG_NATIVE_MANIFESTS, type CatalogNativeAppId } from "./CatalogNativeSupport.ts";
import {
  createNativeExternalApps,
  isNativeExternalAppId,
  NATIVE_EXTERNAL_APP_MANIFESTS,
  type NativeExternalManifest,
  type NativeExternalRunner,
} from "./NativeExternalApp.ts";

async function fixture(manifest: NativeExternalManifest) {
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
  it.each(Object.keys(CATALOG_NATIVE_MANIFESTS) as CatalogNativeAppId[])(
    "installs %s in a dedicated profile, blocks removal while running and removes cleanly",
    async (id) => {
      expect(isNativeExternalAppId(id)).toBe(true);
      const manifest = CATALOG_NATIVE_MANIFESTS[id];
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
});
