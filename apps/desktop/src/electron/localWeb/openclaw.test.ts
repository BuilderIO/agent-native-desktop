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

function guest() {
  const page = document.implementation.createHTMLDocument();
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true;
    },
    close(this: HTMLDialogElement) {
      this.open = false;
      this.dispatchEvent(new Event("close"));
    },
  });
  return page;
}

describe("openclaw starter mods", () => {
  it("interrupts only risky sends and confirms only the unchanged prompt once", () => {
    const page = guest();
    page.body.innerHTML = `<div class="agent-chat__input">
      <textarea></textarea><button class="chat-send-btn--send"><span></span></button>
    </div><textarea id="other"></textarea>`;
    const field = page.querySelector("textarea")!;
    const send = page.querySelector("button")!;
    const sent: string[] = [];
    send.onclick = () => sent.push(field.value);
    NodeVM.runInNewContext(promptPreflightScript, { document: page });
    const enter = (target: Element, options: KeyboardEventInit = {}) =>
      target.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "Enter",
          ...options,
        }),
      );
    field.value = "Summarize the release notes";
    send.click();
    expect(sent).toEqual([field.value]);
    field.value = "Explain git reset --hard";
    expect(enter(field)).toBe(true);
    field.value = "Run git reset --hard";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    expect(enter(field, { shiftKey: true })).toBe(true);
    expect(enter(field, { isComposing: true })).toBe(true);
    expect(enter(page.querySelector("#other")!)).toBe(true);
    expect(page.querySelector("dialog")).toBeNull();
    expect(enter(field)).toBe(false);
    expect(page.querySelector("dialog")?.textContent).toContain("uncommitted changes");
    page.querySelector<HTMLButtonElement>("dialog button")!.click();
    expect(field.value).toBe("Run git reset --hard");
    send.querySelector("span")!.click();
    field.value = "Send an email";
    page.querySelector<HTMLButtonElement>("dialog .primary")!.click();
    expect(sent).toHaveLength(1);
    send.click();
    expect(page.querySelector("dialog")?.textContent).toContain("outside this session");
    page.querySelector<HTMLButtonElement>("dialog .primary")!.click();
    expect(sent).toEqual(["Summarize the release notes", "Send an email"]);
    expect(page.querySelector("dialog")).toBeNull();
    send.click();
    expect(sent).toHaveLength(2);
    expect(page.querySelector("dialog")).toBeTruthy();
  });

  it("scopes the editable handoff to one conversation and redacts again on copy", async () => {
    const page = guest();
    page.body.innerHTML = `<openclaw-chat-pane class="chat-pane-cache__pane--active">
      <div class="chat-header-session-menu__panel"></div>
      <div class="chat-thread">
        <div class="chat-group user"><p class="chat-text">Check sk-secret1234567890</p></div>
        <div class="chat-group tool"><p class="chat-text">Tool output</p></div>
        <div class="chat-group assistant"><p class="chat-text">Bearer abcdef1234567890 and ?token=hidden</p></div>
      </div>
    </openclaw-chat-pane>
    <div class="chat-thread"><div class="chat-group user"><p class="chat-text">Other session</p></div></div>`;
    const copies: string[] = [];
    const clipboard = {
      writeText: async (text: string) => {
        copies.push(text);
      },
    };
    NodeVM.runInNewContext(sessionBriefScript, {
      document: page,
      MutationObserver,
      navigator: { clipboard },
    });
    const menu = page.querySelector(".chat-header-session-menu__panel")!;
    expect(page.querySelector("button")).toBeNull();
    const toggle = (newState: string) =>
      menu.dispatchEvent(Object.assign(new Event("beforetoggle"), { newState }));
    toggle("open");
    menu.innerHTML = '<button data-value="copy-session-link">Copy link</button>';
    await Promise.resolve();
    const action = menu.querySelector<HTMLButtonElement>(".an-oc-copy")!;
    action.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
    toggle("closed");
    expect(menu.querySelector(".an-oc-copy")).toBeNull();
    const field = page.querySelector("textarea")!;
    expect(field.value).toBe(
      "Request: Check [REDACTED]\n\nOpenClaw: Bearer [REDACTED] and ?token=[REDACTED]",
    );
    expect(copies).toEqual([]);
    field.value = "Next step: retry with api_key=private";
    await page.querySelector<HTMLButtonElement>("dialog .primary")!.onclick!(
      new PointerEvent("click"),
    );
    expect(copies).toEqual(["Next step: retry with api_key=[REDACTED]"]);
    page.dispatchEvent(
      new KeyboardEvent("keydown", { code: "KeyE", shiftKey: true, altKey: true }),
    );
    page.querySelector<HTMLButtonElement>("dialog button")!.click();
    expect(copies).toHaveLength(1);
    clipboard.writeText = async () => {
      throw new Error("Clipboard unavailable");
    };
    page.dispatchEvent(
      new KeyboardEvent("keydown", { code: "KeyE", shiftKey: true, altKey: true }),
    );
    const fallback = page.querySelector("textarea")!;
    fallback.value = "password=private";
    await page.querySelector<HTMLButtonElement>("dialog .primary")!.onclick!(
      new PointerEvent("click"),
    );
    expect(fallback.value).toBe("password=[REDACTED]");
    expect(fallback.selectionEnd).toBe(fallback.value.length);
    expect(page.querySelector("dialog [role=status]")?.textContent).toContain("keyboard");
  });
});
