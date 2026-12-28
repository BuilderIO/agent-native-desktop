// oxlint-disable effecttsgo/node-builtin-import -- Synthetic Store installs use disposable local files.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { KDENLIVE_NATIVE_MANIFEST as kdenlive } from "./KdenliveSupport.ts";
import {
  createNativeExternalApps,
  NATIVE_EXTERNAL_APP_MANIFESTS,
  type NativeExternalManifest,
  type NativeExternalRunner,
} from "./NativeExternalApp.ts";

async function fixture(manifest: NativeExternalManifest) {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "video store-"));
  const id = manifest.id;
  const payload = Buffer.from("synthetic video app");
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
        // sandbox-exec replaces itself with the app, so ps shows only the app.
        const command = last?.file === "/usr/bin/sandbox-exec" ? last.args.slice(2) : [];
        const stdout = running ? `S ${command.join(" ")}` : "";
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

describe("Kdenlive", () => {
  it("sees its own window, switches mods while open and blocks only removal", async () => {
    await using f = await fixture(kdenlive);
    f.allow();
    const installed = await f.apps.install("kdenlive");
    expect(installed).toMatchObject({ verified: true, source: "managed", enabledMods: [] });
    await f.apps.launch("kdenlive");
    expect(await f.apps.launch("kdenlive")).toMatchObject({ running: true });
    expect(f.launches).toHaveLength(1);
    expect(f.launches[0]!.file).toBe("/usr/bin/sandbox-exec");
    expect(f.launches[0]!.args[1]).toContain("(deny user-preference*)");
    expect(f.launches[0]!.env).toMatchObject({
      HOME: f.profile,
      XDG_CONFIG_HOME: NodePath.join(f.profile, "config"),
    });
    await f.setMod(true);
    await f.setMod(false);
    await expect(f.apps.remove("kdenlive")).rejects.toThrow(/Quit/);
    f.quit();
    expect((await f.apps.remove("kdenlive")).installed).toBe(false);
  });
});
