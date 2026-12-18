// @effect-diagnostics nodeBuiltinImport:off -- Declarative launch manifest for pinned upstream coder/code-server.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { LocalWebManifest } from "../LocalWebManifest.ts";
import { codeServerDesignMods } from "./codeServerDesign.ts";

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

const command = "agentNative.askSelection";
const when = "editorHasSelection";
const extension = {
  name: "ask-selection",
  publisher: "agent-native",
  displayName: "Ask about selected code",
  version: "1.0.0",
  engines: { vscode: "^1.90.0" },
  main: "./extension.js",
  capabilities: { untrustedWorkspaces: { supported: true } },
  contributes: {
    commands: [{ command, title: "Ask about selected code", enablement: when }],
    menus: {
      "editor/context": [{ command, when, group: "9_cutcopypaste@4" }],
      commandPalette: [{ command, when }],
    },
  },
};

const extensionScript = `const vscode = require("vscode");
exports.activate = (context) => {
  context.subscriptions.push(vscode.commands.registerTextEditorCommand(
    "${command}", async (editor) => {
      const snippets = editor.selections
        .filter(selection => !selection.isEmpty)
        .map(selection => editor.document.getText(selection));
      if (!snippets.length) return;
      const file = require("path").basename(editor.document.fileName);
      const code = snippets.join("\\n");
      const tick = String.fromCharCode(96);
      const fence = tick.repeat((code.match(/\\x60+/g) || []).reduce((max, run) => Math.max(max, run.length), 2) + 1);
      try {
        await vscode.env.clipboard.writeText("In " + file + ":\\n\\n" + fence + "\\n" + code + "\\n" + fence + "\\n");
        vscode.window.setStatusBarMessage("Selection copied. Paste it in chat.", 2500);
      } catch {
        vscode.window.showErrorMessage("Could not copy the selection. Check clipboard access and try again.");
      }
    }
  ));
};
`;

async function writeExtensionFile(path: string, data: string) {
  const temporary = path + "." + NodeCrypto.randomUUID();
  await NodeFSP.writeFile(temporary, data, { flag: "wx", mode: 0o600 });
  await NodeFSP.rename(temporary, path);
}

// Code OSS caches contributions by the profile index. Deleting just the extension leaves a stale command.
export async function prepareAskSelection(profile: string, enabled: boolean) {
  const extensions = NodePath.join(profile, "extensions");
  const id = extension.publisher + "." + extension.name;
  const dir = NodePath.join(extensions, id);
  const index = NodePath.join(extensions, "extensions.json");
  const missing = (error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  };
  const installed = await NodeFSP.lstat(dir).catch(missing);
  if (!enabled && !installed) return;
  if (installed && !installed.isDirectory())
    throw new Error("Invalid Code OSS extension directory.");
  const raw = await NodeFSP.readFile(index, "utf8").catch(missing);
  const entries: unknown = raw && JSON.parse(raw);
  if (entries !== undefined && !Array.isArray(entries))
    throw new Error("Invalid Code OSS extension list.");
  if (enabled) {
    if (!installed) await NodeFSP.mkdir(dir, { mode: 0o700 });
    await writeExtensionFile(NodePath.join(dir, "extension.js"), extensionScript);
    await writeExtensionFile(NodePath.join(dir, "package.json"), JSON.stringify(extension));
  }
  // With no index, Code OSS discovers installed extensions itself on first launch.
  if (entries) {
    const next = entries.filter((entry) => entry.relativeLocation !== id);
    if (enabled)
      next.push({
        identifier: { id },
        version: extension.version,
        location: { $mid: 1, path: dir, scheme: "file" },
        relativeLocation: id,
      });
    if (JSON.stringify(next) !== JSON.stringify(entries)) {
      await writeExtensionFile(index, JSON.stringify(next));
    }
  }
  if (!enabled) {
    for (const file of ["package.json", "extension.js"]) {
      await NodeFSP.rm(NodePath.join(dir, file), { force: true });
    }
    await NodeFSP.rmdir(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOTEMPTY") throw error;
    });
  }
}

// Starter mod 2: Compact Focus Mode hides redundant embedded title chrome and adds Option+Shift+Z
// to toggle distractions off inside the Agent Native tab without modifying any user settings file.
const focusWorkbenchStyle = `
html.an-code-focus .part.activitybar,
html.an-code-focus .part.statusbar {
  opacity: 0.12;
  transition: opacity 150ms ease;
}
html.an-code-focus .part.activitybar:hover,
html.an-code-focus .part.statusbar:hover {
  opacity: 1;
}
.gettingStartedSlideCategories .gettingStartedCategory:has(a[href*="cdr.co"]) {
  display: none !important;
}
`;

const focusWorkbenchScript = `(() => {
  const key = "an.codeOss.focusWorkbench";
  const apply = (on) => {
    document.documentElement.classList.toggle("an-code-focus", on);
    try {
      window.localStorage.setItem(key, on ? "1" : "0");
    } catch {
      // Ignore storage failures in restricted contexts.
    }
  };
  try {
    if (window.localStorage.getItem(key) === "1") apply(true);
  } catch {
    // Ignore storage failures.
  }
  // Capture first so macOS Option+Shift+Z cannot insert a character into an active editor.
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.code !== "KeyZ" || !event.altKey || !event.shiftKey || event.metaKey || event.ctrlKey)
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      apply(!document.documentElement.classList.contains("an-code-focus"));
    },
    true,
  );
})();
`;

// Exact SHA-256 of upstream ci/build/code-server.sh (copied verbatim to bin/code-server by build-release.sh).
const launcherEntrySha256 = "0f2fff5dd3ad998e0259665be361cf0ac7ffa1aa0b0b10d2b2f50e0d32785212";

// Official coder/code-server v4.150.0 macOS standalone tarballs (MIT, immutable GitHub release with
// build-provenance attestations). Verified arm64 archive + bin/code-server digests (bundled lib/node
// is Apple hardened-runtime signed by TeamIdentifier=HX7739G8FX; the shell entry relies on pinned SHA-256).
export const codeServer: LocalWebManifest = {
  id: "code-server",
  name: "Code OSS",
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
      "Code OSS",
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
  },
  promptHint:
    "Code OSS is a browser-hosted VS Code workbench. Major shell regions use .monaco-workbench, .part.activitybar, .part.sidebar, .part.editor, .part.panel and .part.statusbar, and colors follow --vscode-* CSS custom properties. Keep shortcuts capture-safe so they never insert text into the active editor, and never alter files inside the open project folder.",
  mods: [
    {
      id: "ask-selection",
      name: "Ask about selected code",
      description:
        "Copy selected code and its file name for chat from the context menu or Command Palette.",
      prepare: prepareAskSelection,
    },
    {
      id: "focus-workbench",
      name: "Compact Focus Mode",
      description:
        "Press Option+Shift+Z to dim sidebar and status chrome inside the embedded IDE tab. Turning it off restores stock Code OSS.",
      style: focusWorkbenchStyle,
      script: focusWorkbenchScript,
    },
    ...codeServerDesignMods,
  ],
};
