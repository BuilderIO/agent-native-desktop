// oxlint-disable effecttsgo/node-builtin-import -- Electron owns the lifetime of its bundled macOS helper.
// oxlint-disable effecttsgo/global-timers -- Bound the startup handshake with the native process.
// oxlint-disable effecttsgo/global-date -- Bound retries by wall time.
import * as NodeChildProcess from "node:child_process";
import * as NodeTimersPromises from "node:timers/promises";

export function createNativeModHelper(
  resolve: (pid: number, appPath: string) => Promise<{ file: string; args: string[] }>,
  failure: string,
  retryMs = 500,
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
    // An app that is still opening can refuse the helper, so an early exit is tried again.
    const giveUp = Date.now() + 5_000;
    for (;;) {
      const child = NodeChildProcess.spawn(file, args, {
        stdio: ["ignore", "pipe", "ignore"],
      });
      active = { pid, child };
      if (await isReady(child)) {
        const ended = () => {
          if (active?.child === child) active = undefined;
        };
        if (child.exitCode === null) child.once("exit", ended);
        else ended();
        return;
      }
      const current = active?.child === child;
      if (current && child.exitCode !== null && Date.now() < giveUp) {
        await NodeTimersPromises.setTimeout(retryMs);
        if (active?.child === child) continue;
      } else if (current) active = undefined;
      throw new Error(failure);
    }
  }

  function isReady(child: NodeChildProcess.ChildProcess) {
    return new Promise<boolean>((settle) => {
      const timeout = setTimeout(() => {
        child.kill();
        settle(false);
      }, 10_000);
      function done(ready: boolean) {
        clearTimeout(timeout);
        settle(ready);
      }
      child.once("error", () => done(false));
      child.once("exit", () => done(false));
      child.stdout?.once("data", (data: Buffer) => {
        const ready = data.toString().trim() === "ready";
        if (!ready) child.kill();
        done(ready);
      });
    });
  }

  return { start, stop };
}
