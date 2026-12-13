// @effect-diagnostics nodeBuiltinImport:off -- This macOS boundary compiles a local applet in the account's Applications folder.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { LAUNCHER_SOURCE_CHANNEL } from "../ipc/channels.ts";

const flag = "--launcher-open-t3";
const name = "T3 (Agent Native).app";

function launcherHome() {
  if (
    process.env.AGENT_NATIVE_PROOF_MODE !== "1" ||
    // oxlint-disable-next-line t3code/no-global-process-runtime -- Only Apple silicon has a supported T3 guest.
    process.platform !== "darwin" ||
    // oxlint-disable-next-line t3code/no-global-process-runtime -- The host architecture must match the guest release.
    process.arch !== "arm64" ||
    process.argv.includes("--agent-native-desktop-smoke")
  )
    return;
  // Preview boot points HOME at its isolated profile. The shortcut belongs to the account.
  const home = NodeOS.userInfo().homedir;
  if (
    process.env.AGENT_NATIVE_LAUNCHER === "1" &&
    process.env.AGENT_NATIVE_ISOLATED === "1" &&
    process.execPath.endsWith("/Agent Native Launcher.app/Contents/MacOS/Agent Native Launcher") &&
    process.env.AGENT_NATIVE_PROFILE_ROOT ===
      NodePath.join(home, ".agent-native-desktop-proof", "launcher-preview")
  )
    return home;
  if (
    process.env.AGENT_NATIVE_ISOLATED === "1" ||
    process.env.AGENT_NATIVE_PROFILE_ROOT ||
    process.env.AGENT_NATIVE_LAUNCHER === "1" ||
    process.env.VITE_AGENT_NATIVE_LAUNCHER === "1"
  )
    return;
  const binary = "Applications/Agent-Native.app/Contents/MacOS/Agent-Native";
  if (process.execPath === "/" + binary || process.execPath === NodePath.join(home, binary))
    return home;
}

export function supportsT3Shortcut() {
  return !!launcherHome();
}

let pending = process.argv.includes(flag);
let listener: (() => void) | undefined;
let main: Electron.WebContents | undefined;
let preference: { frame: Electron.WebFrameMain; enabled: boolean | undefined } | undefined;

export function registerT3ShortcutWindow(owner: Electron.WebContents) {
  main = owner;
  preference = undefined;
  owner.once("destroyed", () => {
    if (main !== owner) return;
    main = undefined;
    preference = undefined;
    pending = false;
  });
}

function currentPreference() {
  if (!main || main.isDestroyed() || main.isCrashed()) return;
  if (preference?.frame === main.mainFrame && !preference.frame.detached) return preference;
}

function deliver() {
  if (!pending || !listener || !currentPreference()?.enabled) return;
  pending = false;
  listener();
}

// A cold request can arrive before either the launcher or the Labs preference is ready.
// Only the current main window's origin-checked preload may release it.
export function setT3ShortcutPreference(owner: Electron.WebContents, enabled: boolean) {
  if (owner !== main || owner.isDestroyed() || owner.isCrashed() || owner.mainFrame.detached)
    return;
  preference = { frame: owner.mainFrame, enabled };
  if (!enabled) pending = false;
  else deliver();
}

export function dispatchT3Shortcut(argv: readonly string[]): boolean {
  if (!argv?.includes(flag) || !supportsT3Shortcut()) return false;
  const state = currentPreference();
  if (state?.enabled === false) return false;
  pending = true;
  if (state) {
    // Re-read storage on each launch, even if an earlier change notification was missed.
    state.enabled = undefined;
    try {
      state.frame.send(LAUNCHER_SOURCE_CHANNEL);
    } catch {
      pending = false;
      return false;
    }
  }
  return true;
}

export function listenForT3Shortcut(launch: () => void): () => void {
  if (!supportsT3Shortcut()) return () => {};
  listener = launch;
  deliver();
  return () => {
    if (listener === launch) listener = undefined;
  };
}

let installing: Promise<string> | undefined;

export async function installT3Shortcut(): Promise<string> {
  const home = launcherHome();
  if (!home || !currentPreference()?.enabled)
    throw new Error("Enable App launcher in Labs on an installed Mac app to add the T3 shortcut.");
  installing ??= install(home).finally(() => {
    installing = undefined;
  });
  return installing;
}

async function install(home: string) {
  const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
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
    if (!currentPreference()?.enabled) throw new Error("App launcher is no longer enabled.");
    await NodeFSP.rename(NodePath.join(applet, "Contents"), NodePath.join(target, "Contents"));
    return target;
  } catch (error) {
    await NodeFSP.rmdir(target).catch(() => {});
    throw error;
  }
}
