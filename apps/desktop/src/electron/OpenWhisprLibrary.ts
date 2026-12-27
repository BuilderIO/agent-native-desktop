// oxlint-disable effecttsgo/node-builtin-import -- Electron owns the choice of guest library.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { accountLibrary, libraryEntry as entry, readLibraryClaim } from "./NativeLibrary.ts";

type ExecFile = (file: string, args: readonly string[]) => Promise<{ readonly stdout: string }>;

export const openWhisprSeparate =
  "OpenWhispr or its data is already on this Mac. Use your existing copy to keep your notes together.";

// The publisher's package is named "open-whispr" and has no productName, so a
// launch from Finder or at login keeps its library here.
export const openWhisprOrdinaryData = (accountHome: string) =>
  NodePath.join(accountHome, "Library", "Application Support", "open-whispr");

// Written once, by a first Get that found nothing of OpenWhispr. Without it the
// installation keeps its private profile, which covers every earlier install.
const marker = (base: string) => NodePath.join(base, "ordinary-library");

export const openWhisprCopiesScript = `ObjC.import("AppKit");
function run([id]) {
  const urls = $.NSWorkspace.sharedWorkspace.URLsForApplicationsWithBundleIdentifier(id);
  const count = Number(urls.count);
  if (!Number.isSafeInteger(count)) return "unknown";
  const paths = [];
  for (let i = 0; i < count; i++) paths.push(ObjC.unwrap(urls.objectAtIndex(i).path));
  return JSON.stringify(paths);
}`;

export interface OpenWhisprPlace {
  readonly execFile: ExecFile;
  readonly bundleId: string;
  /** Desktop's folder for the managed copy. */
  readonly base: string;
  readonly accountHome: string;
  /** Where people put their own copy. */
  readonly applications: readonly string[];
  readonly observeCopy?: (path: string) => Promise<void>;
}

async function hasSeparateCopy({
  execFile,
  bundleId,
  base,
  applications,
  observeCopy,
}: OpenWhisprPlace) {
  const { stdout } = await execFile("/usr/bin/osascript", [
    "-l",
    "JavaScript",
    "-e",
    openWhisprCopiesScript,
    bundleId,
  ]);
  const registered: unknown = JSON.parse(stdout);
  if (!Array.isArray(registered) || !registered.every((path) => typeof path === "string"))
    throw new Error("Could not check for other copies of OpenWhispr.");
  const real = (path: string) => NodeFSP.realpath(path).catch(() => path);
  const own = (await real(base)) + NodePath.sep;
  let found = false;
  for (const path of new Set([...applications, ...(registered as string[])])) {
    // Launch Services remembers removed and trashed apps.
    if (path.includes(`${NodePath.sep}.Trash${NodePath.sep}`) || !(await entry(path))) continue;
    if ((await real(path)).startsWith(own)) continue;
    found = true;
    await observeCopy?.(path);
  }
  return found;
}

// Reserve the mode before touching the user's folders. A missing receipt
// must never silently turn a shared installation into a private one.
const reservation = (base: string) => NodePath.join(base, "ordinary-reservation");
export const openWhisprConflict =
  "OpenWhispr’s library changed. Restore the original library and its installation records before opening it again.";

// Finder follows the account's cache root, which may live on another disk.
// Keep the guest path below that root and never follow a redirected app folder.
async function checkModelCache(home: string) {
  const root = NodePath.join(home, ".cache");
  const cache = await entry(root);
  if (cache && !(await NodeFSP.stat(root)).isDirectory()) throw new Error(openWhisprConflict);
  const models = await entry(NodePath.join(root, "openwhispr"));
  if (models && !models.isDirectory()) throw new Error(openWhisprConflict);
}

export async function openWhisprLibrary(base: string, accountHome: string) {
  const intent = await entry(reservation(base));
  const info = await entry(marker(base));
  if (!info && !intent) return undefined;
  if (info && !info.isFile()) throw new Error(openWhisprSeparate);
  const version = await readLibraryClaim(marker(base)).catch(() => null);
  if ((intent && !intent.isDirectory()) || !version) throw new Error(openWhisprConflict);
  return openWhisprOrdinaryData(accountHome);
}

export async function earlierOpenWhisprData(base: string, accountHome: string) {
  if (!(await openWhisprLibrary(base, accountHome))) return false;
  const profile = NodePath.join(base, "profile");
  const old = NodePath.join(profile, "data");
  return (
    !!(await entry(profile))?.isDirectory() &&
    !!(await entry(old))?.isDirectory() &&
    (await NodeFSP.readdir(old)).length > 0
  );
}

async function libraryChoice(place: OpenWhisprPlace, installing: boolean) {
  const { base, accountHome } = place;
  const intent = await entry(reservation(base));
  const saved = await entry(marker(base));
  if (saved && (!saved.isFile() || saved.nlink !== 1)) throw new Error(openWhisprSeparate);
  const claimed = !!saved?.size;
  if (!claimed) {
    if (!installing) {
      if (saved || intent) throw new Error(openWhisprConflict);
      return undefined;
    }
    // Older public releases have no ordinary claim. Keep using their private
    // profiles, even if there is also a personal copy.
    for (const name of ["profile", "profile-version", "state.json"]) {
      if (await entry(NodePath.join(base, name))) {
        if (saved || intent) throw new Error(openWhisprConflict);
        return undefined;
      }
    }
  }
  if (intent && !intent.isDirectory()) throw new Error(openWhisprConflict);
  if (await hasSeparateCopy(place)) throw new Error(openWhisprSeparate);
  if (!(await accountLibrary(accountHome, "open-whispr", claimed)))
    throw new Error(openWhisprSeparate);
  const ordinary = openWhisprOrdinaryData(accountHome);
  await checkModelCache(accountHome);
  if (claimed) return openWhisprLibrary(base, accountHome);
  if (!(await accountLibrary(accountHome, "OpenWhispr", false)))
    throw new Error(openWhisprSeparate);
  return ordinary;
}

export async function checkOpenWhisprLibrary(place: OpenWhisprPlace, installing: boolean) {
  try {
    return await libraryChoice(place, installing);
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message === openWhisprSeparate || error.message === openWhisprConflict)
    )
      throw error;
    throw new Error("Could not check for other copies of OpenWhispr.", { cause: error });
  }
}

export async function claimOpenWhisprLibrary(place: OpenWhisprPlace, version: string) {
  const data = await checkOpenWhisprLibrary(place, true);
  if (!data || (await readLibraryClaim(marker(place.base)))) return;
  const pending = reservation(place.base);
  if (!(await entry(pending))) await NodeFSP.mkdir(pending, { mode: 0o700 });
  await NodeFSP.mkdir(data, { recursive: true, mode: 0o700 });
  if ((await NodeFSP.readdir(data)).some((name) => name !== ".DS_Store"))
    throw new Error(openWhisprSeparate);
  const temp = await NodeFSP.mkdtemp(NodePath.join(pending, "claim-"));
  const file = NodePath.join(temp, "identity");
  try {
    await NodeFSP.writeFile(file, version, { flag: "wx", mode: 0o600 });
    await NodeFSP.rename(file, marker(place.base));
  } finally {
    await NodeFSP.rm(temp, { recursive: true, force: true }).catch(() => {});
  }
}

// The guest keeps models and search indexes under HOME, which stays private for
// the CLI bridge. Link only its cache so every launch route finds the same files.
export async function shareOpenWhisprCache(profile: string, accountHome: string) {
  const target = NodePath.join(accountHome, ".cache", "openwhispr");
  await checkModelCache(accountHome);
  await NodeFSP.mkdir(target, { recursive: true, mode: 0o700 });
  const cache = NodePath.join(profile, "home", ".cache");
  await NodeFSP.mkdir(cache, { recursive: true, mode: 0o700 });
  if (!(await NodeFSP.lstat(cache)).isDirectory())
    throw new Error("OpenWhispr needs a private cache directory.");
  const link = NodePath.join(cache, "openwhispr");
  const existing = await entry(link);
  if (existing?.isSymbolicLink() && (await NodeFSP.readlink(link)) === target) return;
  if (existing?.isDirectory()) {
    // A rollback may have downloaded models into this private folder.
    const backup = await NodeFSP.mkdtemp(NodePath.join(cache, "kept-models-"));
    await NodeFSP.rename(link, NodePath.join(backup, "openwhispr"));
  } else if (existing && !existing.isSymbolicLink()) throw new Error(openWhisprConflict);
  if (!existing?.isSymbolicLink()) {
    await NodeFSP.symlink(target, link, "dir");
    return;
  }
  // Replace the link itself, without opening or deleting its old target.
  const pending = await NodeFSP.mkdtemp(NodePath.join(cache, "link-"));
  const next = NodePath.join(pending, "openwhispr");
  try {
    await NodeFSP.symlink(target, next, "dir");
    await NodeFSP.rename(next, link);
  } finally {
    await NodeFSP.unlink(next).catch(() => {});
    await NodeFSP.rmdir(pending).catch(() => {});
  }
}
