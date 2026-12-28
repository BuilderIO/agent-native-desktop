// oxlint-disable effecttsgo/node-builtin-import -- Synthetic Store installs use disposable local files.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { describe, expect, it } from "vite-plus/test";
import {
  createNativeExternalApps,
  isNativeExternalAppId,
  NATIVE_EXTERNAL_APP_MANIFESTS,
  type NativeExternalManifest,
  type NativeExternalRunner,
} from "./NativeExternalApp.ts";
import {
  OFFICE_CAD_APP_IDS,
  OFFICE_CAD_NATIVE_MANIFESTS,
  type OfficeCadAppId,
} from "./OfficeCadSupport.ts";

async function fixture(manifest: NativeExternalManifest, plistVersion = manifest.version) {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "office cad-"));
  const id = manifest.id;
  const payload = Buffer.from(`synthetic ${id} dmg`);
  const launches: Array<{ file: string; args: readonly string[]; env: NodeJS.ProcessEnv }> = [];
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
           <key>CFBundleShortVersionString</key><string>${plistVersion}</string>`,
        );
      }
      if (file === "/usr/bin/open") bareOpens++;
      if (file === "/usr/bin/osascript") shown.push(args.slice(-2));
      if (file === "/bin/ps") {
        const last = launches.at(-1);
        const command =
          last?.file === "/usr/bin/sandbox-exec"
            ? last.args.slice(2)
            : last
              ? [last.file, ...last.args]
              : [];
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
      personal = false;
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
    shown,
    bareOpens: () => bareOpens,
    quit() {
      running = false;
    },
    reuseProcessNumber() {
      personal = true;
    },
    [Symbol.asyncDispose]: () => NodeFSP.rm(root, { recursive: true, force: true }),
  };
}

describe("Office & CAD native apps", () => {
  it("registers pinned HTTPS manifests with checksums, bundle metadata and no system handoff", () => {
    for (const id of OFFICE_CAD_APP_IDS) {
      expect(isNativeExternalAppId(id), id).toBe(true);
      const manifest = OFFICE_CAD_NATIVE_MANIFESTS[id];
      expect(manifest.urls.length, id).toBeGreaterThan(0);
      for (const url of manifest.urls) expect(url.startsWith("https://"), url).toBe(true);
      expect(manifest.sha256, id).toMatch(/^[0-9a-f]{64}$/);
      expect(manifest.bytes, id).toBeGreaterThan(0);
      expect(manifest.teamId, id).toMatch(/^[A-Z0-9]{10}$/);
      expect(manifest.bundleId, id).toBeTruthy();
      expect(manifest.systemAppNames, id).toEqual([]);
      expect(manifest.verifyGatekeeper, id).toBe(true);
      expect(manifest.guardWhileRunning, id).toBe(true);
    }
  });

  it.each<[OfficeCadAppId, string]>([
    ["libreoffice", "26.8.4.2"],
    ["freecad", "26.3.0"],
    ["thunderbird", "162.0"],
    ["zettlr", "4.11.1"],
    ["mucommander", "1.6.2"],
  ])(
    "installs %s, activates only its own window, blocks removal while open and removes cleanly",
    async (id, plistVersion) => {
      const manifest = OFFICE_CAD_NATIVE_MANIFESTS[id];
      await using f = await fixture(manifest, plistVersion);
      const installed = await f.apps.install(id);
      expect(installed).toMatchObject({
        verified: true,
        source: "managed",
        version: manifest.version,
      });

      await f.apps.launch(id);
      expect(await f.apps.launch(id)).toMatchObject({ running: true });
      expect(f.launches).toHaveLength(1);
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
    },
  );

  it("isolates LibreOffice, FreeCAD, Thunderbird, Zettlr and muCommander profiles", async () => {
    await using lo = await fixture(OFFICE_CAD_NATIVE_MANIFESTS.libreoffice, "26.8.4.2");
    await lo.apps.install("libreoffice");
    await lo.apps.launch("libreoffice");
    expect(lo.launches[0]!.file).toBe("/usr/bin/sandbox-exec");
    expect(lo.launches[0]!.args[1]).toContain("(deny user-preference*)");
    expect(lo.launches[0]!.args).toContain(
      `-env:UserInstallation=${NodeURL.pathToFileURL(NodePath.join(lo.profile, "user")).href}`,
    );

    await using fc = await fixture(OFFICE_CAD_NATIVE_MANIFESTS.freecad);
    await fc.apps.install("freecad");
    await fc.apps.launch("freecad");
    expect(fc.launches[0]!.file).toBe("/usr/bin/sandbox-exec");
    expect(fc.launches[0]!.env).toMatchObject({
      FREECAD_USER_HOME: fc.profile,
      FREECAD_USER_DATA: NodePath.join(fc.profile, "data"),
      FREECAD_USER_TEMP: NodePath.join(fc.profile, "tmp"),
    });
    expect(fc.launches[0]!.args).toContain("--user-cfg");

    await using tb = await fixture(OFFICE_CAD_NATIVE_MANIFESTS.thunderbird);
    await tb.apps.install("thunderbird");
    await tb.apps.launch("thunderbird");
    expect(tb.launches[0]!.args).toEqual([
      "--new-instance",
      "--no-remote",
      "--profile",
      NodePath.join(tb.profile, "thunderbird-profile"),
    ]);
    expect(tb.launches[0]!.env).toMatchObject({
      MOZ_NO_REMOTE: "1",
      MOZ_LEGACY_PROFILES: "1",
    });

    await using zt = await fixture(OFFICE_CAD_NATIVE_MANIFESTS.zettlr);
    await zt.apps.install("zettlr");
    await zt.apps.launch("zettlr");
    const zettlrData = NodePath.join(zt.profile, "data");
    expect(zt.launches[0]!.args).toEqual([
      `--user-data-dir=${zettlrData}`,
      `--data-dir=${zettlrData}`,
    ]);

    await using mc = await fixture(OFFICE_CAD_NATIVE_MANIFESTS.mucommander);
    await mc.apps.install("mucommander");
    await mc.apps.launch("mucommander");
    expect(mc.launches[0]!.file).toBe("/usr/bin/sandbox-exec");
    expect(mc.launches[0]!.args).toContain("--preferences");
    expect(mc.launches[0]!.args).toContain(NodePath.join(mc.profile, "prefs"));
    expect(mc.launches[0]!.env.TMPDIR).toBe(NodePath.join(mc.profile, "tmp") + NodePath.sep);
  });
});
