// @effect-diagnostics nodeBuiltinImport:off -- Unit tests exercise temp directories and a local loopback HTTP bridge.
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
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "blender-app-test-"));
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

describe("BlenderApp", () => {
  it("detects a verified system Blender install without downloading or deleting it on remove", async () => {
    const root = await makeTempDir();
    const systemApp = NodePath.join(root, "SystemApps", "Blender.app");
    const launcherDir = NodePath.join(root, "launcher-blender");
    await createFakeBlenderBundle(systemApp, "5.3.1");

    const blender = createBlenderApp(
      launcherDir,
      true,
      makeRunner({ systemSearchPaths: [systemApp] }),
    );

    const initial = await blender.status();
    expect(initial.installed).toBe(true);
    expect(initial.source).toBe("system");
    expect(initial.verified).toBe(true);
    expect(initial.teamId).toBe(BLENDER_RELEASE.teamId);

    const afterInstall = await blender.install();
    expect(afterInstall.source).toBe("system");
    expect(await hasActiveBlenderMod(launcherDir)).toBe(true);

    const afterRemove = await blender.remove();
    // System app remains untouched on disk while managed mod files are cleaned up.
    expect(
      await NodeFSP.stat(systemApp).then(
        (s) => s.isDirectory(),
        () => false,
      ),
    ).toBe(true);
    expect(await hasActiveBlenderMod(launcherDir)).toBe(false);
    expect(afterRemove.installed).toBe(true);
    expect(afterRemove.source).toBe("system");
  });

  it("rejects untrusted Apple Team IDs during detection", async () => {
    const root = await makeTempDir();
    const systemApp = NodePath.join(root, "SystemApps", "Blender.app");
    await createFakeBlenderBundle(systemApp, "5.3.1");

    const blender = createBlenderApp(
      NodePath.join(root, "launcher-blender"),
      true,
      makeRunner({
        systemSearchPaths: [systemApp],
        execFile: async (file, args) => {
          if (file === "/usr/bin/codesign" && args[0] === "-dv") {
            return {
              stdout: "",
              stderr: `Identifier=${BLENDER_RELEASE.bundleId}\nTeamIdentifier=UNTRUSTED99\n`,
            };
          }
          return { stdout: "", stderr: "" };
        },
      }),
    );

    const st = await blender.status();
    expect(st.installed).toBe(false);
    expect(st.verified).toBe(false);
  });

  it("rejects installer downloads whose SHA-256 does not match the official Blender pin", async () => {
    const root = await makeTempDir();
    const blender = createBlenderApp(
      NodePath.join(root, "launcher-blender"),
      true,
      makeRunner({
        fetchImpl: async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 }),
      }),
    );

    await expect(blender.install()).rejects.toThrow(/SHA-256 mismatch/);
  });

  it("launches with isolated BLENDER_USER_SCRIPTS when mod enabled and omits it when disabled", async () => {
    const root = await makeTempDir();
    const launcherDir = NodePath.join(root, "launcher-blender");
    const systemApp = NodePath.join(root, "SystemApps", "Blender.app");
    await createFakeBlenderBundle(systemApp);

    const spawnedEnvs: NodeJS.ProcessEnv[] = [];
    const blender = createBlenderApp(
      launcherDir,
      true,
      makeRunner({
        systemSearchPaths: [systemApp],
        spawn: (_file, _args, env) => {
          spawnedEnvs.push({ ...env });
          return { pid: process.pid };
        },
      }),
    );

    await blender.setMod(true);
    expect(await hasActiveBlenderMod(launcherDir)).toBe(true);
    expect(await NodeFSP.readFile(activeModScriptPath(launcherDir), "utf8")).toContain(
      "VIEW3D_PT_agent_native",
    );

    await blender.setMod(false);
    expect(await hasActiveBlenderMod(launcherDir)).toBe(false);
    await blender.launch({ modEnabled: false });
    expect(spawnedEnvs).toHaveLength(1);
    expect(spawnedEnvs[0]?.BLENDER_USER_SCRIPTS).toBeUndefined();
    expect(spawnedEnvs[0]?.AGENT_NATIVE_BLENDER_TOKEN).toBeUndefined();
  });

  it("communicates with the authenticated loopback bridge for mod actions and reverts cleanly", async () => {
    const root = await makeTempDir();
    const launcherDir = NodePath.join(root, "launcher-blender");
    const systemApp = NodePath.join(root, "SystemApps", "Blender.app");
    await createFakeBlenderBundle(systemApp);

    const token = NodeCrypto.randomBytes(16).toString("hex");
    let studioApplied = false;
    let unregistered = false;

    const server = NodeHttp.createServer((req, res) => {
      if (req.headers.authorization !== `Bearer ${token}`) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "Unauthorized" }));
        return;
      }
      if (req.method === "GET" && req.url === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            blenderVersion: "5.3.1",
            activeObject: "Cube",
            selectedObjects: ["Cube"],
            objectCount: studioApplied ? 8 : 3,
            studioApplied,
            commentCount: studioApplied ? 1 : 0,
          }),
        );
        return;
      }
      let raw = "";
      req.on("data", (chunk) => {
        raw += String(chunk);
      });
      req.on("end", () => {
        const body = JSON.parse(raw || "{}") as { action?: string };
        if (body.action === "apply_studio_showcase") studioApplied = true;
        if (body.action === "revert_changes") studioApplied = false;
        if (body.action === "revert_and_unregister") {
          studioApplied = false;
          unregistered = true;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, studioApplied, unregistered }));
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected TCP address");

    try {
      await NodeFSP.mkdir(NodePath.join(launcherDir, "runtime"), { recursive: true });
      await NodeFSP.writeFile(
        NodePath.join(launcherDir, "runtime", "bridge.json"),
        JSON.stringify({ pid: process.pid, port: address.port, token }),
        { mode: 0o600 },
      );

      const blender = createBlenderApp(
        launcherDir,
        true,
        makeRunner({
          systemSearchPaths: [systemApp],
          fetchImpl: fetch,
        }),
      );

      const st1 = await blender.status();
      expect(st1.running).toBe(true);
      expect(st1.bridge?.studioApplied).toBe(false);

      const applied = await blender.action("apply_studio_showcase");
      expect(applied.studioApplied).toBe(true);

      const st2 = await blender.status();
      expect(st2.bridge?.studioApplied).toBe(true);
      expect(st2.bridge?.objectCount).toBe(8);

      const reverted = await blender.action("revert_changes");
      expect(reverted.studioApplied).toBe(false);

      await blender.setMod(false);
      expect(unregistered).toBe(true);
      expect(await hasActiveBlenderMod(launcherDir)).toBe(false);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
