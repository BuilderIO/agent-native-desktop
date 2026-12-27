// oxlint-disable effecttsgo/node-builtin-import -- Check for earlier Handy libraries without opening their contents.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import source from "../../../../agent-native/upstream/mods/handy/source.json" with { type: "json" };
import { storeToolPath } from "./StoreTool.ts";
import type { NativeExternalManifest, NativeExternalRunner } from "./NativeExternalApp.ts";

const release = source.upstream.macosArm64Dmg;

export const HANDY_NATIVE_MANIFEST: NativeExternalManifest = {
  ...release,
  id: "handy",
  name: source.name,
  version: release.shortVersion,
  minCompatibleVersion: release.shortVersion,
  normalizeVersion: (version) => (version === release.shortVersion ? version : null),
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
  mods: [
    {
      id: "spoken-formatting",
      name: "Spoken formatting",
      summary: "Format selected commands in a Handy transcript.",
    },
    {
      id: "voice-snippets",
      name: "Voice snippets",
      summary: "Expand selected phrases in a Handy transcript.",
    },
  ],
  syncProfile: async (_, __, state) => state,
  // Launch Services uses the same account directories as Finder and login.
  buildLaunch: () => ({ args: [], env: { HANDY_DISABLE_UPDATER: "1" } }),
};

const conflict =
  "Agent-Native found a separate Handy library. Use the copy that created it to keep your history and settings.";

async function entry(path: string) {
  return NodeFSP.lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
}

// A deleted publisher app can leave a complete library behind. Reserve a new
// directory exclusively, then bind this installation to that directory, not
// merely its name. The receipt survives removal alongside the private profile.
export async function checkHandyLibrary(profile: string, home: string, claim = false) {
  if (await hasHandyData(profile).catch(() => true)) throw new Error(conflict);
  const base = NodePath.dirname(profile);
  const support = NodePath.join(home, "Library", "Application Support");
  const library = NodePath.join(support, release.bundleId);
  const receipt = NodePath.join(base, "handy-library");
  for (const parent of [base, NodePath.dirname(support), support]) {
    const info = await entry(parent);
    if (info && !info.isDirectory()) throw new Error(conflict);
  }
  const folder = await entry(library);
  const saved = await entry(receipt);
  if (saved) {
    if (
      !folder?.isDirectory() ||
      !saved.isFile() ||
      saved.nlink !== 1n ||
      saved.size > 100n ||
      (await NodeFSP.readFile(receipt, "utf8")) !== folder.ino + ":" + folder.birthtimeNs
    )
      throw new Error(conflict);
    return;
  }
  if (folder) throw new Error(conflict);
  if (!claim) return;
  await NodeFSP.mkdir(support, { recursive: true });
  await NodeFSP.mkdir(library, { mode: 0o700 }).catch((cause: unknown) => {
    throw new Error(conflict, { cause });
  });
  const created = await entry(library);
  if (!created?.isDirectory()) throw new Error(conflict);
  await NodeFSP.writeFile(receipt, created.ino + ":" + created.birthtimeNs, {
    flag: "wx",
    mode: 0o600,
  });
}
async function hasHandyData(profile: string) {
  const root = await NodeFSP.lstat(profile).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!root) return false;
  if (!root.isDirectory()) return true;
  for (const entry of await NodeFSP.readdir(profile, { withFileTypes: true })) {
    if (!entry.isDirectory() || !["home", "models", "tmp"].includes(entry.name)) return true;
    if ((await NodeFSP.readdir(NodePath.join(profile, entry.name))).length > 0) return true;
  }
  return false;
}

export const handyQuit = "Quit Handy first, then try again in Agent-Native.";
const handyPersonal =
  "Handy is already installed outside Agent-Native. Use that copy to keep your login settings unchanged.";

export async function handySession(
  runner: NativeExternalRunner,
  appPath: string,
  action: "status" | "check" | "show" | "open" | "remove",
  ...args: string[]
) {
  const { stdout } = await runner.execFile(await storeToolPath(), [
    "--handy-" + action,
    appPath,
    ...args,
  ]);
  const result = stdout.trim();
  if (result === "personal") throw new Error(handyPersonal);
  if (result === "running") throw new Error(handyQuit);
  if (result === "idle" && action !== "open" && action !== "show") return null;
  const match = /^([1-9]\d*):(\d{9,12}\.\d{6})$/.exec(result);
  if (!match || !Number.isSafeInteger(Number(match[1])) || Number(match[1]) < 2)
    throw new Error("Could not verify the Handy process.");
  return { pid: Number(match[1]), started: match[2]! };
}
