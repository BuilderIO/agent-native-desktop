// oxlint-disable effecttsgo/node-builtin-import -- Electron main prepares isolated profile folders for native Store apps.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { bloodBrowser, bloodBrowserRelease } from "@t3tools/shared/bloodBrowserRelease";
import { nativeToolListings } from "@t3tools/shared/storeModListings";
import type { NativeExternalManifest } from "./NativeExternalApp.ts";

export const CATALOG_NATIVE_APP_IDS = [
  "jan",
  "emdash",
  "yogurt",
  "opensky",
  "invokeai",
  "cap",
  bloodBrowser.id,
] as const;

export type CatalogNativeAppId = (typeof CATALOG_NATIVE_APP_IDS)[number];

const DENY_PREFERENCES_SANDBOX = "(version 1)\n(allow default)\n(deny user-preference*)";

async function privateDirectory(path: string, label: string) {
  await NodeFSP.mkdir(path, { recursive: true, mode: 0o700 });
  if (!(await NodeFSP.lstat(path)).isDirectory()) {
    throw new Error(`The ${label} profile must use real directories.`);
  }
}

async function prepareProfileDirs(profileDir: string, label: string, subdirs: readonly string[]) {
  await privateDirectory(NodePath.dirname(profileDir), label);
  await privateDirectory(profileDir, label);
  for (const dir of subdirs) {
    await privateDirectory(NodePath.join(profileDir, dir), label);
  }
}

function bloodBrowserManifest(): NativeExternalManifest {
  const pin = bloodBrowserRelease;
  const { id, name, version, source } = bloodBrowser;
  const tag = `blood-browser-local-v${version}-test.${pin.build}`;
  const file = `Blood-Browser-Local-${version}-test.${pin.build}-arm64.dmg`;
  const mods = nativeToolListings.filter((mod) => mod.appId === id);
  return {
    id,
    name,
    version,
    minCompatibleVersion: version,
    bundleVersion: String(pin.build),
    minDarwinMajor: 24,
    sourceUrl: source,
    license: "MIT",
    urls: [`https://github.com/BuilderIO/agent-native/releases/download/${tag}/${file}`],
    bytes: pin.bytes,
    maxDownloadBytes: pin.bytes,
    sha256: pin.sha256,
    bundleName: name + ".app",
    executableName: name,
    bundleId: "com.builder.blood-browser-local",
    teamId: pin.teamId,
    systemAppNames: [],
    stripCopyMetadataPreserveQuarantine: true,
    verifyGatekeeper: true,
    guardWhileRunning: true,
    mods,
    editableRelativeDir: "settings",
    editableFiles: [],
    async syncProfile(profileDir, _enabledMods, state) {
      await prepareProfileDirs(profileDir, name, ["data", "settings"]);
      return state;
    },
    buildLaunch(profileDir, _baseEnv, _options, enabledMods = []) {
      const data = NodePath.resolve(profileDir, "data");
      const layouts = Array.from(enabledMods).filter((layout) =>
        mods.some((mod) => mod.id === layout),
      );
      return {
        args: [`--user-data-dir=${data}`],
        env: {
          PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
          HOME: profileDir,
          BLOOD_STORE_PROFILE: data,
          BLOOD_STORE_MODS: layouts.join(","),
        },
      };
    },
  };
}

export const CATALOG_NATIVE_MANIFESTS: Readonly<
  Record<CatalogNativeAppId, NativeExternalManifest>
> = {
  [bloodBrowser.id]: bloodBrowserManifest(),
  jan: {
    id: "jan",
    name: "Jan",
    version: "0.8.8",
    minCompatibleVersion: "0.8.8",
    sourceUrl: "https://github.com/janhq/jan",
    license: "Apache-2.0",
    urls: ["https://github.com/janhq/jan/releases/download/v0.8.8/Jan_0.8.8_universal.dmg"],
    bytes: 115_908_917,
    maxDownloadBytes: 115_908_917,
    sha256: "7467b2c06ab1d2e0812b36ca73aebcbe8377c2d89207edaba266a2a0e39f404b",
    bundleName: "Jan.app",
    executableName: "Jan-Desktop",
    bundleId: "jan.ai.app",
    teamId: "F8AH6NHVY5",
    systemAppNames: [],
    stripCopyMetadataPreserveQuarantine: true,
    verifyGatekeeper: true,
    guardWhileRunning: true,
    mods: [],
    editableRelativeDir: "data",
    editableFiles: [],
    async syncProfile(profileDir, _enabledMods, state) {
      await prepareProfileDirs(profileDir, "Jan", ["app-data", "data", "xdg", "cache"]);
      return state;
    },
    buildLaunch: (profileDir, baseEnv) => ({
      args: [],
      env: {
        ...baseEnv,
        JAN_DATA_ROOT: NodePath.join(profileDir, "app-data"),
        JAN_DATA_FOLDER: NodePath.join(profileDir, "data"),
        XDG_CONFIG_HOME: NodePath.join(profileDir, "xdg"),
        XDG_DATA_HOME: NodePath.join(profileDir, "app-data"),
        XDG_CACHE_HOME: NodePath.join(profileDir, "cache"),
      },
      sandboxProfile: DENY_PREFERENCES_SANDBOX,
    }),
  },
  emdash: {
    id: "emdash",
    name: "Emdash",
    version: "1.2.29",
    minCompatibleVersion: "1.2.29",
    minDarwinMajor: 22,
    sourceUrl: "https://github.com/generalaction/emdash",
    license: "Apache-2.0",
    urls: ["https://github.com/generalaction/emdash/releases/download/v1.2.29/emdash-arm64.dmg"],
    bytes: 198_387_046,
    maxDownloadBytes: 198_387_046,
    sha256: "64d90ccf1fd6648f24efca7181fc1881a59db82682b924a2e42246884f0ab62d",
    bundleName: "Emdash.app",
    executableName: "Emdash",
    bundleId: "com.emdash.stable",
    teamId: "2AZ6648627",
    systemAppNames: [],
    stripCopyMetadataPreserveQuarantine: true,
    verifyGatekeeper: true,
    guardWhileRunning: true,
    mods: [],
    editableRelativeDir: "data",
    editableFiles: [],
    async syncProfile(profileDir, _enabledMods, state) {
      await prepareProfileDirs(profileDir, "Emdash", ["data"]);
      return state;
    },
    buildLaunch: (profileDir, baseEnv) => {
      const dataDir = NodePath.join(profileDir, "data");
      return {
        args: [`--user-data-dir=${dataDir}`],
        env: {
          ...baseEnv,
          EMDASH_USER_DATA_DIR: dataDir,
          EMDASH_DB_FILE: NodePath.join(dataDir, "emdash4.db"),
        },
      };
    },
  },
  yogurt: {
    id: "yogurt",
    name: "Yogurt",
    version: "0.3.127",
    minCompatibleVersion: "0.3.127",
    minDarwinMajor: 23,
    minDarwinMinor: 4,
    sourceUrl: "https://github.com/FrigadeHQ/yogurt",
    license: "MIT",
    urls: ["https://github.com/FrigadeHQ/yogurt/releases/download/v0.3.127/Yogurt-mac-arm64.dmg"],
    bytes: 201_466_151,
    maxDownloadBytes: 201_466_151,
    sha256: "95ccfa50dca21e001dd0d073d81c79bd1562b6667b314b8f075b3f8aaef72070",
    bundleName: "Yogurt.app",
    executableName: "Yogurt",
    bundleId: "so.yogurt.app",
    teamId: "2JNSQVN3N8",
    systemAppNames: [],
    stripCopyMetadataPreserveQuarantine: true,
    verifyGatekeeper: true,
    guardWhileRunning: true,
    mods: [],
    editableRelativeDir: "data",
    editableFiles: [],
    async syncProfile(profileDir, _enabledMods, state) {
      await prepareProfileDirs(profileDir, "Yogurt", ["data", "models"]);
      return state;
    },
    buildLaunch: (profileDir, baseEnv) => {
      const dataDir = NodePath.join(profileDir, "data");
      return {
        args: [`--user-data-dir=${dataDir}`],
        env: {
          ...baseEnv,
          YOGURT_USER_DATA: dataDir,
          YOGURT_MODELS_DIR: NodePath.join(profileDir, "models"),
        },
      };
    },
  },
  opensky: {
    id: "opensky",
    name: "Opensky",
    version: "0.9.19",
    minCompatibleVersion: "0.9.19",
    minDarwinMajor: 22,
    sourceUrl: "https://github.com/saadkamal/opensky",
    license: "MIT",
    urls: [
      "https://github.com/saadkamal/opensky/releases/download/v0.9.19/Opensky-0.9.19-mac-arm64.dmg",
    ],
    bytes: 320_941_581,
    maxDownloadBytes: 320_941_581,
    sha256: "543dbcbd8f511cc47e9b192ff2945a16074c9c3efc6d36193d1ab7bf0cc86625",
    bundleName: "Opensky.app",
    executableName: "Opensky",
    bundleId: "app.opensky.desktop",
    teamId: "5X6Q328GUD",
    systemAppNames: [],
    stripCopyMetadataPreserveQuarantine: true,
    verifyGatekeeper: true,
    guardWhileRunning: true,
    mods: [],
    editableRelativeDir: "data",
    editableFiles: [],
    async syncProfile(profileDir, _enabledMods, state) {
      await prepareProfileDirs(profileDir, "Opensky", ["data"]);
      return state;
    },
    buildLaunch: (profileDir, baseEnv) => ({
      args: [`--user-data-dir=${NodePath.join(profileDir, "data")}`],
      env: { ...baseEnv },
    }),
  },
  invokeai: {
    id: "invokeai",
    name: "InvokeAI",
    version: "1.9.0-post.1",
    minCompatibleVersion: "1.9.0-post.1",
    minDarwinMajor: 20,
    sourceUrl: "https://github.com/invoke-ai/InvokeAI",
    license: "Apache-2.0",
    urls: [
      "https://github.com/invoke-ai/launcher/releases/download/v1.9.0-post.1/Invoke-Community-Edition-1.9.0-post.1-arm64.dmg",
    ],
    bytes: 132_979_654,
    maxDownloadBytes: 132_979_654,
    sha256: "3f0112302ff0bc57cc87f4858e7644d59d1f7b21b61a416c65a2ec4b495a3121",
    bundleName: "Invoke Community Edition.app",
    executableName: "Invoke Community Edition",
    bundleId: "com.invoke.invoke-community-edition",
    teamId: "2RGH26SB2H",
    systemAppNames: [],
    stripCopyMetadataPreserveQuarantine: true,
    verifyGatekeeper: true,
    guardWhileRunning: true,
    mods: [],
    editableRelativeDir: "data",
    editableFiles: [],
    async syncProfile(profileDir, _enabledMods, state) {
      await prepareProfileDirs(profileDir, "InvokeAI", [
        "data",
        "xdg",
        "xdg-data",
        "cache",
        "uv-cache",
        "uv-python",
      ]);
      return state;
    },
    // HOME stays the person's own: without its keychain, macOS shows a “Keychain Not Found” dialog.
    buildLaunch: (profileDir, baseEnv) => ({
      args: [`--user-data-dir=${NodePath.join(profileDir, "data")}`],
      env: {
        ...baseEnv,
        XDG_CONFIG_HOME: NodePath.join(profileDir, "xdg"),
        XDG_DATA_HOME: NodePath.join(profileDir, "xdg-data"),
        XDG_CACHE_HOME: NodePath.join(profileDir, "cache"),
        UV_CACHE_DIR: NodePath.join(profileDir, "uv-cache"),
        UV_PYTHON_INSTALL_DIR: NodePath.join(profileDir, "uv-python"),
        UV_NO_CONFIG: "1",
      },
    }),
  },
  cap: {
    id: "cap",
    name: "Cap",
    version: "0.7.1",
    minCompatibleVersion: "0.7.1",
    minDarwinMajor: 21,
    minDarwinMinor: 4,
    sourceUrl: "https://github.com/CapSoftware/Cap",
    license: "AGPL-3.0",
    urls: ["https://cdn.crabnebula.app/asset/01M9QZSYVXN6PZ162JPBVM2QBE"],
    bytes: 109_680_007,
    maxDownloadBytes: 109_680_007,
    sha256: "aceaec9f1fdcda7ab1a16574b58db0ce29ab90c64481c09263cd8c4fb9a07366",
    bundleName: "Cap.app",
    executableName: "Cap",
    bundleId: "so.cap.desktop",
    teamId: "47B7FCLL43",
    systemAppNames: [],
    stripCopyMetadataPreserveQuarantine: true,
    verifyGatekeeper: true,
    guardWhileRunning: true,
    mods: [],
    editableRelativeDir: "data",
    editableFiles: [],
    async syncProfile(profileDir, _enabledMods, state) {
      await prepareProfileDirs(profileDir, "Cap", ["data", "recordings"]);
      return state;
    },
    buildLaunch: (profileDir, baseEnv) => ({
      args: [],
      env: {
        ...baseEnv,
        CAP_GPUI_APP_DATA_DIR: NodePath.join(profileDir, "data"),
        CAP_GPUI_RECORDINGS_DIR: NodePath.join(profileDir, "recordings"),
      },
      sandboxProfile: DENY_PREFERENCES_SANDBOX,
    }),
  },
};
