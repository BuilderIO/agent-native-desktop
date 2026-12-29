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

async function fixture(
  manifest: NativeExternalManifest,
  download?: NativeExternalRunner["fetchImpl"],
  ownPermissions = false,
) {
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
    if (args[0] === "--own-permissions-check") return { stdout: "own-permissions\n", stderr: "" };
    return { stdout: "", stderr: "" };
  });
  const apps = createNativeExternalApps(
    root,
    true,
    {
      execFile,
      spawn,
      storeToolPath: async () => "/test/store-tools",
      ownPermissions,
      fetchImpl:
        download ??
        (async () => {
          throw new Error("Unexpected network request");
        }),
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

  it("starts the app so macOS asks in the app's own name", async () => {
    const { apps, root, executable, spawn } = await fixture(manifest, undefined, true);
    try {
      await apps.install(id);
      await apps.launch(id);
      const [file, args] = spawn.mock.calls[0]!;
      expect(file).toBe("/test/store-tools");
      expect(args.slice(0, 3)).toEqual(["--own-permissions", "/usr/bin/sandbox-exec", "-p"]);
      expect(args[4]).toBe(executable);
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });

  it.each(["missing", "older", "failing"])(
    "starts the app directly with a %s helper",
    async (kind) => {
      const { apps, root, spawn, execFile } = await fixture(manifest, undefined, true);
      try {
        await apps.install(id);
        const real = execFile.getMockImplementation()!;
        execFile.mockImplementation(async (file, args) => {
          if (args[0] !== "--own-permissions-check") return real(file, args);
          if (kind === "missing") throw new Error("spawn ENOENT");
          return { stdout: kind === "older" ? "" : "own-permissions\n", stderr: "" };
        });
        if (kind === "failing") spawn.mockReturnValueOnce({ exitCode: 126 });
        await apps.launch(id);
        expect(spawn.mock.calls.at(-1)![0]).toBe("/usr/bin/sandbox-exec");
        expect(spawn).toHaveBeenCalledTimes(kind === "failing" ? 2 : 1);
      } finally {
        await NodeFSP.rm(root, { recursive: true, force: true });
      }
    },
  );

  it("waits for the helper and sandbox to become the app", async () => {
    const { apps, root, executable, execFile } = await fixture(manifest, undefined, true);
    try {
      await apps.install(id);
      const real = execFile.getMockImplementation()!;
      const seen = [
        "/test/store-tools --own-permissions",
        "/usr/bin/sandbox-exec -p",
        executable + " --flag",
      ];
      const looks = vi.fn(() => seen.shift() ?? executable);
      execFile.mockImplementation(async (file, args) =>
        args.includes("command=") ? { stdout: looks(), stderr: "" } : real(file, args),
      );
      await apps.launch(id);
      expect(looks).toHaveBeenCalledTimes(3);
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

it("refuses to open or remove Anarlog while a different copy is running", async () => {
  const { apps, root, executable, execFile, spawn } = await fixture(
    NATIVE_EXTERNAL_APP_MANIFESTS.anarlog,
  );
  try {
    const installed = await apps.install("anarlog");
    expect(installed.mods.map((mod) => mod.id)).toEqual([
      "check-summary-details",
      "find-missed-notes",
    ]);
    expect(installed.enabledMods).toEqual([]);
    const run = execFile.getMockImplementation()!;
    execFile.mockImplementation((file, args) =>
      file === "/usr/bin/osascript" && args.includes("com.builder.agentnative.anarlog")
        ? Promise.resolve({ stdout: "1\n", stderr: "" })
        : run(file, args),
    );
    await expect(apps.launch("anarlog")).rejects.toThrow(/Quit the other copy/);
    await expect(apps.remove("anarlog")).rejects.toThrow(/Quit the other copy/);
    expect(spawn).not.toHaveBeenCalled();
    expect(await NodeFSP.readFile(executable, "utf8")).toBe("inert");
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});

it("reopens only the recorded Anarlog process and refuses a missing window", async () => {
  const manifest = NATIVE_EXTERNAL_APP_MANIFESTS.anarlog;
  const { apps, root, profile, executable, execFile, spawn } = await fixture(manifest);
  try {
    const installed = await apps.install("anarlog");
    const run = execFile.getMockImplementation()!;
    let windows: string | undefined = "1";
    let registration = "pending 1700000000.123456";
    execFile.mockImplementation(async (file, args) => {
      if (file === "/test/store-tools") {
        if (args[0] === "--anarlog-in-use")
          return { stdout: spawn.mock.calls.length ? "1" : "0", stderr: "" };
        return { stdout: registration, stderr: "" };
      }
      if (file === "/bin/ps") return { stdout: `S ${executable} --profile ${profile}`, stderr: "" };
      if (file === "/usr/bin/osascript") {
        if (args.length === 5) return { stdout: "0", stderr: "" };
        if (windows === undefined) throw new Error("Command failed: " + args.join(" "));
        return { stdout: windows, stderr: "" };
      }
      return run(file, args);
    });
    await expect(apps.launch("anarlog")).rejects.toThrow(/still starting/);
    expect(spawn).toHaveBeenCalledWith(
      "/usr/bin/sandbox-exec",
      ["-p", expect.any(String), executable, "--profile", profile],
      expect.objectContaining({ HOME: profile }),
    );
    // Even before registration, a second Open must not reuse the same library in a new process.
    await expect(apps.launch("anarlog")).rejects.toThrow(/still starting/);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(execFile).toHaveBeenCalledWith("/test/store-tools", [
      "--anarlog-status",
      String(process.pid),
      installed.appPath,
      profile,
    ]);
    registration = "1700000000.123456";
    expect((await apps.launch("anarlog")).running).toBe(true);
    expect(execFile).toHaveBeenCalledWith("/usr/bin/osascript", [
      "-l",
      "JavaScript",
      "-e",
      expect.stringContaining("descriptorWithProcessIdentifier"),
      String(process.pid),
      executable,
      installed.appPath,
      manifest.bundleId,
    ]);
    windows = "0";
    await expect(apps.launch("anarlog")).rejects.toThrow(/Could not show/);
    windows = undefined;
    await expect(apps.launch("anarlog")).rejects.toThrow(
      /^Could not show the running Anarlog window\. Open Anarlog from the menu bar, or quit it and try again\.$/,
    );
    registration = "1700000000.123457";
    expect((await apps.status("anarlog")).running).toBe(false);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(execFile.mock.calls.some(([file]) => file === "/usr/bin/open")).toBe(false);
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});

it("checks the Anarlog bundle again just before removal, even without a registered app", async () => {
  const { apps, root, executable, execFile } = await fixture(NATIVE_EXTERNAL_APP_MANIFESTS.anarlog);
  try {
    await apps.install("anarlog");
    const run = execFile.getMockImplementation()!;
    const usage = ["", "0", "1", "0", "0"];
    execFile.mockImplementation(async (file, args) => {
      if (file === "/usr/bin/osascript") return { stdout: "0", stderr: "" };
      if (file === "/test/store-tools" && args[0] === "--anarlog-in-use")
        return { stdout: usage.shift() ?? "", stderr: "" };
      return run(file, args);
    });
    await expect(apps.remove("anarlog")).rejects.toThrow(/Could not check/);
    await expect(apps.remove("anarlog")).rejects.toThrow(/Quit Anarlog/);
    expect(await NodeFSP.readFile(executable, "utf8")).toBe("inert");
    await apps.remove("anarlog");
    expect(usage).toEqual([]);
    await expect(NodeFSP.stat(executable)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});

it("does not expose private paths when Anarlog registration fails", async () => {
  const { apps, root, execFile } = await fixture(NATIVE_EXTERNAL_APP_MANIFESTS.anarlog);
  try {
    await apps.install("anarlog");
    const run = execFile.getMockImplementation()!;
    execFile.mockImplementation(async (file, args) => {
      if (file === "/test/store-tools" && args[0] === "--anarlog-in-use")
        return { stdout: "0", stderr: "" };
      if (file === "/test/store-tools") throw new Error("Command failed: " + args.join(" "));
      if (file === "/usr/bin/osascript") return { stdout: "0", stderr: "" };
      return run(file, args);
    });
    await expect(apps.launch("anarlog")).rejects.toThrow(
      /^Could not verify Anarlog\. Open Anarlog from Agent-Native\.$/,
    );
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});

it("preserves the original bundle if Anarlog starts during reinstall", async () => {
  const { apps, root, executable, execFile } = await fixture(
    {
      ...NATIVE_EXTERNAL_APP_MANIFESTS.anarlog,
      sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    },
    async () => new Response(""),
  );
  try {
    await NodeFSP.unlink(NodePath.resolve(executable, "../../Info.plist"));
    const run = execFile.getMockImplementation()!;
    let mountedCopy = false;
    execFile.mockImplementation(async (file, args) => {
      if (file === "/usr/bin/ditto") {
        await NodeFSP.mkdir(args[args.length - 1]!);
        mountedCopy = true;
      }
      if (file === "/usr/bin/osascript") return { stdout: mountedCopy ? "1" : "0", stderr: "" };
      return run(file, args);
    });
    await expect(apps.install("anarlog")).rejects.toThrow(/Quit the other copy.*reinstalling/);
    expect(mountedCopy).toBe(true);
    expect(await NodeFSP.readFile(executable, "utf8")).toBe("inert");
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});
