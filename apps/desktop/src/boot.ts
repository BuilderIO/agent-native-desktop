// Profile isolation runs before either bundled entry is loaded.
const path = require("node:path") as typeof import("node:path");
const fs = require("node:fs") as typeof import("node:fs");
const os = require("node:os") as typeof import("node:os");
// Fail closed on any malformed proof option before real userdata/home fallback.
for (const argument of process.argv) {
  if (!argument.startsWith("--agent-native-proof-")) continue;
  if (
    argument === "--agent-native-proof-no-shortcut" ||
    argument.startsWith("--agent-native-proof-root=") ||
    argument.startsWith("--agent-native-proof-profile=")
  )
    continue;
  throw new Error("Malformed proof option");
}
const profileOption = process.argv.find((argument) =>
  argument.startsWith("--agent-native-proof-profile="),
);
const proofRootPrefix = "--agent-native-proof-root=";
const proofRootOption = process.argv.find((argument) => argument.startsWith(proofRootPrefix));
if (process.argv.filter((argument) => argument.startsWith(proofRootPrefix)).length > 1)
  throw new Error("Duplicate proof root");
let proofRoot: string | undefined;
if (proofRootOption !== undefined) {
  proofRoot = proofRootOption.slice(proofRootPrefix.length);
  if (
    proofRoot.length === 0 ||
    !path.isAbsolute(proofRoot) ||
    path.normalize(proofRoot) !== proofRoot ||
    (proofRoot.length > 1 && proofRoot.endsWith(path.sep))
  )
    throw new Error("Invalid proof root");
  let canonicalRoot: string;
  try {
    canonicalRoot = fs.realpathSync(proofRoot);
  } catch {
    throw new Error("Proof root must be an existing non-symlink path");
  }
  if (canonicalRoot !== proofRoot)
    throw new Error("Proof root must be an existing non-symlink path");
}
const isolated =
  profileOption !== undefined ||
  proofRootOption !== undefined ||
  process.argv.includes("--agent-native-verify");
const userHome = os.userInfo().homedir;
// Shipped launches keep the user's real HOME: macOS finds the login keychain through it.
if (isolated) {
  const profile = profileOption?.slice("--agent-native-proof-profile=".length) ?? "daily-driver";
  if (!/^[a-z0-9-]{1,48}$/.test(profile)) throw new Error("Invalid proof profile");
  const namespace = path.join(proofRoot ?? userHome, ".agent-native-desktop-proof");
  const home = path.join(namespace, profile);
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
  for (const key of Object.keys(process.env)) {
    if (!["PATH", "HOME", "LANG", "LC_ALL", "TZ"].includes(key)) delete process.env[key];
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
    TMPDIR: path.join(home, "tmp"),
  });
  fs.mkdirSync(path.join(home, "tmp"), { recursive: true, mode: 0o700 });
} else {
  process.env.T3CODE_HOME ??= path.join(userHome, ".agent-native-desktop");
}
Object.assign(process.env, {
  AGENT_NATIVE_PROOF_MODE: "1",
  T3CODE_DISABLE_AUTO_UPDATE: "1",
  T3CODE_TELEMETRY_ENABLED: "false",
  DO_NOT_TRACK: "1",
});
if (isolated) require("../../../agent-native/proof/mainHarness.ts").installMainHarness();
require("./compileCache.cjs");
require("./main.cjs");
