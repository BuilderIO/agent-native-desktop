// oxlint-disable effecttsgo/node-builtin-import -- Electron main prepares isolated native app profiles.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { musicHomeEnv } from "../../../../agent-native/upstream/packages/mods/desktop/MuseScoreHelioProfile.ts";
import type {
  NativeExternalManifest as UpstreamNativeExternalManifest,
  NativeExternalStoredState,
} from "../../../../agent-native/upstream/packages/mods/desktop/nativeTypes.ts";

export const OFFICE_CAD_APP_IDS = [
  "libreoffice",
  "freecad",
  "thunderbird",
  "zettlr",
  "mucommander",
] as const;

export type OfficeCadAppId = (typeof OFFICE_CAD_APP_IDS)[number];

const OFFICE_CAD_ID_SET: ReadonlySet<string> = new Set(OFFICE_CAD_APP_IDS);

export function isOfficeCadAppId(id: string): id is OfficeCadAppId {
  return OFFICE_CAD_ID_SET.has(id);
}

export type OfficeCadNativeManifest = Omit<UpstreamNativeExternalManifest, "id"> & {
  readonly id: OfficeCadAppId;
};

const DENY_USER_PREFERENCES_SANDBOX = "(version 1)\n(allow default)\n(deny user-preference*)";

async function privateDirectory(path: string, label: string) {
  await NodeFSP.mkdir(path, { recursive: true, mode: 0o700 });
  if (!(await NodeFSP.lstat(path)).isDirectory()) {
    throw new Error(`The ${label} profile must use real directories.`);
  }
}

async function prepareIsolatedDirs(
  profile: string,
  label: string,
  subdirs: readonly string[],
  state: NativeExternalStoredState,
): Promise<NativeExternalStoredState> {
  await privateDirectory(NodePath.dirname(profile), label);
  await privateDirectory(profile, label);
  for (const name of subdirs) {
    await privateDirectory(NodePath.join(profile, name), label);
  }
  return state;
}

function isolatedXdgEnv(profile: string) {
  return {
    ...musicHomeEnv(profile),
    XDG_CONFIG_HOME: NodePath.join(profile, "config"),
    XDG_DATA_HOME: NodePath.join(profile, "data"),
    XDG_CACHE_HOME: NodePath.join(profile, "cache"),
  };
}

export const LIBREOFFICE_NATIVE_MANIFEST: OfficeCadNativeManifest = {
  id: "libreoffice",
  name: "LibreOffice",
  version: "26.8.4",
  minCompatibleVersion: "26.8.4",
  // Official macOS Info.plist carries a four-part short version such as 26.8.4.2.
  normalizeVersion: (raw) => raw?.trim().replace(/^(\d+\.\d+\.\d+)\.\d+$/, "$1") ?? null,
  minDarwinMajor: 20,
  sourceUrl: "https://git.libreoffice.org/core",
  license: "MPL-2.0",
  urls: [
    "https://download.documentfoundation.org/libreoffice/stable/26.8.4/mac/aarch64/LibreOffice_26.8.4_MacOS_aarch64.dmg",
  ],
  bytes: 301_958_954,
  maxDownloadBytes: 301_958_954,
  sha256: "1629464ee5531ffc20f22a9136ec0161931de99d79ca0013e5cab547117dcf5d",
  bundleName: "LibreOffice.app",
  bundleId: "org.libreoffice.script",
  executableName: "soffice",
  teamId: "7P5S3ZLCN7",
  systemAppNames: [],
  stripCopyMetadataPreserveQuarantine: true,
  verifyGatekeeper: true,
  guardWhileRunning: true,
  mods: [],
  editableRelativeDir: ".",
  editableFiles: [],
  syncProfile: (profile, _enabled, state) =>
    prepareIsolatedDirs(
      profile,
      "LibreOffice",
      ["Documents", "Library", "user", "config", "data", "cache", "tmp"],
      state,
    ),
  buildLaunch: (profile) => ({
    args: [
      `-env:UserInstallation=${NodeURL.pathToFileURL(NodePath.join(profile, "user")).href}`,
      "--nofirststartwizard",
    ],
    env: isolatedXdgEnv(profile),
    sandboxProfile: DENY_USER_PREFERENCES_SANDBOX,
  }),
};

export const FREECAD_NATIVE_MANIFEST: OfficeCadNativeManifest = {
  id: "freecad",
  name: "FreeCAD",
  version: "26.3.0",
  minCompatibleVersion: "26.3.0",
  normalizeVersion: (raw) => (raw?.trim() === "26.3" ? "26.3.0" : (raw?.trim() ?? null)),
  minDarwinMajor: 24,
  sourceUrl: "https://github.com/FreeCAD/FreeCAD",
  license: "LGPL-2.1-or-later",
  urls: [
    "https://github.com/FreeCAD/FreeCAD/releases/download/26.3/FreeCAD_26.3-macOS15-arm64.dmg",
  ],
  bytes: 605_994_537,
  maxDownloadBytes: 605_994_537,
  sha256: "ae6e50eac61e826b7beb48502f612f7ab7b28c0306a79f4e6c9625f047dfbb42",
  bundleName: "FreeCAD.app",
  bundleId: "org.freecad.FreeCAD",
  executableName: "FreeCAD",
  teamId: "289DJRF23X",
  systemAppNames: [],
  stripCopyMetadataPreserveQuarantine: true,
  verifyGatekeeper: true,
  guardWhileRunning: true,
  mods: [],
  editableRelativeDir: ".",
  editableFiles: [],
  syncProfile: (profile, _enabled, state) =>
    prepareIsolatedDirs(
      profile,
      "FreeCAD",
      ["Documents", "Library", "config", "data", "cache", "tmp"],
      state,
    ),
  buildLaunch: (profile) => ({
    args: [
      "--user-cfg",
      NodePath.join(profile, "user.cfg"),
      "--system-cfg",
      NodePath.join(profile, "system.cfg"),
    ],
    env: {
      ...isolatedXdgEnv(profile),
      FREECAD_USER_HOME: profile,
      FREECAD_USER_DATA: NodePath.join(profile, "data"),
      FREECAD_USER_TEMP: NodePath.join(profile, "tmp"),
    },
    sandboxProfile: DENY_USER_PREFERENCES_SANDBOX,
  }),
};

export const THUNDERBIRD_NATIVE_MANIFEST: OfficeCadNativeManifest = {
  id: "thunderbird",
  name: "Thunderbird",
  version: "162.0",
  minCompatibleVersion: "162.0",
  minDarwinMajor: 20,
  sourceUrl: "https://github.com/thunderbird/thunderbird-desktop",
  license: "MPL-2.0",
  urls: [
    "https://releases.mozilla.org/pub/thunderbird/releases/162.0/mac/en-US/Thunderbird%20162.0.dmg",
  ],
  bytes: 167_781_190,
  maxDownloadBytes: 167_781_190,
  sha256: "99a10e67ac44332e05f3a199965e1fc05e07b9584a251bc75b55b1c2b2a38832",
  bundleName: "Thunderbird.app",
  bundleId: "org.mozilla.thunderbird",
  executableName: "thunderbird",
  teamId: "43AQ936H96",
  systemAppNames: [],
  stripCopyMetadataPreserveQuarantine: true,
  verifyGatekeeper: true,
  guardWhileRunning: true,
  mods: [],
  editableRelativeDir: ".",
  editableFiles: [],
  syncProfile: (profile, _enabled, state) =>
    prepareIsolatedDirs(
      profile,
      "Thunderbird",
      ["thunderbird-profile", "xdg", "data", "state", "cache"],
      state,
    ),
  // Explicit --profile with --no-remote and --new-instance bypasses ~/Library/Thunderbird/profiles.ini
  // so a user's existing mail profile is never opened or modified.
  buildLaunch: (profile, baseEnv) => ({
    args: [
      "--new-instance",
      "--no-remote",
      "--profile",
      NodePath.join(profile, "thunderbird-profile"),
    ],
    env: {
      ...baseEnv,
      MOZ_NO_REMOTE: "1",
      MOZ_LEGACY_PROFILES: "1",
      XDG_CONFIG_HOME: NodePath.join(profile, "xdg"),
      XDG_DATA_HOME: NodePath.join(profile, "data"),
      XDG_STATE_HOME: NodePath.join(profile, "state"),
      XDG_CACHE_HOME: NodePath.join(profile, "cache"),
    },
  }),
};

export const ZETTLR_NATIVE_MANIFEST: OfficeCadNativeManifest = {
  id: "zettlr",
  name: "Zettlr",
  version: "4.11.1",
  minCompatibleVersion: "4.11.1",
  minDarwinMajor: 21,
  sourceUrl: "https://github.com/Zettlr/Zettlr",
  license: "GPL-3.0-only",
  urls: ["https://github.com/Zettlr/Zettlr/releases/download/v4.11.1/Zettlr-4.11.1-arm64.dmg"],
  bytes: 202_828_673,
  maxDownloadBytes: 202_828_673,
  sha256: "279f9f690f676e95a655078f549af779a6e1cf26a5deac0dbd944b9886990b48",
  bundleName: "Zettlr.app",
  bundleId: "com.zettlr.app",
  executableName: "Zettlr",
  teamId: "QS52BN8W68",
  systemAppNames: [],
  stripCopyMetadataPreserveQuarantine: true,
  verifyGatekeeper: true,
  guardWhileRunning: true,
  mods: [],
  editableRelativeDir: "data",
  editableFiles: [],
  syncProfile: (profile, _enabled, state) => prepareIsolatedDirs(profile, "Zettlr", ["data"], state),
  // Pass both Electron's --user-data-dir (isolates requestSingleInstanceLock before main.ts)
  // and Zettlr's own --data-dir (isolates userData and logs).
  buildLaunch: (profile, baseEnv) => {
    const dataDir = NodePath.join(profile, "data");
    return {
      args: [`--user-data-dir=${dataDir}`, `--data-dir=${dataDir}`],
      env: baseEnv,
    };
  },
};

export const MUCOMMANDER_NATIVE_MANIFEST: OfficeCadNativeManifest = {
  id: "mucommander",
  name: "muCommander",
  version: "1.6.2",
  minCompatibleVersion: "1.6.2",
  minDarwinMajor: 20,
  sourceUrl: "https://github.com/mucommander/mucommander",
  license: "GPL-3.0-or-later",
  urls: [
    "https://github.com/mucommander/mucommander/releases/download/1.6.2-1/mucommander-1.6.2-1-aarch64.dmg",
  ],
  bytes: 181_132_340,
  maxDownloadBytes: 181_132_340,
  sha256: "212a290fbf48040a6f4fff04b7a050ff81527e3ecb81bcde7155d52dca2103c0",
  bundleName: "muCommander.app",
  bundleId: "com.mucommander.muCommander",
  executableName: "muCommander",
  teamId: "CZHQQ65L42",
  systemAppNames: [],
  stripCopyMetadataPreserveQuarantine: true,
  verifyGatekeeper: true,
  guardWhileRunning: true,
  mods: [],
  editableRelativeDir: "prefs",
  editableFiles: [],
  syncProfile: (profile, _enabled, state) =>
    prepareIsolatedDirs(
      profile,
      "muCommander",
      ["Documents", "Library", "prefs", "config", "data", "cache", "tmp"],
      state,
    ),
  buildLaunch: (profile) => ({
    args: ["--preferences", NodePath.join(profile, "prefs")],
    env: isolatedXdgEnv(profile),
    sandboxProfile: DENY_USER_PREFERENCES_SANDBOX,
  }),
};

export const OFFICE_CAD_NATIVE_MANIFESTS: Readonly<
  Record<OfficeCadAppId, OfficeCadNativeManifest>
> = {
  libreoffice: LIBREOFFICE_NATIVE_MANIFEST,
  freecad: FREECAD_NATIVE_MANIFEST,
  thunderbird: THUNDERBIRD_NATIVE_MANIFEST,
  zettlr: ZETTLR_NATIVE_MANIFEST,
  mucommander: MUCOMMANDER_NATIVE_MANIFEST,
};
