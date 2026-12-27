// oxlint-disable effecttsgo/node-builtin-import -- Electron owns the choice of guest library.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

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

async function entry(path: string) {
  return NodeFSP.lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
}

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
}

async function hasSeparateCopy({ execFile, bundleId, base, applications }: OpenWhisprPlace) {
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
  for (const path of [...applications, ...(registered as string[])]) {
    // Launch Services remembers removed and trashed apps.
    if (path.includes(`${NodePath.sep}.Trash${NodePath.sep}`) || !(await entry(path))) continue;
    if (!(await real(path)).startsWith(own)) return true;
  }
  return false;
}

// Reserve the mode before touching the user's folders. A missing receipt
// must never silently turn a shared installation into a private one.
const reservation = (base: string) => NodePath.join(base, "ordinary-reservation");
export const openWhisprConflict =
  "OpenWhispr’s library changed. Restore the original library and its installation records before opening it again.";

export const openWhisprRollback =
  "Two OpenWhispr libraries contain data. Back up both, then move the older Desktop profile’s data folder out of the profile to use your Mac’s library.";

async function identity(data: string) {
  const info = await NodeFSP.lstat(data, { bigint: true });
  if (!info.isDirectory()) throw new Error(openWhisprSeparate);
  return info.ino + ":" + info.birthtimeNs;
}

export async function openWhisprLibrary(base: string, accountHome: string) {
  const intent = await entry(reservation(base));
  const info = await entry(marker(base));
  if (!info && !intent) return undefined;
  if (info && !info.isFile()) throw new Error(openWhisprSeparate);
  if (!intent?.isDirectory() || !info?.isFile() || info.size > 100 || info.nlink !== 1)
    throw new Error(openWhisprConflict);
  const data = openWhisprOrdinaryData(accountHome);
  if (
    !(await entry(data)) ||
    (await NodeFSP.readFile(marker(base), "utf8")) !== (await identity(data))
  )
    throw new Error(openWhisprConflict);
  return data;
}

async function checkDirectories(...paths: string[]) {
  for (const path of paths) {
    const info = await entry(path);
    if (info && !info.isDirectory()) throw new Error(openWhisprSeparate);
  }
}

async function libraryChoice(place: OpenWhisprPlace, installing: boolean) {
  const { base, accountHome } = place;
  const intent = await entry(reservation(base));
  const saved = await entry(marker(base));
  const ordinary = openWhisprOrdinaryData(accountHome);
  const support = NodePath.dirname(ordinary);
  const cache = NodePath.join(accountHome, ".cache");
  const models = NodePath.join(cache, "openwhispr");
  const bridge = NodePath.join(accountHome, ".openwhispr");
  if (!saved) {
    if (!installing) {
      if (intent) throw new Error(openWhisprConflict);
      return undefined;
    }
    // Existing public installs must keep their original private libraries.
    for (const name of ["profile", "profile-version", "state.json"]) {
      if (await entry(NodePath.join(base, name))) {
        if (intent) throw new Error(openWhisprConflict);
        return undefined;
      }
    }
  }
  await checkDirectories(NodePath.dirname(support), support, ordinary, cache, models, bridge);
  if (await hasSeparateCopy(place)) throw new Error(openWhisprSeparate);
  if (saved) {
    const data = await openWhisprLibrary(base, accountHome);
    // An older Desktop may have written private notes during a rollback.
    const profile = NodePath.join(base, "profile");
    const previous = NodePath.join(profile, "data");
    await checkDirectories(profile, previous);
    if ((await entry(previous)) && (await NodeFSP.readdir(previous)).length)
      throw new Error(openWhisprRollback);
    return data;
  }
  if (intent && !intent.isDirectory()) throw new Error(openWhisprConflict);
  if (
    (await entry(NodePath.join(support, "OpenWhispr"))) ||
    (await entry(bridge)) ||
    (await entry(models))
  )
    throw new Error(openWhisprSeparate);
  // Only a pending first Get with no app, state or data can resume.
  if ((await entry(ordinary)) && (!intent || (await NodeFSP.readdir(ordinary)).length))
    throw new Error(openWhisprSeparate);
  return ordinary;
}

export async function checkOpenWhisprLibrary(place: OpenWhisprPlace, installing: boolean) {
  try {
    return await libraryChoice(place, installing);
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message === openWhisprSeparate ||
        error.message === openWhisprConflict ||
        error.message === openWhisprRollback)
    )
      throw error;
    throw new Error("Could not check for other copies of OpenWhispr.", { cause: error });
  }
}

export async function claimOpenWhisprLibrary(place: OpenWhisprPlace) {
  const data = await checkOpenWhisprLibrary(place, true);
  if (!data || (await entry(marker(place.base)))) return;
  const pending = reservation(place.base);
  const resume = await entry(pending);
  if (!resume) await NodeFSP.mkdir(pending, { mode: 0o700 });
  await NodeFSP.mkdir(NodePath.dirname(data), { recursive: true });
  if (!resume || !(await entry(data))) {
    try {
      await NodeFSP.mkdir(data, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST")
        throw new Error(openWhisprSeparate, { cause: error });
      throw error;
    }
  }
  const stamp = await identity(data);
  if ((await NodeFSP.readdir(data)).length) throw new Error(openWhisprSeparate);
  const temp = await NodeFSP.mkdtemp(NodePath.join(pending, "claim-"));
  const file = NodePath.join(temp, "identity");
  try {
    await NodeFSP.writeFile(file, stamp, { flag: "wx", mode: 0o600 });
    await NodeFSP.rename(file, marker(place.base));
  } finally {
    await NodeFSP.rm(temp, { recursive: true, force: true }).catch(() => {});
  }
}

// The guest keeps models and search indexes under HOME, which stays private for
// the CLI bridge. Link only its cache so every launch route finds the same files.
export async function shareOpenWhisprCache(profile: string, accountHome: string) {
  const target = NodePath.join(accountHome, ".cache", "openwhispr");
  await checkDirectories(NodePath.dirname(target), target);
  await NodeFSP.mkdir(target, { recursive: true, mode: 0o700 });
  const cache = NodePath.join(profile, "home", ".cache");
  await NodeFSP.mkdir(cache, { recursive: true, mode: 0o700 });
  if (!(await NodeFSP.lstat(cache)).isDirectory())
    throw new Error("OpenWhispr needs a private cache directory.");
  const link = NodePath.join(cache, "openwhispr");
  try {
    await NodeFSP.symlink(target, link, "dir");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if ((await NodeFSP.readlink(link).catch(() => null)) !== target)
      throw new Error(
        "OpenWhispr's model folder changed. Keep it and check it before continuing.",
        { cause: error },
      );
  }
}
