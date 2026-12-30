// oxlint-disable effecttsgo/node-builtin-import -- Exercise native bundle replacement with disposable files and a fake process table.
import * as NodeVM from "node:vm";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { expect, it, vi } from "vite-plus/test";
import {
  buildT3Standalone,
  standaloneUpdatePending,
  t3StandaloneBundleId,
} from "./T3Standalone.ts";
import { nativeBuild } from "./T3Native.ts";

const mac = vi.hoisted(() => ({
  exec: vi.fn<(file: string, args: string[]) => Promise<{ stdout: string }>>(),
  stage: vi.fn<(spec: { stage: string }) => Promise<string>>(),
  cleanupFails: false,
}));
vi.mock("node:child_process", async () => {
  const { promisify } = await import("node:util");
  return { execFile: Object.assign(() => {}, { [promisify.custom]: mac.exec }) };
});
vi.mock("./T3Native.ts", () => ({ nativeBuild: "2", stageNativeT3: mac.stage }));
vi.mock("./NativeBundle.ts", async (original) => {
  const real = await original<typeof import("./NativeBundle.ts")>();
  return {
    ...real,
    removeBundleTree: (path: string) =>
      mac.cleanupFails ? Promise.reject(new Error("busy")) : real.removeBundleTree(path),
  };
});

it("stages a verified native edition before asking only the running managed app to relaunch", () =>
  exercise());

it.each(["refused", "both refused", "already running", "replaced"] as const)(
  "protects the previous native edition when opening the replacement fails (%s)",
  (failure) => exercise(failure),
);

async function exercise(failure?: "refused" | "both refused" | "already running" | "replaced") {
  using _platform = vi.spyOn(HostProcess.Platform, "defaultValue").mockReturnValue("darwin");
  using _arch = vi.spyOn(HostProcess.Architecture, "defaultValue").mockReturnValue("arm64");
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-switch-"));
  const appPath = NodePath.join(tmp.path, "T3 (Custom).app");
  const root = NodePath.join(tmp.path, "data");
  const editionsRoot = NodePath.join(tmp.path, "editions");
  const clientDir = NodePath.join(editionsRoot, "combined", "dist");
  await NodeFSP.mkdir(clientDir, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(clientDir, "index.html"), "combined");
  await NodeFSP.mkdir(root);
  const profile = NodePath.join(root, "profile", "userdata");
  await NodeFSP.mkdir(profile, { recursive: true });
  const linked = NodePath.join(profile, "connection-catalog.json");
  const threads = NodePath.join(profile, "statev2.sqlite");
  await NodeFSP.writeFile(linked, JSON.stringify({ environments: ["local", "linked"] }));
  await NodeFSP.writeFile(threads, "fixture thread on linked");
  const draft = NodePath.join(profile, "draft");
  const session = NodePath.join(profile, "session");
  await NodeFSP.writeFile(session, "existing session");
  await NodeFSP.writeFile(draft, "two unsent drafts");
  async function bundle(folder: string, edition: string) {
    const contents = NodePath.join(folder, "Contents");
    await NodeFSP.mkdir(NodePath.join(contents, "Frameworks"), { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(contents, "Info.plist"),
      JSON.stringify({
        CFBundleIdentifier: t3StandaloneBundleId(),
        CFBundleExecutable: "T3 (Custom)",
        T3StandaloneBuild: "0.1.16",
        T3NativeDesktop: nativeBuild,
        T3Edition: edition,
        T3SidebarUpdate: edition === "combined",
      }),
    );
    return folder;
  }
  const installed = async () =>
    JSON.parse(await NodeFSP.readFile(NodePath.join(appPath, "Contents", "Info.plist"), "utf8"))
      .T3Edition;
  await bundle(appPath, "sidebar");
  mac.stage.mockImplementation(async ({ stage }) =>
    bundle(NodePath.join(stage, "new.app"), "combined"),
  );
  let running = true;
  let identity = "managed";
  let active = false;
  let independent = false;
  let fail = !failure;
  const actions: string[] = [];
  mac.exec.mockImplementation(async (file, args) => {
    if (file === "/usr/bin/plutil") return { stdout: await NodeFSP.readFile(args.at(-1)!, "utf8") };
    if (file === "/bin/ps") {
      expect(args).toContain("pid=,ppid=,comm=");
      const rows = [
        [42, 1, appPath],
        [43, independent ? 1 : 42, appPath],
        [71, 1, appPath + ".other/T3 (Custom).app"],
      ] as const;
      return {
        stdout: rows
          .filter(([pid]) => pid === 71 || running)
          .map(([pid, parent, dir]) => `${pid} ${parent} ${dir}/Contents/MacOS/T3 (Custom)`)
          .join("\n"),
      };
    }
    if (file === "/usr/bin/codesign" && args.includes("--verify") && fail)
      throw new Error("bad signature");
    if (file === "/usr/bin/osascript") {
      expect(args).toContain("42");
      expect(args).toContain(appPath);
      expect(await installed()).toBe("sidebar");
      const run = NodeVM.runInNewContext(args[args.indexOf("-e") + 1]! + ";run", {
        ObjC: { import: () => {}, unwrap: (value: unknown) => value },
        $: {
          NSRunningApplication: {
            runningApplicationWithProcessIdentifier: (pid: number) => {
              expect(pid).toBe(42);
              return {
                bundleIdentifier: t3StandaloneBundleId(),
                bundleURL: {
                  path: identity === "neighbor" ? appPath + ".other/T3 (Custom).app" : appPath,
                },
                executableURL: { path: NodePath.join(appPath, "Contents", "MacOS", "T3 (Custom)") },
                get terminate() {
                  if (identity === "veto") return false;
                  actions.push("quit");
                  running = false;
                  return true;
                },
              };
            },
          },
        },
      });
      run(args.slice(-4));

      return { stdout: "ok" };
    }
    if (file === "/usr/bin/open") {
      expect(args.at(-1)).toBe(appPath);
      expect(running).toBe(false);
      const edition = await installed();
      actions.push("open " + edition);
      if (failure && (edition === "combined" || failure === "both refused")) {
        if (failure === "already running") running = true;
        if (failure === "replaced") {
          await NodeFSP.rename(appPath, NodePath.join(tmp.path, "moved.app"));
          await bundle(appPath, "another");
        }
        throw new Error("launch refused");
      }
      running = true;
    }
    return { stdout: "" };
  });
  const update = () =>
    buildT3Standalone({
      appPath,
      root,
      editionsRoot,
      runtimeDir: NodePath.join(tmp.path, "runtime"),
      electronApp: NodePath.join(tmp.path, "host.app"),
      register: false,
      native: { clientDir, canRelaunch: () => !active },
    });
  if (failure) {
    const original = await NodeFSP.lstat(appPath);
    await expect(update()).rejects.toThrow("launch refused");
    const stages = (await NodeFSP.readdir(tmp.path)).filter((name) =>
      name.startsWith(".t3-build-"),
    );
    if (failure === "already running" || failure === "replaced") {
      expect(actions).toEqual(["quit", "open combined"]);
      expect(await installed()).toBe(failure === "replaced" ? "another" : "combined");
      expect(stages).toHaveLength(1);
      expect((await NodeFSP.lstat(NodePath.join(tmp.path, stages[0]!, "previous.app"))).ino).toBe(
        original.ino,
      );
    } else {
      expect(await installed()).toBe("sidebar");
      expect((await NodeFSP.lstat(appPath)).ino).toBe(original.ino);
      expect(actions).toEqual(["quit", "open combined", "open sidebar"]);
      expect(stages).toEqual([]);
    }
    expect(running).toBe(failure === "refused" || failure === "already running");
    expect(await NodeFSP.readFile(draft, "utf8")).toBe("two unsent drafts");
    expect(await NodeFSP.readFile(session, "utf8")).toBe("existing session");
    return;
  }
  await expect(update()).rejects.toThrow("bad signature");
  expect(actions).toEqual([]);
  fail = false;
  active = true;
  await expect(update()).rejects.toThrow("Quit");
  expect(actions).toEqual([]);
  expect(await installed()).toBe("sidebar");
  active = false;
  independent = true;
  await expect(update()).rejects.toThrow("Quit");
  expect(actions).toEqual([]);
  independent = false;
  for (const refusal of ["neighbor", "veto"]) {
    identity = refusal;
    await expect(update()).rejects.toThrow("Could not quit");
    expect(actions).toEqual([]);
    expect(await installed()).toBe("sidebar");
  }
  identity = "managed";
  expect(await standaloneUpdatePending(appPath, clientDir)).toBe(true);
  await expect(update()).resolves.toMatchObject({ relaunched: true });
  expect(mac.stage).toHaveBeenLastCalledWith(expect.objectContaining({ root, clientDir }));
  expect(JSON.parse(await NodeFSP.readFile(linked, "utf8")).environments).toEqual([
    "local",
    "linked",
  ]);
  expect(await NodeFSP.readFile(threads, "utf8")).toBe("fixture thread on linked");
  expect(await standaloneUpdatePending(appPath, clientDir)).toBe(false);
  await update();
  expect(actions).toEqual(["quit", "open combined"]);
  running = false;
  await bundle(appPath, "sidebar");
  mac.cleanupFails = true;
  await update().finally(() => (mac.cleanupFails = false));
  expect(await installed()).toBe("combined");
  expect(actions).toEqual(["quit", "open combined"]);
  expect(await NodeFSP.readFile(draft, "utf8")).toBe("two unsent drafts");
  expect(await NodeFSP.readFile(session, "utf8")).toBe("existing session");
}
