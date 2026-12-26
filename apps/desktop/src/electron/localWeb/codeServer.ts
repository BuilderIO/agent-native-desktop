// oxlint-disable effecttsgo/node-builtin-import -- Declarative launch manifest for pinned upstream coder/code-server.
import { codeServerMods } from "../../../../../agent-native/upstream/packages/mods/desktop/localWeb/codeServerMods.ts";
export {
  prepareAskSelection,
  prepareRouteComments,
} from "../../../../../agent-native/upstream/packages/mods/desktop/localWeb/codeServerMods.ts";
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import type { LocalWebManifest } from "../LocalWebManifest.ts";

export const CODE_SERVER_VERSION = "4.150.0";
const releaseBase = `https://github.com/coder/code-server/releases/download/v${CODE_SERVER_VERSION}`;

// Real Open VSX gallery, explicitly configured so Microsoft's Visual Studio Marketplace is never used.
export const OPEN_VSX_GALLERY = {
  serviceUrl: "https://open-vsx.org/vscode/gallery",
  itemUrl: "https://open-vsx.org/vscode/item",
  extensionUrlTemplate: "https://open-vsx.org/vscode/gallery/{publisher}/{name}/latest",
  resourceUrlTemplate:
    "https://open-vsx.org/vscode/asset/{publisher}/{name}/{version}/Microsoft.VisualStudio.Code.WebResources/{path}",
  controlUrl: "",
  recommendationsUrl: "",
} as const;

export const CODE_SERVER_SESSION_COOKIE = "code-server-session";

// code-server treats a 64-hex HASHED_PASSWORD (without "$argon") as a SHA-256 digest and compares
// the session cookie against it directly, so the gateway authenticates without argon2 or a login page.
export function codeServerSessionHash(secret: string): string {
  return NodeCrypto.createHash("sha256").update(secret).digest("hex");
}

// Exact SHA-256 of upstream ci/build/code-server.sh (copied verbatim to bin/code-server by build-release.sh).
const launcherEntrySha256 = "0f2fff5dd3ad998e0259665be361cf0ac7ffa1aa0b0b10d2b2f50e0d32785212";

// Official coder/code-server v4.150.0 macOS standalone tarballs (MIT, immutable GitHub release with
// build-provenance attestations). Verified arm64 archive + bin/code-server digests (bundled lib/node
// is Apple hardened-runtime signed by TeamIdentifier=HX7739G8FX; the shell entry relies on pinned SHA-256).
export const codeServer: LocalWebManifest = {
  id: "code-server",
  name: "VS Code (OSS)",
  version: CODE_SERVER_VERSION,
  repo: "https://github.com/coder/code-server",
  license: "MIT",
  release: {
    arm64: {
      url: `${releaseBase}/code-server-${CODE_SERVER_VERSION}-macos-arm64.tar.gz`,
      bytes: 213_408_771,
      sha256: "5c2c2183b4d4f4e797d8335c5a3b530c1a0e7115aefaa8c8898240249ea792ac",
      extract: [`code-server-${CODE_SERVER_VERSION}-macos-arm64`],
      entry: `code-server-${CODE_SERVER_VERSION}-macos-arm64/bin/code-server`,
      entrySha256: launcherEntrySha256,
    },
    x64: {
      url: `${releaseBase}/code-server-${CODE_SERVER_VERSION}-macos-amd64.tar.gz`,
      bytes: 227_774_585,
      sha256: "ffd5e99fd5a053b371c9307b1b93de45bfade8bc23d838400c6748af79a5f598",
      extract: [`code-server-${CODE_SERVER_VERSION}-macos-amd64`],
      entry: `code-server-${CODE_SERVER_VERSION}-macos-amd64/bin/code-server`,
      entrySha256: launcherEntrySha256,
    },
  },
  run: {
    args: ({ socket, profile, project }) => [
      "--socket",
      socket,
      "--socket-mode",
      "0600",
      "--session-socket",
      NodePath.join(NodePath.dirname(socket), "ipc.sock"),
      "--auth",
      "password",
      "--user-data-dir",
      NodePath.join(profile, "user-data"),
      "--extensions-dir",
      NodePath.join(profile, "extensions"),
      "--config",
      NodePath.join(profile, "config", "config.yaml"),
      "--disable-telemetry",
      "--disable-update-check",
      "--disable-getting-started-override",
      "--disable-proxy",
      "--ignore-last-opened",
      "--app-name",
      "VS Code (OSS)",
      ...(project ? [project] : []),
    ],
    env: ({ secret }) => ({
      HASHED_PASSWORD: codeServerSessionHash(secret),
      EXTENSIONS_GALLERY: JSON.stringify(OPEN_VSX_GALLERY),
      PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
      DO_NOT_TRACK: "1",
    }),
    folders: ["user-data", "extensions", "config"],
    ready: "/healthz",
    upstreamHeaders: ({ secret }) => ({
      cookie: `${CODE_SERVER_SESSION_COOKIE}=${codeServerSessionHash(secret)}`,
    }),
    hiddenCookies: [CODE_SERVER_SESSION_COOKIE],
    startPath: ({ project }) => (project ? `/?folder=${encodeURIComponent(project)}` : "/"),
    websockets: true,
  },
  guest: {
    allowedReadOrigins: ["https://open-vsx.org"],
    blobUrls: true,
    allowBlobExport(name, mimeType) {
      return (
        /^[^/\\\p{Cc}\p{Bidi_Control}]+\.(?:txt|md|json|csv|ts|tsx|js|jsx|css|html|py|yaml|yml)$/iu.test(
          name,
        ) && /^(?:application\/(?:octet-stream|json|javascript)|text\/[a-z-]+)$/i.test(mimeType)
      );
    },
  },
  promptHint:
    "Code OSS is a browser-hosted VS Code workbench. Major shell regions use .monaco-workbench, .part.activitybar, .part.sidebar, .part.editor, .part.panel and .part.statusbar, and colors follow --vscode-* CSS custom properties. Keep shortcuts capture-safe so they never insert text into the active editor, and never alter files inside the open project folder.",
  mods: codeServerMods,
};
