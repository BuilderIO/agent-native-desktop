// oxlint-disable effecttsgo/node-builtin-import -- Synthetic Store installs use disposable local files.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  createNativeExternalApps,
  NATIVE_EXTERNAL_APP_MANIFESTS,
  type NativeExternalManifest,
  type NativeExternalRunner,
} from "./NativeExternalApp.ts";
import {
  PHOTO_DRAWING_APP_IDS,
  PHOTO_DRAWING_MANIFESTS,
  type PhotoDrawingAppId,
} from "./PhotoDrawingSupport.ts";

async function fixture(manifest: NativeExternalManifest) {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "creative-store-"));
  const id = manifest.id;
  const payload = Buffer.from(`synthetic-${id}`);
  const launches: Array<{ file: string; args: readonly string[]; env: NodeJS.ProcessEnv }> = [];
  let allowed = false;
  let running = false;
  let bareOpens = 0;
  let personal = false;
  const shown: string[][] = [];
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
      if (file === "/usr/bin/osascript") shown.push(args.slice(-2));
      if (file === "/bin/ps") {
        const last = launches.at(-1);
        const command = last?.file === "/usr/bin/sandbox-exec" ? last.args.slice(2) : [];
        const shownCommand = personal
          ? `/Applications/${manifest.bundleName}/Contents/MacOS/${manifest.executableName}`
          : command.join(" ");
        return { stdout: running ? `S ${shownCommand}` : "", stderr: "" };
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
      minDarwinMinor: 0,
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
    allow() {
      allowed = true;
    },
    quit() {
      running = false;
    },
    bareOpens: () => bareOpens,
    shown,
    reuseProcessNumber() {
      personal = true;
    },
    [Symbol.asyncDispose]: () => NodeFSP.rm(root, { recursive: true, force: true }),
  };
}

describe.each<PhotoDrawingAppId>(PHOTO_DRAWING_APP_IDS)("%s", (id) => {
  it("installs, launches in an isolated profile, activates its own window and removes cleanly", async () => {
    const manifest = PHOTO_DRAWING_MANIFESTS[id];
    await using f = await fixture(manifest);
    f.allow();
    const installed = await f.apps.install(id);
    expect(installed).toMatchObject({ verified: true, source: "managed", enabledMods: [] });
    await f.apps.launch(id);
    expect(await f.apps.launch(id)).toMatchObject({ running: true });
    expect(f.launches).toHaveLength(1);
    expect(f.launches[0]!.file).toBe("/usr/bin/sandbox-exec");
    expect(f.launches[0]!.args[1]).toContain("(deny user-preference*)");
    expect(f.launches[0]!.env).toMatchObject({
      HOME: f.profile,
      CFFIXED_USER_HOME: f.profile,
      XDG_CONFIG_HOME: NodePath.join(f.profile, "config"),
    });
    if (id === "gimp") {
      expect(f.launches[0]!.env.GIMP3_DIRECTORY).toBe(
        NodePath.join(f.profile, "config", "GIMP", "3.2"),
      );
      expect(f.launches[0]!.args).toContain("--new-instance");
    }
    if (id === "inkscape") {
      expect(f.launches[0]!.env.INKSCAPE_PROFILE_DIR).toBe(
        NodePath.join(f.profile, "config", "inkscape"),
      );
      expect(f.launches[0]!.env.INKSCAPE_APP_ID_TAG).toBe("agentnative");
    }
    if (id === "frescobaldi") {
      expect(f.launches[0]!.args).toContain("--new");
    }
    expect(f.shown).toEqual([
      [
        String(process.pid),
        NodePath.join(installed.appPath!, "Contents/MacOS", manifest.executableName),
      ],
    ]);
    expect(f.bareOpens()).toBe(0);
    await expect(f.apps.remove(id)).rejects.toThrow(/Quit/);
    f.reuseProcessNumber();
    expect(await f.apps.status(id)).toMatchObject({ running: false });
    await f.apps.launch(id);
    expect(f.shown).toHaveLength(1);
    expect(f.launches).toHaveLength(2);
    f.quit();
    expect((await f.apps.remove(id)).installed).toBe(false);
  });
});
