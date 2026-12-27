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

export async function openWhisprLibrary(base: string, accountHome: string) {
  const info = await entry(marker(base));
  if (!info) return undefined;
  if (!info.isFile() || info.size !== 0 || info.nlink !== 1) throw new Error(openWhisprSeparate);
  return openWhisprOrdinaryData(accountHome);
}

async function checkDirectories(...paths: string[]) {
  for (const path of paths) {
    const info = await entry(path);
    if (info && !info.isDirectory()) throw new Error(openWhisprSeparate);
  }
}

// Existing public installs must keep their private data. A fresh Get cannot
// adopt files written by an unknown version or create a second library.
export async function checkOpenWhisprLibrary(place: OpenWhisprPlace, installing: boolean) {
  const { base, accountHome } = place;
  const data = await openWhisprLibrary(base, accountHome);
  if (!data) {
    if (!installing) return undefined;
    for (const name of ["profile", "profile-version", "state.json"])
      if (await entry(NodePath.join(base, name))) return undefined;
  }
  if (data) {
    // A downgrade may have put new notes in the old folder. Never hide them.
    const profile = NodePath.join(base, "profile");
    const previous = NodePath.join(profile, "data");
    await checkDirectories(profile, previous);
    if ((await entry(previous)) && (await NodeFSP.readdir(previous)).length)
      throw new Error(openWhisprSeparate);
  }
  const ordinary = openWhisprOrdinaryData(accountHome);
  const support = NodePath.dirname(ordinary);
  await checkDirectories(NodePath.dirname(support), support, ordinary);
  if (await hasSeparateCopy(place)) throw new Error(openWhisprSeparate);
  if (!data && ((await entry(ordinary)) || (await entry(NodePath.join(support, "OpenWhispr")))))
    throw new Error(openWhisprSeparate);
  return ordinary;
}

// Reserve the empty data folder exclusively just before publishing the bundle.
export async function claimOpenWhisprLibrary(place: OpenWhisprPlace) {
  const data = await checkOpenWhisprLibrary(place, true);
  if (!data || (await entry(marker(place.base)))) return;
  await NodeFSP.mkdir(NodePath.dirname(data), { recursive: true });
  try {
    await NodeFSP.mkdir(data, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new Error(openWhisprSeparate, { cause: error });
    throw error;
  }
  await NodeFSP.writeFile(marker(place.base), "", { flag: "wx", mode: 0o600 });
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
