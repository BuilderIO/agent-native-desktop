// oxlint-disable effecttsgo/node-builtin-import -- Electron owns the lifetime of its bundled macOS helper.
// oxlint-disable effecttsgo/global-timers -- Bound the startup handshake with the native process.
import * as NodeChildProcess from "node:child_process";

export function createNativeModHelper(
  resolve: (pid: number, appPath: string) => Promise<{ file: string; args: string[] }>,
  failure: string,
) {
  let active: { pid: number; child: NodeChildProcess.ChildProcess } | undefined;

  function stop() {
    active?.child.kill();
    active = undefined;
  }

  async function start(pid: number, appPath: string) {
    if (active?.pid === pid) return;
    const { file, args } = await resolve(pid, appPath);
    stop();
    const child = NodeChildProcess.spawn(file, args, {
      stdio: ["ignore", "pipe", "ignore"],
    });
    active = { pid, child };
    await new Promise<void>((ready, reject) => {
      function failed() {
        clearTimeout(timeout);
        if (active?.child === child) active = undefined;
        reject(new Error(failure));
      }
      const timeout = setTimeout(() => {
        child.kill();
        failed();
      }, 10_000);
      child.once("error", failed);
      child.once("exit", failed);
      child.stdout.once("data", (data: Buffer) => {
        if (data.toString().trim() !== "ready") {
          child.kill();
          failed();
          return;
        }
        clearTimeout(timeout);
        ready();
      });
    });
  }

  return { start, stop };
}
