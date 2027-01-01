// oxlint-disable effecttsgo/node-builtin-import -- Electron owns the managed guest profile.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import source from "../../../../agent-native/upstream/mods/openwhispr/source.json" with { type: "json" };
import { openWhisprToolListings } from "@t3tools/shared/storeModListings";
import { stableGuestVersion } from "./NativeLibrary.ts";
import { shareOpenWhisprCache } from "./OpenWhisprLibrary.ts";
import type { NativeExternalManifest, NativeExternalRunner } from "./NativeExternalApp.ts";

const release = source.upstream.macosArm64Dmg;

export const OPENWHISPR_NATIVE_MANIFEST: NativeExternalManifest = {
  ...release,
  id: "openwhispr",
  name: source.name,
  version: release.shortVersion,
  // Updating the download pin must not invalidate earlier supported copies.
  minCompatibleVersion: "1.12.8",
  // Only stable releases. The native installer enforces the minimum and the profile floor.
  normalizeVersion: stableGuestVersion,
  minDarwinMajor: 21,
  urls: [release.url],
  maxDownloadBytes: release.bytes,
  sourceUrl: source.upstream.repository,
  license: source.license.spdx,
  systemAppNames: [],
  guardWhileRunning: true,
  verifyGatekeeper: true,
  stripCopyMetadataPreserveQuarantine: true,
  editableRelativeDir: ".",
  editableFiles: [],
  mods: openWhisprToolListings.map(({ id, name, summary }) => ({
    id,
    name,
    summary,
    menuBar: true,
  })),
  async syncProfile(profile, _enabled, state) {
    for (const folder of ["", "home", "tmp", "data"]) {
      const directory = NodePath.join(profile, folder);
      await NodeFSP.mkdir(directory, { recursive: true, mode: 0o700 });
      const info = await NodeFSP.lstat(directory);
      if (!info.isDirectory() || info.isSymbolicLink())
        throw new Error("OpenWhispr needs a private profile directory.");
    }
    return state;
  },
  buildLaunch(profile) {
    // The local CLI bridge uses os.homedir() independently of Electron's userData.
    const home = NodePath.join(profile, "home");
    return {
      args: ["--user-data-dir=" + NodePath.join(profile, "data")],
      env: {
        PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
        HOME: home,
        CFFIXED_USER_HOME: home,
        XDG_CACHE_HOME: NodePath.join(home, ".cache"),
        TMPDIR: NodePath.join(profile, "tmp") + NodePath.sep,
        OPENWHISPR_PROTOCOL: "agent-native-openwhispr",
        // Squirrel.Mac reads this in SQRLUpdater before it can stage a replacement.
        // The guest can still check for releases and download its own update archive.
        DISABLE_UPDATE_CHECK: "1",
      },
    };
  },
};

// JXA can bridge NSArray.count as text. Convert it before strict comparisons.
export const openWhisprOwnerScript = `ObjC.import("AppKit");
function run([id, removalPath]) {
  const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(id);
  const count = Number(apps.count);
  if (count === 0 && removalPath) {
    // A damaged bundle may no longer have the expected identifier.
    const running = $.NSWorkspace.sharedWorkspace.runningApplications;
    const total = Number(running.count);
    if (!Number.isSafeInteger(total) || total < 0) return "unknown";
    for (let i = 0; i < total; i++) {
      const url = running.objectAtIndex(i).bundleURL;
      if (url && ObjC.unwrap(url.path) === removalPath) return "running";
    }
  }
  if (count === 0) return "0";
  if (count !== 1) return "multiple";
  return String(apps.objectAtIndex(0).processIdentifier);
}`;

// The one running process with OpenWhispr's identifier. It says nothing about ownership.
export async function runningOpenWhisprPid(runner: NativeExternalRunner) {
  const { stdout } = await runner.execFile("/usr/bin/osascript", [
    "-l",
    "JavaScript",
    "-e",
    openWhisprOwnerScript,
    release.bundleId,
  ]);
  const pid = Number(stdout.trim());
  return Number.isSafeInteger(pid) && pid > 1 ? pid : undefined;
}

// A macOS login item or session restore can start even our exact bundle without
// the private launch context. A matching path alone never establishes ownership.
export async function checkOpenWhisprOwner(
  runner: NativeExternalRunner,
  recordedPid: number | undefined,
  removalPath?: string,
  ordinary = false,
) {
  const { stdout } = await runner.execFile("/usr/bin/osascript", [
    "-l",
    "JavaScript",
    "-e",
    openWhisprOwnerScript,
    release.bundleId,
    ...(removalPath ? [removalPath] : []),
  ]);
  if (stdout.trim() === String(recordedPid ?? 0)) return;
  // With the ordinary library, a login launch opens the same notes.
  if (ordinary)
    throw new Error(
      removalPath
        ? "Quit OpenWhispr first, then uninstall it from Agent-Native. Keep “Launch at login” off in OpenWhispr."
        : "Quit OpenWhispr first, then open it from Agent-Native. Keep “Launch at login” off in OpenWhispr.",
    );
  throw new Error(
    removalPath
      ? "Quit OpenWhispr first, then uninstall it from Agent-Native. Keep “Launch at login” off in OpenWhispr. Starting at login opens it without the notes you keep in Agent-Native."
      : "Quit OpenWhispr first, then open it from Agent-Native. Keep “Launch at login” off in OpenWhispr. Starting at login opens it without the notes you keep in Agent-Native.",
  );
}

function openWhisprLaunchContext(profile: string, library: string | undefined) {
  const launch = OPENWHISPR_NATIVE_MANIFEST.buildLaunch(profile, {});
  return library ? { ...launch, args: ["--user-data-dir=" + library] } : launch;
}

// Launch Services associates microphone permission with the signed app.
// Never open by bundle identifier, which can select a personal installation.
export async function openWhisprStart(
  runner: NativeExternalRunner,
  pid: number,
  appPath: string,
  profile: string,
  library?: string,
) {
  const executable = NodePath.join(appPath, "Contents/MacOS", release.executableName);
  const { args } = openWhisprLaunchContext(profile, library);
  const readStart = async () =>
    (await runner.execFile("/bin/ps", ["-p", String(pid), "-o", "lstart="])).stdout.trim();
  const started = await readStart();
  const result = await runner.execFile("/bin/ps", ["-ww", "-p", String(pid), "-o", "command="]);
  if (
    !started ||
    result.stdout.trim() !== [executable, ...args].join(" ") ||
    (await readStart()) !== started
  )
    throw new Error("OpenWhispr did not open with the expected library.");
  return started;
}

export const openWhisprLaunchScript = `ObjC.import("AppKit");
function run([id, path, executable]) {
  for (let n = 0; n < 50; n++) {
    const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(id);
    const count = Number(apps.count);
    if (count !== 0 && count !== 1) break;
    if (count === 1) {
      const app = apps.objectAtIndex(0);
      if (ObjC.unwrap(app.bundleURL.path) !== path) break;
      if (ObjC.unwrap(app.executableURL.path) === path + "/Contents/MacOS/" + executable) return String(app.processIdentifier);
    }
    delay(0.1);
  }
  return "";
}`;

// The guest needs a private HOME for its CLI bridge, but macOS locates the
// login keychain under HOME/Library. Never replace a guest-created entry.
export async function prepareOpenWhisprKeychains(profile: string, accountHome: string) {
  const library = NodePath.join(profile, "home", "Library");
  await NodeFSP.mkdir(library, { recursive: true, mode: 0o700 });
  if (!(await NodeFSP.lstat(library)).isDirectory())
    throw new Error("OpenWhispr needs a private Library directory.");
  const target = NodePath.join(accountHome, "Library", "Keychains");
  const link = NodePath.join(library, "Keychains");
  if (link === target) return;
  try {
    await NodeFSP.symlink(target, link, "dir");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

export async function launchOpenWhispr(
  runner: NativeExternalRunner,
  appPath: string,
  profile: string,
  accountHome: string,
  library?: string,
) {
  const { args, env } = openWhisprLaunchContext(profile, library);
  await prepareOpenWhisprKeychains(profile, accountHome);
  if (library) await shareOpenWhisprCache(profile, accountHome);
  await checkOpenWhisprOwner(runner, undefined, undefined, Boolean(library));
  await runner.execFile("/usr/bin/open", [
    "-n",
    "-a",
    appPath,
    ...Object.entries(env).flatMap(([key, value]) => (value ? ["--env", key + "=" + value] : [])),
    "--args",
    ...args,
  ]);
  const { stdout } = await runner.execFile("/usr/bin/osascript", [
    "-l",
    "JavaScript",
    "-e",
    openWhisprLaunchScript,
    release.bundleId,
    appPath,
    release.executableName,
  ]);
  const pid = Number(stdout.trim());
  if (!Number.isSafeInteger(pid) || pid <= 1) throw new Error("Could not identify OpenWhispr.");
  return { pid, started: await openWhisprStart(runner, pid, appPath, profile, library) };
}
