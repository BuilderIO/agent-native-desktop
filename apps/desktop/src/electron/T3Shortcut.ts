// @effect-diagnostics nodeBuiltinImport:off -- This macOS boundary compiles a local applet in the account's Applications folder.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

const flag = "--launcher-open-t3";
const name = "T3 Code (Agent Native).app";
const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

function launcherHome() {
  if (
    process.env.AGENT_NATIVE_LAUNCHER !== "1" ||
    process.env.AGENT_NATIVE_ISOLATED !== "1" ||
    process.env.AGENT_NATIVE_PROOF_MODE !== "1" ||
    // oxlint-disable-next-line t3code/no-global-process-runtime -- Only the running macOS preview bundle may install or handle this shortcut.
    process.platform !== "darwin" ||
    !process.execPath.endsWith("/Agent Native Launcher.app/Contents/MacOS/Agent Native Launcher")
  )
    return;
  // Preview boot points HOME at its isolated profile. Only this explicit install targets the account.
  const home = NodeOS.userInfo().homedir;
  if (
    process.env.AGENT_NATIVE_PROFILE_ROOT ===
    NodePath.join(home, ".agent-native-desktop-proof", "launcher-preview")
  )
    return home;
}

let pending = process.argv.includes(flag);
let listener: (() => void) | undefined;

export function dispatchT3Shortcut(argv: readonly string[]): boolean {
  if (!argv?.includes(flag) || !launcherHome()) return false;
  if (listener) listener();
  else pending = true;
  return true;
}

export function listenForT3Shortcut(launch: () => void): () => void {
  if (!launcherHome()) return () => {};
  listener = launch;
  if (pending) {
    pending = false;
    launch();
  }
  return () => {
    if (listener === launch) listener = undefined;
  };
}

let installing: Promise<string> | undefined;

export async function installT3Shortcut(): Promise<string> {
  const home = launcherHome();
  if (!home) throw new Error("Open Agent Native Launcher on macOS to add the T3 Code shortcut.");
  installing ??= install(home).finally(() => {
    installing = undefined;
  });
  return installing;
}

async function install(home: string) {
  const applications = NodePath.join(home, "Applications");
  await NodeFSP.mkdir(applications, { recursive: true });
  if (!(await NodeFSP.lstat(applications)).isDirectory())
    throw new Error("Expected an Applications folder in your home directory.");

  const launcher = NodePath.resolve(process.execPath, "../../..");
  // -n passes argv even when Launcher is running. Its profile lock forwards the request.
  const script = `do shell script "/usr/bin/open -n " & quoted form of ${JSON.stringify(launcher)} & " --args ${flag}"`;
  const target = NodePath.join(applications, name);
  try {
    await NodeFSP.mkdir(target, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    // The complete signed script is the ownership marker. Never replace an existing bundle.
    if ((await NodeFSP.lstat(target)).isDirectory()) {
      const existing = await execFile("/usr/bin/codesign", ["--verify", "--strict", target])
        .then(() => execFile("/usr/bin/osadecompile", [target]))
        .catch(() => undefined);
      if (existing?.stdout.trim() === script) return target;
    }
    throw new Error(`A different item already exists at ${target}.`, { cause: error });
  }

  try {
    await using stage = await NodeFSP.mkdtempDisposable(NodePath.join(applications, ".t3-mods-"));
    const applet = NodePath.join(stage.path, name);
    await execFile("/usr/bin/osacompile", ["-o", applet, "-e", script]);
    await execFile("/usr/bin/codesign", ["--verify", "--strict", applet]);
    await NodeFSP.rename(NodePath.join(applet, "Contents"), NodePath.join(target, "Contents"));
    return target;
  } catch (error) {
    await NodeFSP.rmdir(target).catch(() => {});
    throw error;
  }
}
