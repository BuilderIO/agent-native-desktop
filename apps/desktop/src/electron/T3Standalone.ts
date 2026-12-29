// oxlint-disable effecttsgo/node-builtin-import -- Generating a real macOS bundle needs file copies, hashes and the system signing tools.
import * as NodeTimersPromises from "node:timers/promises";
import { guestIcon, t3Guest } from "@agent-native/shell/t3Guest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStreamPromises from "node:stream/promises";
import { removeBundleTree } from "./NativeBundle.ts";
import { runBundleCommand as execFile, withBundleDeadline } from "./T3BundleCommand.ts";
import { stageNativeT3, nativeBuild } from "./T3Native.ts";
import { guestPreload, t3StandaloneMain } from "./T3StandaloneMain.ts";

/**
 * A standalone T3 is its own macOS app (bundle id, icon, Dock, Spotlight): a rebranded Electron copy, signed locally,
 * running the pinned t3 server and the kept client. `root` is the stable data root, `runtimeDir` the verified pinned
 * release, `editionsRoot` the SourceEditions root that any `clientDir` must resolve inside.
 */
export interface T3StandalonePin {
  readonly version: string;
  readonly executableHash: string;
  readonly clientHash: string;
}

export interface T3StandaloneSpec {
  /** Output bundle. An existing item is replaced only when it is a previous standalone build with the same bundle id. */
  readonly appPath: string;
  readonly root: string;
  /** Electron-based .app to copy the runtime from: the signed host (see `hostElectronApp`) or a pinned Electron. */
  readonly electronApp: string;
  readonly runtimeDir: string;
  readonly editionsRoot: string;
  readonly pin?: T3StandalonePin;
  /** A verified, kept edition from SourceEditions.current(). Never a preview. */
  readonly native?: {
    readonly clientDir: string | undefined;
    readonly canRelaunch?: () => boolean;
  };
  /** Dock and Spotlight name. Defaults to the bundle file name without `.app`. */
  readonly name?: string;
  readonly bundleId?: string;
  /** Register the app with LaunchServices so Spotlight and the Dock know it. Defaults to true. */
  readonly register?: boolean;
}

export interface T3StandaloneConfig {
  /** Omit or pass undefined to fall back to the pinned client. */
  readonly clientDir?: string | undefined;
}

const profileRoot = process.env.AGENT_NATIVE_PROFILE_ROOT;
const standaloneBundleId = profileRoot
  ? "com.agentnative.t3standalone.qa" +
    NodeCrypto.createHash("sha256").update(profileRoot).digest("hex").slice(0, 16)
  : "com.agentnative.t3standalone";
const buildMarker = "T3StandaloneBuild";
const configFile = "standalone.json";
const namePattern = /^[A-Za-z0-9][A-Za-z0-9 ._()-]{0,39}$/;
const bundleIdPattern = /^[A-Za-z0-9]+(?:\.[A-Za-z0-9-]+)+$/;
const sha256Pattern = /^[a-f0-9]{64}$/;
const lsregister =
  "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
const blockSize = 4 * 1024 * 1024;

export function t3StandaloneBundleId() {
  return standaloneBundleId;
}

/** The running Electron app's own bundle: the signed host that ships the app, with no dev dependency. */
export function hostElectronApp(execPath: string = process.execPath) {
  const app = NodePath.resolve(execPath, "../../..");
  if (!app.endsWith(".app")) throw new Error("This process is not running from an app bundle.");
  return app;
}

const sha256 = (data: Buffer) => NodeCrypto.createHash("sha256").update(data).digest("hex");

async function fileHash(path: string) {
  if (!(await NodeFSP.lstat(path)).isFile()) throw new Error("Invalid T3 release file.");
  const hash = NodeCrypto.createHash("sha256");
  await NodeStreamPromises.pipeline(NodeFS.createReadStream(path), hash);
  return hash.digest("hex");
}

async function exists(path: string) {
  return NodeFSP.lstat(path).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return false;
    },
  );
}

const isInside = (parent: string, child: string) => {
  const relative = NodePath.relative(parent, child);
  return relative !== "" && !relative.startsWith("..") && !NodePath.isAbsolute(relative);
};

/** An Electron asar archive: size pickle, header pickle (JSON with per-file integrity), then file data. */
export function createAsar(files: Readonly<Record<string, Buffer>>) {
  const entries: Record<string, unknown> = {};
  const data: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const blocks: string[] = [];
    for (let start = 0; start < content.length || start === 0; start += blockSize) {
      blocks.push(sha256(content.subarray(start, start + blockSize)));
    }
    entries[name] = {
      size: content.length,
      integrity: { algorithm: "SHA256", hash: sha256(content), blockSize, blocks },
      offset: String(offset),
    };
    data.push(content);
    offset += content.length;
  }
  const header = JSON.stringify({ files: entries });
  const json = Buffer.from(header);
  const padded = (json.length + 3) & ~3;
  const pickle = Buffer.alloc(8 + padded);
  pickle.writeUInt32LE(4 + padded, 0);
  pickle.writeUInt32LE(json.length, 4);
  json.copy(pickle, 8);
  const size = Buffer.alloc(8);
  size.writeUInt32LE(4, 0);
  size.writeUInt32LE(pickle.length, 4);
  return {
    archive: Buffer.concat([size, pickle, ...data]),
    // Electron compares this with ElectronAsarIntegrity in Info.plist.
    headerHash: sha256(json),
  };
}

async function readPlist(file: string) {
  const { stdout } = await execFile("/usr/bin/plutil", ["-convert", "json", "-o", "-", file], {
    timeout: 5000,
  });
  return JSON.parse(stdout) as Record<string, unknown>;
}

async function writePlist(file: string, value: Record<string, unknown>) {
  const json = `${file}.json`;
  await NodeFSP.writeFile(json, JSON.stringify(value), { flag: "wx", mode: 0o600 });
  try {
    await execFile("/usr/bin/plutil", ["-convert", "xml1", "-o", file, json]);
  } finally {
    await NodeFSP.rm(json, { force: true });
  }
}

// Only these keys survive from the source app. URL types, document types, usage descriptions, update feeds,
// team identifiers and anything else the source app declared stay behind.
const inheritedPlistKeys = [
  "CFBundleDevelopmentRegion",
  "CFBundleInfoDictionaryVersion",
  "CFBundlePackageType",
  "LSMinimumSystemVersion",
  "NSHighResolutionCapable",
  "NSPrincipalClass",
  "NSMainNibFile",
  "NSQuitAlwaysKeepsWindows",
  "NSRequiresAquaSystemAppearance",
  "NSSupportsAutomaticGraphicsSwitching",
  "NSPrefersDisplaySafeAreaCompatibilityMode",
] as const;

async function cloneTree(from: string, to: string) {
  // Copy-on-write where the volume supports it. The copy is complete either way.
  await execFile("/bin/cp", ["-cR", from, to]).catch(() => execFile("/bin/cp", ["-R", from, to]));
}

const helperPattern = /^(.+) Helper(?: \((GPU|Plugin|Renderer)\))?\.app$/;

async function renameHelpers(frameworks: string, name: string, bundleId: string) {
  for (const entry of await NodeFSP.readdir(frameworks)) {
    const match = helperPattern.exec(entry);
    if (!match) continue;
    const kind = match[2];
    const helperName = `${name} Helper${kind ? ` (${kind})` : ""}`;
    const target = NodePath.join(frameworks, `${helperName}.app`);
    const source = NodePath.join(frameworks, entry);
    const plist = NodePath.join(source, "Contents", "Info.plist");
    // Some Electron builds omit CFBundleExecutable: the executable then carries the bundle name.
    const declared = (await readPlist(plist))["CFBundleExecutable"];
    const previous = typeof declared === "string" ? declared : entry.slice(0, -".app".length);
    if (!(await exists(NodePath.join(source, "Contents", "MacOS", previous))))
      throw new Error("Unexpected helper app.");
    await NodeFSP.rename(
      NodePath.join(source, "Contents", "MacOS", previous),
      NodePath.join(source, "Contents", "MacOS", helperName),
    );
    const id = `${bundleId}.helper${kind ? `.${kind}` : ""}`;
    for (const [key, value] of [
      ["CFBundleExecutable", helperName],
      ["CFBundleIdentifier", id],
      ["CFBundleName", helperName],
      ["CFBundleDisplayName", helperName],
    ] as const) {
      await execFile("/usr/bin/plutil", ["-replace", key, "-string", value, plist]);
    }
    await NodeFSP.rename(source, target);
  }
}

async function writeIcon(stage: string, destination: string) {
  const iconset = NodePath.join(stage, "T3.iconset");
  const svg = NodePath.join(stage, "T3.svg");
  const master = NodePath.join(stage, "T3.png");
  await NodeFSP.mkdir(iconset);
  await NodeFSP.writeFile(svg, guestIcon(true));
  await execFile("/usr/bin/sips", ["-s", "format", "png", svg, "--out", master]);
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const pixels = size * scale;
      await execFile("/usr/bin/sips", [
        "-z",
        String(pixels),
        String(pixels),
        master,
        "--out",
        NodePath.join(iconset, `icon_${size}x${size}${scale === 2 ? "@2x" : ""}.png`),
      ]);
    }
  }
  await execFile("/usr/bin/iconutil", ["-c", "icns", iconset, "-o", destination]);
}

function validate(spec: T3StandaloneSpec) {
  const name = spec.name ?? NodePath.basename(spec.appPath, ".app");
  const bundleId = spec.bundleId ?? standaloneBundleId;
  const pin = spec.pin ?? t3Guest;
  if (!namePattern.test(name)) throw new Error("Invalid standalone app name.");
  if (!bundleIdPattern.test(bundleId)) throw new Error("Invalid standalone bundle id.");
  if (
    !sha256Pattern.test(pin.executableHash) ||
    !sha256Pattern.test(pin.clientHash) ||
    !/^[0-9A-Za-z._-]+$/.test(pin.version)
  )
    throw new Error("Invalid T3 pin.");
  for (const path of [
    spec.appPath,
    spec.root,
    spec.electronApp,
    spec.runtimeDir,
    spec.editionsRoot,
  ]) {
    if (!NodePath.isAbsolute(path)) throw new Error("Standalone paths must be absolute.");
  }
  if (!spec.appPath.endsWith(".app")) throw new Error("The standalone app path must end in .app.");
  const appPath = NodePath.resolve(spec.appPath);
  const root = NodePath.resolve(spec.root);
  const electronApp = NodePath.resolve(spec.electronApp);
  if (appPath === electronApp || isInside(electronApp, appPath) || isInside(appPath, electronApp))
    throw new Error("The standalone app cannot overlap its source app.");
  if (root === appPath || isInside(appPath, root) || isInside(root, appPath))
    throw new Error("The standalone data root cannot overlap the app bundle.");
  const home = NodeOS.homedir();
  for (const privateProfile of [
    NodePath.join(home, ".t3"),
    NodePath.join(home, ".agent-native-desktop"),
    ...(profileRoot && root === NodePath.join(profileRoot, "T3 (Custom)")
      ? []
      : [NodePath.join(home, ".agent-native-desktop-proof")]),
  ]) {
    if (root === privateProfile || isInside(privateProfile, root))
      throw new Error("The standalone profile cannot live inside another app's profile.");
  }
  return {
    name,
    bundleId,
    pin,
    appPath,
    root,
    electronApp,
    runtimeDir: NodePath.resolve(spec.runtimeDir),
    editionsRoot: NodePath.resolve(spec.editionsRoot),
  };
}

function ignoreInvalidPlist(error: unknown) {
  if (error instanceof Error && "killed" in error && error.killed) throw error;
  return undefined;
}

async function assertReplaceable(appPath: string, bundleId: string) {
  if (!(await exists(appPath))) return false;
  // A symlink is never ours: reading it would follow it to someone else's app.
  if (!(await NodeFSP.lstat(appPath)).isDirectory())
    throw new Error(`${appPath} exists and is not a standalone T3 build. It was left untouched.`);
  const plist =
    (await readPlist(NodePath.join(appPath, "Contents", "Info.plist")).catch(ignoreInvalidPlist)) ??
    {};
  if (
    (plist as Record<string, unknown>)["CFBundleIdentifier"] !== bundleId ||
    typeof (plist as Record<string, unknown>)[buildMarker] !== "string"
  )
    throw new Error(`${appPath} exists and is not a standalone T3 build. It was left untouched.`);
  return plist as Record<string, unknown>;
}

function matchesEdition(
  info: Record<string, unknown>,
  client: string | undefined,
  version: string,
) {
  return (
    info["T3NativeDesktop"] === nativeBuild &&
    info["T3StandaloneBuild"] === version &&
    info["T3Edition"] === (client ? NodePath.basename(NodePath.dirname(client)) : "stock") &&
    (!client || !!profileRoot || info["T3SidebarUpdate"] === true)
  );
}

export async function standaloneUpdatePending(appPath: string, client: string | undefined) {
  const info = await assertReplaceable(appPath, standaloneBundleId);
  return !!info && !matchesEdition(info, client, t3Guest.version);
}

// Ask the exact running bundle to quit normally. Never address an app by name,
// send a signal to an unverified PID, or force a vetoed shutdown.
const quitManagedApp = `
ObjC.import("AppKit");
function run([pid, bundle, executable, identifier]) {
  const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(pid));
  if (!app || ObjC.unwrap(app.bundleIdentifier) !== identifier ||
      ObjC.unwrap(app.bundleURL.path) !== bundle ||
      ObjC.unwrap(app.executableURL.path) !== executable || !app.terminate)
    throw new Error("Could not quit the running T3 app.");
  return "ok";
}`;

async function bundleProcesses(appPath: string) {
  const { stdout } = await execFile("/bin/ps", ["-axww", "-o", "pid=,comm="], { timeout: 5000 });
  return stdout.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(.+)$/.exec(line);
    return match && match[2]!.startsWith(appPath + "/Contents/")
      ? [{ pid: match[1]!, executable: match[2]! }]
      : [];
  });
}

async function quitForReplacement(
  appPath: string,
  info: Record<string, unknown>,
  canRelaunch?: () => boolean,
) {
  const processes = await bundleProcesses(appPath);
  if (processes.length === 0) return false;
  const executable = NodePath.join(appPath, "Contents", "MacOS", "T3 (Custom)");
  const owners = processes.filter((row) => row.executable === executable);
  if (owners.length !== 1 || info.CFBundleExecutable !== "T3 (Custom)" || !canRelaunch?.())
    throw new Error("Quit T3 (Custom) before updating its Mac app.");
  await execFile(
    "/usr/bin/osascript",
    [
      "-l",
      "JavaScript",
      "-e",
      quitManagedApp,
      owners[0]!.pid,
      appPath,
      executable,
      standaloneBundleId,
    ],
    { timeout: 5000 },
  );
  // Termination is asynchronous and Electron helpers may outlive the main window.
  for (let attempt = 0; attempt < 50; attempt++) {
    if (!(await bundleProcesses(appPath)).length) return true;
    await NodeTimersPromises.setTimeout(200);
  }
  throw new Error("Quit T3 (Custom) before updating its Mac app.");
}

async function signingArguments(bundleId: string) {
  const override = process.env.AGENT_NATIVE_CODESIGN_IDENTITY?.trim();
  const name = override || "Agent Native Local";
  if (name !== "-") {
    const identities = await execFile(
      "/usr/bin/security",
      ["find-identity", "-v", "-p", "codesigning"],
      {
        timeout: 5000,
      },
    ).catch(() => ({ stdout: "" }));
    for (const line of identities.stdout.split("\n")) {
      const match = /^\s*\d+\)\s+([\da-f]{40})\s+"([^"\\]+)"\s*$/i.exec(line);
      const fingerprint = match?.[1];
      const commonName = match?.[2];
      if (
        !fingerprint ||
        !commonName ||
        (commonName !== name && fingerprint.toLowerCase() !== name.toLowerCase())
      )
        continue;
      // A common name alone would let an unrelated self-signed certificate claim this app's grants.
      return [
        fingerprint,
        "--identifier",
        bundleId,
        "--requirements",
        `=designated => identifier "${bundleId}" and certificate leaf[subject.CN] = "${commonName}" and certificate leaf = H"${fingerprint}"`,
      ];
    }
    if (override) throw new Error("Configured T3 signing identity is unavailable.");
  }
  return ["-"];
}

export async function signT3Bundle(bundle: string, bundleId: string) {
  const args = await signingArguments(bundleId);
  await execFile("/usr/bin/codesign", ["--force", "--deep", "--sign", ...args, bundle]);
  await execFile("/usr/bin/codesign", ["--verify", "--deep", "--strict", bundle]);
}

/**
 * Builds the standalone app. Never touches the source Electron app, an existing unrelated app, or any profile.
 * Only a committed edition may request a normal quit of a verified, idle copy.
 */
export async function buildT3Standalone(spec: T3StandaloneSpec) {
  const cfg = validate(spec);
  if (HostProcess.Platform.defaultValue() !== "darwin")
    throw new Error("Standalone T3 apps are macOS only.");
  if (spec.native) {
    if (cfg.bundleId !== standaloneBundleId || cfg.name !== "T3 (Custom)")
      throw new Error("Unexpected native T3 identity.");
    const replacing = await assertReplaceable(cfg.appPath, cfg.bundleId);
    const client = spec.native.clientDir;
    if (
      client &&
      (!isInside(cfg.editionsRoot, client) ||
        !isInside(await NodeFSP.realpath(cfg.editionsRoot), await NodeFSP.realpath(client)) ||
        NodePath.basename(client) !== "dist" ||
        !(await NodeFSP.lstat(client)).isDirectory())
    )
      throw new Error("Invalid saved T3 edition.");
    if (replacing && matchesEdition(replacing, client, cfg.pin.version))
      return { appPath: cfg.appPath, bundleId: cfg.bundleId, root: cfg.root };
    const parent = NodePath.dirname(cfg.appPath);
    await NodeFSP.mkdir(parent, { recursive: true });
    const stage = await NodeFSP.mkdtemp(NodePath.join(parent, ".t3-build-"));
    let keepPrevious = false;
    let relaunched = false;
    try {
      const bundle = await withBundleDeadline(async () => {
        const bundle = await stageNativeT3({
          launcher: cfg.electronApp,
          ...(profileRoot && { isolatedId: standaloneBundleId }),
          stage,
          root: cfg.root,
          cache: NodePath.join(cfg.root, "desktop-cache"),
          version: cfg.pin.version,
          clientDir: client,
        });
        const contents = NodePath.join(bundle, "Contents");
        await renameHelpers(NodePath.join(contents, "Frameworks"), cfg.name, cfg.bundleId);
        await writeIcon(stage, NodePath.join(contents, "Resources", "icon.icns"));
        await signT3Bundle(bundle, cfg.bundleId);
        return bundle;
      });
      const previous = NodePath.join(stage, "previous.app");
      const replacement = await NodeFSP.lstat(bundle, { bigint: true });
      const existing = await assertReplaceable(cfg.appPath, cfg.bundleId);
      if (spec.native.canRelaunch && !existing)
        throw new Error("The installed T3 app was removed.");
      const reopen =
        existing && (await quitForReplacement(cfg.appPath, existing, spec.native.canRelaunch));
      const launch = async () => {
        if (!(await assertReplaceable(cfg.appPath, cfg.bundleId)))
          throw new Error("The installed T3 app was removed.");
        await execFile("/usr/bin/open", ["-g", cfg.appPath], { timeout: 15_000 });
      };
      let installed = false;
      try {
        if (existing) {
          await NodeFSP.rename(cfg.appPath, previous);
          keepPrevious = true;
        }
        await NodeFSP.rename(bundle, cfg.appPath);
        installed = true;
        if (reopen) {
          await launch();
          relaunched = true;
        }
        keepPrevious = false;
      } catch (error) {
        if (installed) {
          // Launch Services can report failure after starting the app. Leave a live
          // or replaced copy alone and retain the previous bundle for recovery.
          if ((await bundleProcesses(cfg.appPath)).length) throw error;
          const current = await NodeFSP.lstat(cfg.appPath, { bigint: true });
          if (current.dev !== replacement.dev || current.ino !== replacement.ino) throw error;
          await NodeFSP.rename(cfg.appPath, bundle);
        }
        if (keepPrevious) {
          await NodeFSP.rename(previous, cfg.appPath);
          keepPrevious = false;
        }
        if (reopen) await launch();
        throw error;
      }
    } finally {
      // The new app is already in place. A leftover folder must not turn that into a failure.
      if (!keepPrevious) await removeBundleTree(stage).catch(() => {});
    }
    if (!profileRoot && spec.register !== false)
      await execFile(lsregister, ["-f", cfg.appPath], { timeout: 15_000 }).catch(() => {});
    return { appPath: cfg.appPath, bundleId: cfg.bundleId, root: cfg.root, relaunched };
  }
  const replacing = await assertReplaceable(cfg.appPath, cfg.bundleId);
  const sourceContents = NodePath.join(cfg.electronApp, "Contents");
  const sourcePlist = await readPlist(NodePath.join(sourceContents, "Info.plist")).catch(() => {
    throw new Error("The source Electron app is missing.");
  });
  const sourceExecutable = sourcePlist["CFBundleExecutable"];
  const framework = NodePath.join(sourceContents, "Frameworks", "Electron Framework.framework");
  if (typeof sourceExecutable !== "string" || !(await exists(framework)))
    throw new Error("The source app is not an Electron app.");

  const [executableHash, clientHash] = await Promise.all([
    fileHash(NodePath.join(cfg.runtimeDir, "t3")),
    fileHash(NodePath.join(cfg.runtimeDir, "client", "index.html")),
  ]);
  if (executableHash !== cfg.pin.executableHash || clientHash !== cfg.pin.clientHash)
    throw new Error("The T3 runtime does not match the pinned release.");

  await NodeFSP.mkdir(NodePath.dirname(cfg.appPath), { recursive: true });
  const stage = await NodeFSP.mkdtemp(NodePath.join(NodePath.dirname(cfg.appPath), ".t3-build-"));
  let keepPrevious = false;
  try {
    const bundle = NodePath.join(stage, "bundle.app");
    const contents = NodePath.join(bundle, "Contents");
    const resources = NodePath.join(contents, "Resources");
    const frameworks = NodePath.join(contents, "Frameworks");
    await NodeFSP.mkdir(NodePath.join(contents, "MacOS"), { recursive: true });
    await NodeFSP.mkdir(resources);
    await cloneTree(NodePath.join(sourceContents, "Frameworks"), frameworks);
    await NodeFSP.copyFile(
      NodePath.join(sourceContents, "MacOS", sourceExecutable),
      NodePath.join(contents, "MacOS", cfg.name),
    );
    await NodeFSP.chmod(NodePath.join(contents, "MacOS", cfg.name), 0o755);
    // Locale resources only: the source app's own code, icons, update config and licenses stay behind.
    for (const entry of await NodeFSP.readdir(NodePath.join(sourceContents, "Resources"))) {
      if (entry.endsWith(".lproj"))
        await cloneTree(NodePath.join(sourceContents, "Resources", entry), resources);
    }
    await NodeFSP.writeFile(NodePath.join(contents, "PkgInfo"), "APPL????");
    await renameHelpers(frameworks, cfg.name, cfg.bundleId);
    await writeIcon(stage, NodePath.join(resources, "T3.icns"));

    const config = {
      name: cfg.name,
      root: cfg.root,
      runtimeDir: cfg.runtimeDir,
      editionsRoot: await NodeFSP.realpath(cfg.editionsRoot).catch(() => cfg.editionsRoot),
      version: cfg.pin.version,
      executableHash: cfg.pin.executableHash,
      clientHash: cfg.pin.clientHash,
    };
    const { archive, headerHash } = createAsar({
      "package.json": Buffer.from(
        JSON.stringify({ name: "t3-standalone", version: "1.0.0", main: "main.cjs" }),
      ),
      "main.cjs": Buffer.from(t3StandaloneMain),
      "guest.cjs": Buffer.from(guestPreload),
      "standalone-config.json": Buffer.from(JSON.stringify(config)),
    });
    await NodeFSP.writeFile(NodePath.join(resources, "app.asar"), archive);

    const plist: Record<string, unknown> = {};
    for (const key of inheritedPlistKeys) if (key in sourcePlist) plist[key] = sourcePlist[key];
    Object.assign(plist, {
      CFBundleExecutable: cfg.name,
      CFBundleIdentifier: cfg.bundleId,
      CFBundleName: cfg.name,
      CFBundleDisplayName: cfg.name,
      CFBundleIconFile: "T3",
      CFBundleShortVersionString: "1.0.0",
      CFBundleVersion: "1.0.0",
      LSApplicationCategoryType: "public.app-category.developer-tools",
      LSEnvironment: { MallocNanoZone: "0" },
      ElectronAsarIntegrity: {
        "Resources/app.asar": { algorithm: "SHA256", hash: headerHash },
      },
      [buildMarker]: cfg.pin.version,
      T3StandaloneEditionSwitch: true,
    });
    await writePlist(NodePath.join(contents, "Info.plist"), plist);

    // Sign only this copy, ad hoc: no Developer ID or distribution identity is involved.
    await execFile("/usr/bin/xattr", ["-cr", bundle]);
    await signT3Bundle(bundle, cfg.bundleId);

    if (replacing) {
      const previous = NodePath.join(stage, "previous.app");
      await NodeFSP.rename(cfg.appPath, previous);
      keepPrevious = true;
      await NodeFSP.rename(bundle, cfg.appPath).catch(async (error) => {
        await NodeFSP.rename(previous, cfg.appPath);
        keepPrevious = false;
        throw error;
      });
      keepPrevious = false;
    } else {
      await NodeFSP.rename(bundle, cfg.appPath);
    }
  } finally {
    if (!keepPrevious) await removeBundleTree(stage).catch(() => {});
  }
  if (spec.register !== false)
    await execFile(lsregister, ["-f", cfg.appPath], { timeout: 15_000 }).catch(() => {});
  return { appPath: cfg.appPath, bundleId: cfg.bundleId, root: cfg.root };
}

// Native bundles bake in the kept edition. The standalone shell switches editions
// on reopen. Earlier copies of either still own their shortcuts.
export async function isT3Standalone(
  appPath: string,
  bundleId: string = standaloneBundleId,
  mode: "current" | "include-legacy" = "current",
) {
  if (!NodePath.isAbsolute(appPath) || !appPath.endsWith(".app")) return false;
  const plist = await assertReplaceable(appPath, bundleId).catch(ignoreInvalidPlist);
  return (
    !!plist &&
    (mode === "include-legacy" ||
      plist["T3NativeDesktop"] === nativeBuild ||
      plist["T3StandaloneEditionSwitch"] === true ||
      isEarlierOwnBuild(plist))
  );
}

const semver = /^(\d{1,9})\.(\d{1,9})\.(\d{1,9})$/;

// An earlier branded shell or first native build still carries our bundle ID, build marker and
// executable name. Recognising it lets the managed rebuild replace it. A newer build or a
// look-alike with another executable stays untouched.
function isEarlierOwnBuild(plist: Record<string, unknown>) {
  const build = plist[buildMarker];
  if (plist["CFBundleExecutable"] !== "T3 (Custom)" || typeof build !== "string") return false;
  const [had, now] = [semver.exec(build), semver.exec(t3Guest.version)];
  if (!had || !now) return false;
  for (let i = 1; i <= 3; i++) {
    const [x, y] = [Number(had[i]), Number(now[i])];
    if (x !== y) return x < y;
  }
  return true;
}

/** Removes a standalone build and its LaunchServices record. Refuses anything that is not one of our builds. */
export async function removeT3Standalone(appPath: string, bundleId: string = standaloneBundleId) {
  if (!NodePath.isAbsolute(appPath) || !appPath.endsWith(".app"))
    throw new Error("The standalone app path must be absolute and end in .app.");
  if (!(await assertReplaceable(appPath, bundleId))) return;
  await execFile(lsregister, ["-u", appPath], { timeout: 15_000 }).catch(() => {});
  await removeBundleTree(appPath);
}

export async function writeT3StandaloneConfig(root: string, config: T3StandaloneConfig) {
  if (!NodePath.isAbsolute(root)) throw new Error("The standalone data root must be absolute.");
  if (
    config.clientDir !== undefined &&
    !(
      NodePath.isAbsolute(config.clientDir) &&
      (await NodeFSP.lstat(NodePath.join(config.clientDir, "index.html")).then(
        (info) => info.isFile(),
        () => false,
      ))
    )
  )
    throw new Error("The client directory must be absolute and contain index.html.");
  await NodeFSP.mkdir(root, { recursive: true, mode: 0o700 });
  const temp = NodePath.join(root, `${NodeCrypto.randomUUID()}.tmp`);
  try {
    await NodeFSP.writeFile(temp, JSON.stringify({ version: 1, ...config }), {
      flag: "wx",
      mode: 0o600,
    });
    await NodeFSP.rename(temp, NodePath.join(root, configFile));
  } catch (error) {
    await NodeFSP.rm(temp, { force: true });
    throw error;
  }
}

export async function readT3StandaloneConfig(root: string): Promise<T3StandaloneConfig> {
  try {
    const raw = JSON.parse(await NodeFSP.readFile(NodePath.join(root, configFile), "utf8")) as {
      clientDir?: unknown;
    };
    return typeof raw.clientDir === "string" && NodePath.isAbsolute(raw.clientDir)
      ? { clientDir: raw.clientDir }
      : {};
  } catch {
    return {};
  }
}
