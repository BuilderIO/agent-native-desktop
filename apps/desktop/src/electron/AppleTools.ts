// oxlint-disable effecttsgo/node-builtin-import -- Checks for Apple's command line tools and opens their installer.
import { probeAppleDeveloperDirectory } from "@t3tools/shared/shell";
import * as NodeChildProcess from "node:child_process";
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

const systemTools = { probe: probeAppleDeveloperDirectory, exec: run };

async function appleToolsStatus(
  env: NodeJS.ProcessEnv,
  signal: AbortSignal | undefined,
  { probe, exec }: typeof systemTools,
) {
  const developerTools = await probe(env, signal);
  if (developerTools.status !== "selected") return developerTools.status;
  try {
    // Pin xcrun to the selected directory so it fails quietly if the installer has only created
    // the folder or the selection disappears while the check runs.
    const selected = { ...env, DEVELOPER_DIR: developerTools.directory };
    await exec("/usr/bin/xcrun", ["--find", "clang"], selected, signal);
    await exec("/usr/bin/xcrun", ["--show-sdk-path"], selected, signal);
  } catch {
    signal?.throwIfAborted();
    return "missing";
  }
  signal?.throwIfAborted();
  return "ready";
}

export async function hasAppleTools(
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
  tools = systemTools,
) {
  // An inconclusive selection check keeps the normal build setup on a slow Mac.
  return (await appleToolsStatus(env, signal, tools)) !== "missing";
}

/**
 * Asks once, opens Apple's installer and waits until its tools work. Closing that installer
 * brings the question back, so its button never disappears. Returns false when declined.
 */
export async function installAppleTools(
  ask: () => Promise<boolean>,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  tools = systemTools,
  pause = 2_000,
) {
  const works = (file: string, args: string[]) =>
    tools.exec(file, args, env, signal).then(
      () => true,
      () => false,
    );
  let status = await appleToolsStatus(env, signal, tools);
  if (status === "unknown") return true;
  while (status !== "ready") {
    if (!(await ask())) return false;
    await works("/usr/bin/xcode-select", ["--install"]);
    let opened = false;
    for (let checks = 1; ; checks++) {
      await NodeTimersPromises.setTimeout(pause, undefined, { signal });
      if ((await appleToolsStatus(env, signal, tools)) === "ready") return true;
      const open = await works("/usr/bin/pgrep", ["-f", "MacOS/Install Command Line Developer"]);
      opened ||= open;
      if (!open && (opened || checks >= 10)) break;
    }
    status = await appleToolsStatus(env, signal, tools);
  }
  return true;
}
