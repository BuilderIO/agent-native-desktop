// oxlint-disable effecttsgo/node-builtin-import -- Electron main prepares the isolated Firefox profile directory.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { NativeExternalManifest } from "./NativeExternalApp.ts";

const VERSION = "162.0.2";

async function privateDirectory(path: string) {
  await NodeFSP.mkdir(path, { recursive: true, mode: 0o700 });
  if (!(await NodeFSP.lstat(path)).isDirectory()) {
    throw new Error("The Firefox profile must use real directories.");
  }
}

export const FIREFOX_NATIVE_MANIFEST: NativeExternalManifest = {
  id: "firefox",
  name: "Firefox",
  version: VERSION,
  minCompatibleVersion: VERSION,
  minDarwinMajor: 20,
  sourceUrl: "https://github.com/mozilla-firefox/firefox",
  license: "MPL-2.0",
  urls: [
    `https://releases.mozilla.org/pub/firefox/releases/${VERSION}/mac/en-US/Firefox%20${VERSION}.dmg`,
  ],
  bytes: 168_844_096,
  maxDownloadBytes: 168_844_096,
  sha256: "ee89a010cdb8febbc9883fa48b690f5c301971a0ea40050920242a50bacb62e6",
  bundleName: "Firefox.app",
  executableName: "firefox",
  bundleId: "org.mozilla.firefox",
  teamId: "43AQ936H96",
  // A personal Firefox install must never be used or touched; Get always provisions a managed copy.
  systemAppNames: [],
  stripCopyMetadataPreserveQuarantine: true,
  verifyGatekeeper: true,
  guardWhileRunning: true,
  mods: [],
  editableRelativeDir: "firefox-profile",
  editableFiles: [],
  async syncProfile(profileDir, _enabledMods, state) {
    await privateDirectory(NodePath.dirname(profileDir));
    await privateDirectory(profileDir);
    for (const dir of ["firefox-profile", "xdg", "data", "state", "cache"]) {
      await privateDirectory(NodePath.join(profileDir, dir));
    }
    return state;
  },
  buildLaunch: (profileDir, baseEnv) => ({
    args: [
      "--new-instance",
      "--no-remote",
      "--profile",
      NodePath.join(profileDir, "firefox-profile"),
    ],
    env: {
      ...baseEnv,
      MOZ_NO_REMOTE: "1",
      MOZ_LEGACY_PROFILES: "1",
      XDG_CONFIG_HOME: NodePath.join(profileDir, "xdg"),
      XDG_DATA_HOME: NodePath.join(profileDir, "data"),
      XDG_STATE_HOME: NodePath.join(profileDir, "state"),
      XDG_CACHE_HOME: NodePath.join(profileDir, "cache"),
    },
  }),
};
