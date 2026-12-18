// @effect-diagnostics nodeBuiltinImport:off -- Declarative launch manifest for pinned upstream coder/code-server.
import * as NodeCrypto from "node:crypto";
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

// Starter mod 1: Option+Shift+A or the status bar button copies the active file name and selected
// code as a Markdown block ready to paste or send to a local @agent in Agent Native's side chat.
const askSelectionStyle = `
.an-code-ask-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0 8px;
  height: 22px;
  border: 0;
  border-radius: 3px;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.an-code-ask-btn:hover {
  background: rgba(128, 128, 128, 0.22);
}
.an-code-ask-toast {
  position: fixed;
  right: 16px;
  bottom: 32px;
  z-index: 9999;
  padding: 6px 10px;
  border-radius: 6px;
  background: rgba(24, 24, 27, 0.92);
  color: #f4f4f5;
  font: 500 12px/1.3 -apple-system, BlinkMacSystemFont, sans-serif;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.28);
  pointer-events: none;
}
`;

const askSelectionScript = `(() => {
  const showToast = (message) => {
    const existing = document.querySelector(".an-code-ask-toast");
    if (existing) existing.remove();
    const toast = document.createElement("div");
    toast.className = "an-code-ask-toast";
    toast.setAttribute("role", "status");
    toast.textContent = message;
    document.body.appendChild(toast);
    window.setTimeout(() => toast.remove(), 2200);
  };

  const activeFile = () => {
    const label = document.querySelector(".tab.active .label-name");
    if (label && label.textContent) return label.textContent.trim();
    const title = document.title.split(" - ")[0]?.trim();
    return title || "current file";
  };

  // The editor keeps its selection in its own model, not in the page, so ask it the way Cmd+C
  // does and read what it puts on the copy event. With nothing selected, copy would take the line.
  const editorSelection = () => {
    if (!document.activeElement?.closest(".monaco-editor")?.querySelector(".selected-text"))
      return "";
    let text = "";
    const read = (event) => {
      text = event.clipboardData?.getData("text/plain") ?? "";
    };
    window.addEventListener("copy", read);
    document.execCommand("copy");
    window.removeEventListener("copy", read);
    return text.trim();
  };

  const selectedCode = () => {
    const fromEditor = editorSelection();
    if (fromEditor) return fromEditor;
    const domSelection = window.getSelection()?.toString()?.trim();
    if (domSelection) return domSelection;
    const active = document.activeElement;
    if (active instanceof HTMLTextAreaElement && active.selectionStart !== active.selectionEnd) {
      return active.value.slice(active.selectionStart, active.selectionEnd).trim();
    }
    return "";
  };

  const copyPrompt = async () => {
    const file = activeFile();
    const snippet = selectedCode();
    const fence = String.fromCharCode(96).repeat(3);
    const text = snippet
      ? "In " + file + ":\\n\\n" + fence + "\\n" + snippet + "\\n" + fence + "\\n\\n"
      : "Regarding " + file + ": ";
    try {
      await navigator.clipboard.writeText(text);
      showToast(snippet ? "Copied selection for @Agent" : "Copied file context for @Agent");
    } catch {
      showToast("Select code and press Cmd+C to share with @Agent");
    }
  };

  const mountButton = () => {
    if (document.querySelector(".an-code-ask-btn")) return;
    const statusBar = document.querySelector(".part.statusbar .right-items");
    if (!statusBar) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "an-code-ask-btn";
    button.title = "Copy selection for Agent-Native (Option+Shift+A)";
    button.textContent = "Ask @Agent";
    // Keep focus in the editor so its selection can still be read on click.
    button.addEventListener("mousedown", (event) => event.preventDefault());
    button.addEventListener("click", () => void copyPrompt());
    statusBar.prepend(button);
  };

  // Capture first: the editor binds Option+Shift+A to block comment and would edit the file.
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.code !== "KeyA" || !event.altKey || !event.shiftKey || event.metaKey || event.ctrlKey)
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void copyPrompt();
    },
    true,
  );

  const observer = new MutationObserver(mountButton);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  mountButton();
})();
`;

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
      name: "Ask @Agent about selection",
      description:
        "Add a status-bar button and Option+Shift+A shortcut to copy the active file and selection for a local Agent-Native assistant.",
      style: askSelectionStyle,
      script: askSelectionScript,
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
