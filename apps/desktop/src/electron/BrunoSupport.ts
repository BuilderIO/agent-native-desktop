// oxlint-disable effecttsgo/node-builtin-import -- Electron owns the managed guest profile.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import source from "../../../../agent-native/upstream/mods/bruno/source.json" with { type: "json" };
import { nativeToolListings } from "@t3tools/shared/storeModListings";
import type { NativeExternalManifest } from "./NativeExternalApp.ts";

const release = source.upstream.macosArm64Dmg;

export const BRUNO_NATIVE_MANIFEST: NativeExternalManifest = {
  ...release,
  id: "bruno",
  name: source.name,
  version: release.shortVersion,
  minCompatibleVersion: release.shortVersion,
  normalizeVersion: (version) => (version === release.shortVersion ? version : null),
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
  mods: nativeToolListings
    .filter((mod) => mod.appId === "bruno")
    .map(({ id, name, summary }) => ({ id, name, summary, menuBar: true })),
  async syncProfile(profile, _enabled, state) {
    for (const folder of ["home/Documents", "tmp", "data"]) {
      await NodeFSP.mkdir(NodePath.join(profile, folder), { recursive: true, mode: 0o700 });
    }
    return state;
  },
  buildLaunch(profile) {
    const home = NodePath.join(profile, "home");
    return {
      args: ["--user-data-dir=" + NodePath.join(profile, "data")],
      env: {
        PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
        HOME: home,
        CFFIXED_USER_HOME: home,
        TMPDIR: NodePath.join(profile, "tmp") + NodePath.sep,
      },
    };
  },
};
