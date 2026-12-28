// oxlint-disable effecttsgo/node-builtin-import -- Synthetic Store installs use disposable local files.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { FIREFOX_NATIVE_MANIFEST as firefox } from "./FirefoxSupport.ts";
import {
  createNativeExternalApps,
  isNativeExternalAppId,
  NATIVE_EXTERNAL_APP_MANIFESTS,
  type NativeExternalManifest,
  type NativeExternalRunner,
} from "./NativeExternalApp.ts";

async function fixture(manifest: NativeExternalManifest) {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "firefox-store-"));
  const id = manifest.id;
  const payload = Buffer.from("synthetic firefox dmg");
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
      if (file === "/usr/bin/osascript") {
        shown.push(args.slice(-2));
        return { stdout: "1\n", stderr: "" };
      }
      if (file === "/bin/ps") {
        const last = launches.at(-1);
        const command = last ? [last.file, ...last.args].join(" ") : "";
        const shownCommand = personal
          ? "/Applications/Firefox.app/Contents/MacOS/firefox"
          : command;
        const stdout = running ? `S ${shownCommand}` : "";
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

describe("Firefox", () => {
  it("installs official Firefox, launches in an isolated profile and uninstalls cleanly", async () => {
    expect(isNativeExternalAppId("firefox")).toBe(true);
    expect(firefox.systemAppNames).toEqual([]);
    expect(firefox.teamId).toBe("43AQ936H96");
    await using f = await fixture(firefox);
    await expect(f.apps.install("firefox")).rejects.toThrow(/verification/);
    f.allow();
    const installed = await f.apps.install("firefox");
    expect(installed).toMatchObject({ verified: true, source: "managed", enabledMods: [] });
    await f.apps.launch("firefox");
    expect(await f.apps.launch("firefox")).toMatchObject({ running: true });
    expect(f.launches).toHaveLength(1);
    const launch = f.launches[0]!;
    expect(launch.args).toEqual([
      "--new-instance",
      "--no-remote",
      "--profile",
      NodePath.join(f.profile, "firefox-profile"),
    ]);
    expect(launch.env).toMatchObject({
      MOZ_NO_REMOTE: "1",
      MOZ_LEGACY_PROFILES: "1",
      XDG_CONFIG_HOME: NodePath.join(f.profile, "xdg"),
      XDG_DATA_HOME: NodePath.join(f.profile, "data"),
      XDG_STATE_HOME: NodePath.join(f.profile, "state"),
      XDG_CACHE_HOME: NodePath.join(f.profile, "cache"),
    });
    expect(f.shown).toEqual([
      [String(process.pid), NodePath.join(installed.appPath!, "Contents/MacOS/firefox")],
    ]);
    expect(f.bareOpens()).toBe(0);
    await expect(f.apps.remove("firefox")).rejects.toThrow(/Quit/);
    // A personal copy holding that PID is ignored because its argv lacks our profile dir.
    f.reuseProcessNumber();
    expect(await f.apps.status("firefox")).toMatchObject({ running: false });
    await f.apps.launch("firefox");
    expect(f.launches).toHaveLength(2);
    f.quit();
    expect((await f.apps.remove("firefox")).installed).toBe(false);
  });
});
