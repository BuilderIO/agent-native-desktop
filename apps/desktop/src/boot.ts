// Profile isolation runs before either bundled entry is loaded.
const path = require("node:path") as typeof import("node:path");
const fs = require("node:fs") as typeof import("node:fs");
const os = require("node:os") as typeof import("node:os");
const inspector = require("node:inspector") as { close(): void; url(): string | undefined };
// Electron answers an uncaught main-process error with a modal and leaves the process idle, so a
// launch that boot refuses reports why and exits instead.
function failBoot(error: unknown) {
  process.stderr.write(
    `Agent Native could not start: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exit(1);
}
process.on("uncaughtException", failBoot);
const { parseAppUrlOverrides } =
  require("@agent-native/shell/appUrlOverrides") as typeof import("@agent-native/shell/appUrlOverrides");
const desktopSmokeFlag = "--agent-native-desktop-smoke";
const desktopSmokeRequested = process.argv.some((argument) =>
  argument.startsWith(desktopSmokeFlag),
);
function invalidBootInput(message: string): never {
  if (desktopSmokeRequested) inspector.close();
  throw new Error(message);
}
if (!desktopSmokeRequested) inspector.close();
const { configureQaCdp } = require("../../../agent-native/proof/qaCdp.ts") as {
  configureQaCdp: (input: {
    argv: readonly string[];
    env: Readonly<Record<string, string | undefined>>;
    isolated: boolean;
    platform: string;
    execPath: string;
    realpathSync: (path: string) => string;
    desktopSmoke: boolean;
    commandLine: {
      appendSwitch(name: string, value?: string): void;
      hasSwitch(name: string): boolean;
      getSwitchValue(name: string): string;
      removeSwitch(name: string): void;
    };
  }) => { readonly enabled: boolean };
};
// Fail closed on any malformed proof option before real userdata/home fallback.
for (const argument of process.argv) {
  if (!argument.startsWith("--agent-native-proof-")) continue;
  if (
    argument === "--agent-native-proof-no-shortcut" ||
    argument === "--agent-native-proof-update" ||
    argument === "--agent-native-proof-qa" ||
    argument === "--agent-native-proof-qa-reopen" ||
    argument.startsWith("--agent-native-proof-root=") ||
    argument.startsWith("--agent-native-proof-profile=") ||
    argument.startsWith("--agent-native-proof-project=")
  )
    continue;
  invalidBootInput("Malformed proof option");
}
if (process.argv.filter((argument) => argument === "--agent-native-proof-update").length > 1)
  invalidBootInput("Duplicate proof update");
const profileOption = process.argv.find((argument) =>
  argument.startsWith("--agent-native-proof-profile="),
);
if (
  process.argv.filter((argument) => argument.startsWith("--agent-native-proof-profile=")).length > 1
)
  invalidBootInput("Duplicate proof profile");
const proofRootPrefix = "--agent-native-proof-root=";
const proofRootOption = process.argv.find((argument) => argument.startsWith(proofRootPrefix));
if (process.argv.filter((argument) => argument.startsWith(proofRootPrefix)).length > 1)
  invalidBootInput("Duplicate proof root");
let proofRoot: string | undefined;
if (proofRootOption !== undefined) {
  proofRoot = proofRootOption.slice(proofRootPrefix.length);
  if (
    proofRoot.length === 0 ||
    !path.isAbsolute(proofRoot) ||
    path.normalize(proofRoot) !== proofRoot ||
    (proofRoot.length > 1 && proofRoot.endsWith(path.sep))
  )
    invalidBootInput("Invalid proof root");
  let canonicalRoot: string;
  try {
    canonicalRoot = fs.realpathSync(proofRoot);
  } catch {
    invalidBootInput("Proof root must be an existing non-symlink path");
  }
  if (canonicalRoot !== proofRoot)
    invalidBootInput("Proof root must be an existing non-symlink path");
}
const desktopSmokeFlagCount = process.argv.filter(
  (argument) => argument === desktopSmokeFlag,
).length;
if (
  desktopSmokeFlagCount > 1 ||
  process.argv.some(
    (argument) => argument.startsWith(desktopSmokeFlag) && argument !== desktopSmokeFlag,
  )
)
  invalidBootInput("Invalid desktop smoke opt-in");
const desktopSmoke = desktopSmokeFlagCount === 1;
let isolatedAppUrlOverrides: string | undefined;
if (desktopSmoke) {
  if (proofRoot === undefined || profileOption !== "--agent-native-proof-profile=desktop-smoke")
    invalidBootInput("Desktop smoke requires its dedicated proof root and profile");
  let tempRoot: string;
  try {
    tempRoot = fs.realpathSync(os.tmpdir());
  } catch {
    invalidBootInput("Desktop smoke cannot verify its temporary root");
  }
  if (
    path.dirname(proofRoot) !== tempRoot ||
    !path.basename(proofRoot).startsWith("t3-desktop-launch-")
  )
    invalidBootInput("Desktop smoke proof root must be its dedicated temporary directory");
  const inspectorUrl = inspector.url();
  if (inspectorUrl === undefined) {
    // Packaged builds disable Electron's Node inspector fuse, so CDP smoke launches without a
    // Node inspector and relies on configureQaCdp's loopback ephemeral --remote-debugging-port=0.
    inspector.close();
  } else if (!/^ws:\/\/127\.0\.0\.1:\d+\/[a-z\d-]+$/i.test(inspectorUrl)) {
    invalidBootInput("Desktop smoke requires the loopback ephemeral inspector");
  }
  const overrides = process.env.AGENT_NATIVE_APP_URL_OVERRIDES;
  if (overrides !== undefined && overrides !== "") {
    try {
      parseAppUrlOverrides(overrides);
    } catch {
      invalidBootInput("Desktop smoke refuses invalid AGENT_NATIVE_APP_URL_OVERRIDES");
    }
    isolatedAppUrlOverrides = overrides;
  } else invalidBootInput("Desktop smoke requires AGENT_NATIVE_APP_URL_OVERRIDES");
  const namespace = path.join(proofRoot, ".agent-native-desktop-proof");
  const smokeHome = path.join(namespace, "desktop-smoke");
  for (const candidate of [namespace, smokeHome]) {
    try {
      if (fs.realpathSync(candidate) !== candidate)
        invalidBootInput("Desktop smoke proof paths must not be symlinks");
    } catch (error) {
      if ((error as { code?: string } | null)?.code !== "ENOENT")
        invalidBootInput("Desktop smoke cannot verify its proof paths");
    }
  }
}
// An isolated proof launch may name one project folder for the app to open through its own
// activation path, so a proof profile can reach thread-level rows without a native folder picker.
require("../../../agent-native/proof/proofProject.ts").proofProjectRoot(process.argv, fs);

// Ordinary QA: the real launcher on a fresh disposable profile (or cold-reopening that same
// disposable profile via --agent-native-proof-qa-reopen). Every precondition is checked before
// anything is created, and a missing one stops the start instead of falling back to a visible boot.
const qaLauncherFlagCount = process.argv.filter(
  (argument) => argument === "--agent-native-proof-qa",
).length;
const qaReopenFlagCount = process.argv.filter(
  (argument) => argument === "--agent-native-proof-qa-reopen",
).length;
const qaLauncher = qaLauncherFlagCount > 0 || qaReopenFlagCount > 0;
if (qaLauncher) {
  if (qaLauncherFlagCount > 1 || qaReopenFlagCount > 1)
    invalidBootInput("Duplicate QA launcher opt-in");
  if (qaLauncherFlagCount > 0 && qaReopenFlagCount > 0)
    invalidBootInput("QA launcher cannot combine fresh and reopen opt-ins");
  if (
    desktopSmoke ||
    process.argv.includes("--agent-native-proof-update") ||
    process.argv.includes("--agent-native-verify")
  )
    invalidBootInput("QA launcher cannot combine with smoke, update or verify launches");
  const keychainFlag = os.platform() === "linux" ? "--password-store=basic" : "--use-mock-keychain";
  for (const required of [
    "--agent-native-background-proof",
    "--agent-native-proof-no-shortcut",
    keychainFlag,
  ])
    if (!process.argv.includes(required)) invalidBootInput("QA launcher missing required flag");
  const qaProfile = profileOption?.slice("--agent-native-proof-profile=".length);
  if (proofRoot === undefined || qaProfile === undefined || !/^qa-[a-z0-9-]{1,40}$/.test(qaProfile))
    invalidBootInput("QA launcher requires its own proof root and a qa- profile");
  let tempRoot: string;
  try {
    tempRoot = fs.realpathSync(os.tmpdir());
  } catch {
    invalidBootInput("QA launcher cannot verify its temporary root");
  }
  const qaBase = path.basename(proofRoot);
  const validQaRootName =
    /^t3-qa-launcher-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(qaBase) ||
    /^anq-[0-9a-f]{8,16}$/.test(qaBase);
  if (path.dirname(proofRoot) !== tempRoot || !validQaRootName)
    invalidBootInput("QA launcher root must be a fresh t3-qa-launcher-<uuid> temporary directory");
  const qaNamespace = path.join(proofRoot, ".agent-native-desktop-proof");
  const qaProfilePath = path.join(qaNamespace, qaProfile);
  if (qaReopenFlagCount > 0) {
    if (!fs.existsSync(qaProfilePath))
      invalidBootInput("QA launcher reopen requires an existing QA profile");
    for (const candidate of [qaNamespace, qaProfilePath]) {
      let canonical: string;
      try {
        canonical = fs.realpathSync(candidate);
      } catch {
        invalidBootInput("QA launcher reopen cannot verify its proof paths");
      }
      if (canonical !== candidate)
        invalidBootInput("QA launcher reopen proof paths must not be symlinks");
    }
  } else if (fs.existsSync(qaNamespace)) {
    invalidBootInput("QA launcher root was already used");
  }
}
const proofUpdate = process.argv.includes("--agent-native-proof-update");
const isolated =
  profileOption !== undefined ||
  proofRootOption !== undefined ||
  proofUpdate ||
  process.argv.includes("--agent-native-verify");
// A QA copy relaunched by the platform installer has no proof arguments, so it must not open the
// daily profile: keep its userdata beside its own bundle, clear the one-shot marker, and START.
// Exiting here made the updated copy vanish, which reads as a failed update ("Agent Native failed
// to start", reported after installing 0.2.269 from Settings).
let qaQuarantined = false;
if (process.versions.electron && !isolated) {
  const {
    qaQuarantineRequired,
    resolveQaQuarantineRoots,
    markQaQuarantineTaken,
    isSystemApplicationsBundle,
    qaQuarantineStatePath,
    qaRelaunchMarkerPath,
  } = require("./electron/QaUpdateRelaunch.ts") as typeof import("./electron/QaUpdateRelaunch.ts");
  // One line, so a leftover file beside the person's own install is visible instead of looking like
  // a fresh profile (Steve: after an in-place update, "No chats" and every app at sign-in).
  if (isSystemApplicationsBundle(process.execPath)) {
    const leftovers = [
      qaQuarantineStatePath(process.execPath),
      qaRelaunchMarkerPath(process.execPath),
    ]
      .filter((candidate): candidate is string => candidate !== null)
      .filter((candidate) => fs.existsSync(candidate));
    for (const leftover of leftovers)
      process.stderr.write(
        `Ignoring ${leftover} beside an app installed in a system folder; starting on the normal profile\n`,
      );
  }
  if (qaQuarantineRequired(process.execPath, fs.existsSync)) {
    qaQuarantined = true;
    const roots = resolveQaQuarantineRoots(process.execPath, {
      mkdir: (path) => fs.mkdirSync(path, { recursive: true, mode: 0o700 }),
      // A private root for the case where the app was installed somewhere it cannot write, which is
      // what /Applications is for a standard user. Throwing here - as this branch used to - killed
      // the start before any window and read as "failed to start".
      mkdtemp: (prefix) => fs.mkdtempSync(prefix),
      tmpdir: () => os.tmpdir(),
      join: (...parts) => path.join(...parts),
    });
    if (roots === null) {
      // Classified as a QA copy but its own roots cannot be derived: fail closed rather than fall
      // through to the daily profile.
      process.stderr.write(
        "QA copy cannot place its own state; refusing to start on the daily profile\n",
      );
      require("electron").app.exit(1);
    } else {
      const { app } = require("electron") as typeof import("electron");
      if (roots.kind === "temp")
        process.stderr.write(
          `QA copy cannot write beside its bundle (${roots.reason}); using ${roots.userData}\n`,
        );
      app.setPath("userData", roots.userData);
      // T3CODE_HOME would otherwise default to the daily profile under the home directory.
      process.env.T3CODE_HOME = roots.home;
      // DesktopApp derives app data from the profile root and sets userData from it again, which
      // silently undid the line above: a quarantined launch ended up with Chromium on the daily
      // profile while its server ran on the temp home, and on 0.2.302 that combination quit within
      // seconds. Both roots now agree.
      process.env.AGENT_NATIVE_PROFILE_ROOT = roots.profileRoot;
      // Durable: the first relaunch clears the one-shot marker into a standing classification, so a
      // second, independent flagless launch also stays off the daily profile. A failed write must not
      // stop the start: this launch is already classified, the marker stays for the next one, and an
      // unguarded throw here left the process alive with no window at all (no dialog, no log line).
      try {
        markQaQuarantineTaken(
          process.execPath,
          (path, contents) => fs.writeFileSync(path, contents, { mode: 0o600 }),
          (path) => fs.rmSync(path, { force: true }),
          fs.existsSync,
        );
      } catch (error) {
        process.stderr.write(
          `QA copy could not record its classification beside the bundle (${error instanceof Error ? error.message : String(error)}); staying quarantined for this launch\n`,
        );
      }
    }
  }
}
if (process.versions.electron) {
  try {
    configureQaCdp({
      argv: process.argv,
      env: process.env,
      isolated,
      platform: os.platform(),
      execPath: process.execPath,
      realpathSync: fs.realpathSync,
      desktopSmoke,
      commandLine: require("electron").app.commandLine,
    });
  } catch (error) {
    if (desktopSmoke) inspector.close();
    throw error;
  }
}
const userHome = os.userInfo().homedir;
// Explicit operator opt-out survives the isolation scrub; never overridden.
// Both names: ours is what the app now documents, the pre-rename one is still honoured for existing setups.
const operatorUpdateSetting =
  process.env.AGENT_NATIVE_DISABLE_AUTO_UPDATE ?? process.env.T3CODE_DISABLE_AUTO_UPDATE;
// Strict isolated QA update acceptance: validate every precondition before any
// mkdir or env mutation, so a malformed request cannot touch the filesystem.
if (proofUpdate) {
  if (proofRootOption === undefined || profileOption === undefined)
    throw new Error("Proof update requires explicit proof root and profile");
  for (const required of [
    "--agent-native-background-proof",
    "--agent-native-proof-no-shortcut",
    "--use-mock-keychain",
  ])
    if (!process.argv.includes(required)) throw new Error("Proof update missing required flag");
  const profile = profileOption.slice("--agent-native-proof-profile=".length);
  const expectedBinary = path.join(
    userHome,
    "Applications",
    "QA",
    `update-${profile}`,
    "Agent-Native.app",
    "Contents",
    "MacOS",
    "Agent-Native",
  );
  let execRealpath: string;
  try {
    execRealpath = fs.realpathSync(process.execPath);
  } catch {
    throw new Error("Proof update binary must be the dedicated QA path");
  }
  if (process.execPath !== expectedBinary || execRealpath !== expectedBinary)
    throw new Error("Proof update binary must be the dedicated QA path");
  const expectedPlanRoot = path.join(userHome, "Applications", "QA", `update-${profile}`);
  if (proofRoot !== expectedPlanRoot) throw new Error("Proof update profile must match run root");
}
if (!desktopSmoke && !proofUpdate && profileOption !== undefined) {
  const overrides = process.env.AGENT_NATIVE_APP_URL_OVERRIDES;
  if (overrides !== undefined && overrides !== "") {
    try {
      parseAppUrlOverrides(overrides);
    } catch {
      invalidBootInput("Proof profile refuses invalid AGENT_NATIVE_APP_URL_OVERRIDES");
    }
    isolatedAppUrlOverrides = overrides;
  }
}
// Shipped launches keep the user's real HOME: macOS finds the login keychain through it.
if (isolated) {
  const profile = profileOption?.slice("--agent-native-proof-profile=".length) ?? "daily-driver";
  if (!/^[a-z0-9-]{1,48}$/.test(profile)) throw new Error("Invalid proof profile");
  const namespace = path.join(proofRoot ?? userHome, ".agent-native-desktop-proof");
  const home = path.join(namespace, profile);
  let tempDir = path.join(home, "tmp");
  if (desktopSmoke) {
    if (proofRoot === undefined)
      invalidBootInput("Desktop smoke requires its dedicated proof root");
    tempDir = path.join(proofRoot, "tmp");
    fs.mkdirSync(tempDir, { recursive: true, mode: 0o700 });
    if (fs.realpathSync(tempDir) !== tempDir)
      invalidBootInput("Desktop smoke temporary directory must be the dedicated non-symlink path");
  } else if (qaLauncher && os.platform() !== "darwin" && proofRoot !== undefined) {
    // Keep TMPDIR short: Chromium's SingletonSocket must fit Linux's 108-byte sun_path limit, and the
    // Windows installer moves the old app into TEMP, where its longest paths must stay under 260.
    tempDir = path.join(proofRoot, "tmp");
    fs.mkdirSync(tempDir, { recursive: true, mode: 0o700 });
    if (fs.realpathSync(tempDir) !== tempDir)
      invalidBootInput("QA launcher temporary directory must be the dedicated non-symlink path");
  }
  // Guard the namespace before creating anything, so a planted namespace
  // symlink cannot redirect profile creation into foreign real userdata.
  let namespaceRealpath: string | undefined;
  let namespaceLookupFailed = false;
  try {
    namespaceRealpath = fs.realpathSync(namespace);
  } catch (error) {
    if ((error as { code?: string } | null)?.code === "ENOENT") namespaceRealpath = undefined;
    else namespaceLookupFailed = true;
  }
  if (namespaceLookupFailed || (namespaceRealpath !== undefined && namespaceRealpath !== namespace))
    throw new Error("Proof namespace must be the dedicated non-symlink path");
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  if (fs.realpathSync(home) !== home)
    throw new Error("Proof home must be the dedicated non-symlink path");
  const windows = os.platform() === "win32";
  const allowed = ["PATH", "HOME", "LANG", "LC_ALL", "TZ"];
  // Chromium's network service needs SystemRoot to load the Windows socket providers.
  if (windows) allowed.push("SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT");
  if (desktopSmoke || qaLauncher) allowed.push("DISPLAY", "XAUTHORITY");
  // Only a validated QA launch may point the real updater at a loopback test feed. Smoke stays off.
  const mockUpdatePort = process.env.T3CODE_DESKTOP_MOCK_UPDATE_SERVER_PORT;
  const qaMockUpdates =
    qaLauncher &&
    process.env.T3CODE_DESKTOP_MOCK_UPDATES === "true" &&
    typeof mockUpdatePort === "string" &&
    /^[1-9]\d{0,4}$/.test(mockUpdatePort) &&
    Number(mockUpdatePort) <= 65535 &&
    (operatorUpdateSetting === undefined ||
      operatorUpdateSetting === "0" ||
      operatorUpdateSetting === "false");
  if (desktopSmoke) allowed.push("AGENT_NATIVE_MOD_CATALOG_GIT_DIR");
  if (qaMockUpdates) {
    allowed.push("T3CODE_DESKTOP_MOCK_UPDATES", "T3CODE_DESKTOP_MOCK_UPDATE_SERVER_PORT");
  }
  // Two proof profiles may share synthetic listings only inside their dedicated proof root.
  const teamDir = process.env.AGENT_NATIVE_TEAM_MODS_DIR;
  const actor = process.env.AGENT_NATIVE_TEAM_MODS_AS;
  if (
    !desktopSmoke &&
    !proofUpdate &&
    !process.argv.includes("--agent-native-verify") &&
    profileOption &&
    proofRoot &&
    teamDir === path.join(proofRoot, "team-mods") &&
    actor &&
    /^[a-z0-9._+-]+@example\.test(?:\|[^|\r\n]{1,80})?$/i.test(actor) &&
    fs.lstatSync(teamDir, { throwIfNoEntry: false })?.isDirectory()
  ) {
    allowed.push("AGENT_NATIVE_TEAM_MODS_DIR", "AGENT_NATIVE_TEAM_MODS_AS");
  }
  for (const key of Object.keys(process.env)) {
    if (!allowed.includes(windows ? key.toUpperCase() : key)) delete process.env[key];
  }
  if (windows) {
    const roaming = path.join(home, "AppData", "Roaming");
    const local = path.join(home, "AppData", "Local");
    fs.mkdirSync(roaming, { recursive: true });
    fs.mkdirSync(local, { recursive: true });
    Object.assign(process.env, {
      USERPROFILE: home,
      HOME: home,
      APPDATA: roaming,
      LOCALAPPDATA: local,
      TEMP: tempDir,
      TMP: tempDir,
    });
  }
  Object.assign(process.env, {
    AGENT_NATIVE_ISOLATED: "1",
    PATH: process.env.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin",
    AGENT_NATIVE_PROFILE_ROOT: home,
    T3CODE_HOME: path.join(home, ".t3-proof"),
    XDG_CONFIG_HOME: path.join(home, ".config"),
    XDG_DATA_HOME: path.join(home, ".local", "share"),
    XDG_CACHE_HOME: path.join(home, ".cache"),
    CLAUDE_CONFIG_DIR: path.join(home, ".claude"),
    CODEX_HOME: path.join(home, ".codex"),
    PI_CODING_AGENT_DIR: path.join(home, ".pi", "agent"),
    TMPDIR: tempDir,
  });
  if (isolatedAppUrlOverrides !== undefined)
    process.env.AGENT_NATIVE_APP_URL_OVERRIDES = isolatedAppUrlOverrides;
  if (desktopSmoke) process.env.AGENT_NATIVE_DESKTOP_SMOKE = "1";
  if (qaLauncher) process.env.AGENT_NATIVE_QA_LAUNCHER = "1";
  // Every directory above is pointed at by an env var the providers read. Creating them here means
  // a brand-new profile never starts with a provider that fails because its home is missing (the
  // Codex app server exits with "CODEX_HOME points to ... but that path does not exist").
  for (const directory of [
    tempDir,
    process.env.T3CODE_HOME,
    process.env.XDG_CONFIG_HOME,
    process.env.XDG_DATA_HOME,
    process.env.XDG_CACHE_HOME,
    process.env.CLAUDE_CONFIG_DIR,
    process.env.CODEX_HOME,
    process.env.PI_CODING_AGENT_DIR,
  ])
    if (typeof directory === "string" && directory.length > 0)
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  // Only a strictly validated QA update launch publishes its profile so the
  // source-side qaUpdater helper can re-validate and configure the cache.
  if (proofUpdate) process.env.AGENT_NATIVE_QA_UPDATE_PROFILE = profile;
  // The scrub above drops non-allowlisted keys (including any prior opt-out);
  // a QA-update launch must preserve an explicit operator opt-out untouched.
  if (proofUpdate && operatorUpdateSetting !== undefined) {
    process.env.AGENT_NATIVE_DISABLE_AUTO_UPDATE = operatorUpdateSetting;
  }
} else {
  delete process.env.AGENT_NATIVE_DESKTOP_SMOKE;
  delete process.env.AGENT_NATIVE_QA_LAUNCHER;
  if (qaQuarantined) delete process.env.AGENT_NATIVE_APP_URL_OVERRIDES;
  const shippedBaseDir = process.env.T3CODE_HOME ?? path.join(userHome, ".agent-native-desktop");
  process.env.T3CODE_HOME ??= shippedBaseDir;
  // First-launch provenance, captured before this launch writes any state: a
  // pre-existing base dir means the app has run before, so the OS login state is
  // authoritative and preserved (see app/FirstLaunchProvenance.ts).
  try {
    process.env.AGENT_NATIVE_BASE_DIR_PREEXISTING = fs.existsSync(shippedBaseDir)
      ? "true"
      : "false";
  } catch {
    process.env.AGENT_NATIVE_BASE_DIR_PREEXISTING = "unknown";
  }
}
// QA/proof and anything that failed to sample the base dir is never a real
// end-user first launch.
process.env.AGENT_NATIVE_BASE_DIR_PREEXISTING ??= "unknown";
process.env.AGENT_NATIVE_PROOF_MODE = "1";
// Shipped launches report usage to Agent-Native Analytics unless the user opts out
// (T3CODE_TELEMETRY_ENABLED=false, AGENT_NATIVE_TELEMETRY=0 or DO_NOT_TRACK=1); proof, smoke and installer-relaunched QA runs never do.
if (isolated || desktopSmoke || qaQuarantined) {
  Object.assign(process.env, { T3CODE_TELEMETRY_ENABLED: "false", DO_NOT_TRACK: "1" });
}
// Proof/verify/smoke/quarantined launches stay forced-disabled by default; normal shipped launches
// keep the real updater enabled. Explicit operator opt-out is always honored.
const qaMockUpdatesEnabled =
  qaLauncher &&
  process.env.T3CODE_DESKTOP_MOCK_UPDATES === "true" &&
  typeof process.env.T3CODE_DESKTOP_MOCK_UPDATE_SERVER_PORT === "string";
if (!proofUpdate && !qaMockUpdatesEnabled && (isolated || desktopSmoke || qaQuarantined))
  process.env.AGENT_NATIVE_DISABLE_AUTO_UPDATE = "1";
delete process.env.AGENT_NATIVE_BACKGROUND_PROOF;
if (isolated && process.argv.includes("--agent-native-background-proof")) {
  process.env.AGENT_NATIVE_BACKGROUND_PROOF = "1";
  const { app } = require("electron") as typeof import("electron");
  if (os.platform() === "darwin") app.setActivationPolicy("accessory");
  app.on("browser-window-created", (_event, window) => window.setFocusable(false));
}
if (qaLauncher) {
  // A QA launch never owns a system-wide shortcut: registration reports failure to every caller.
  const { globalShortcut } = require("electron") as typeof import("electron");
  if (globalShortcut) globalShortcut.register = () => false;
}
if (desktopSmoke) {
  const electronApp = require("electron").app;
  electronApp.commandLine.appendSwitch("proxy-server", "http://127.0.0.1:9");
  electronApp.commandLine.appendSwitch(
    "host-resolver-rules",
    "MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1 , EXCLUDE [::1]",
  );
  electronApp.commandLine.appendSwitch("use-mock-keychain");
} else if (isolated) {
  require("../../../agent-native/proof/mainHarness.ts").installMainHarness();
}
process.off("uncaughtException", failBoot);
require("./compileCache.cjs");
require("./main.cjs");
