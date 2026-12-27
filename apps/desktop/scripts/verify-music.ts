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
} from "../src/electron/NativeExternalApp.ts";
import helio from "../../../agent-native/upstream/mods/helio/source.json" with { type: "json" };
import musescore from "../../../agent-native/upstream/mods/musescore/source.json" with { type: "json" };
import meetily from "../../../agent-native/upstream/mods/meetily/source.json" with { type: "json" };

for (const id of ["musescore", "helio", "meetily"] as const) {
  NodeTest.test(`verify the official ${id} disk image without launching the app`, async (t) => {
    // oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone verifier checks host OS.
    NodeAssert.equal(NodeOS.platform(), "darwin");
    // oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone verifier checks host architecture.
    NodeAssert.equal(NodeOS.arch(), "arm64");
    const source = { musescore, helio, meetily }[id];
    const dmg = source.upstream.macosDmg;
    const manifest = NATIVE_EXTERNAL_APP_MANIFESTS[id];
    NodeAssert.equal(manifest.sourceUrl, source.upstream.repository);
    NodeAssert.equal(manifest.license, source.license.spdx);
    NodeAssert.deepEqual(manifest.urls, [dmg.url]);
    NodeAssert.equal(manifest.sha256, dmg.sha256);
    NodeAssert.equal(manifest.maxDownloadBytes, dmg.bytes);
    NodeAssert.equal(manifest.verifyGatekeeper, true);
    NodeAssert.deepEqual(manifest.systemAppNames, []);

    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), `${id}-verify-`));
    t.after(() => NodeFSP.rm(root, { recursive: true, force: true }));
    const run = NodeUtil.promisify(NodeChildProcess.execFile);
    const env = {
      HOME: root,
      CFFIXED_USER_HOME: root,
      TMPDIR: root + NodePath.sep,
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    };
    const apps = createNativeExternalApps(root, true, {
      ...defaultNativeExternalRunner(),
      spawn: () => NodeAssert.fail("The verifier must never launch a music app."),
      execFile: async (file, args) => {
        NodeAssert.ok(
          ["/usr/bin/hdiutil", "/usr/bin/ditto", "/usr/bin/codesign", "/usr/sbin/spctl"].includes(
            file,
          ),
        );
        if (file === "/usr/bin/hdiutil" && args[0] === "attach") {
          NodeAssert.equal((await NodeFSP.stat(args.at(-1)!)).size, dmg.bytes);
        }
        return run(file, [...args], { env, timeout: 120_000 });
      },
    });

    const installed = await apps.install(id);
    NodeAssert.equal(installed.verified, true);
    NodeAssert.equal(installed.source, "managed");
    NodeAssert.equal(installed.teamId, dmg.teamId);
    NodeAssert.equal(installed.version, dmg.shortVersion);
    NodeAssert.equal(installed.appPath, NodePath.join(root, id, dmg.bundleName));
    if (id === "meetily") {
      const assessment = await run(
        "/usr/sbin/spctl",
        ["-a", "-t", "execute", "-vv", installed.appPath!],
        { env },
      );
      NodeAssert.match(assessment.stderr, /^source=Notarized Developer ID$/m);
      NodeAssert.equal((await apps.install(id)).appPath, installed.appPath);
    }
    const contents = NodePath.join(installed.appPath!, "Contents");
    for (const [key, value] of Object.entries({
      CFBundleIdentifier: dmg.bundleId,
      CFBundleExecutable: dmg.executableName,
      CFBundleShortVersionString: dmg.shortVersion,
    })) {
      const { stdout } = await run(
        "/usr/bin/plutil",
        ["-extract", key, "raw", "-o", "-", NodePath.join(contents, "Info.plist")],
        { env },
      );
      NodeAssert.equal(stdout.trim(), value);
    }
    await run(
      "/usr/bin/lipo",
      [NodePath.join(contents, "MacOS", dmg.executableName), "-verify_arch", "arm64"],
      { env },
    );

    const profile = installed.profileDir;
    const project = NodePath.join(
      profile,
      "Documents",
      { musescore: "score.mscz", helio: "song.helio", meetily: "review.wav" }[id],
    );
    await NodeFSP.writeFile(project, "fixture", { flag: "wx" });
    let enabled = installed;
    const resources = id === "helio" ? helio.storeMods : [];
    for (const mod of resources) {
      enabled = await apps.setMod(id, mod.id, true);
      await NodeFSP.access(NodePath.join(profile, mod.resource));
    }
    if (id === "meetily") {
      NodeAssert.deepEqual(
        manifest.mods.map((tool) => tool.id),
        meetily.storeMods,
      );
      NodeAssert.ok(manifest.mods.every((tool) => tool.menuBar));
      NodeAssert.equal(installed.running, false);
      await NodeAssert.rejects(apps.meeting({ action: "inspect" }));
    }
    const launch = manifest.buildLaunch(profile, {}, undefined, enabled.enabledMods);
    NodeAssert.equal(launch.env.HOME, profile);
    NodeAssert.equal(launch.env.CFFIXED_USER_HOME, profile);
    NodeAssert.deepEqual(launch.args, []);
    NodeAssert.equal((await apps.remove(id)).installed, false);
    for (const mod of resources) {
      await NodeAssert.rejects(NodeFSP.stat(NodePath.join(profile, mod.resource)), {
        code: "ENOENT",
      });
    }
    NodeAssert.equal(await NodeFSP.readFile(project, "utf8"), "fixture");
  });
}
