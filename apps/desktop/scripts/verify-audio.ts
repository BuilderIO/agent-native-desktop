import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeUtil from "node:util";
import {
  createNativeExternalApps,
  defaultNativeExternalRunner,
  NATIVE_EXTERNAL_APP_MANIFESTS,
  type NativeExternalManifest,
} from "../src/electron/NativeExternalApp.ts";
import {
  AUDACITY_DETECT_PLOSIVES_FILENAME,
  AUDACITY_TAME_SIBILANCE_FILENAME,
  audacityPluginsDir,
  buildDetectPlosivesNy,
  buildTameSibilanceNy,
} from "../src/electron/AudacityModsSupport.ts";
import audacity from "../../../agent-native/upstream/mods/audacity/source.json" with { type: "json" };
import mixxx from "../../../agent-native/upstream/mods/mixxx/source.json" with { type: "json" };

const run = NodeUtil.promisify(NodeChildProcess.execFile);
const selected = process.argv[2];
if (selected && selected !== "audacity" && selected !== "mixxx") {
  throw new Error("Select audacity or mixxx, or omit the argument to verify both.");
}

// Use the same policy with an inert stand-in bundle. Never execute a downloaded binary.
async function probeSandbox(root: string, manifest: NativeExternalManifest) {
  const dir = NodePath.join(root, 'sandbox "probe"');
  const profile = NodePath.join(dir, "profile");
  const bundle = NodePath.join(dir, manifest.bundleName);
  await NodeFSP.mkdir(bundle, { recursive: true });
  const probe = NodePath.join(bundle, "probe");
  await NodeFSP.copyFile("/bin/bash", probe);
  await run("/usr/bin/codesign", ["--force", "--sign", "-", probe], { timeout: 15_000 });
  const outside = NodePath.join(dir, "external-library");
  await NodeFSP.writeFile(outside, "private\n");
  await manifest.syncProfile(profile, new Set(), { enabledMods: [] });
  await NodeFSP.symlink(outside, NodePath.join(profile, "link"));
  const { sandboxProfile, env } = manifest.buildLaunch(profile, {});
  NodeAssert.ok(sandboxProfile);
  const script = [
    'echo ok > "$HOME/Music/track" || exit 1',
    'read -r value < "$HOME/Music/track" || exit 2',
    '[ "$value" = ok ] || exit 3',
    'if read -r data < "$1"; then exit 4; fi',
    'if read -r data < "$HOME/link"; then exit 5; fi',
    'if echo bad > "$1"; then exit 6; fi',
    'if echo bad > "$2"; then exit 7; fi',
    "exit 0",
  ].join("\n");
  await run(
    "/usr/bin/sandbox-exec",
    [
      "-p",
      sandboxProfile,
      probe,
      "--noprofile",
      "--norc",
      "-c",
      script,
      "probe",
      outside,
      NodePath.join(bundle, "write"),
    ],
    { cwd: profile, env, timeout: 15_000 },
  );
  NodeAssert.equal(await NodeFSP.readFile(outside, "utf8"), "private\n");
  await NodeAssert.rejects(NodeFSP.stat(NodePath.join(bundle, "write")), { code: "ENOENT" });
}

for (const id of ["audacity", "mixxx"] as const) {
  if (selected && selected !== id) continue;
  NodeTest.test(`verify ${id} without starting the editor or its audio engine`, async (t) => {
    // oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone verifier checks host OS.
    NodeAssert.equal(NodeOS.platform(), "darwin");
    // oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone verifier checks host architecture.
    NodeAssert.equal(NodeOS.arch(), "arm64");
    const source = id === "audacity" ? audacity : mixxx;
    const dmg = source.upstream.macosDmg;
    const manifest = NATIVE_EXTERNAL_APP_MANIFESTS[id];
    NodeAssert.equal(manifest.sourceUrl, source.upstream.repository);
    NodeAssert.equal(manifest.license, source.license.spdx);
    NodeAssert.deepEqual(manifest.urls, [dmg.url]);
    NodeAssert.equal(manifest.sha256, dmg.sha256);
    NodeAssert.equal(manifest.maxDownloadBytes, dmg.bytes);
    NodeAssert.equal(manifest.verifyGatekeeper, true);
    NodeAssert.deepEqual(manifest.systemAppNames, []);
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), `${id}-proof-`));
    t.after(() => NodeFSP.rm(root, { recursive: true, force: true }));
    await probeSandbox(root, manifest);
    const env = {
      HOME: root,
      CFFIXED_USER_HOME: root,
      TMPDIR: root + NodePath.sep,
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    };
    const apps = createNativeExternalApps(root, true, {
      ...defaultNativeExternalRunner(),
      spawn: () => NodeAssert.fail("Audio apps must stay closed during verification."),
      execFile: async (file, args) => {
        NodeAssert.ok(
          ["/usr/bin/hdiutil", "/usr/bin/ditto", "/usr/bin/codesign", "/usr/sbin/spctl"].includes(
            file,
          ),
        );
        if (file === "/usr/bin/hdiutil" && args[0] === "attach") {
          NodeAssert.equal((await NodeFSP.stat(args.at(-1)!)).size, dmg.bytes);
          return new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
            const child = NodeChildProcess.execFile(
              file,
              [...args],
              {
                env: { ...env, PAGER: "cat" },
                cwd: root,
                maxBuffer: 4 * 1024 * 1024,
                timeout: 120_000,
              },
              (error, stdout, stderr) => {
                if (error) reject(error);
                else resolve({ stdout, stderr });
              },
            );
            child.stdin?.on("error", () => {});
            child.stdin?.end("Y\n");
          });
        }
        return run(file, [...args], { env, cwd: root, timeout: 120_000 });
      },
    });
    const installed = await apps.install(id);
    NodeAssert.equal(installed.verified, true);
    NodeAssert.equal(installed.source, "managed");
    NodeAssert.equal(installed.teamId, dmg.teamId);
    NodeAssert.equal(installed.version, dmg.shortVersion);
    NodeAssert.equal(installed.appPath, NodePath.join(root, id, dmg.bundleName));
    NodeAssert.deepEqual(installed.enabledMods, []);
    const contents = NodePath.join(installed.appPath!, "Contents");
    const { stdout } = await run(
      "/usr/bin/plutil",
      ["-extract", "CFBundleExecutable", "raw", "-o", "-", NodePath.join(contents, "Info.plist")],
      { env },
    );
    NodeAssert.equal(stdout.trim(), dmg.executableName);
    await run(
      "/usr/bin/lipo",
      [NodePath.join(contents, "MacOS", dmg.executableName), "-verify_arch", "arm64"],
      { env },
    );
    const profile = installed.profileDir;
    const work = NodePath.join(
      profile,
      id === "audacity" ? "Documents/song.aup4" : "settings/mixxxdb.sqlite",
    );
    await NodeFSP.writeFile(work, "fixture", { flag: "wx" });
    const defaults = manifest.buildLaunch(profile, {});
    NodeAssert.ok(defaults.sandboxProfile);
    if (id === "audacity") {
      const dir = audacityPluginsDir(profile);
      const detect = NodePath.join(dir, AUDACITY_DETECT_PLOSIVES_FILENAME);
      const tame = NodePath.join(dir, AUDACITY_TAME_SIBILANCE_FILENAME);
      await apps.setMod(id, "detect-plosives", true);
      const both = await apps.setMod(id, "tame-sibilance", true);
      NodeAssert.deepEqual(
        manifest.buildLaunch(profile, {}, undefined, both.enabledMods),
        defaults,
      );
      NodeAssert.equal(await NodeFSP.readFile(detect, "utf8"), buildDetectPlosivesNy());
      NodeAssert.equal(await NodeFSP.readFile(tame, "utf8"), buildTameSibilanceNy());
      await apps.setMod(id, "detect-plosives", false);
      await NodeAssert.rejects(NodeFSP.stat(detect), { code: "ENOENT" });
      NodeAssert.equal(await NodeFSP.readFile(tame, "utf8"), buildTameSibilanceNy());
      await apps.setMod(id, "tame-sibilance", false);
      await NodeAssert.rejects(NodeFSP.stat(tame), { code: "ENOENT" });
    }
    for (const mod of id === "mixxx" ? mixxx.storeMods : []) {
      NodeAssert.equal(mod.defaultEnabled, false);
      const enabled = await apps.setMod(id, mod.id, true);
      const launch = manifest.buildLaunch(profile, {}, undefined, enabled.enabledMods);
      NodeAssert.deepEqual(launch.args, [...defaults.args, ...(mod.arguments ?? [])]);
      NodeAssert.deepEqual(launch.env, { ...defaults.env, ...mod.environment });
      await apps.setMod(id, mod.id, false);
    }
    NodeAssert.equal((await apps.remove(id)).installed, false);
    NodeAssert.equal(await NodeFSP.readFile(work, "utf8"), "fixture");
  });
}
