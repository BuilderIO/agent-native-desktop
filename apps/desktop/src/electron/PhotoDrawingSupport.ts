// oxlint-disable effecttsgo/node-builtin-import -- Native app isolation prepares private profile directories in Electron main.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { NativeExternalManifest } from "./NativeExternalApp.ts";

export const PHOTO_DRAWING_APP_IDS = [
  "gimp",
  "inkscape",
  "material-maker",
  "frescobaldi",
] as const;

export type PhotoDrawingAppId = (typeof PHOTO_DRAWING_APP_IDS)[number];

const PHOTO_DRAWING_ID_SET: ReadonlySet<string> = new Set(PHOTO_DRAWING_APP_IDS);

export function isPhotoDrawingAppId(id: string): id is PhotoDrawingAppId {
  return PHOTO_DRAWING_ID_SET.has(id);
}

// HOME alone does not separate macOS preferences, so deny them while keeping user files readable.
const SANDBOX_PROFILE = "(version 1)\n(allow default)\n(deny user-preference*)";

async function privateDirectory(dirPath: string) {
  await NodeFSP.mkdir(dirPath, { recursive: true, mode: 0o700 });
  if (!(await NodeFSP.lstat(dirPath)).isDirectory()) {
    throw new Error("The app profile must use real directories.");
  }
}

async function prepareProfile(profile: string) {
  await privateDirectory(NodePath.dirname(profile));
  await privateDirectory(profile);
  await Promise.all(
    ["Documents", "Library", "tmp", "config", "data", "cache"].map((name) =>
      privateDirectory(NodePath.join(profile, name)),
    ),
  );
}

function isolatedEnv(profile: string): NodeJS.ProcessEnv {
  return {
    HOME: profile,
    CFFIXED_USER_HOME: profile,
    TMPDIR: NodePath.join(profile, "tmp") + NodePath.sep,
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    LANG: "en_US.UTF-8",
    XDG_CONFIG_HOME: NodePath.join(profile, "config"),
    XDG_DATA_HOME: NodePath.join(profile, "data"),
    XDG_CACHE_HOME: NodePath.join(profile, "cache"),
  };
}

export const PHOTO_DRAWING_MANIFESTS: Readonly<Record<PhotoDrawingAppId, NativeExternalManifest>> =
  {
    gimp: {
      id: "gimp",
      name: "GIMP",
      version: "3.2.8",
      minCompatibleVersion: "3.2.8",
      normalizeVersion: (value) => (value === "3.2.8" ? value : null),
      minDarwinMajor: 20,
      sourceUrl: "https://gitlab.gnome.org/GNOME/gimp",
      license: "GPL-3.0-or-later",
      urls: ["https://download.gimp.org/gimp/v3.2/macos/gimp-3.2.8-arm64.dmg"],
      bytes: 185_827_254,
      maxDownloadBytes: 185_827_254,
      sha256: "06404a375106b7613ba3a14c7d8d9a7cbe18b9b9e2b2050bb72f3162cbcfc395",
      bundleName: "GIMP.app",
      bundleId: "org.gimp.gimp",
      executableName: "gimp-3.2",
      teamId: "T25BQ8HSJF",
      systemAppNames: [],
      stripCopyMetadataPreserveQuarantine: true,
      verifyGatekeeper: true,
      guardWhileRunning: true,
      mods: [],
      editableRelativeDir: "config",
      editableFiles: [],
      async syncProfile(profile, _enabled, state) {
        await prepareProfile(profile);
        await privateDirectory(NodePath.join(profile, "config", "GIMP", "3.2"));
        return state;
      },
      buildLaunch: (profile) => ({
        args: ["--new-instance"],
        env: {
          ...isolatedEnv(profile),
          GIMP3_DIRECTORY: NodePath.join(profile, "config", "GIMP", "3.2"),
        },
        sandboxProfile: SANDBOX_PROFILE,
      }),
    },
    inkscape: {
      id: "inkscape",
      name: "Inkscape",
      version: "1.4.4",
      minCompatibleVersion: "1.4.4",
      normalizeVersion: (value) => (value === "1.4.4" ? value : null),
      minDarwinMajor: 20,
      minDarwinMinor: 4,
      sourceUrl: "https://gitlab.com/inkscape/inkscape",
      license: "GPL-2.0-or-later",
      urls: ["https://media.inkscape.org/dl/resources/file/Inkscape-1.4.4_arm64.dmg"],
      bytes: 156_920_591,
      maxDownloadBytes: 156_920_591,
      sha256: "eacca94ab01e59467cdd5452a2867c3734450f9a4cfb3346956cc9b07f34f3f1",
      bundleName: "Inkscape.app",
      bundleId: "org.inkscape.Inkscape",
      executableName: "inkscape",
      teamId: "SW3D6BB6A6",
      systemAppNames: [],
      stripCopyMetadataPreserveQuarantine: true,
      verifyGatekeeper: true,
      guardWhileRunning: true,
      mods: [],
      editableRelativeDir: "config",
      editableFiles: [],
      async syncProfile(profile, _enabled, state) {
        await prepareProfile(profile);
        await privateDirectory(NodePath.join(profile, "config", "inkscape"));
        return state;
      },
      buildLaunch: (profile) => ({
        args: [],
        env: {
          ...isolatedEnv(profile),
          INKSCAPE_PROFILE_DIR: NodePath.join(profile, "config", "inkscape"),
          INKSCAPE_APP_ID_TAG: "agentnative",
        },
        sandboxProfile: SANDBOX_PROFILE,
      }),
    },
    "material-maker": {
      id: "material-maker",
      name: "Material Maker",
      version: "1.8",
      minCompatibleVersion: "1.8",
      normalizeVersion: (value) => (value === "1.8" ? value : null),
      minDarwinMajor: 20,
      sourceUrl: "https://github.com/RodZill4/material-maker",
      license: "MIT",
      urls: [
        "https://github.com/RodZill4/material-maker/releases/download/1.8/material_maker_1_8.dmg",
      ],
      bytes: 137_711_855,
      maxDownloadBytes: 137_711_855,
      sha256: "2549aa9c18b71550355b752e03a1afd5a199dc7f56eafb371c06b721182ef3d8",
      bundleName: "Material Maker.app",
      bundleId: "com.rodzlabs.materialmaker",
      executableName: "Material Maker",
      teamId: "79HXNZ6Y77",
      systemAppNames: [],
      stripCopyMetadataPreserveQuarantine: true,
      verifyGatekeeper: true,
      guardWhileRunning: true,
      mods: [],
      editableRelativeDir: "config",
      editableFiles: [],
      async syncProfile(profile, _enabled, state) {
        await prepareProfile(profile);
        return state;
      },
      buildLaunch: (profile) => ({
        args: [],
        env: isolatedEnv(profile),
        sandboxProfile: SANDBOX_PROFILE,
      }),
    },
    frescobaldi: {
      id: "frescobaldi",
      name: "Frescobaldi",
      version: "4.0.8",
      minCompatibleVersion: "4.0.8",
      normalizeVersion: (value) => (value === "4.0.8" ? value : null),
      minDarwinMajor: 20,
      sourceUrl: "https://github.com/frescobaldi/frescobaldi",
      license: "GPL-2.0-or-later",
      urls: [
        "https://github.com/frescobaldi/frescobaldi/releases/download/v4.0.8/Frescobaldi-4.0.8.dmg",
      ],
      bytes: 373_464_423,
      maxDownloadBytes: 373_464_423,
      sha256: "d80de112e10c4e018732010d6cd818e338255c4b42d829bc56f7c48dca35f1cf",
      bundleName: "Frescobaldi.app",
      bundleId: "org.frescobaldi.frescobaldi",
      executableName: "Frescobaldi",
      teamId: "TB8M9U92AJ",
      systemAppNames: [],
      stripCopyMetadataPreserveQuarantine: true,
      verifyGatekeeper: true,
      guardWhileRunning: true,
      mods: [],
      editableRelativeDir: "config",
      editableFiles: [],
      async syncProfile(profile, _enabled, state) {
        await prepareProfile(profile);
        return state;
      },
      buildLaunch: (profile) => ({
        args: ["--new"],
        env: isolatedEnv(profile),
        sandboxProfile: SANDBOX_PROFILE,
      }),
    },
  };
