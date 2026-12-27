// oxlint-disable effecttsgo/node-builtin-import -- Electron owns the private home for the managed app.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import source from "../../../../agent-native/upstream/mods/handy/source.json" with { type: "json" };
import type { NativeExternalManifest } from "./NativeExternalApp.ts";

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
