// oxlint-disable effecttsgo/node-builtin-import -- Declarative local web manifest for pinned upstream openclaw/openclaw Control UI.
import { openclawMods } from "../../../../../agent-native/upstream/packages/mods/desktop/localWeb/openclawMods.ts";
export {
  promptPreflightScript,
  sessionBriefScript,
} from "../../../../../agent-native/upstream/packages/mods/desktop/localWeb/openclawMods.ts";
import * as NodePath from "node:path";
import type { LocalWebManifest } from "../LocalWebManifest.ts";

export const OPENCLAW_VERSION = "2026.12.13";
const releaseBase = `https://github.com/openclaw/openclaw/releases/download/v${OPENCLAW_VERSION}`;
const runtimePrefix = "OpenClaw.app/Contents/Resources/runtime";

// The OpenClaw Foundation's Apple team, which signs the bundled Bun in both release archives.
const OPENCLAW_TEAM_ID = "FWJYW4S8P8";

// Written once before first launch so OpenClaw stays strictly local with cron, mDNS and
// hooks, hosted model catalog refresh and startup update checks disabled, and never touches the user's global ~/.openclaw directory.
export const privateOpenClawConfig = `${JSON.stringify(
  {
    gateway: {
      mode: "local",
      bind: "loopback",
      auth: { mode: "token" },
      controlUi: { enabled: true },
    },
    cron: { enabled: false },
    hooks: { enabled: false, internal: { enabled: false } },
    models: { catalogRefresh: { enabled: false } },
    discovery: { mdns: { mode: "off" } },
    update: { checkOnStart: false },
  },
  null,
  2,
)}\n`;

export const openclawEditHint =
  "OpenClaw Control UI is a SolidJS single-page app served from the local gateway. " +
  "Prefer semantic roles, ARIA labels, textarea/contenteditable elements and CSS variables " +
  "over generated class names, and never alter gateway WebSocket auth or stored session state.";

// Official openclaw/openclaw v2026.12.13 macOS release archives (MIT). Only the self-contained
// private runtime (bundled Bun, libsqlite3, openclaw.mjs and Control UI dist) is extracted.
export const openclaw: LocalWebManifest = {
  id: "openclaw",
  name: "OpenClaw",
  version: OPENCLAW_VERSION,
  repo: "https://github.com/openclaw/openclaw",
  license: "MIT",
  release: {
    arm64: {
      url: `${releaseBase}/OpenClaw-${OPENCLAW_VERSION}-arm64.zip`,
      bytes: 391_415_819,
      sha256: "d242acb3613fa1f1867f0f3c38464e85f4cef56098962632f2de3830846d9b50",
      extract: [runtimePrefix],
      entry: `${runtimePrefix}/bin/bun`,
      entrySha256: "cfa5cbd6dd27c338a915fd5db826c66546f53586e1b3ca29e1a054806c5eb24d",
      teamId: OPENCLAW_TEAM_ID,
    },
    x64: {
      url: `${releaseBase}/OpenClaw-${OPENCLAW_VERSION}-x86_64.zip`,
      bytes: 407_137_489,
      sha256: "a93dbe8123a01a2b5fb651380d86bcbcd33da00db77caa6e6251319c34d379f8",
      extract: [runtimePrefix],
      entry: `${runtimePrefix}/bin/bun`,
      entrySha256: "0f25d5726ade6f8ff603be39565910bc67fdf8a64b12d0616b2e6eb4e7214f6e",
      teamId: OPENCLAW_TEAM_ID,
    },
  },
  run: {
    transport: "loopback",
    args: ({ port, runtime }) => [
      // The release ships its whole dependency tree, so Bun must never fetch a missing package.
      "--no-install",
      NodePath.join(runtime, runtimePrefix, "lib", "node_modules", "openclaw", "openclaw.mjs"),
      "gateway",
      "run",
      "--bind",
      "loopback",
      "--port",
      String(port),
      "--auth",
      "token",
      "--tailscale",
      "off",
    ],
    env: ({ profile, secret, runtime }) => ({
      OPENCLAW_STATE_DIR: NodePath.join(profile, "state"),
      OPENCLAW_CONFIG_PATH: NodePath.join(profile, "config", "openclaw.json"),
      OPENCLAW_SQLITE_LIBRARY: NodePath.join(runtime, runtimePrefix, "lib", "libsqlite3.dylib"),
      OPENCLAW_GATEWAY_TOKEN: secret,
      OPENCLAW_NO_RESPAWN: "1",
      OPENCLAW_SKIP_CHANNELS: "1",
      OPENCLAW_SKIP_CRON: "1",
      OPENCLAW_DISABLE_CRON_HOST_EXECUTION: "1",
      OPENCLAW_DISABLE_BONJOUR: "1",
      OPENCLAW_NO_AUTO_UPDATE: "1",
      DO_NOT_TRACK: "1",
    }),
    folders: ["state", "config"],
    files: () => ({ "config/openclaw.json": privateOpenClawConfig }),
    ready: "/__openclaw__/control-ui-config.json",
    readyHeaders: ({ secret }) => ({ authorization: `Bearer ${secret}` }),
    // No upstreamHeaders: the Control UI signs its own requests with the launch token from the
    // start path, and a second credential added here makes OpenClaw reject them as conflicting.
    startPath: ({ secret }) => `/#token=${encodeURIComponent(secret)}`,
    websockets: true,
  },
  guest: {
    blobUrls: true,
    saveExtensions: ["pdf", "txt", "md", "csv", "png", "jpg", "jpeg"],
  },
  promptHint: openclawEditHint,
  mods: openclawMods,
};
