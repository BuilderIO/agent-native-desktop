// Profile isolation runs before either bundled entry is loaded.
const path = require("node:path") as typeof import("node:path");
const fs = require("node:fs") as typeof import("node:fs");
const os = require("node:os") as typeof import("node:os");
const profileOption = process.argv.find((argument) =>
  argument.startsWith("--agent-native-proof-profile="),
);
const isolated = profileOption !== undefined || process.argv.includes("--agent-native-verify");
const userHome = os.userInfo().homedir;
// Shipped launches keep the user's real HOME: macOS finds the login keychain through it.
if (isolated) {
  const profile = profileOption?.split("=")[1] ?? "daily-driver";
  if (!/^[a-z0-9-]{1,48}$/.test(profile)) throw new Error("Invalid proof profile");
  const home = path.join(
    userHome,
    "Projects/builder/agent-native/framework/.tmp/replica-home/t3-runtime",
    profile,
  );
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  if (fs.realpathSync(home) !== home)
    throw new Error("Proof home must be the dedicated non-symlink path");
  for (const key of Object.keys(process.env)) {
    if (!["PATH", "LANG", "LC_ALL", "TZ"].includes(key)) delete process.env[key];
  }
  Object.assign(process.env, {
    AGENT_NATIVE_ISOLATED: "1",
    PATH:
      path.join(home, "..", "node-v26.12.1-darwin-arm64", "bin") + ":/usr/bin:/bin:/usr/sbin:/sbin",
    HOME: home,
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
