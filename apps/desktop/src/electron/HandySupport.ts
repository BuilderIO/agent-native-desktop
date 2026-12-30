// oxlint-disable effecttsgo/node-builtin-import -- Check for earlier Handy libraries without opening their contents.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import {
  stableGuestVersion,
  accountLibrary,
  libraryEntry,
  readLibraryClaim,
} from "./NativeLibrary.ts";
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
  normalizeVersion: stableGuestVersion,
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

export const handyChanged = "Handy has changed. Keep your current version and update Agent-Native.";
const earlier =
  "Quit Handy and move native-apps/handy/profile to a safe place to keep your earlier files. Then try again.";
const conflict =
  "Agent-Native found a separate Handy library. Use the copy that created it to keep your history and settings.";

export async function checkHandyLibrary(profile: string, home: string) {
  const base = NodePath.dirname(profile);
  try {
    const root = await libraryEntry(base);
    if (root && !root.isDirectory()) throw new Error(conflict);
    const saved = await readLibraryClaim(NodePath.join(base, "handy-library"));
    if (!saved && (await hasHandyData(profile))) throw new Error(earlier);
    if (await accountLibrary(home, release.bundleId, !!saved)) return saved;
  } catch (cause) {
    if (cause instanceof Error && cause.message === earlier) throw cause;
    throw new Error(conflict, { cause });
  }
  throw new Error(conflict);
}

export async function hasHandyData(profile: string) {
  const root = await NodeFSP.lstat(profile).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!root) return false;
  if (!root.isDirectory()) return true;
  for (const entry of await NodeFSP.readdir(profile, { withFileTypes: true })) {
    if (entry.isFile() && entry.name === ".DS_Store") continue;
    if (!entry.isDirectory() || !["home", "models", "tmp"].includes(entry.name)) return true;
    if (
      (await NodeFSP.readdir(NodePath.join(profile, entry.name))).some(
        (name) => name !== ".DS_Store",
      )
    )
      return true;
  }
  return false;
}

export const handyQuit = "Quit Handy first, then try again in Agent-Native.";
export { conflict as handyConflict, earlier as handyEarlier };
export const handyPersonal =
  "Handy is already installed outside Agent-Native. Use that copy to keep your login settings unchanged.";

export async function handySession(
  runner: NativeExternalRunner,
  appPath: string,
  action: "status" | "check" | "open" | "remove",
  ...args: string[]
) {
  const { stdout } = await storeToolPath()
    .then((tool) => runner.execFile(tool, ["--handy-" + action, appPath, ...args]))
    .catch((cause: unknown) => {
      throw new Error("Could not verify the Handy process.", { cause });
    });
  const result = stdout.trim();
  if (result === "personal") throw new Error(handyPersonal);
  if (result === "running") throw new Error(handyQuit);
  if (result === "idle" && action !== "open") return null;
  const match = /^([1-9]\d*):(\d{9,12}\.\d{6})(:accessibility)?$/.exec(result);
  if (!match || !Number.isSafeInteger(Number(match[1])) || Number(match[1]) < 2)
    throw new Error("Could not verify the Handy process.");
  return {
    pid: Number(match[1]),
    started: match[2]!,
    needsAccessibility: action === "status" && !!match[3],
  };
}
