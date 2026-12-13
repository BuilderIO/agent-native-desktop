// @effect-diagnostics nodeBuiltinImport:off -- Unit tests exercise temp directories and a mock legacy bridge to prove zero contact.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { BLENDER_RELEASE, createBlenderApp, type BlenderRunner } from "./BlenderApp.ts";
import { activeModScriptPath, hasActiveBlenderMod } from "./BlenderMod.ts";

const cleanupDirs: string[] = [];

async function makeTempDir() {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "blender-contain-test-"));
  cleanupDirs.push(dir);
  return dir;
}

async function createFakeBlenderBundle(appPath: string, version = BLENDER_RELEASE.version) {
  await NodeFSP.mkdir(NodePath.join(appPath, "Contents", "MacOS"), { recursive: true });
  await NodeFSP.writeFile(NodePath.join(appPath, "Contents", "MacOS", "Blender"), "#!/bin/sh\n", {
    mode: 0o755,
  });
  await NodeFSP.writeFile(
    NodePath.join(appPath, "Contents", "Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>${BLENDER_RELEASE.bundleId}</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
</dict></plist>`,
  );
}

function makeRunner(overrides: Partial<BlenderRunner> = {}): BlenderRunner {
  return {
    execFile: async (file, args) => {
      if (file === "/usr/bin/codesign" && args[0] === "-dv") {
        return {
          stdout: "",
          stderr: `Identifier=${BLENDER_RELEASE.bundleId}\nTeamIdentifier=${BLENDER_RELEASE.teamId}\n`,
        };
      }
      if (file === "/usr/bin/codesign" && args[0] === "--verify") {
        return { stdout: "", stderr: "" };
      }
      return { stdout: "", stderr: "" };
    },
    spawn: () => ({ pid: process.pid }),
    fetchImpl: async () => new Response("not mocked", { status: 500 }),
    systemSearchPaths: [],
    ...overrides,
  };
}

afterEach(async () => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!;
    await NodeFSP.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe("BlenderApp containment", () => {
  it("purges previously installed v1.0.0 add-ons and never contacts a running legacy bridge on status, setMod, action, launch, or remove", async () => {
    const root = await makeTempDir();
    const launcherDir = NodePath.join(root, "launcher-blender");
    const systemApp = NodePath.join(root, "SystemApps", "Blender.app");
    await createFakeBlenderBundle(systemApp, "5.3.1");

    const legacyScript = activeModScriptPath(launcherDir);
    await NodeFSP.mkdir(NodePath.dirname(legacyScript), { recursive: true });
    await NodeFSP.writeFile(legacyScript, "# legacy unsafe v1.0.0 script\n");
    expect(await hasActiveBlenderMod(launcherDir)).toBe(true);

    let legacyBridgeRequests = 0;
    const token = NodeCrypto.randomBytes(16).toString("hex");
    const server = NodeHttp.createServer((_req, res) => {
      legacyBridgeRequests += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Expected TCP address");

    try {
      await NodeFSP.mkdir(NodePath.join(launcherDir, "runtime"), { recursive: true });
      await NodeFSP.writeFile(
        NodePath.join(launcherDir, "runtime", "bridge.json"),
        JSON.stringify({ pid: process.pid, port: addr.port, token }),
      );

      const spawnedArgs: Array<readonly string[]> = [];
      const spawnedEnvs: NodeJS.ProcessEnv[] = [];
      const blender = createBlenderApp(
        launcherDir,
        true,
        makeRunner({
          systemSearchPaths: [systemApp],
          spawn: (_file, args, env) => {
            spawnedArgs.push([...args]);
            spawnedEnvs.push({ ...env });
            return { pid: process.pid };
          },
          fetchImpl: fetch,
        }),
      );

      const st = await blender.status();
      expect(st.installed).toBe(true);
      expect(st.verified).toBe(true);
      expect(st.modEnabled).toBe(false);
      expect(st.running).toBe(false);
      expect(st.bridge).toBeNull();
      expect(await hasActiveBlenderMod(launcherDir)).toBe(false);

      await expect(blender.setMod(true)).rejects.toThrow(/temporarily disabled/);
      await expect(blender.setMod(false)).rejects.toThrow(/temporarily disabled/);
      await expect(blender.action("apply_studio_showcase")).rejects.toThrow(/temporarily disabled/);
      await expect(blender.action("revert_changes")).rejects.toThrow(/temporarily disabled/);
      await expect(blender.action("revert_and_unregister")).rejects.toThrow(/temporarily disabled/);

      await blender.launch({ modEnabled: true });
      expect(spawnedEnvs).toHaveLength(1);
      expect(spawnedArgs[0]).toEqual([
        "--python-expr",
        "import sys; sys.dont_write_bytecode = True",
      ]);
      expect(spawnedEnvs[0]?.BLENDER_USER_SCRIPTS).toBeUndefined();
      expect(spawnedEnvs[0]?.AGENT_NATIVE_BLENDER_TOKEN).toBeUndefined();
      expect(spawnedEnvs[0]?.AGENT_NATIVE_BLENDER_BRIDGE_FILE).toBeUndefined();
      expect(spawnedEnvs[0]?.PYTHONDONTWRITEBYTECODE).toBe("1");
      expect(spawnedEnvs[0]?.PYTHONPYCACHEPREFIX).toContain("pycache");

      await blender.remove();
      expect(
        await NodeFSP.stat(systemApp).then(
          (s) => s.isDirectory(),
          () => false,
        ),
      ).toBe(true);
      expect(legacyBridgeRequests).toBe(0);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("still rejects untrusted Apple Team IDs and bad SHA-256 downloads", async () => {
    const root = await makeTempDir();
    const systemApp = NodePath.join(root, "SystemApps", "Blender.app");
    await createFakeBlenderBundle(systemApp, "5.3.1");

    const untrusted = createBlenderApp(
      NodePath.join(root, "u"),
      true,
      makeRunner({
        systemSearchPaths: [systemApp],
        execFile: async (file, args) =>
          file === "/usr/bin/codesign" && args[0] === "-dv"
            ? {
                stdout: "",
                stderr: `Identifier=${BLENDER_RELEASE.bundleId}\nTeamIdentifier=BAD999\n`,
              }
            : { stdout: "", stderr: "" },
      }),
    );
    expect((await untrusted.status()).verified).toBe(false);

    const badHash = createBlenderApp(
      NodePath.join(root, "h"),
      true,
      makeRunner({
        fetchImpl: async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 }),
      }),
    );
    await expect(badHash.install()).rejects.toThrow(/SHA-256 mismatch/);
  });
});
