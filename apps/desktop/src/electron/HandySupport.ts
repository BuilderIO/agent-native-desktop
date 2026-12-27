// oxlint-disable effecttsgo/node-builtin-import -- Electron owns the private home for the managed app.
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
  async syncProfile(profile, _enabled, state) {
    for (const folder of ["home", "tmp", "models"]) {
      const path = NodePath.join(profile, folder);
      await NodeFSP.mkdir(path, { recursive: true, mode: 0o700 });
      if (
        (await NodeFSP.realpath(path)) !== NodePath.join(await NodeFSP.realpath(profile), folder)
      ) {
        throw new Error("Handy needs a private folder for its settings and models.");
      }
    }
    return state;
  },
  buildLaunch(profile) {
    const home = NodePath.join(profile, "home");
    return {
      args: [],
      env: {
        PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
        HOME: home,
        CFFIXED_USER_HOME: home,
        HANDY_DISABLE_UPDATER: "1",
        HF_HOME: NodePath.join(profile, "models"),
        TMPDIR: NodePath.join(profile, "tmp") + NodePath.sep,
      },
    };
  },
};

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
