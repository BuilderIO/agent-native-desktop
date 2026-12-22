// oxlint-disable effecttsgo/node-builtin-import -- Unit tests exercise temp directories and mock bridges to verify containment and v1.0.4 safety.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { BLENDER_RELEASE, createBlenderApp, type BlenderRunner } from "./BlenderApp.ts";
import {
  BLENDER_MOD,
  activeModScriptPath,
  hasActiveBlenderMod,
  syncBlenderModFiles,
} from "./BlenderMod.ts";

const cleanupDirs: string[] = [];

async function makeTempDir() {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "blender-safe-test-"));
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

async function startMockBridge(
  handler: (
    req: NodeHttp.IncomingMessage,
    body: Record<string, unknown>,
  ) => Record<string, unknown>,
) {
  const received: Array<{ method: string; url: string; body: Record<string, unknown> }> = [];
  const server = NodeHttp.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      received.push({ method: req.method ?? "GET", url: req.url ?? "/", body: parsed });
      const payload = handler(req, parsed);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Expected TCP address");
  return {
    port: addr.port,
    received,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

afterEach(async () => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!;
    await NodeFSP.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe("BlenderApp default v1.0.4 opt-in availability and legacy containment", () => {
  it("enables v1.0.4 availability by default while eagerly purging legacy scripts and staying opt-in off", async () => {
    const root = await makeTempDir();
    const launcherDir = NodePath.join(root, "launcher-blender");
    const systemApp = NodePath.join(root, "SystemApps", "Blender.app");
    await createFakeBlenderBundle(systemApp, "5.3.1");

    await NodeFSP.mkdir(launcherDir, { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(launcherDir, "state.json"),
      JSON.stringify({ modEnabled: true, modVersion: "1.0.3", source: "system", version: "5.3.1" }),
    );
    const legacyScript = activeModScriptPath(launcherDir);
    await NodeFSP.mkdir(NodePath.dirname(legacyScript), { recursive: true });
    await NodeFSP.writeFile(legacyScript, "# legacy unsafe v1.0.0 script\n");
    expect(await hasActiveBlenderMod(launcherDir)).toBe(true);

    const token = NodeCrypto.randomBytes(16).toString("hex");
    const bridge = await startMockBridge(() => ({ ok: true, modVersion: "1.0.0" }));

    try {
      await NodeFSP.mkdir(NodePath.join(launcherDir, "runtime"), { recursive: true });
      await NodeFSP.writeFile(
        NodePath.join(launcherDir, "runtime", "bridge.json"),
        JSON.stringify({ pid: process.pid, port: bridge.port, token }),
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

      // Eager startup purge removes legacy scripts and non-1.0.4 bridge.json before status() is called.
      await vi.waitFor(async () => {
        expect(await hasActiveBlenderMod(launcherDir)).toBe(false);
        expect(
          await NodeFSP.stat(NodePath.join(launcherDir, "runtime", "bridge.json")).then(
            () => true,
            () => false,
          ),
        ).toBe(false);
      });

      const st = await blender.status();
      expect(st.installed).toBe(true);
      expect(st.verified).toBe(true);
      expect(st.modAvailable).toBe(true);
      expect(st.modEnabled).toBe(false);
      expect(st.running).toBe(false);
      expect(st.bridge).toBeNull();

      // Launching without opting in launches official Blender cleanly with no add-on scripts.
      await blender.launch();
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
      expect(bridge.received).toHaveLength(0);

      // Explicit opt-in Get enables v1.0.4 and writes the bytecode-safe script.
      const optedIn = await blender.setMod(true);
      expect(optedIn.modEnabled).toBe(true);
      expect(await hasActiveBlenderMod(launcherDir)).toBe(true);

      await blender.remove();
      expect(
        await NodeFSP.stat(systemApp).then(
          (s) => s.isDirectory(),
          () => false,
        ),
      ).toBe(true);
      expect(bridge.received).toHaveLength(0);
    } finally {
      await bridge.close();
    }
  });

  it("blocks mod mutations cleanly when allowRepairedMod is explicitly false", async () => {
    const root = await makeTempDir();
    const launcherDir = NodePath.join(root, "launcher-blender");
    const systemApp = NodePath.join(root, "SystemApps", "Blender.app");
    await createFakeBlenderBundle(systemApp, "5.3.1");

    const blender = createBlenderApp(
      launcherDir,
      true,
      makeRunner({
        systemSearchPaths: [systemApp],
        allowRepairedMod: false,
      }),
    );

    const st = await blender.status();
    expect(st.modAvailable).toBe(false);
    expect(st.modEnabled).toBe(false);
    await expect(blender.setMod(true)).rejects.toThrow(/disabled in this environment/);
    await expect(blender.action("apply_studio_showcase")).rejects.toThrow(
      /disabled in this environment/,
    );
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

describe("BlenderApp opt-in v1.0.4 safe repair preview", () => {
  it("stays default off on legacy state.json, cleans stale bridges, and rejects previously running legacy 1.0.0 instances", async () => {
    const root = await makeTempDir();
    const launcherDir = NodePath.join(root, "launcher-blender");
    const systemApp = NodePath.join(root, "SystemApps", "Blender.app");
    await createFakeBlenderBundle(systemApp, "5.3.1");

    // Legacy 0.2.862 state.json without modVersion must NOT auto-enable v1.0.4.
    await NodeFSP.mkdir(NodePath.join(launcherDir, "runtime"), { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(launcherDir, "state.json"),
      JSON.stringify({ modEnabled: true, source: "system", version: "5.3.1" }),
    );
    // Stale bridge.json with dead PID is cleaned up on status.
    const bridgeFile = NodePath.join(launcherDir, "runtime", "bridge.json");
    await NodeFSP.writeFile(
      bridgeFile,
      JSON.stringify({
        pid: 99999999,
        port: 54321,
        token: "stale",
        modVersion: BLENDER_MOD.version,
      }),
    );

    const legacyBridge = await startMockBridge(() => ({
      ok: true,
      modVersion: "1.0.0",
      scene: "Scene",
    }));

    try {
      const blender = createBlenderApp(
        launcherDir,
        true,
        makeRunner({
          systemSearchPaths: [systemApp],
          fetchImpl: fetch,
          allowRepairedMod: true,
        }),
      );

      const st0 = await blender.status();
      expect(st0.modAvailable).toBe(true);
      expect(st0.modEnabled).toBe(false);
      expect(st0.running).toBe(false);
      expect(
        await NodeFSP.stat(bridgeFile).then(
          () => true,
          () => false,
        ),
      ).toBe(false);

      // Previously running legacy 1.0.0 bridge descriptor receives zero contact.
      await NodeFSP.writeFile(
        bridgeFile,
        JSON.stringify({
          pid: process.pid,
          port: legacyBridge.port,
          token: "legacy-token",
          modVersion: "1.0.0",
        }),
      );
      expect((await blender.status()).running).toBe(false);
      await expect(blender.action("revert_changes")).rejects.toThrow(/verified v1\.0\.4/);
      expect(legacyBridge.received).toHaveLength(0);

      // Even if bridge.json claims 1.0.1, a live /health reporting 1.0.0 blocks /action completely.
      await NodeFSP.writeFile(
        bridgeFile,
        JSON.stringify({
          pid: process.pid,
          port: legacyBridge.port,
          token: "legacy-token",
          modVersion: BLENDER_MOD.version,
        }),
      );
      expect((await blender.status()).running).toBe(false);
      await expect(blender.action("apply_studio_showcase")).rejects.toThrow(/verified v1\.0\.4/);
      expect(legacyBridge.received.every((entry) => entry.url === "/health")).toBe(true);
    } finally {
      await legacyBridge.close();
    }
  });

  it("writes bytecode-safe v1.0.4 script on opt-in, sends only unregister_only on disable, and never contacts bridge on remove", async () => {
    const root = await makeTempDir();
    const launcherDir = NodePath.join(root, "launcher-blender");
    const systemApp = NodePath.join(root, "SystemApps", "Blender.app");
    await createFakeBlenderBundle(systemApp, "5.3.1");

    const token = NodeCrypto.randomBytes(16).toString("hex");
    const bridge = await startMockBridge((req, body) => {
      if (req.url === "/health") {
        return { ok: true, modId: BLENDER_MOD.id, modVersion: BLENDER_MOD.version, objectCount: 3 };
      }
      return { ok: true, action: body.action, noop: body.action === "unregister_only" };
    });

    try {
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
          allowRepairedMod: true,
        }),
      );

      const enabledStatus = await blender.setMod(true);
      expect(enabledStatus.modEnabled).toBe(true);
      expect(await hasActiveBlenderMod(launcherDir)).toBe(true);
      const writtenScript = await NodeFSP.readFile(activeModScriptPath(launcherDir), "utf8");
      expect(writtenScript.indexOf("sys.dont_write_bytecode = True")).toBeGreaterThan(-1);
      expect(writtenScript.indexOf("sys.dont_write_bytecode = True")).toBeLessThan(
        writtenScript.indexOf("import http.server"),
      );
      expect(writtenScript).not.toContain("revert_and_unregister");
      expect(writtenScript).not.toContain("agent_native_managed");

      // Wire live verified v1.0.4 bridge and test actions + non-mutating disable.
      await NodeFSP.mkdir(NodePath.join(launcherDir, "runtime"), { recursive: true });
      const bridgeFile = NodePath.join(launcherDir, "runtime", "bridge.json");
      await NodeFSP.writeFile(
        bridgeFile,
        JSON.stringify({
          pid: process.pid,
          port: bridge.port,
          token,
          modVersion: BLENDER_MOD.version,
        }),
      );

      const live = await blender.status();
      expect(live.running).toBe(true);

      const applyRes = await blender.action("apply_studio_showcase", { accentHex: "#2563EB" });
      expect(applyRes.ok).toBe(true);

      await blender.setMod(false);
      const actionCalls = bridge.received
        .filter((entry) => entry.url === "/action")
        .map((entry) => entry.body.action);
      expect(actionCalls).toEqual(["apply_studio_showcase", "unregister_only"]);
      expect(await hasActiveBlenderMod(launcherDir)).toBe(false);

      // Re-attach bridge file and prove remove() makes ZERO bridge calls and preserves system app.
      const beforeRemoveCount = bridge.received.length;
      await NodeFSP.mkdir(NodePath.join(launcherDir, "runtime"), { recursive: true });
      await NodeFSP.writeFile(
        bridgeFile,
        JSON.stringify({
          pid: process.pid,
          port: bridge.port,
          token,
          modVersion: BLENDER_MOD.version,
        }),
      );
      await blender.remove();
      expect(bridge.received.length).toBe(beforeRemoveCount);
      expect(
        await NodeFSP.stat(systemApp).then(
          (s) => s.isDirectory(),
          () => false,
        ),
      ).toBe(true);
    } finally {
      await bridge.close();
    }
  });

  it("keeps local-only comments out of outbound prompts and preserves user threads/markers across repeated Studio Apply and Revert", async () => {
    const root = await makeTempDir();
    await syncBlenderModFiles(root, true);
    const scriptPath = activeModScriptPath(root);

    const pyBin = ["python3", "python"].find(
      (bin) => NodeChildProcess.spawnSync(bin, ["--version"], { encoding: "utf8" }).status === 0,
    );
    if (!pyBin) {
      return;
    }

    const harness = `
import json, runpy, sys, types

class _FakeID:
    _next_ptr = 1000
    def __init__(self, name):
        _FakeID._next_ptr += 1
        self._ptr = _FakeID._next_ptr
        self.name = name
        self.users = 1
        self.library = None
    def as_pointer(self):
        return self._ptr

class _FakeMesh(_FakeID):
    def __init__(self, name):
        super().__init__(name)
        self.vertices = [0] * 8
        self.polygons = [0] * 6
        self.materials = []
    def from_pydata(self, *_args): pass
    def update(self): pass

class _FakeLight(_FakeID):
    def __init__(self, name, ltype="AREA"):
        super().__init__(name)
        self.type = ltype
        self.energy = 100.0
        self.color = (1.0, 1.0, 1.0)
        self.size = 1.0

class _FakeMaterial(_FakeID):
    def __init__(self, name):
        super().__init__(name)
        self.use_nodes = False
        bsdf = types.SimpleNamespace(inputs={
            "Base Color": types.SimpleNamespace(default_value=(0, 0, 0, 1)),
            "Metallic": types.SimpleNamespace(default_value=0.0),
            "Roughness": types.SimpleNamespace(default_value=0.5),
        })
        self.node_tree = types.SimpleNamespace(nodes={"Principled BSDF": bsdf})

class _FakeObject(_FakeID):
    def __init__(self, name, data=None):
        super().__init__(name)
        self.data = data
        self.type = "EMPTY" if data is None else ("MESH" if isinstance(data, _FakeMesh) else "LIGHT")
        self.location = [0.0, 0.0, 0.0]
        self.parent = None
        self.rotation_euler = [0.0, 0.0, 0.0]
        self.material_slots = []
        self.empty_display_type = "SPHERE"
        self.empty_display_size = 0.14
        self.show_name = False
        self._selected = False
    @property
    def matrix_world(self):
        if self.parent is not None:
            pw = self.parent.matrix_world.translation
            return types.SimpleNamespace(translation=[pw[i] + self.location[i] for i in range(3)])
        return types.SimpleNamespace(translation=list(self.location))
    def select_set(self, val):
        self._selected = bool(val)

class _FakeCollectionList:
    def __init__(self):
        self._items = []
    def link(self, item):
        if item not in self._items:
            self._items.append(item)
            item.users += 1
    def unlink(self, item):
        if item in self._items:
            self._items.remove(item)
            item.users = max(0, item.users - 1)
    def __iter__(self):
        return iter(self._items)
    def __len__(self):
        return len(self._items)
    def __contains__(self, name_or_item):
        if isinstance(name_or_item, str):
            return any(x.name == name_or_item for x in self._items)
        return name_or_item in self._items

class _FakeCollection(_FakeID):
    def __init__(self, name):
        super().__init__(name)
        self.objects = _FakeCollectionList()
        self.children = _FakeCollectionList()
    @property
    def children_recursive(self):
        out = []
        for c in self.children:
            out.append(c)
            out.extend(c.children_recursive)
        return out

class _FakeScene(_FakeID):
    def __init__(self, name="Scene"):
        super().__init__(name)
        self._props = {}
        self.collection = _FakeCollection("Scene Collection")
        self.render = types.SimpleNamespace(engine="BLENDER_EEVEE")
        self.agent_native_props = types.SimpleNamespace(
            id_data=self, active_thread_id="", composing_new_thread=False
        )
    @property
    def objects(self):
        class _SceneObjs:
            def __init__(self, col):
                self._all = self._walk(col)
            def _walk(self, col):
                out = list(col.objects)
                for c in col.children:
                    out.extend(self._walk(c))
                return out
            def __iter__(self): return iter(self._all)
            def __len__(self): return len(self._all)
            def __contains__(self, name):
                return any(o.name == name for o in self._all)
        return _SceneObjs(self.collection)
    def keys(self): return list(self._props.keys())
    def get(self, k, default=None): return self._props.get(k, default)
    def __contains__(self, k): return k in self._props
    def __getitem__(self, k): return self._props[k]
    def __setitem__(self, k, v): self._props[k] = v
    def __delitem__(self, k): del self._props[k]

class _FakeStore:
    def __init__(self, cls):
        self._cls = cls
        self._items = []
    def new(self, name, *args, **kwargs):
        base = name
        idx = 1
        existing = {x.name for x in self._items}
        while name in existing:
            name = f"{base}.{idx:03d}"
            idx += 1
        if self._cls is _FakeObject:
            data = kwargs.get("object_data", args[0] if args else None)
            obj = _FakeObject(name, data)
        elif self._cls is _FakeLight:
            obj = _FakeLight(name, kwargs.get("type", "AREA"))
        else:
            obj = self._cls(name)
        obj.users = 0
        self._items.append(obj)
        return obj
    def get(self, name):
        return next((x for x in self._items if x.name == name), None)
    def remove(self, item):
        if item in self._items:
            self._items.remove(item)
    def __iter__(self): return iter(self._items)
    def __len__(self): return len(self._items)

bpy = types.ModuleType("bpy")
bpy.app = types.SimpleNamespace(
    version=(5, 3, 1),
    background=True,
    handlers=types.SimpleNamespace(persistent=lambda fn: fn, load_post=[]),
    timers=types.SimpleNamespace(is_registered=lambda _fn: False, register=lambda *_a, **_k: None),
)
bpy.types = types.SimpleNamespace(
    Object=_FakeObject, Collection=_FakeCollection, Mesh=_FakeMesh,
    Light=_FakeLight, Material=_FakeMaterial, Scene=_FakeScene,
    Operator=object, Menu=object, Panel=object, PropertyGroup=object,
)
bpy.props = types.SimpleNamespace(
    StringProperty=lambda **_k: None,
    BoolProperty=lambda **_k: None,
    EnumProperty=lambda **_k: None,
    PointerProperty=lambda **_k: None,
)
scene = _FakeScene("Scene")
cube_mesh = _FakeMesh("Cube")
cube = _FakeObject("Cube", cube_mesh)
cube.users = 0
scene.collection.objects.link(cube)

objs = _FakeStore(_FakeObject)
objs._items.append(cube)
meshes = _FakeStore(_FakeMesh)
meshes._items.append(cube_mesh)
cols = _FakeStore(_FakeCollection)
lights = _FakeStore(_FakeLight)
mats = _FakeStore(_FakeMaterial)

bpy.data = types.SimpleNamespace(
    filepath="/tmp/synthetic.blend",
    objects=objs, collections=cols, meshes=meshes, lights=lights, materials=mats,
    scenes=[scene],
)
bpy.context = types.SimpleNamespace(
    scene=scene,
    view_layer=types.SimpleNamespace(objects=types.SimpleNamespace(active=cube)),
    selected_objects=[cube],
    window_manager=None,
)
sys.modules["bpy"] = bpy

api = runpy.run_path(sys.argv[1], run_name="unit_test_only")
api["sync_assistants"]([{"name": "Fixture", "handle": "fixture-local"}, {"name": "Beta", "handle": "beta-local"}])

# 1. Explicit-only outbound prompt: local-only notes MUST NEVER leak into later sent replies
t1 = api["create_thread"](scope="object", target_name="Cube", text="LOCAL_ONLY_1", send_to_assistant=False)["thread"]
tid = t1["id"]
api["reply_thread"](tid, text="LOCAL_ONLY_2", send_to_assistant=False)
assert api["_scene_context"]()["pendingMentionCount"] == 0

r_sent1 = api["reply_thread"](tid, text="Explicit synthetic reply", send_to_assistant=True, assistant_name="Fixture")
assert r_sent1["ok"]
p1 = r_sent1["mention"]["prompt"]
assert "Explicit synthetic reply" in p1
assert "LOCAL_ONLY_1" not in p1
assert "LOCAL_ONLY_2" not in p1

# Receive assistant reply, add another private local note, then send a second explicit reply
api["post_thread_reply"](r_sent1["mention"]["deliveryId"], "Assistant synthetic response", thread_id=tid, assistant_name="Fixture")
api["reply_thread"](tid, text="LOCAL_ONLY_3", send_to_assistant=False)
r_sent2 = api["reply_thread"](tid, text="Explicit follow-up", send_to_assistant=True, assistant_name="Fixture")
assert r_sent2["ok"]
p2 = r_sent2["mention"]["prompt"]
assert "Explicit follow-up" in p2
assert "Explicit synthetic reply" in p2
assert "Assistant synthetic response" in p2
assert "LOCAL_ONLY_1" not in p2 and "LOCAL_ONLY_2" not in p2 and "LOCAL_ONLY_3" not in p2

# 1b. Cross-assistant recipient isolation: switching to Beta in the same thread MUST NOT send Fixture history
r_beta = api["reply_thread"](tid, text="Explicit for Beta", send_to_assistant=True, assistant_name="Beta")
assert r_beta["ok"]
p_beta = r_beta["mention"]["prompt"]
assert "Explicit for Beta" in p_beta
assert "Explicit synthetic reply" not in p_beta
assert "Assistant synthetic response" not in p_beta
assert "Explicit follow-up" not in p_beta
assert "LOCAL_ONLY_1" not in p_beta and "LOCAL_ONLY_3" not in p_beta

# 2. User-owned threads & markers MUST survive repeated Studio Apply and Revert
t_scene = api["create_thread"](scope="scene", text="SCENE_NOTE", send_to_assistant=False)["thread"]
assert api["apply_studio_showcase"]()["ok"]
assert api["apply_studio_showcase"]()["ok"]

def all_bodies():
    return [m["body"] for t in api["_read_threads"](scene) for m in t["messages"]]

assert "LOCAL_ONLY_1" in all_bodies()
assert "SCENE_NOTE" in all_bodies()
assert t1["markerObject"] in scene.objects
assert t_scene["markerObject"] in scene.objects

t_after = api["create_thread"](scope="scene", text="AFTER_APPLY", send_to_assistant=False)["thread"]
rev = api["revert_agent_changes"]()
assert rev["ok"] and rev["reverted"] is True
assert "LOCAL_ONLY_1" in all_bodies()
assert "SCENE_NOTE" in all_bodies()
assert "AFTER_APPLY" in all_bodies()
assert t1["markerObject"] in scene.objects
assert t_scene["markerObject"] in scene.objects
assert t_after["markerObject"] in scene.objects
assert "AN_Studio_Floor" not in scene.objects
assert "AN_Key_Light" not in scene.objects

# Second Revert when only user comments exist is a safe no-op
rev2 = api["revert_agent_changes"]()
assert rev2["ok"] and rev2["noop"] is True
assert "AFTER_APPLY" in all_bodies()

# 3. Grouped collections, parent/child world coordinates, rescue, and fail-closed managed-parent guard
hero_group = cols.new("Hero_Group")
sub_group = cols.new("Props_Subgroup")
scene.collection.children.link(hero_group)
hero_group.children.link(sub_group)
parent_rig = objs.new("Parent_Rig", _FakeMesh("Parent_Rig_Mesh"))
parent_rig.location = [4.0, -2.0, 0.5]
child_part = objs.new("Child_Part", _FakeMesh("Child_Part_Mesh"))
child_part.parent = parent_rig
child_part.location = [0.0, 1.5, 1.0]
hero_group.objects.link(parent_rig)
sub_group.objects.link(child_part)

sel_child = api["_selection_payload"](scene, target_obj=child_part)
assert sel_child["metadata"]["parent"] == "Parent_Rig"
assert sel_child["metadata"]["locationX"] == 4.0 and sel_child["metadata"]["locationY"] == -0.5

child_thread = api["create_thread"](scope="object", target_name="Child_Part", text="Check child seam", send_to_assistant=False)["thread"]
assert abs(child_thread["location"][0] - 4.0) < 0.7 and abs(child_thread["location"][1] - (-0.5)) < 0.7

# If a user parents a user object to a generated studio object, Revert MUST fail closed without mutating the scene
assert api["apply_studio_showcase"]()["ok"]
studio_floor = bpy.data.objects.get("AN_Studio_Floor")
user_attached = objs.new("User_Attached_Prop", None)
user_attached.parent = studio_floor
sub_group.objects.link(user_attached)
blocked = api["revert_agent_changes"]()
assert blocked["ok"] is False and blocked["blockedReason"] == "user_child_of_managed_object"
assert "AN_Studio_Floor" in scene.objects
assert user_attached.parent == studio_floor

# Once unparented, Revert succeeds and preserves Hero_Group, Props_Subgroup, Parent_Rig, and Child_Part hierarchy
user_attached.parent = None
ok_rev = api["revert_agent_changes"]()
assert ok_rev["ok"] and ok_rev["reverted"] is True
assert child_part.parent == parent_rig
assert "Parent_Rig" in hero_group.objects and "Child_Part" in sub_group.objects

# 4. Per-conversation draft/send/recipient scoping, explicit uncheck persistence, and load_post clear
props = scene.agent_native_props
api["_set_conv_draft"](props, "@Fixture check bevel")
assert api["_get_conv_send"](props) is True
api["_set_conv_send"](props, False)
api["_set_conv_draft"](props, "@Fixture check bevel and rim")
assert api["_get_conv_send"](props) is False
api["_on_load_post"]()
assert api["_get_conv_draft"](props) == ""
assert api["_get_conv_send"](props) is False
print("BLENDER_MOD_PY_REGRESSIONS_OK")
`;

    const res = NodeChildProcess.spawnSync(pyBin, ["-c", harness, scriptPath], {
      encoding: "utf8",
      timeout: 15_000,
    });
    expect(res.stderr).toBe("");
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("BLENDER_MOD_PY_REGRESSIONS_OK");
  });
});
