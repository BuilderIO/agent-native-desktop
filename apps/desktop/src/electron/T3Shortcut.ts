// @effect-diagnostics nodeBuiltinImport:off -- This macOS boundary compiles a local applet in the account's Applications folder.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { guestIcon } from "@agent-native/shell/t3Guest";
import { LAUNCHER_SOURCE_CHANNEL } from "../ipc/channels.ts";

import { updateT3Flag } from "./T3SidebarUpdate.ts";

const flag = "--launcher-open-t3";
const name = "T3 (Agent Native).app";

function supportedHost() {
  return (
    process.env.AGENT_NATIVE_PROOF_MODE === "1" &&
    // oxlint-disable-next-line t3code/no-global-process-runtime -- Only Apple silicon has a supported T3 guest.
    process.platform === "darwin" &&
    // oxlint-disable-next-line t3code/no-global-process-runtime -- The host architecture must match the guest release.
    process.arch === "arm64" &&
    !process.argv.includes("--agent-native-desktop-smoke")
  );
}

export function launcherHome() {
  if (!supportedHost()) return;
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

// The packaged QA launcher can live outside Applications. Only its own standalone
// copy is eligible. The account applets used by other apps stay unavailable.
function standaloneHome() {
  const root = process.env.AGENT_NATIVE_PROFILE_ROOT;
  if (!root) return launcherHome();
  const state = process.env.T3CODE_HOME;
  if (
    !supportedHost() ||
    (!process.execPath.endsWith("/Agent-Native.app/Contents/MacOS/Agent-Native") &&
      !launcherHome()) ||
    !NodePath.isAbsolute(root) ||
    !state ||
    !NodePath.isAbsolute(state) ||
    !NodePath.resolve(state).startsWith(NodePath.resolve(root) + NodePath.sep)
  )
    return;
  try {
    const home = NodeFS.realpathSync(root);
    const account = NodeOS.userInfo().homedir;
    if (
      home === NodePath.parse(home).root ||
      home === account ||
      home === NodePath.join(account, "Applications") ||
      home.startsWith(NodePath.join(account, "Applications") + NodePath.sep) ||
      NodeFS.lstatSync(root).isSymbolicLink()
    )
      return;
    for (const entry of [
      "Applications",
      "T3 (Custom)",
      "T3 (Custom)/desktop-cache",
      "T3 (Custom)/profile",
    ]) {
      if (NodeFS.lstatSync(NodePath.join(home, entry), { throwIfNoEntry: false })?.isSymbolicLink())
        return;
    }
    return home;
  } catch {
    return;
  }
}

export function supportsT3Shortcut() {
  return !!standaloneHome() || !!launcherHome();
}

function shortcutRequest(argv: readonly string[]) {
  if (argv.includes(updateT3Flag)) return "update";
  return argv.includes(flag) ? "open" : undefined;
}
let pending = shortcutRequest(process.argv);
type ShortcutListener = (stillEnabled: () => boolean) => void;
let listener: ShortcutListener | undefined;
let checkUpdates: ShortcutListener | undefined;
let main: Electron.WebContents | undefined;
let preference: { frame: Electron.WebFrameMain; enabled: boolean | undefined } | undefined;

export function registerT3ShortcutWindow(owner: Electron.WebContents) {
  main = owner;
  preference = undefined;
  owner.once("destroyed", () => {
    if (main !== owner) return;
    main = undefined;
    preference = undefined;
    pending = undefined;
  });
}

function currentPreference() {
  if (!main || main.isDestroyed() || main.isCrashed()) return;
  if (preference?.frame === main.mainFrame && !preference.frame.detached) return preference;
}

function deliver() {
  const approval = currentPreference();
  if (!pending || !listener || !approval?.enabled) return;
  const run = pending === "update" ? checkUpdates : listener;
  pending = undefined;
  run?.(() => currentPreference() === approval && approval.enabled === true);
}

// A cold request can arrive before either the launcher or the Labs preference is ready.
// Only the current main window's origin-checked preload may release it.
export function setT3ShortcutPreference(owner: Electron.WebContents, enabled: boolean) {
  if (owner !== main || owner.isDestroyed() || owner.isCrashed() || owner.mainFrame.detached)
    return;
  if (currentPreference()?.enabled !== enabled) preference = { frame: owner.mainFrame, enabled };
  if (!enabled) pending = undefined;
  else deliver();
}

export function dispatchT3Shortcut(argv: readonly string[]): boolean {
  const request = argv && shortcutRequest(argv);
  if (!request || !supportsT3Shortcut()) return false;
  const state = currentPreference();
  if (state?.enabled === false) return false;
  pending = request;
  if (state) {
    // Re-read storage on each launch, even if an earlier change notification was missed.
    state.enabled = undefined;
    try {
      state.frame.send(LAUNCHER_SOURCE_CHANNEL);
    } catch {
      pending = undefined;
      return false;
    }
  }
  return true;
}

export function listenForT3Shortcut(
  launch: ShortcutListener,
  update?: ShortcutListener,
): () => void {
  if (!supportsT3Shortcut()) return () => {};
  listener = launch;
  checkUpdates = update;
  deliver();
  return () => {
    if (listener === launch) {
      listener = undefined;
      checkUpdates = undefined;
    }
  };
}

let installing: Promise<string> | undefined;

export async function installT3Shortcut(): Promise<string> {
  const home = launcherHome();
  if (!home || !currentPreference()?.enabled)
    throw new Error("The T3 shortcut is only available in the installed Mac app.");
  installing ??= install(home).finally(() => {
    installing = undefined;
  });
  return installing;
}

function fixedScript(launcher: string) {
  return `do shell script "/usr/bin/open -n " & quoted form of ${JSON.stringify(launcher)} & " --args ${flag}"`;
}

// Keep the selected installation if both exist. Only a signed release at the
// other supported install location can take over when the original is gone.
function installedScript(launcher: string, alternate: string) {
  const verify = `/usr/bin/codesign --verify --strict -R='anchor apple generic and identifier "com.agentnative.app" and certificate leaf[subject.OU] = "W3PMF2T3MW"' `;
  return [
    `set appPath to ${JSON.stringify(launcher)}`,
    "try",
    '\tdo shell script "/bin/test -e " & quoted form of appPath',
    "on error",
    `\tset appPath to ${JSON.stringify(alternate)}`,
    `\tdo shell script ${JSON.stringify(verify)} & quoted form of appPath`,
    "end try",
    `do shell script "/usr/bin/open -n " & quoted form of appPath & " --args ${flag}"`,
  ].join("\n");
}

async function missing(path: string) {
  return NodeFSP.lstat(path).then(
    () => false,
    (error: NodeJS.ErrnoException) => error.code === "ENOENT",
  );
}

// Finder keeps a reference to this item. Use the macOS replacement operation
// rather than unlinking it and leaving a broken shortcut if installation fails.
const replaceApplet = `use framework "Foundation"
on run argv
  set src to current application's NSURL's fileURLWithPath:(item 1 of argv)
  set dst to current application's NSURL's fileURLWithPath:(item 2 of argv)
  set manager to current application's NSFileManager's defaultManager()
  set {ok, changed, why} to manager's replaceItemAtURL:dst withItemAtURL:src backupItemName:(missing value) options:0 resultingItemURL:(reference) |error|:(reference)
  if not ok then error (why's localizedDescription() as text)
end run`;

function execFile(file: string, args: readonly string[]) {
  return NodeUtil.promisify(NodeChildProcess.execFile)(file, args);
}

async function addGuestIcon(stage: string, applet: string) {
  const iconset = NodePath.join(stage, "Code.iconset");
  const svg = NodePath.join(stage, "Code.svg");
  const contents = NodePath.join(applet, "Contents");
  const plist = NodePath.join(contents, "Info.plist");
  await NodeFSP.mkdir(iconset);
  await NodeFSP.writeFile(svg, guestIcon(true));
  await execFile("/usr/bin/sips", [
    "-s",
    "format",
    "png",
    svg,
    "--out",
    NodePath.join(iconset, "icon_512x512@2x.png"),
  ]);
  await execFile("/usr/bin/iconutil", [
    "-c",
    "icns",
    iconset,
    "-o",
    NodePath.join(contents, "Resources", "Code.icns"),
  ]);
  // Newer macOS versions prefer the stock applet in Assets.car over CFBundleIconFile.
  for (const key of ["CFBundleIconFile", "CFBundleIconName"]) {
    await execFile("/usr/bin/plutil", ["-replace", key, "-string", "Code", plist]);
  }
  await execFile("/usr/bin/codesign", ["--force", "--sign", "-", applet]);
}

async function install(home: string) {
  const applications = NodePath.join(home, "Applications");
  await NodeFSP.mkdir(applications, { recursive: true });
  if (!(await NodeFSP.lstat(applications)).isDirectory())
    throw new Error("Expected an Applications folder in your home directory.");

  const launcher = NodePath.resolve(process.execPath, "../../..");
  const system = "/Applications/Agent-Native.app";
  const personal = NodePath.join(applications, "Agent-Native.app");
  const alternate = launcher === system ? personal : launcher === personal ? system : undefined;
  // -n passes argv even when Launcher is running. Its profile lock forwards the request.
  let script = alternate ? installedScript(launcher, alternate) : fixedScript(launcher);
  const target = NodePath.join(applications, name);
  let repair: { original: string; inode: number; movedFrom?: string } | undefined;
  try {
    await NodeFSP.mkdir(target, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const entry = await NodeFSP.lstat(target);
    if (entry.isDirectory()) {
      const existing = await execFile("/usr/bin/codesign", ["--verify", "--strict", target])
        .then(() => execFile("/usr/bin/osadecompile", [target]))
        .catch(() => undefined);
      const previous = existing?.stdout.trim();
      const followsMove =
        alternate &&
        previous === installedScript(alternate, launcher) &&
        (await missing(alternate));
      if (previous && (previous === script || previous === fixedScript(launcher) || followsMove)) {
        if (!(await missing(NodePath.join(target, "Contents/Resources/Code.icns")))) return target;
        if (followsMove) script = previous;
        repair = {
          original: previous,
          inode: entry.ino,
          ...(followsMove && { movedFrom: alternate }),
        };
      } else if (alternate && previous === fixedScript(alternate) && (await missing(alternate))) {
        repair = { original: previous, inode: entry.ino, movedFrom: alternate };
      }
    }
    if (!repair) throw new Error(`A different item already exists at ${target}.`, { cause: error });
  }

  try {
    await using stage = await NodeFSP.mkdtempDisposable(NodePath.join(applications, ".t3-mods-"));
    const applet = NodePath.join(stage.path, name);
    await execFile("/usr/bin/osacompile", ["-o", applet, "-e", script]);
    await addGuestIcon(stage.path, applet);
    await execFile("/usr/bin/codesign", ["--verify", "--strict", applet]);
    if (repair) {
      // Reproduce the old applet with the same filename. Even a signed applet
      // can contain someone else's notes or custom icon. Preserve it on any difference.
      const folder = NodePath.join(stage.path, "original");
      await NodeFSP.mkdir(folder);
      const original = NodePath.join(folder, name);
      await execFile("/usr/bin/osacompile", ["-o", original, "-e", repair.original]);
      await execFile("/usr/bin/diff", ["-qr", "--no-dereference", original, target]).catch(() => {
        throw new Error(`A different item already exists at ${target}.`);
      });
      if (
        (repair.movedFrom && !(await missing(repair.movedFrom))) ||
        (await NodeFSP.lstat(target)).ino !== repair.inode
      )
        throw new Error("The installation changed. Try again.");
      if (!currentPreference()?.enabled)
        throw new Error("The app launcher is no longer available.");
      await execFile("/usr/bin/osascript", ["-e", replaceApplet, applet, target]);
      return target;
    }
    if (!currentPreference()?.enabled) throw new Error("The app launcher is no longer available.");
    await NodeFSP.rename(NodePath.join(applet, "Contents"), NodePath.join(target, "Contents"));
    return target;
  } catch (error) {
    if (!repair) await NodeFSP.rmdir(target).catch(() => {});
    throw error;
  }
}

export function standaloneDataRoot() {
  const home = standaloneHome();
  if (home && process.env.AGENT_NATIVE_PROFILE_ROOT) return NodePath.join(home, "T3 (Custom)");
  return home ? NodePath.join(home, "Library", "Application Support", "T3 (Custom)") : undefined;
}

export function standaloneAppPath() {
  const home = standaloneHome();
  if (!home || !currentPreference()?.enabled)
    throw new Error("The T3 app is only available in the installed Mac app.");
  return NodePath.join(home, "Applications", "T3 (Custom).app");
}

function desktopPaths(home: string, standalone = false) {
  const file = standalone ? "T3 (Custom).app" : name;
  return {
    folder: NodePath.join(home, "Desktop"),
    link: NodePath.join(home, "Desktop", file),
    applet: NodePath.join(home, "Applications", file),
  };
}

// Only a symbolic link to our own Applications applet counts as ours. Anything else on the Desktop is the user's.
async function desktopState(link: string, applet: string) {
  const entry = await NodeFSP.lstat(link).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (!entry) return "missing";
  return entry.isSymbolicLink() && (await NodeFSP.readlink(link)) === applet ? "owned" : "other";
}

let desktopQueue: Promise<unknown> = Promise.resolve();

function serially<A>(run: () => Promise<A>) {
  const next = desktopQueue.then(run);
  desktopQueue = next.catch(() => {});
  return next;
}

function requireDesktopHome(standalone: boolean) {
  const home = launcherHome();
  if (!home) throw new Error("The T3 shortcut needs an installed Mac app.");
  return desktopPaths(home, standalone);
}

export async function hasT3DesktopShortcut(standalone = false): Promise<boolean> {
  const home = launcherHome();
  if (!home) return false;
  const { link, applet } = desktopPaths(home, standalone);
  return (await desktopState(link, applet)) === "owned";
}

export function addT3DesktopShortcut(standalone = false): Promise<string> {
  return serially(async () => {
    const { folder, link, applet } = requireDesktopHome(standalone);
    if (!(await NodeFSP.lstat(folder).catch(() => undefined))?.isDirectory())
      throw new Error("Expected a Desktop folder in your home directory.");
    const collision = () => new Error(`A different item already exists at ${link}.`);
    if ((await desktopState(link, applet)) === "other") throw collision();
    // The Desktop item only points at the Applications applet, which stays available on its own.
    if (!standalone) await installT3Shortcut();
    await NodeFSP.symlink(applet, link).catch(async (error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST" || (await desktopState(link, applet)) !== "owned")
        throw collision();
    });
    return link;
  });
}

export function removeT3DesktopShortcut(standalone = false): Promise<void> {
  return serially(async () => {
    const { link, applet } = requireDesktopHome(standalone);
    const state = await desktopState(link, applet);
    if (state === "other")
      throw new Error(`The item at ${link} is not the T3 shortcut, so it was left alone.`);
    if (state === "owned") await NodeFSP.unlink(link);
  });
}
