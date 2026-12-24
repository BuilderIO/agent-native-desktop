// oxlint-disable effecttsgo/node-builtin-import -- Checks for Apple's command line tools and opens their installer.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeUtil from "node:util";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
const run = (
  file: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<{ stdout: string }> =>
  execFile(file, args, { timeout: 4_000, env, ...(signal && { signal }) });

/**
 * False only when macOS itself reports no developer folder, or names one that is gone. A slow Mac
 * that does not answer in time keeps its normal build setup.
 */
export async function hasAppleTools(env: NodeJS.ProcessEnv, signal?: AbortSignal, exec = run) {
  let folder: string;
  try {
    folder = (await exec("/usr/bin/xcode-select", ["-p"], env, signal)).stdout.trim();
  } catch (error) {
    signal?.throwIfAborted();
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    return !(typeof code === "number" || code === "ENOENT");
  }
  return NodeFSP.access(folder).then(
    () => true,
    () => false,
  );
}

/**
 * Asks once, opens Apple's installer and waits until its tools work. Closing that installer
 * brings the question back, so its button never disappears. Returns false when declined.
 */
export async function installAppleTools(
  ask: () => Promise<boolean>,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  exec = run,
  pause = 2_000,
) {
  const works = (file: string, args: string[]) =>
    exec(file, args, env, signal).then(
      () => true,
      () => false,
    );
  while (!(await hasAppleTools(env, signal, exec))) {
    if (!(await ask())) return false;
    await works("/usr/bin/xcode-select", ["--install"]);
    let opened = false;
    for (let checks = 1; ; checks++) {
      await NodeTimersPromises.setTimeout(pause, undefined, { signal });
      // The folder appears before its contents do. xcrun may only run once the folder is there,
      // because without one it opens another install prompt.
      if (
        (await hasAppleTools(env, signal, exec)) &&
        (await works("/usr/bin/xcrun", ["--find", "clang"])) &&
        (await works("/usr/bin/xcrun", ["--show-sdk-path"]))
      )
        return true;
      const open = await works("/usr/bin/pgrep", ["-f", "MacOS/Install Command Line Developer"]);
      opened ||= open;
      if (!open && (opened || checks >= 10)) break;
    }
  }
  return true;
}
