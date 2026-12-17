// @effect-diagnostics nodeBuiltinImport:off -- Declarative local web manifest for pinned upstream openclaw/openclaw Control UI.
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

// Starter mod 1: Prompt Preflight & Action Guard (Option+Shift+P).
// Shows draft token estimates, highlights risky live-action phrasing before send, and offers
// one-click AI prompt scaffolds without ever triggering a model turn automatically.
const promptPreflightStyle = `
.an-oc-preflight {
  position: fixed;
  right: 16px;
  top: 96px;
  z-index: 9998;
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-width: 340px;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid color-mix(in srgb, currentColor 18%, transparent);
  background: color-mix(in srgb, Canvas 94%, transparent);
  color: CanvasText;
  font: 500 12px/1.35 -apple-system, BlinkMacSystemFont, sans-serif;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.16);
  backdrop-filter: blur(10px);
}
.an-oc-preflight[data-collapsed="true"] .an-oc-preflight-body {
  display: none;
}
.an-oc-preflight-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.an-oc-preflight-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-weight: 600;
}
.an-oc-preflight-risk {
  padding: 2px 6px;
  border-radius: 999px;
  background: rgba(217, 119, 6, 0.18);
  color: #b45309;
  font-size: 11px;
}
@media (prefers-color-scheme: dark) {
  .an-oc-preflight-risk {
    color: #fbbf24;
  }
}
.an-oc-preflight-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.an-oc-preflight-btn {
  padding: 3px 7px;
  border-radius: 6px;
  border: 1px solid color-mix(in srgb, currentColor 20%, transparent);
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.an-oc-preflight-btn:hover {
  background: color-mix(in srgb, currentColor 10%, transparent);
}
`;

export const promptPreflightScript = `(() => {
  const RISK_PATTERNS = [
    { label: "destructive shell", pattern: /\\b(rm\\s+-rf|sudo\\b|mkfs\\b|dd\\s+if=)/i },
    { label: "force git", pattern: /\\bgit\\s+(push\\s+--force|reset\\s+--hard|clean\\s+-fd)/i },
    { label: "external send", pattern: /\\b(send\\s+(an?\\s+)?email|post\\s+to\\s+slack|tweet|publish\\s+to\\s+npm)/i },
    { label: "secret exposure", pattern: /\\b(print|echo|dump|share)\\b.{0,24}\\b(api\\s*key|token|password|secret)\\b/i },
  ];
  const SCAFFOLDS = [
    { label: "Plan first", prefix: "Before making any changes, outline a short plan and list files or tools you would touch. Stop for my confirmation.\\n\\n" },
    { label: "Read-only", prefix: "Read-only analysis only: inspect and explain without editing files or running side-effecting actions.\\n\\n" },
    { label: "Minimal diff", prefix: "Keep changes minimal, reversible, and focused strictly on the root cause.\\n\\n" },
  ];

  const findComposer = () => {
    const active = document.activeElement;
    if (active && (active.tagName === "TEXTAREA" || active.isContentEditable)) return active;
    const fields = Array.from(document.querySelectorAll('textarea, [contenteditable="true"]'));
    return fields.find((el) => el.offsetParent !== null && !el.disabled && !el.readOnly) || fields[0] || null;
  };

  const readText = (el) => {
    if (!el) return "";
    return el.tagName === "TEXTAREA" ? String(el.value || "") : String(el.textContent || "");
  };

  const writeText = (el, next) => {
    if (!el) return;
    if (el.tagName === "TEXTAREA") {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      if (setter) setter.call(el, next);
      else el.value = next;
    } else {
      el.textContent = next;
    }
    el.dispatchEvent(new Event("input", { bubbles: true }));
    if (typeof el.focus === "function") el.focus();
  };

  const panel = document.createElement("aside");
  panel.className = "an-oc-preflight";
  panel.setAttribute("aria-label", "Prompt Preflight");
  panel.dataset.collapsed = "false";

  const head = document.createElement("div");
  head.className = "an-oc-preflight-head";
  const badge = document.createElement("span");
  badge.className = "an-oc-preflight-badge";
  badge.textContent = "Preflight · ~0 tok";
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "an-oc-preflight-btn";
  toggle.textContent = "Hide";
  toggle.title = "Toggle Prompt Preflight (Option+Shift+P)";

  const body = document.createElement("div");
  body.className = "an-oc-preflight-body";
  const riskLine = document.createElement("div");
  riskLine.className = "an-oc-preflight-risk";
  riskLine.style.display = "none";
  const actions = document.createElement("div");
  actions.className = "an-oc-preflight-actions";

  for (const item of SCAFFOLDS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "an-oc-preflight-btn";
    btn.textContent = item.label;
    btn.addEventListener("click", () => {
      const el = findComposer();
      if (!el) return;
      const current = readText(el);
      if (!current.startsWith(item.prefix)) writeText(el, item.prefix + current);
      refresh();
    });
    actions.appendChild(btn);
  }

  const NARROW_WIDTH = 960;
  const isNarrow = () =>
    typeof window !== "undefined" &&
    typeof window.innerWidth === "number" &&
    window.innerWidth > 0 &&
    window.innerWidth <= NARROW_WIDTH;
  let userToggled = false;
  const setCollapsed = (collapsed) => {
    panel.dataset.collapsed = collapsed ? "true" : "false";
    toggle.textContent = collapsed ? "Show" : "Hide";
  };
  setCollapsed(isNarrow());
  toggle.addEventListener("click", () => {
    userToggled = true;
    setCollapsed(panel.dataset.collapsed !== "true");
  });
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("resize", () => {
      if (!userToggled) setCollapsed(isNarrow());
    });
  }

  head.appendChild(badge);
  head.appendChild(toggle);
  body.appendChild(riskLine);
  body.appendChild(actions);
  panel.appendChild(head);
  panel.appendChild(body);

  const refresh = () => {
    const text = readText(findComposer());
    const tokens = text.trim() ? Math.ceil(text.length / 4) : 0;
    badge.textContent = "Preflight · ~" + tokens + " tok";
    const hits = RISK_PATTERNS.filter((entry) => entry.pattern.test(text)).map((entry) => entry.label);
    if (hits.length) {
      riskLine.textContent = "Check before send: " + hits.join(", ");
      riskLine.style.display = "block";
    } else {
      riskLine.textContent = "";
      riskLine.style.display = "none";
    }
  };

  // Settings pages have no composer, so the panel stays out of their way there.
  const place = () => {
    const visible = Array.from(document.querySelectorAll('textarea, [contenteditable="true"]')).some(
      (el) => el.offsetParent !== null && !panel.contains?.(el),
    );
    const display = visible ? "" : "none";
    if (panel.style.display !== display) panel.style.display = display;
  };

  const mount = () => {
    if (!panel.isConnected && document.body) document.body.appendChild(panel);
    refresh();
    place();
    if (typeof MutationObserver === "function" && document.body)
      new MutationObserver(place).observe(document.body, { childList: true, subtree: true });
  };

  document.addEventListener("input", refresh, true);
  document.addEventListener("focusin", refresh, true);
  document.addEventListener("keydown", (event) => {
    if (event.code !== "KeyP" || !event.altKey || !event.shiftKey || event.metaKey || event.ctrlKey)
      return;
    event.preventDefault();
    userToggled = true;
    setCollapsed(panel.dataset.collapsed !== "true");
  });
  document.addEventListener("DOMContentLoaded", mount);
  if (document.readyState !== "loading") mount();
})();
`;

// Starter mod 2: Redacted Session Brief (Option+Shift+E).
// Extracts visible OpenClaw conversation turns into a redacted Markdown brief ready to paste
// into another Agent Native workspace or thread, with zero network calls or state edits.
const sessionBriefStyle = `
.an-oc-brief-btn {
  position: fixed;
  top: 56px;
  right: 16px;
  z-index: 9998;
  padding: 5px 10px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, currentColor 20%, transparent);
  background: color-mix(in srgb, Canvas 92%, transparent);
  color: CanvasText;
  font: 500 12px/1.3 -apple-system, BlinkMacSystemFont, sans-serif;
  cursor: pointer;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.14);
}
.an-oc-brief-btn:hover {
  background: color-mix(in srgb, Canvas 84%, currentColor 8%);
}
`;

export const sessionBriefScript = `(() => {
  const SECRET_PATTERNS = [
    /\\b(sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{12,})\\b/g,
    /(Bearer\\s+)[A-Za-z0-9._~+/-]{12,}=*/gi,
    /([?#&](?:token|api_key|key|secret)=)[^&#\\s]+/gi,
  ];

  const redact = (value) => {
    let out = String(value || "");
    out = out.replace(SECRET_PATTERNS[0], "[REDACTED]");
    out = out.replace(SECRET_PATTERNS[1], "$1[REDACTED]");
    out = out.replace(SECRET_PATTERNS[2], "$1[REDACTED]");
    return out;
  };

  // Control UI groups each turn in .chat-group and names the speaker in its classes. Only the
  // message text is read, so sidebar, composer and footer chrome stay out of the brief.
  const collectTurns = () => {
    const lines = [];
    for (const group of Array.from(document.querySelectorAll(".chat-group"))) {
      const text = Array.from(group.querySelectorAll(".chat-text"))
        .map((part) => (part.textContent || "").trim())
        .filter(Boolean)
        .join("\\n\\n");
      if (!text) continue;
      const role = ["user", "assistant", "tool"].find((name) => group.classList.contains(name));
      lines.push("### " + (role || "entry") + "\\n\\n" + redact(text));
    }
    const title = redact(document.title || "OpenClaw Session");
    return "# " + title + " - Session Brief\\n\\n" + (lines.join("\\n\\n") || "_No visible turns yet._") + "\\n";
  };

  const button = document.createElement("button");
  button.type = "button";
  button.className = "an-oc-brief-btn";
  button.textContent = "Copy Brief";
  button.title = "Copy redacted Markdown session brief (Option+Shift+E)";

  const flash = (label) => {
    button.textContent = label;
    setTimeout(() => {
      button.textContent = "Copy Brief";
    }, 1800);
  };

  // The app tab denies clipboard permission and blocks downloads, so fall back to the copy
  // command, which needs only the click or key press, and report success only when it ran.
  const copyBySelection = (text) => {
    const previous = document.activeElement;
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    try {
      area.select();
      return document.execCommand("copy");
    } catch {
      return false;
    } finally {
      area.remove();
      previous?.focus?.();
    }
  };

  const exportBrief = async () => {
    const markdown = collectTurns();
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(markdown);
        flash("Brief copied");
        return;
      }
    } catch {
      // Permission refused: use the copy command below.
    }
    flash(copyBySelection(markdown) ? "Brief copied" : "Copy unavailable");
  };

  button.addEventListener("click", () => {
    void exportBrief();
  });

  // Offer the brief only where there are turns to copy.
  const place = () => {
    const display = document.querySelectorAll(".chat-group").length ? "" : "none";
    if (button.style.display !== display) button.style.display = display;
  };

  const mount = () => {
    if (!button.isConnected && document.body) document.body.appendChild(button);
    place();
    if (typeof MutationObserver === "function" && document.body)
      new MutationObserver(place).observe(document.body, { childList: true, subtree: true });
  };

  document.addEventListener("keydown", (event) => {
    if (event.code !== "KeyE" || !event.altKey || !event.shiftKey || event.metaKey || event.ctrlKey)
      return;
    event.preventDefault();
    void exportBrief();
  });
  document.addEventListener("DOMContentLoaded", mount);
  if (document.readyState !== "loading") mount();
})();
`;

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
  },
  promptHint: openclawEditHint,
  mods: [
    {
      id: "prompt-preflight",
      name: "Prompt Preflight & Action Guard",
      description:
        "Show live token estimates, flag high-impact actions before sending, and insert plan-first or read-only prompt scaffolds (Option+Shift+P).",
      style: promptPreflightStyle,
      script: promptPreflightScript,
    },
    {
      id: "session-brief-export",
      name: "Redacted Session Brief",
      description:
        "Copy visible turns as a secret-redacted Markdown brief for handing off to another Agent Native workspace (Option+Shift+E).",
      style: sessionBriefStyle,
      script: sessionBriefScript,
    },
  ],
};
