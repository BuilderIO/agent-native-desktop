// @effect-diagnostics nodeBuiltinImport:off -- Offline unit tests for the pinned OpenClaw local web manifest and starter mods.
import * as NodeVM from "node:vm";
import { describe, expect, it } from "vite-plus/test";
import { isLocalWebEditable, isLocalWebId } from "@t3tools/shared/localWebApps";
import {
  OPENCLAW_VERSION,
  openclaw,
  openclawEditHint,
  privateOpenClawConfig,
  promptPreflightScript,
  sessionBriefScript,
} from "./openclaw.ts";

const context = {
  socket: "",
  port: 54321,
  profile: "/private/profile/openclaw",
  runtime: "/private/runtime/2026.12.13",
  secret: "per-launch-secret-token",
};

describe("openclaw manifest", () => {
  it("pins official MIT openclaw/openclaw macOS releases and extracts only the private runtime", () => {
    expect(openclaw.id).toBe("openclaw");
    expect(openclaw.name).toBe("OpenClaw");
    expect(openclaw.version).toBe(OPENCLAW_VERSION);
    expect(openclaw.repo).toBe("https://github.com/openclaw/openclaw");
    expect(openclaw.license).toBe("MIT");
    for (const arch of ["arm64", "x64"] as const) {
      const release = openclaw.release[arch]!;
      const suffix = arch === "x64" ? "x86_64" : "arm64";
      expect(release.url).toBe(
        `https://github.com/openclaw/openclaw/releases/download/v${OPENCLAW_VERSION}/OpenClaw-${OPENCLAW_VERSION}-${suffix}.zip`,
      );
      expect(release.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(release.entrySha256).toMatch(/^[a-f0-9]{64}$/);
      expect(release.entrySha256).not.toMatch(/^0+$/);
      expect(release.teamId).toBe("FWJYW4S8P8");
      expect(release.extract).toEqual(["OpenClaw.app/Contents/Resources/runtime"]);
      expect(release.entry).toBe("OpenClaw.app/Contents/Resources/runtime/bin/bun");
    }
  });

  it("isolates profile state, disables channels/cron/bonjour, and keeps secrets out of CLI args", () => {
    expect(openclaw.run.transport).toBe("loopback");
    const args = openclaw.run.args(context);
    expect(args[0]).toBe("--no-install");
    expect(args[1]).toBe(
      "/private/runtime/2026.12.13/OpenClaw.app/Contents/Resources/runtime/lib/node_modules/openclaw/openclaw.mjs",
    );
    expect(args).toContain("gateway");
    expect(args).toContain("run");
    expect(args[args.indexOf("--bind") + 1]).toBe("loopback");
    expect(args[args.indexOf("--port") + 1]).toBe("54321");
    expect(args[args.indexOf("--auth") + 1]).toBe("token");
    expect(args[args.indexOf("--tailscale") + 1]).toBe("off");
    expect(args.join(" ")).not.toContain(context.secret);

    const env = openclaw.run.env?.(context);
    expect(env).toEqual({
      OPENCLAW_STATE_DIR: "/private/profile/openclaw/state",
      OPENCLAW_CONFIG_PATH: "/private/profile/openclaw/config/openclaw.json",
      OPENCLAW_SQLITE_LIBRARY:
        "/private/runtime/2026.12.13/OpenClaw.app/Contents/Resources/runtime/lib/libsqlite3.dylib",
      OPENCLAW_GATEWAY_TOKEN: context.secret,
      OPENCLAW_NO_RESPAWN: "1",
      OPENCLAW_SKIP_CHANNELS: "1",
      OPENCLAW_SKIP_CRON: "1",
      OPENCLAW_DISABLE_CRON_HOST_EXECUTION: "1",
      OPENCLAW_DISABLE_BONJOUR: "1",
      OPENCLAW_NO_AUTO_UPDATE: "1",
      DO_NOT_TRACK: "1",
    });
    expect(openclaw.run.folders).toEqual(["state", "config"]);
    expect(openclaw.run.ready).toBe("/__openclaw__/control-ui-config.json");
    expect(openclaw.run.readyHeaders?.(context)).toEqual({
      authorization: `Bearer ${context.secret}`,
    });
    expect(openclaw.run.upstreamHeaders).toBeUndefined();
    expect(openclaw.run.websockets).toBe(true);
    expect(openclaw.run.startPath?.(context)).toBe(`/#token=${encodeURIComponent(context.secret)}`);
    expect(openclaw.guest).toEqual({ blobUrls: true });
    expect(openclaw.promptHint).toBe(openclawEditHint);
    expect(isLocalWebId(openclaw.id)).toBe(true);
    expect(isLocalWebEditable(openclaw.id)).toBe(false);
  });

  it("seeds a strictly local first-launch config with cron, mDNS and update checks off", () => {
    const files = openclaw.run.files?.(context);
    expect(Object.keys(files ?? {})).toEqual(["config/openclaw.json"]);
    expect(files?.["config/openclaw.json"]).toBe(privateOpenClawConfig);
    const parsed = JSON.parse(privateOpenClawConfig);
    expect(parsed).toEqual({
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
    });
  });

  it("ships two additive, network-free, syntax-valid starter mods", () => {
    expect(openclaw.mods?.map((mod) => mod.id)).toEqual([
      "prompt-preflight",
      "session-brief-export",
    ]);
    for (const mod of openclaw.mods ?? []) {
      expect(mod.id).toMatch(/^[a-z0-9-]+$/);
      expect(mod.style).toBeTruthy();
      expect(mod.script).toBeTruthy();
      expect(mod.script).not.toMatch(/https?:\/\/|fetch\(|XMLHttpRequest|WebSocket|innerHTML/);
      expect(() => new NodeVM.Script(mod.script!)).not.toThrow();
    }
  });
});

interface FakeNode {
  tagName: string;
  className: string;
  type?: string;
  title?: string;
  textContent: string;
  value?: string;
  disabled?: boolean;
  readOnly?: boolean;
  offsetParent?: object | null;
  isContentEditable?: boolean;
  isConnected: boolean;
  dataset: Record<string, string>;
  style: Record<string, string>;
  attrs: Record<string, string>;
  children: FakeNode[];
  listeners: Record<string, Array<(event: unknown) => void>>;
  setAttribute: (name: string, value: string) => void;
  getAttribute: (name: string) => string | undefined;
  appendChild: (child: FakeNode) => FakeNode;
  addEventListener: (name: string, fn: (event: unknown) => void) => void;
  dispatchEvent: (event: { type: string }) => void;
  focus: () => void;
  click: () => void;
}

function makeNode(tag: string, text = "", attrs: Record<string, string> = {}): FakeNode {
  const node: FakeNode = {
    tagName: tag.toUpperCase(),
    className: "",
    textContent: text,
    isConnected: false,
    dataset: {},
    style: {},
    attrs: { ...attrs },
    children: [],
    listeners: {},
    setAttribute(name, value) {
      this.attrs[name] = value;
    },
    getAttribute(name) {
      return this.attrs[name];
    },
    appendChild(child) {
      child.isConnected = true;
      this.children.push(child);
      return child;
    },
    addEventListener(name, fn) {
      (this.listeners[name] ??= []).push(fn);
    },
    dispatchEvent(event) {
      for (const fn of this.listeners[event.type] ?? []) fn(event);
    },
    focus() {},
    click() {
      this.dispatchEvent({ type: "click" });
    },
  };
  return node;
}

function findByClass(root: FakeNode, className: string): FakeNode[] {
  const out: FakeNode[] = [];
  if (root.className === className) out.push(root);
  for (const child of root.children) out.push(...findByClass(child, className));
  return out;
}

describe("openclaw starter mods", () => {
  it("estimates tokens, flags risky cues, and inserts prompt scaffolds without auto-sending", () => {
    const body = makeNode("body");
    const composer = makeNode("textarea");
    composer.value = "Please run rm -rf /tmp/demo and send email to team";
    composer.offsetParent = {};
    const docListeners: Record<string, Array<(event: unknown) => void>> = {};
    const document = {
      readyState: "complete",
      activeElement: composer,
      body,
      createElement: (tag: string) => makeNode(tag),
      querySelectorAll: () => [composer],
      addEventListener: (name: string, fn: (event: unknown) => void) => {
        (docListeners[name] ??= []).push(fn);
      },
    };
    const HTMLTextAreaElement = { prototype: {} as Record<string, unknown> };
    Object.defineProperty(HTMLTextAreaElement.prototype, "value", {
      set(this: FakeNode, next: string) {
        this.value = next;
      },
      configurable: true,
    });

    NodeVM.runInNewContext(promptPreflightScript, {
      document,
      HTMLTextAreaElement,
      Event: class {
        type: string;
        constructor(type: string) {
          this.type = type;
        }
      },
      Array,
      Object,
      Math,
      String,
    });

    const badge = findByClass(body, "an-oc-preflight-badge")[0]!;
    const risk = findByClass(body, "an-oc-preflight-risk")[0]!;
    expect(badge.textContent).toContain("Preflight · ~13 tok");
    expect(risk.style.display).toBe("block");
    expect(risk.textContent).toContain("destructive shell");
    expect(risk.textContent).toContain("external send");

    const planBtn = findByClass(body, "an-oc-preflight-btn").find(
      (btn) => btn.textContent === "Plan first",
    )!;
    planBtn.click();
    expect(composer.value).toMatch(/^Before making any changes, outline a short plan/);
  });

  it("collapses Prompt Preflight by default on narrow windows so it does not obscure chat", () => {
    const runAtWidth = (innerWidth: number) => {
      const resizeListeners: Array<() => void> = [];
      const viewport = {
        innerWidth,
        addEventListener(type: string, listener: () => void) {
          if (type === "resize") resizeListeners.push(listener);
        },
      };
      const body = makeNode("body");
      const composer = makeNode("textarea");
      composer.value = "";
      composer.offsetParent = {};
      const document = {
        readyState: "complete",
        activeElement: composer,
        body,
        createElement: (tag: string) => makeNode(tag),
        querySelectorAll: () => [composer],
        addEventListener: () => {},
      };
      NodeVM.runInNewContext(promptPreflightScript, {
        document,
        window: viewport,
        HTMLTextAreaElement: { prototype: {} },
        Event: class {
          type: string;
          constructor(type: string) {
            this.type = type;
          }
        },
        Array,
        Object,
        Math,
        String,
      });
      const panel = findByClass(body, "an-oc-preflight")[0]!;
      const toggle = findByClass(body, "an-oc-preflight-btn")[0]!;
      return {
        panel,
        toggle,
        resize(width: number) {
          viewport.innerWidth = width;
          for (const listener of resizeListeners) listener();
        },
      };
    };

    const narrow = runAtWidth(820);
    expect(narrow.panel.dataset.collapsed).toBe("true");
    expect(narrow.toggle.textContent).toBe("Show");
    narrow.toggle.click();
    expect(narrow.panel.dataset.collapsed).toBe("false");
    expect(narrow.toggle.textContent).toBe("Hide");
    narrow.resize(1280);
    narrow.resize(820);
    expect(narrow.panel.dataset.collapsed).toBe("false");

    const wide = runAtWidth(1280);
    expect(wide.panel.dataset.collapsed).toBe("false");
    expect(wide.toggle.textContent).toBe("Hide");
    wide.resize(960);
    expect(wide.panel.dataset.collapsed).toBe("true");
    wide.resize(961);
    expect(wide.panel.dataset.collapsed).toBe("false");
    wide.toggle.click();
    wide.resize(820);
    wide.resize(1280);
    expect(wide.panel.dataset.collapsed).toBe("true");
  });

  it("extracts visible turns into a redacted Markdown brief without leaking tokens", async () => {
    const body = makeNode("body");
    const turn = (role: string, text: string) => ({
      classList: { contains: (name: string) => name === role },
      querySelectorAll: (selector: string) =>
        selector === ".chat-text" ? [{ textContent: text }] : [],
    });
    const turns = [
      turn("user", "User asked with key sk-secret1234567890 and Bearer abcdef1234567890"),
      turn("assistant", "Assistant saw https://local.test/?token=supersecret123"),
    ];
    let resolveCopied!: (text: string) => void;
    const copiedPromise = new Promise<string>((resolve) => {
      resolveCopied = resolve;
    });
    const document = {
      title: "OpenClaw Control",
      readyState: "complete",
      body,
      createElement: (tag: string) => makeNode(tag),
      querySelectorAll: (selector: string) => (selector === ".chat-group" ? turns : []),
      addEventListener: () => {},
    };

    NodeVM.runInNewContext(sessionBriefScript, {
      document,
      navigator: {
        clipboard: {
          writeText: async (text: string) => {
            resolveCopied(text);
          },
        },
      },
      Array,
      String,
      setTimeout: () => 0,
    });

    const button = findByClass(body, "an-oc-brief-btn")[0]!;
    button.click();
    const copied = await copiedPromise;

    expect(copied).toContain("# OpenClaw Control");
    expect(copied).toContain("### user");
    expect(copied).toContain("### assistant");
    expect(copied).toContain("[REDACTED]");
    expect(copied).not.toContain("sk-secret1234567890");
    expect(copied).not.toContain("abcdef1234567890");
    expect(copied).not.toContain("supersecret123");
  });
});
