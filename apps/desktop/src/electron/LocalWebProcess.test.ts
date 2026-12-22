// oxlint-disable effecttsgo/node-builtin-import -- Offline regression tests for owned local-web supervisor process-group teardown.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { spawnLocalWebProcess, stopOwnedSupervisor } from "./LocalWebProcess.ts";

const cleanupPids = new Set<number>();
const tempDirs: string[] = [];

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException | undefined)?.code !== "ESRCH";
  }
}

async function waitForFileContent(file: string): Promise<string> {
  return vi.waitFor(
    async () => {
      const content = (await NodeFSP.readFile(file, "utf8").catch(() => "")).trim();
      expect(content.length).toBeGreaterThan(0);
      return content;
    },
    { timeout: 5_000, interval: 25 },
  );
}

afterEach(async () => {
  for (const pid of cleanupPids) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // Group already exited.
    }
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Process already exited.
    }
  }
  cleanupPids.clear();
  await Promise.all(
    tempDirs.splice(0).map((dir) => NodeFSP.rm(dir, { recursive: true, force: true })),
  );
});

describe("stopOwnedSupervisor safety invariants", () => {
  it("never signals any PID once the owned leader has already exited", async () => {
    const signalLiveGroup = vi.fn(() => true);
    const requestStop = vi.fn();

    expect(
      await stopOwnedSupervisor({
        pid: 4242,
        isLeaderExited: () => true,
        requestStop,
        waitForLeaderExit: async () => true,
        signalLiveGroup,
        isGroupAlive: () => false,
        gracefulWaitMs: 100,
      }),
    ).toBe(true);
    expect(signalLiveGroup).not.toHaveBeenCalled();
    expect(requestStop).not.toHaveBeenCalled();

    // Leader exited but group still reports alive: refuse to signal and fail closed.
    expect(
      await stopOwnedSupervisor({
        pid: 4242,
        isLeaderExited: () => true,
        requestStop,
        waitForLeaderExit: async () => true,
        signalLiveGroup,
        isGroupAlive: () => true,
        gracefulWaitMs: 100,
        postKillWaitMs: 40,
      }),
    ).toBe(false);
    expect(signalLiveGroup).not.toHaveBeenCalled();
  });

  it("never marks post-KILL success if the leader or process group remains alive", async () => {
    const signalLiveGroup = vi.fn(() => true);

    expect(
      await stopOwnedSupervisor({
        pid: 5150,
        isLeaderExited: () => false,
        requestStop: vi.fn(),
        waitForLeaderExit: async () => false,
        signalLiveGroup,
        isGroupAlive: () => true,
        gracefulWaitMs: 20,
        postKillWaitMs: 40,
      }),
    ).toBe(false);
    expect(signalLiveGroup).toHaveBeenCalledTimes(1);
    expect(signalLiveGroup).toHaveBeenCalledWith(5150, "SIGKILL");

    let exited = false;
    const signalLiveGroup2 = vi.fn(() => {
      exited = true;
      return true;
    });
    expect(
      await stopOwnedSupervisor({
        pid: 5151,
        isLeaderExited: () => exited,
        requestStop: vi.fn(),
        waitForLeaderExit: async () => exited,
        signalLiveGroup: signalLiveGroup2,
        isGroupAlive: () => true,
        gracefulWaitMs: 20,
        postKillWaitMs: 40,
      }),
    ).toBe(false);
    expect(signalLiveGroup2).toHaveBeenCalledTimes(1);
  });
});

describe.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "spawnLocalWebProcess POSIX supervisor",
  () => {
    it("terminates a SIGTERM-ignoring helper on stop without leaking ELECTRON_RUN_AS_NODE", async () => {
      const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "localweb-proc-"));
      tempDirs.push(dir);
      const home = NodePath.join(dir, "Application Support", "home");
      await NodeFSP.mkdir(home, { recursive: true });
      const helperPidFile = NodePath.join(dir, "helper.pid");
      const envKeysFile = NodePath.join(dir, "env.json");

      const proc = spawnLocalWebProcess(
        process.execPath,
        [
          "-e",
          `const fs = require("node:fs");
           const cp = require("node:child_process");
           fs.writeFileSync(${JSON.stringify(envKeysFile)}, JSON.stringify(Object.keys(process.env).sort()));
           const helper = cp.spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"], { stdio: "ignore" });
           fs.writeFileSync(${JSON.stringify(helperPidFile)}, String(helper.pid));
           process.on("SIGTERM", () => process.exit(0));
           setInterval(() => {}, 1000);`,
        ],
        {
          cwd: dir,
          env: { HOME: home, PATH: "/usr/bin:/bin" },
          graceMs: 1_000,
          helperGraceMs: 150,
        },
      );
      if (proc.pid) cleanupPids.add(proc.pid);

      const helperPid = Number(await waitForFileContent(helperPidFile));
      cleanupPids.add(helperPid);
      const envKeys = JSON.parse(await waitForFileContent(envKeysFile)) as string[];
      expect(envKeys).not.toContain("ELECTRON_RUN_AS_NODE");
      expect(pidAlive(helperPid)).toBe(true);

      expect(await proc.stop()).toBe(true);
      expect(await proc.stop()).toBe(true);
      expect(pidAlive(helperPid)).toBe(false);
    });

    it("cleans up an orphaned helper when the spawned app exits early on its own", async () => {
      const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "localweb-early-app-"));
      tempDirs.push(dir);
      const helperPidFile = NodePath.join(dir, "helper.pid");

      const proc = spawnLocalWebProcess(
        process.execPath,
        [
          "-e",
          `const fs = require("node:fs");
           const cp = require("node:child_process");
           const helper = cp.spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"], { stdio: "ignore" });
           fs.writeFileSync(${JSON.stringify(helperPidFile)}, String(helper.pid));
           setTimeout(() => process.exit(0), 100);`,
        ],
        {
          cwd: dir,
          env: { PATH: "/usr/bin:/bin" },
          graceMs: 1_000,
          helperGraceMs: 150,
        },
      );
      if (proc.pid) cleanupPids.add(proc.pid);

      const helperPid = Number(await waitForFileContent(helperPidFile));
      cleanupPids.add(helperPid);

      await proc.exited;
      await expect.poll(() => pidAlive(helperPid), { timeout: 5_000 }).toBe(false);
      expect(await proc.stop()).toBe(true);
    });

    it("cleans up the app and its SIGTERM-ignoring helper when the parent process exits abruptly", async () => {
      const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "localweb-parent-die-"));
      tempDirs.push(dir);
      const pidsFile = NodePath.join(dir, "pids.json");
      const modulePath = NodePath.resolve(import.meta.dirname, "LocalWebProcess.ts");

      const parent = NodeChildProcess.spawn(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import { spawnLocalWebProcess } from ${JSON.stringify(modulePath)};
           spawnLocalWebProcess(
             process.execPath,
             ["-e", \`const fs = require("node:fs");
               const cp = require("node:child_process");
               const helper = cp.spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"], { stdio: "ignore" });
               fs.writeFileSync(${JSON.stringify(pidsFile)}, JSON.stringify({ appPid: process.pid, helperPid: helper.pid }));
               setInterval(() => {}, 1000);\`,
             ],
             { cwd: ${JSON.stringify(dir)}, env: { PATH: "/usr/bin:/bin" }, graceMs: 300, helperGraceMs: 100 },
           );
           setInterval(() => {}, 1000);`,
        ],
        { cwd: dir, stdio: "ignore" },
      );
      if (parent.pid) cleanupPids.add(parent.pid);

      const { appPid, helperPid } = JSON.parse(await waitForFileContent(pidsFile)) as {
        appPid: number;
        helperPid: number;
      };
      cleanupPids.add(appPid);
      cleanupPids.add(helperPid);
      expect(pidAlive(appPid)).toBe(true);
      expect(pidAlive(helperPid)).toBe(true);

      // Abrupt SIGKILL of the parent closes the supervisor stdin pipe; supervisor tears down both.
      parent.kill("SIGKILL");
      await expect.poll(() => pidAlive(appPid), { timeout: 5_000 }).toBe(false);
      await expect.poll(() => pidAlive(helperPid), { timeout: 5_000 }).toBe(false);
    });

    it("leaves unrelated detached process groups untouched", async () => {
      const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "localweb-unrelated-"));
      tempDirs.push(dir);
      const unrelated = NodeChildProcess.spawn(
        process.execPath,
        ["-e", "setInterval(() => {}, 1000);"],
        {
          cwd: dir,
          stdio: "ignore",
          detached: true,
        },
      );
      const unrelatedPid = unrelated.pid!;
      cleanupPids.add(unrelatedPid);

      const proc = spawnLocalWebProcess(process.execPath, ["-e", "process.exit(0);"], {
        cwd: dir,
        env: { PATH: "/usr/bin:/bin" },
        graceMs: 300,
        helperGraceMs: 50,
      });
      if (proc.pid) cleanupPids.add(proc.pid);

      await proc.exited;
      expect(await proc.stop()).toBe(true);
      expect(pidAlive(unrelatedPid)).toBe(true);
    });
  },
);
