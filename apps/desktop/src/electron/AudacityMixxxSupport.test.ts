// oxlint-disable effecttsgo/node-builtin-import -- Synthetic bundles and disposable private homes exercise the desktop launch boundary.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";
import { AUDACITY_NATIVE_MANIFEST } from "./AudacitySupport.ts";
import { MIXXX_NATIVE_MANIFEST } from "./MixxxSupport.ts";
import {
  createNativeExternalApps,
  NATIVE_EXTERNAL_APP_MANIFESTS,
  type NativeExternalManifest,
  type NativeExternalRunner,
} from "./NativeExternalApp.ts";

const cases = [
  {
    manifest: AUDACITY_NATIVE_MANIFEST,
    mod: undefined,
    extra: [],
    file: "Documents/song.aup4",
  },
  {
    manifest: MIXXX_NATIVE_MANIFEST,
    mod: "classic-meters",
    extra: ["--enable-legacy-vumeter"],
    file: "settings/mixxxdb.sqlite",
  },
];

async function fixture(manifest: NativeExternalManifest) {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "music studio-"));
  const { id, bundleName, executableName, bundleId, version, teamId } = manifest;
  const app = NodePath.join(root, id, bundleName);
  const executable = NodePath.join(app, "Contents/MacOS", executableName);
  await NodeFSP.mkdir(NodePath.dirname(executable), { recursive: true });
  await NodeFSP.writeFile(executable, "inert");
  await NodeFSP.writeFile(
    NodePath.join(app, "Contents/Info.plist"),
    `<plist><dict><key>CFBundleIdentifier</key><string>${bundleId}</string>
    <key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>`,
  );
  const spawn = vi.fn<NativeExternalRunner["spawn"]>(() => ({ pid: process.pid }));
  let running = false;
  const profile = NodePath.join(root, id, "profile");
  const execFile = vi.fn<NativeExternalRunner["execFile"]>(async (file, args) => {
    if (file === "/usr/bin/codesign" && args.includes("-dv")) {
      return { stdout: "", stderr: `Identifier=${bundleId}\nTeamIdentifier=${teamId}` };
    }
    if (file === "/bin/ps" && running) {
      return { stdout: `S ${executable} ${profile}/settings`, stderr: "" };
    }
    return { stdout: "", stderr: "" };
  });
  const apps = createNativeExternalApps(
    root,
    true,
    {
      execFile,
      spawn,
      fetchImpl: async () => {
        throw new Error("Unexpected network request");
      },
    },
    { ...NATIVE_EXTERNAL_APP_MANIFESTS, [id]: { ...manifest, minDarwinMajor: 0 } },
  );
  return {
    apps,
    root,
    profile,
    executable,
    spawn,
    execFile,
    setRunning: (value: boolean) => {
      running = value;
    },
  };
}

describe.each(cases)("$manifest.name Store launch", ({ manifest, mod, extra, file }) => {
  const { id } = manifest;

  it("isolates the profile, applies only enabled options and keeps projects through removal", async () => {
    const { apps, root, profile, executable, spawn, execFile, setRunning } =
      await fixture(manifest);
    try {
      const installed = await apps.install(id);
      expect(installed.verified).toBe(true);
      expect(execFile).toHaveBeenCalledWith("/usr/sbin/spctl", [
        "--assess",
        "--type",
        "execute",
        installed.appPath,
      ]);
      const project = NodePath.join(profile, file);
      await NodeFSP.writeFile(project, "keep");
      const defaults = manifest.buildLaunch(profile, {
        HOME: "/personal",
        DYLD_INSERT_LIBRARIES: "external",
        QT_PLUGIN_PATH: "external",
        LV2_PATH: "external",
        QT_SCALE_FACTOR: "3",
      });
      expect(defaults.env).toMatchObject({
        HOME: profile,
        CFFIXED_USER_HOME: profile,
        LV2_PATH: NodePath.join(profile, "plugins"),
      });
      expect(defaults.env.QT_PLUGIN_PATH).toBeUndefined();
      expect(defaults.env.DYLD_INSERT_LIBRARIES).toBeUndefined();
      expect(defaults.env.QT_SCALE_FACTOR).toBeUndefined();
      if (id === "audacity") {
        expect(defaults.env.AU_ALLOW_MULTIPLE_PROCESSES).toBe("1");
        expect(defaults.args).toEqual(["--crash-dumps-dir", NodePath.join(profile, "tmp")]);
      } else {
        expect(defaults.args).toEqual(["--settings-path", NodePath.join(profile, "settings")]);
      }
      if (mod) {
        await apps.setMod(id, mod, true);
        const { workspace } = await apps.prepareEdit(id);
        await NodeFSP.writeFile(NodePath.join(workspace, "scale.json"), "150");
        await apps.setMod(id, "large-controls", true);
      } else {
        expect(installed.mods.map(({ id }) => id)).toEqual(["detect-plosives", "tame-sibilance"]);
        expect(installed.editableWorkspace).toBe("");
        await expect(apps.prepareEdit(id)).rejects.toThrow(/no editable profile settings/);
      }
      setRunning(true);
      await apps.launch(id);
      expect(spawn).toHaveBeenCalledWith(
        "/usr/bin/sandbox-exec",
        [
          "-p",
          expect.stringContaining("(deny file-read-data"),
          executable,
          ...defaults.args,
          ...extra,
        ],
        mod ? { ...defaults.env, QT_SCALE_FACTOR: "1.5" } : defaults.env,
      );
      await apps.launch(id);
      expect(spawn).toHaveBeenCalledTimes(1);
      expect(execFile.mock.calls.some(([command]) => command === "/usr/bin/open")).toBe(false);
      await expect(apps.remove(id)).rejects.toThrow(/Quit/);
      setRunning(false);
      if (mod) {
        const restored = await apps.rollbackEdit(id);
        expect(
          manifest.buildLaunch(profile, {}, undefined, restored.enabledMods).env.QT_SCALE_FACTOR,
        ).toBe("1.25");
        await apps.setMod(id, mod, false);
        const off = await apps.setMod(id, "large-controls", false);
        expect(manifest.buildLaunch(profile, {}, undefined, off.enabledMods)).toEqual(defaults);
        await apps.setMod(id, mod, true);
      }
      const removed = await apps.remove(id);
      expect(removed.installed).toBe(false);
      expect(removed.enabledMods).toEqual([]);
      expect(await NodeFSP.readFile(project, "utf8")).toBe("keep");
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });

  it("neither opens a different signer nor falls back to the system app", async () => {
    const { apps, root, spawn, execFile } = await fixture(manifest);
    try {
      execFile.mockResolvedValueOnce({
        stdout: "",
        stderr: `Identifier=${manifest.bundleId}\nTeamIdentifier=OTHER`,
      });
      await expect(apps.launch(id)).rejects.toThrow(
        `Could not verify ${manifest.name}. Try again or reinstall it.`,
      );
      expect(spawn).not.toHaveBeenCalled();
      expect(execFile.mock.calls.some(([command]) => command === "/usr/bin/open")).toBe(false);
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });

  it("refuses sandbox failure and redirected libraries", async () => {
    const { apps, root, profile, spawn } = await fixture(manifest);
    try {
      await apps.install(id);
      spawn.mockReturnValue({ exitCode: 1 });
      await expect(apps.launch(id)).rejects.toThrow(/exited immediately/);
      expect(spawn).toHaveBeenCalledTimes(1);
      if (mod) {
        const { workspace } = await apps.prepareEdit(id);
        await NodeFSP.writeFile(
          NodePath.join(workspace, "scale.json"),
          '{"args":["--start-autodj"]}',
        );
        await expect(apps.setMod(id, "large-controls", true)).rejects.toThrow(/percent/);
      }
      await NodeFSP.rmdir(NodePath.join(profile, "Music"));
      await NodeFSP.symlink(root, NodePath.join(profile, "Music"), "dir");
      await expect(apps.launch(id)).rejects.toThrow(/real directories/);
      expect(spawn).toHaveBeenCalledTimes(1);
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });
});
