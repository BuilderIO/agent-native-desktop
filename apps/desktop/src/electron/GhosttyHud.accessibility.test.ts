// oxlint-disable effecttsgo/node-builtin-import -- Host-boundary test fakes the Ghostty helper process and a temp resources directory.
import * as NodeEvents from "node:events";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const fakes = vi.hoisted(() => {
  const ipcHandlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  return {
    trusted: false,
    trustChecks: [] as boolean[],
    clipboard: [] as string[],
    windows: [] as Array<{
      shown: number;
      sent: Array<{ channel: string; payload: unknown }>;
      webContents: { mainFrame: object };
    }>,
    spawned: [] as Array<{
      args: readonly string[];
      stdin: string[];
      killed: boolean;
      emitLine: (line: string) => void;
      exit: () => void;
    }>,
    ipcHandlers,
  };
});

vi.mock("electron", () => {
  class FakeBrowserWindow {
    readonly webContents = {
      mainFrame: {},
      send: (channel: string, payload: unknown) => this.record.sent.push({ channel, payload }),
      setWindowOpenHandler: () => {},
      on: () => {},
    };
    readonly record = {
      shown: 0,
      sent: [] as Array<{ channel: string; payload: unknown }>,
      webContents: this.webContents,
    };
    constructor() {
      fakes.windows.push(this.record);
    }
    isDestroyed = () => false;
    isVisible = () => this.record.shown > 0;
    loadFile = async () => {};
    setBounds = () => {};
    setAlwaysOnTop = () => {};
    setVisibleOnAllWorkspaces = () => {};
    show = () => {
      this.record.shown += 1;
    };
    hide = () => {};
    focus = () => {};
    on = () => {};
    once = () => {};
  }
  return {
    app: { isPackaged: true },
    BrowserWindow: FakeBrowserWindow,
    clipboard: { writeText: (text: string) => fakes.clipboard.push(text) },
    ipcMain: {
      handle: (channel: string, fn: (event: unknown) => unknown) =>
        fakes.ipcHandlers.set(channel, fn),
      on: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) =>
        fakes.ipcHandlers.set(channel, fn),
    },
    nativeTheme: { shouldUseDarkColors: true, on: () => {}, removeListener: () => {} },
    screen: {
      getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1600, height: 1000 } }),
      getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1600, height: 1000 } }),
      getCursorScreenPoint: () => ({ x: 0, y: 0 }),
    },
    systemPreferences: {
      isTrustedAccessibilityClient: (prompt: boolean) => {
        fakes.trustChecks.push(prompt);
        return fakes.trusted;
      },
    },
  };
});

vi.mock("node:child_process", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:child_process")>();
  return {
    ...original,
    spawn: (_file: string, args: readonly string[]) => {
      const child = Object.assign(new NodeEvents.EventEmitter(), {
        stdout: new NodeStream.PassThrough(),
        stdin: Object.assign(new NodeStream.PassThrough(), { destroyed: false }),
        kill: () => {
          record.killed = true;
        },
      });
      const record = {
        args,
        stdin: [] as string[],
        killed: false,
        emitLine: (line: string) => child.stdout.write(`${line}\n`),
        exit: () => child.emit("exit", 1),
      };
      child.stdin.on("data", (chunk: Buffer) => record.stdin.push(chunk.toString("utf8")));
      fakes.spawned.push(record);
      queueMicrotask(() => record.emitLine("ready"));
      return child;
    },
  };
});

vi.mock("./ElectronWindow.ts", () => ({ registerAuxiliaryWindow: () => {} }));

import { createGhosttyHud, type GhosttyHudBackendBridge } from "./GhosttyHud.ts";

const AX_ERROR = /Accessibility/;
const MODES = ["natural-language-terminal"] as const;
const backend: GhosttyHudBackendBridge = {
  getProviders: async () => ({
    providers: [{ provider: "claude", displayName: "Claude", connected: true, model: null }],
    defaultProvider: "claude",
  }),
  streamSuggestion: async () => {},
  openConnectProvider: async () => {},
};

let resourcesDir: string;
const originalResourcesPath = Object.getOwnPropertyDescriptor(process, "resourcesPath");

beforeEach(async () => {
  fakes.trusted = false;
  fakes.trustChecks.length = 0;
  fakes.clipboard.length = 0;
  fakes.windows.length = 0;
  fakes.spawned.length = 0;
  fakes.ipcHandlers.clear();
  resourcesDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ghostty-hud-ax-"));
  await NodeFSP.mkdir(NodePath.join(resourcesDir, "native"));
  await NodeFSP.writeFile(
    NodePath.join(resourcesDir, "native", "agent-native-ghostty-hud"),
    "#!/bin/sh\n",
    { mode: 0o755 },
  );
  Object.defineProperty(process, "resourcesPath", { value: resourcesDir, configurable: true });
});

afterEach(async () => {
  if (originalResourcesPath) Object.defineProperty(process, "resourcesPath", originalResourcesPath);
  else Reflect.deleteProperty(process, "resourcesPath");
  await NodeFSP.rm(resourcesDir, { recursive: true, force: true });
});

function trigger(helper: (typeof fakes.spawned)[number]) {
  helper.emitLine(
    JSON.stringify({
      type: "trigger",
      mode: "natural-language-terminal",
      bounds: { x: 10, y: 10, width: 900, height: 600 },
      title: "zsh - ~/work",
    }),
  );
}

async function openOverlay(helper: (typeof fakes.spawned)[number]) {
  const shownBefore = fakes.windows.reduce((sum, win) => sum + win.shown, 0);
  trigger(helper);
  await vi.waitFor(() =>
    expect(fakes.windows.reduce((sum, win) => sum + win.shown, 0)).toBe(shownBefore + 1),
  );
  return fakes.windows[0]!;
}

function fromHud(channel: string, ...args: unknown[]) {
  const { webContents } = fakes.windows[0]!;
  return fakes.ipcHandlers.get(channel)!(
    { sender: webContents, senderFrame: webContents.mainFrame },
    ...args,
  );
}

function lastState() {
  return fakes.windows[0]!.sent.filter((entry) => entry.channel === "ghostty-hud:state").at(-1)!
    .payload as { canPaste: boolean; status: string };
}

describe("Ghostty HUD Accessibility consent at the host boundary (simulated Electron + helper)", () => {
  it("denied before first use: prepare asks once, throws, and nothing starts, opens or copies", async () => {
    const hud = createGhosttyHud(backend);

    await expect(hud.prepare()).rejects.toThrow(AX_ERROR);
    await expect(hud.sync(101, "/Apps/Ghostty.app", MODES, "/profile")).rejects.toThrow(AX_ERROR);

    expect(fakes.trustChecks).toEqual([true, false]);
    expect(fakes.spawned).toHaveLength(0);
    expect(fakes.windows).toHaveLength(0);
    expect(fakes.clipboard).toEqual([]);
  });

  it("clean retry after grant starts exactly one helper for the right target and stays quiet until used", async () => {
    const hud = createGhosttyHud(backend);
    await expect(hud.prepare()).rejects.toThrow(AX_ERROR);

    fakes.trusted = true;
    fakes.trustChecks.length = 0;
    await hud.prepare();
    await hud.sync(101, "/Apps/Ghostty.app", MODES, "/profile");

    expect(fakes.spawned).toHaveLength(1);
    expect(fakes.spawned[0]!.args).toEqual([
      "101",
      "/Apps/Ghostty.app",
      "natural-language-terminal",
    ]);
    expect(fakes.windows).toHaveLength(0);
    expect(fakes.clipboard).toEqual([]);
    expect(fakes.spawned[0]!.stdin).toEqual([]);
    // Granted: no further prompt dialogs than the one prepare() asked for.
    expect(fakes.trustChecks.filter((prompt) => prompt === true)).toHaveLength(1);
  });

  it("reattaching the same Ghostty does not spawn a second helper or duplicate the shortcut", async () => {
    fakes.trusted = true;
    const hud = createGhosttyHud(backend);
    await hud.sync(101, "/Apps/Ghostty.app", MODES, "/profile");
    await hud.sync(101, "/Apps/Ghostty.app", MODES, "/profile");
    await hud.sync(
      101,
      "/Apps/Ghostty.app",
      ["natural-language-terminal", "fix-this-error"],
      "/profile",
    );

    expect(fakes.spawned).toHaveLength(1);
    expect(fakes.spawned[0]!.stdin.join("")).toContain('"type":"set-modes"');
  });

  it("a restarted Ghostty replaces the old helper instead of stacking another", async () => {
    fakes.trusted = true;
    const hud = createGhosttyHud(backend);
    await hud.sync(101, "/Apps/Ghostty.app", MODES, "/profile");
    await hud.sync(202, "/Apps/Ghostty.app", MODES, "/profile");

    expect(fakes.spawned).toHaveLength(2);
    expect(fakes.spawned[0]!.killed).toBe(true);
    expect(fakes.spawned[1]!.args[0]).toBe("202");
  });

  it("revoked mid-use: overlay still opens, offers Copy only, and never sends terminal input", async () => {
    fakes.trusted = true;
    const hud = createGhosttyHud(backend);
    await hud.sync(101, "/Apps/Ghostty.app", MODES, "/profile");
    const helper = fakes.spawned[0]!;

    fakes.trusted = false;
    const win = await openOverlay(helper);
    expect(win.shown).toBe(1);
    expect(lastState().canPaste).toBe(false);
    expect(fakes.clipboard).toEqual([]);

    fromHud("ghostty-hud:insert", "ls -la");
    expect(fakes.clipboard).toEqual(["ls -la"]);
    expect(lastState()).toMatchObject({ canPaste: false, status: "copied" });
    expect(helper.stdin).toEqual([]);
  });

  it("granted: Return pastes through the helper and leaves the clipboard alone", async () => {
    fakes.trusted = true;
    const hud = createGhosttyHud(backend);
    await hud.sync(101, "/Apps/Ghostty.app", MODES, "/profile");
    const helper = fakes.spawned[0]!;
    await openOverlay(helper);
    expect(lastState().canPaste).toBe(true);

    fromHud("ghostty-hud:insert", "ls -la");
    expect(fakes.clipboard).toEqual([]);
    expect(helper.stdin.join("")).toBe('{"type":"insert","command":"ls -la"}\n');
  });

  it("cancel (Esc) only refocuses Ghostty: no paste, no clipboard", async () => {
    fakes.trusted = true;
    const hud = createGhosttyHud(backend);
    await hud.sync(101, "/Apps/Ghostty.app", MODES, "/profile");
    const helper = fakes.spawned[0]!;
    await openOverlay(helper);

    fromHud("ghostty-hud:dismiss");
    expect(fakes.clipboard).toEqual([]);
    expect(helper.stdin.join("")).toBe('{"type":"focus-ghostty"}\n');
  });

  it("ignores overlay commands from any other sender", async () => {
    fakes.trusted = true;
    const hud = createGhosttyHud(backend);
    await hud.sync(101, "/Apps/Ghostty.app", MODES, "/profile");
    const helper = fakes.spawned[0]!;
    await openOverlay(helper);

    fakes.ipcHandlers.get("ghostty-hud:copy")!({ sender: {}, senderFrame: {} }, "rm -rf /");
    fakes.ipcHandlers.get("ghostty-hud:insert")!({ sender: {}, senderFrame: {} }, "rm -rf /");
    expect(fakes.clipboard).toEqual([]);
    expect(helper.stdin).toEqual([]);
  });

  it("revoked after the helper started, then Ghostty restarts: reattach asks again and keeps one helper", async () => {
    fakes.trusted = true;
    const hud = createGhosttyHud(backend);
    await hud.sync(101, "/Apps/Ghostty.app", MODES, "/profile");

    fakes.trusted = false;
    await expect(hud.prepare()).rejects.toThrow(AX_ERROR);
    await expect(hud.sync(202, "/Apps/Ghostty.app", MODES, "/profile")).rejects.toThrow(AX_ERROR);
    expect(fakes.spawned).toHaveLength(1);

    fakes.trusted = true;
    await hud.prepare();
    await hud.sync(202, "/Apps/Ghostty.app", MODES, "/profile");
    expect(fakes.spawned).toHaveLength(2);
    expect(fakes.spawned[0]!.killed).toBe(true);
    expect(fakes.spawned[1]!.args[0]).toBe("202");
  });
});
