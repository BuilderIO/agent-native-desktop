// @effect-diagnostics nodeBuiltinImport:off -- Electron owns the macOS Ghostty HUD helper and floating panel.
// @effect-diagnostics globalTimers:off -- Bounded startup handshake and SSE stream timeouts.
// @effect-diagnostics globalDate:off -- Imperative Electron blur debounce window.
// @effect-diagnostics globalFetch:off -- Talks to the local authenticated Agent Native backend over loopback.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { GhosttyHudProviderInfo, GhosttyHudStatePayload } from "../ghostty-hud-preload.ts";
import {
  redactSensitiveTerminalText,
  sanitizeGhosttyInsertCommand,
  type GhosttyAgentModId,
} from "./GhosttyAgent.ts";
import {
  detectLocalCliProviders,
  streamLocalCliSuggestion,
  type LocalCliDeps,
} from "./GhosttyStandaloneCli.ts";
import { cleanSelectedText } from "./NativeSelectedText.ts";
import { registerAuxiliaryWindow } from "./ElectronWindow.ts";

export interface GhosttyWindowBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface GhosttyHudStreamEvent {
  readonly type: "delta" | "done" | "error";
  readonly text?: string;
  readonly command?: string;
  readonly explanation?: string;
  readonly needsEditor?: boolean;
  readonly message?: string;
}

export interface GhosttyHudBackendBridge {
  readonly getProviders: () => Promise<{
    readonly providers: readonly GhosttyHudProviderInfo[];
    readonly defaultProvider: "claude" | "chatgpt" | null;
  }>;
  readonly streamSuggestion: (
    input: {
      readonly mode: GhosttyAgentModId;
      readonly provider: "claude" | "chatgpt";
      readonly request: string;
      readonly selectedError: string | null;
      readonly cwd: string;
    },
    onEvent: (event: GhosttyHudStreamEvent) => void,
    signal: AbortSignal,
  ) => Promise<void>;
  readonly openConnectProvider: (provider: "claude" | "chatgpt") => Promise<void>;
}

export interface GhosttyHudHelperSpec {
  readonly file: string;
  readonly args: readonly string[];
}

export interface GhosttyHudController {
  readonly prepare: () => Promise<GhosttyHudHelperSpec>;
  readonly sync: (
    pid: number,
    appPath: string,
    modes: readonly GhosttyAgentModId[],
    profileDir: string,
  ) => Promise<void>;
  readonly stop: () => void;
}

const DEFAULT_HUD_WIDTH = 540;
const MIN_HUD_WIDTH = 420;
const MIN_HUD_HEIGHT = 46;
const MAX_HUD_HEIGHT = 360;

export function computeGhosttyHudBounds(
  ghosttyBounds: GhosttyWindowBounds | null,
  workArea: GhosttyWindowBounds,
  hudHeight: number,
): GhosttyWindowBounds {
  const width = Math.min(DEFAULT_HUD_WIDTH, Math.max(MIN_HUD_WIDTH, workArea.width - 32));
  const height = Math.max(MIN_HUD_HEIGHT, Math.min(MAX_HUD_HEIGHT, Math.ceil(hudHeight)));
  let x: number;
  let y: number;
  if (ghosttyBounds && ghosttyBounds.width > 0 && ghosttyBounds.height > 0) {
    x = Math.round(ghosttyBounds.x + (ghosttyBounds.width - width) / 2);
    const offset = Math.round(Math.min(92, Math.max(44, ghosttyBounds.height * 0.14)));
    y = Math.round(ghosttyBounds.y + offset);
  } else {
    x = Math.round(workArea.x + (workArea.width - width) / 2);
    y = Math.round(workArea.y + Math.min(120, workArea.height * 0.18));
  }
  const minX = workArea.x + 12;
  const maxX = Math.max(minX, workArea.x + workArea.width - width - 12);
  const minY = workArea.y + 12;
  const maxY = Math.max(minY, workArea.y + workArea.height - height - 12);
  return {
    x: Math.max(minX, Math.min(maxX, x)),
    y: Math.max(minY, Math.min(maxY, y)),
    width,
    height,
  };
}

export function extractCwdHintFromGhosttyTitle(title: string): string {
  const trimmed = title.trim();
  if (!trimmed) return "";
  // Ghostty default window titles often look like "zsh - ~/Projects/app" or "~/Projects/app".
  const parts = trimmed.split(/\s+[\u2014\u2013-]\s+/);
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const candidate = parts[i]?.trim() ?? "";
    if (candidate.startsWith("~") || candidate.startsWith("/")) {
      return candidate.slice(0, 240);
    }
  }
  return "";
}

export function parseSseEventsFromChunk(buffer: string): {
  readonly events: readonly GhosttyHudStreamEvent[];
  readonly remainder: string;
} {
  const normalized = buffer.replace(/\r\n/g, "\n");
  const blocks = normalized.split("\n\n");
  const remainder = blocks.pop() ?? "";
  const events: GhosttyHudStreamEvent[] = [];
  for (const block of blocks) {
    const dataLines = block
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart());
    if (dataLines.length === 0) continue;
    try {
      const parsed = JSON.parse(dataLines.join("\n")) as GhosttyHudStreamEvent;
      if (parsed && typeof parsed === "object" && typeof parsed.type === "string") {
        events.push(parsed);
      }
    } catch {
      // Ignore malformed SSE lines.
    }
  }
  return { events, remainder };
}

async function resolveDefaultHelper(prompt: boolean): Promise<GhosttyHudHelperSpec> {
  const { app, systemPreferences } = await import("electron");
  if (!systemPreferences.isTrustedAccessibilityClient(prompt)) {
    throw new Error(
      "Allow Agent Native in System Settings → Privacy & Security → Accessibility, then try again.",
    );
  }
  if (app.isPackaged) {
    const file = NodePath.join(process.resourcesPath, "native", "agent-native-ghostty-hud");
    await NodeFSP.access(file, NodeFSP.constants.X_OK);
    return { file, args: [] };
  }
  const root = NodePath.resolve(
    import.meta.dirname,
    NodePath.basename(import.meta.dirname) === "dist-electron" ? "../../.." : "../../../..",
  );
  const source = NodePath.join(
    root,
    "agent-native/upstream/mods/ghostty/mods/floating-hud/GhosttyHudHelper.swift",
  );
  await NodeFSP.access(source);
  return { file: "/usr/bin/swift", args: [source] };
}

export async function readGhosttySelection(pid: number, appPath: string): Promise<string> {
  const { file, args } = await resolveDefaultHelper(false);
  return new Promise((resolve) => {
    NodeChildProcess.execFile(
      file,
      [...args, String(pid), appPath, "--selection"],
      { timeout: 5000, maxBuffer: 128 * 1024 },
      (error, stdout) => {
        if (error) return resolve("");
        try {
          const { selection } = JSON.parse(stdout);
          if (typeof selection !== "string") return resolve("");
          const { text } = redactSensitiveTerminalText(selection);
          resolve(/-----[^\n]*PRIVATE KEY-----/.test(text) ? "" : cleanSelectedText(text));
        } catch {
          resolve("");
        }
      },
    );
  });
}

function resolveHudAssets(): { readonly preloadPath: string; readonly htmlPath: string } {
  const baseDir =
    NodePath.basename(import.meta.dirname) === "dist-electron"
      ? import.meta.dirname
      : NodePath.resolve(import.meta.dirname, "../../dist-electron");
  return {
    preloadPath: NodePath.join(baseDir, "ghostty-hud-preload.cjs"),
    htmlPath: NodePath.join(baseDir, "ghostty-hud-ui", "index.html"),
  };
}

function mergeProviderLists(
  desktopProviders: readonly GhosttyHudProviderInfo[] | null,
  desktopDefault: "claude" | "chatgpt" | null,
  localProviders: readonly GhosttyHudProviderInfo[],
  localDefault: "claude" | "chatgpt" | null,
): {
  readonly providers: readonly GhosttyHudProviderInfo[];
  readonly defaultProvider: "claude" | "chatgpt" | null;
} {
  const order: readonly ("claude" | "chatgpt")[] = ["claude", "chatgpt"];
  const providers: GhosttyHudProviderInfo[] = order.map((provider) => {
    const desktop = desktopProviders?.find((entry) => entry.provider === provider);
    if (desktop?.connected) return desktop;
    const local = localProviders.find((entry) => entry.provider === provider);
    if (local?.connected) return local;
    return (
      desktop ?? {
        provider,
        displayName: provider === "claude" ? "Claude" : "ChatGPT",
        connected: false,
        model: null,
      }
    );
  });
  const defaultProvider =
    (desktopDefault && providers.some((p) => p.provider === desktopDefault && p.connected)
      ? desktopDefault
      : null) ??
    (localDefault && providers.some((p) => p.provider === localDefault && p.connected)
      ? localDefault
      : null) ??
    providers.find((p) => p.connected)?.provider ??
    null;
  return { providers, defaultProvider };
}

export function createLoopbackGhosttyHudBackendBridge(options: {
  readonly getServerAuth: () => Promise<{
    readonly httpBaseUrl: string;
    readonly token: string;
  } | null>;
  readonly openConnectProvider: (provider: "claude" | "chatgpt") => Promise<void>;
  readonly localCliDeps?: LocalCliDeps;
  readonly fetchImpl?: typeof fetch;
}): GhosttyHudBackendBridge {
  const fetchFn = options.fetchImpl ?? fetch;

  return {
    async getProviders() {
      let desktopProviders: readonly GhosttyHudProviderInfo[] | null = null;
      let desktopDefault: "claude" | "chatgpt" | null = null;
      const auth = await options.getServerAuth();
      if (auth) {
        try {
          const res = await fetchFn(new URL("/api/terminal-assist/providers", auth.httpBaseUrl), {
            headers: { authorization: `Bearer ${auth.token}` },
            signal: AbortSignal.timeout(5_000),
          });
          if (res.ok) {
            const data = (await res.json()) as {
              providers?: readonly GhosttyHudProviderInfo[];
              defaultProvider?: "claude" | "chatgpt" | null;
            };
            if (Array.isArray(data.providers) && data.providers.length > 0) {
              desktopProviders = data.providers;
              desktopDefault = data.defaultProvider ?? null;
            }
          }
        } catch {
          // Desktop loopback unavailable; fall back to local CLI detection below.
        }
      }

      if (
        desktopProviders !== null &&
        desktopProviders.some((p) => p.provider === "claude" && p.connected) &&
        desktopProviders.some((p) => p.provider === "chatgpt" && p.connected)
      ) {
        return {
          providers: desktopProviders,
          defaultProvider:
            desktopDefault ?? desktopProviders.find((p) => p.connected)?.provider ?? null,
        };
      }

      const local = await detectLocalCliProviders(options.localCliDeps);
      return mergeProviderLists(
        desktopProviders,
        desktopDefault,
        local.providers,
        local.defaultProvider,
      );
    },
    async streamSuggestion(input, onEvent, signal) {
      const auth = await options.getServerAuth();
      if (auth) {
        try {
          const res = await fetchFn(new URL("/api/terminal-assist/stream", auth.httpBaseUrl), {
            method: "POST",
            headers: {
              authorization: `Bearer ${auth.token}`,
              "content-type": "application/json",
              accept: "text/event-stream",
            },
            body: JSON.stringify({
              mode: input.mode,
              provider: input.provider,
              request: input.request,
              selectedError: input.selectedError,
              cwd: input.cwd,
            }),
            signal,
          });
          if (res.ok && res.body) {
            const reader = res.body.getReader();
            const decoder = new TextDecoder();
            let buffer = "";
            try {
              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                const parsed = parseSseEventsFromChunk(buffer);
                buffer = parsed.remainder;
                for (const event of parsed.events) {
                  onEvent(event);
                }
              }
              if (buffer.trim()) {
                const parsed = parseSseEventsFromChunk(`${buffer}\n\n`);
                for (const event of parsed.events) {
                  onEvent(event);
                }
              }
            } finally {
              reader.releaseLock();
            }
            return;
          }
        } catch (error) {
          if (signal.aborted) return;
          // Desktop backend unreachable; try standalone local CLI fallback below.
          void error;
        }
      }

      await streamLocalCliSuggestion(input, onEvent, signal, options.localCliDeps);
    },
    openConnectProvider: options.openConnectProvider,
  };
}

export function createGhosttyHud(
  backend?: GhosttyHudBackendBridge,
  resolveHelper: (prompt: boolean) => Promise<GhosttyHudHelperSpec> = resolveDefaultHelper,
): GhosttyHudController {
  let active:
    | {
        readonly pid: number;
        readonly appPath: string;
        readonly child: NodeChildProcess.ChildProcess;
        modes: readonly GhosttyAgentModId[];
        profileDir: string;
      }
    | undefined;

  let hudWindow: Electron.BrowserWindow | undefined;
  let hudReady = false;
  let lastGhosttyBounds: GhosttyWindowBounds | null = null;
  let currentHeight = 50;
  let streamAbort: AbortController | undefined;
  let preferredProvider: "claude" | "chatgpt" | null = null;
  let sessionCounter = 0;
  let ignoreBlurUntil = 0;
  let ipcRegistered = false;

  let state: GhosttyHudStatePayload = {
    mode: "natural-language-terminal",
    theme: "dark",
    providers: [
      { provider: "claude", displayName: "Claude", connected: false, model: null },
      { provider: "chatgpt", displayName: "ChatGPT", connected: false, model: null },
    ],
    activeProvider: "claude",
    selectedError: null,
    redactedCount: 0,
    cwd: "",
    canPaste: true,
    status: "idle",
    prompt: "",
    command: "",
    explanation: "",
    needsEditor: false,
    errorMessage: null,
    sessionId: 0,
  };

  function sendHelperCommand(command: Record<string, unknown>) {
    const stdin = active?.child.stdin;
    if (!stdin || stdin.destroyed) return;
    try {
      stdin.write(`${JSON.stringify(command)}\n`);
    } catch {
      // Helper already exiting.
    }
  }

  function pushState() {
    if (!hudWindow || hudWindow.isDestroyed() || !hudReady) return;
    hudWindow.webContents.send("ghostty-hud:state", state);
  }

  function cancelActiveStream() {
    streamAbort?.abort();
    streamAbort = undefined;
  }

  function hideHud(refocusGhostty: boolean) {
    cancelActiveStream();
    if (hudWindow && !hudWindow.isDestroyed() && hudWindow.isVisible()) {
      hudWindow.hide();
    }
    if (refocusGhostty) {
      sendHelperCommand({ type: "focus-ghostty" });
    }
  }

  async function positionHud(height: number) {
    if (!hudWindow || hudWindow.isDestroyed()) return;
    const { screen } = await import("electron");
    const display = lastGhosttyBounds
      ? screen.getDisplayMatching({
          x: Math.round(lastGhosttyBounds.x),
          y: Math.round(lastGhosttyBounds.y),
          width: Math.max(1, Math.round(lastGhosttyBounds.width)),
          height: Math.max(1, Math.round(lastGhosttyBounds.height)),
        })
      : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const next = computeGhosttyHudBounds(lastGhosttyBounds, display.workArea, height);
    hudWindow.setBounds(next, false);
  }

  async function ensureHudWindow(): Promise<Electron.BrowserWindow> {
    if (hudWindow && !hudWindow.isDestroyed()) return hudWindow;
    const Electron = await import("electron");
    const { preloadPath, htmlPath } = resolveHudAssets();

    if (!ipcRegistered) {
      ipcRegistered = true;
      const isFromHud = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) =>
        Boolean(
          hudWindow &&
          !hudWindow.isDestroyed() &&
          event.sender === hudWindow.webContents &&
          event.senderFrame === hudWindow.webContents.mainFrame,
        );

      Electron.ipcMain.handle("ghostty-hud:get-state", (event) => {
        if (!isFromHud(event)) return state;
        return state;
      });

      Electron.ipcMain.on("ghostty-hud:resize", (event, rawHeight: unknown) => {
        if (!isFromHud(event)) return;
        if (typeof rawHeight !== "number" || !Number.isFinite(rawHeight)) return;
        const clamped = Math.max(MIN_HUD_HEIGHT, Math.min(MAX_HUD_HEIGHT, Math.ceil(rawHeight)));
        if (clamped === currentHeight) return;
        currentHeight = clamped;
        void positionHud(currentHeight);
      });

      Electron.ipcMain.on("ghostty-hud:dismiss", (event) => {
        if (!isFromHud(event)) return;
        hideHud(true);
      });

      Electron.ipcMain.on("ghostty-hud:cancel", (event) => {
        if (!isFromHud(event)) return;
        cancelActiveStream();
        state = { ...state, status: state.command ? "ready" : "idle" };
        pushState();
      });

      Electron.ipcMain.on("ghostty-hud:set-provider", (event, rawProvider: unknown) => {
        if (!isFromHud(event)) return;
        if (rawProvider !== "claude" && rawProvider !== "chatgpt") return;
        preferredProvider = rawProvider;
        state = { ...state, activeProvider: rawProvider };
        pushState();
      });

      Electron.ipcMain.on("ghostty-hud:copy", (event, rawCommand: unknown) => {
        if (!isFromHud(event) || typeof rawCommand !== "string") return;
        const sanitized = sanitizeGhosttyInsertCommand(rawCommand);
        if (!sanitized) return;
        Electron.clipboard.writeText(sanitized);
        state = { ...state, status: "copied" };
        pushState();
      });

      Electron.ipcMain.on("ghostty-hud:insert", (event, rawCommand: unknown) => {
        if (!isFromHud(event) || typeof rawCommand !== "string") return;
        const sanitized = sanitizeGhosttyInsertCommand(rawCommand);
        if (!sanitized) return;
        const canPasteNow =
          Boolean(active) && Electron.systemPreferences.isTrustedAccessibilityClient(false);
        if (!canPasteNow) {
          Electron.clipboard.writeText(sanitized);
          state = { ...state, canPaste: false, status: "copied" };
          pushState();
          return;
        }
        cancelActiveStream();
        if (hudWindow && !hudWindow.isDestroyed()) hudWindow.hide();
        sendHelperCommand({ type: "insert", command: sanitized });
      });

      Electron.ipcMain.on("ghostty-hud:connect-provider", (event, rawProvider: unknown) => {
        if (!isFromHud(event)) return;
        const provider = rawProvider === "chatgpt" ? "chatgpt" : "claude";
        hideHud(false);
        void backend?.openConnectProvider(provider).catch(() => {});
      });

      Electron.ipcMain.on(
        "ghostty-hud:submit",
        (
          event,
          rawPayload: {
            readonly prompt?: unknown;
            readonly provider?: unknown;
            readonly selectedError?: unknown;
          },
        ) => {
          if (!isFromHud(event)) return;
          const prompt = typeof rawPayload?.prompt === "string" ? rawPayload.prompt.trim() : "";
          const provider = rawPayload?.provider === "chatgpt" ? "chatgpt" : "claude";
          const selectedError =
            typeof rawPayload?.selectedError === "string" ? rawPayload.selectedError : null;
          if (!prompt && !selectedError) return;
          void runStream(prompt, provider, selectedError);
        },
      );
    }

    const win = new Electron.BrowserWindow({
      width: DEFAULT_HUD_WIDTH,
      height: currentHeight,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      vibrancy: "hud",
      visualEffectState: "active",
      type: "panel",
      hasShadow: true,
      roundedCorners: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      webPreferences: {
        preload: preloadPath,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    registerAuxiliaryWindow(win);
    win.setAlwaysOnTop(true, "floating");
    win.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event) => event.preventDefault());
    win.on("blur", () => {
      if (Date.now() < ignoreBlurUntil) return;
      hideHud(false);
    });
    win.on("closed", () => {
      hudWindow = undefined;
      hudReady = false;
      cancelActiveStream();
    });

    const onThemeUpdated = () => {
      state = {
        ...state,
        theme: Electron.nativeTheme.shouldUseDarkColors ? "dark" : "light",
      };
      pushState();
    };
    Electron.nativeTheme.on("updated", onThemeUpdated);
    win.once("closed", () => {
      Electron.nativeTheme.removeListener("updated", onThemeUpdated);
    });

    hudWindow = win;
    hudReady = false;
    await win.loadFile(htmlPath);
    hudReady = true;
    return win;
  }

  async function runStream(
    rawPrompt: string,
    provider: "claude" | "chatgpt",
    rawSelectedError: string | null,
  ) {
    cancelActiveStream();
    preferredProvider = provider;
    const cleanPrompt = redactSensitiveTerminalText(rawPrompt);
    const cleanError = rawSelectedError ? redactSensitiveTerminalText(rawSelectedError) : null;
    const abort = new AbortController();
    streamAbort = abort;

    state = {
      ...state,
      activeProvider: provider,
      prompt: cleanPrompt.text,
      selectedError: cleanError?.text || null,
      status: "streaming",
      command: "",
      explanation: "",
      needsEditor: false,
      errorMessage: null,
    };
    pushState();

    if (!backend) {
      state = {
        ...state,
        status: "error",
        errorMessage: "Agent Native backend is not connected.",
      };
      pushState();
      return;
    }

    try {
      await backend.streamSuggestion(
        {
          mode: state.mode,
          provider,
          request: cleanPrompt.text,
          selectedError: cleanError?.text || null,
          cwd: state.cwd,
        },
        (event) => {
          if (abort.signal.aborted) return;
          if (event.type === "delta") {
            state = {
              ...state,
              status: "streaming",
              command: sanitizeGhosttyInsertCommand(event.command ?? state.command),
              explanation: event.explanation ?? state.explanation,
              needsEditor: Boolean(event.needsEditor),
            };
            pushState();
          } else if (event.type === "done") {
            const finalCommand = sanitizeGhosttyInsertCommand(event.command ?? state.command);
            state = {
              ...state,
              status: finalCommand ? "ready" : "error",
              command: finalCommand,
              explanation: event.explanation ?? state.explanation,
              needsEditor: Boolean(event.needsEditor),
              errorMessage: finalCommand ? null : "No shell command was suggested. Try rephrasing.",
            };
            pushState();
          } else if (event.type === "error") {
            state = {
              ...state,
              status: "error",
              errorMessage: event.message || "Could not suggest a command right now.",
            };
            pushState();
          }
        },
        abort.signal,
      );
      if (!abort.signal.aborted && state.status === "streaming") {
        state = {
          ...state,
          status: state.command ? "ready" : "error",
          errorMessage: state.command ? null : "Stream ended without a suggestion.",
        };
        pushState();
      }
    } catch (error) {
      if (abort.signal.aborted) return;
      state = {
        ...state,
        status: "error",
        errorMessage: error instanceof Error ? error.message : "Could not reach your AI provider.",
      };
      pushState();
    } finally {
      if (streamAbort === abort) streamAbort = undefined;
    }
  }

  async function openForTrigger(trigger: {
    readonly mode: GhosttyAgentModId;
    readonly bounds?: GhosttyWindowBounds;
    readonly title?: string;
    readonly selectedError?: string;
  }) {
    cancelActiveStream();
    const Electron = await import("electron");
    const win = await ensureHudWindow();
    const providerInfo = backend
      ? await backend.getProviders()
      : {
          providers: state.providers,
          defaultProvider: null,
        };
    const connected = providerInfo.providers.filter((item) => item.connected);
    const chosenProvider: "claude" | "chatgpt" =
      (preferredProvider && connected.some((item) => item.provider === preferredProvider)
        ? preferredProvider
        : providerInfo.defaultProvider) ??
      connected[0]?.provider ??
      "claude";

    const rawError = trigger.selectedError ?? null;
    const redactedError = rawError ? redactSensitiveTerminalText(rawError) : null;
    const cwdHint = extractCwdHintFromGhosttyTitle(trigger.title ?? "");
    const cleanCwd = cwdHint ? redactSensitiveTerminalText(cwdHint) : null;

    sessionCounter += 1;
    lastGhosttyBounds = trigger.bounds ?? null;
    currentHeight = 50;
    state = {
      mode: trigger.mode,
      theme: Electron.nativeTheme.shouldUseDarkColors ? "dark" : "light",
      providers: providerInfo.providers,
      activeProvider: chosenProvider,
      selectedError: redactedError?.text || null,
      redactedCount: (redactedError?.redactedCount ?? 0) + (cleanCwd?.redactedCount ?? 0),
      cwd: cleanCwd?.text || "",
      canPaste: Electron.systemPreferences.isTrustedAccessibilityClient(false),
      status: "idle",
      prompt: "",
      command: "",
      explanation: "",
      needsEditor: false,
      errorMessage: null,
      sessionId: sessionCounter,
    };

    await positionHud(currentHeight);
    ignoreBlurUntil = Date.now() + 260;
    pushState();
    win.show();
    win.focus();

    // When Shift+Cmd+I captures an error and a provider is connected, stream the fix immediately.
    if (trigger.mode === "fix-this-error" && state.selectedError && connected.length > 0) {
      void runStream("", chosenProvider, state.selectedError);
    }
  }

  function stop() {
    cancelActiveStream();
    if (hudWindow && !hudWindow.isDestroyed()) {
      hudWindow.hide();
    }
    active?.child.kill();
    active = undefined;
  }

  async function sync(
    pid: number,
    appPath: string,
    modes: readonly GhosttyAgentModId[],
    profileDir: string,
  ) {
    if (modes.length === 0) {
      stop();
      return;
    }
    if (active && active.pid === pid && active.appPath === appPath) {
      active.modes = [...modes];
      active.profileDir = profileDir;
      sendHelperCommand({ type: "set-modes", modes: [...modes] });
      return;
    }

    const { file, args } = await resolveHelper(false);
    stop();
    const child = NodeChildProcess.spawn(file, [...args, String(pid), appPath, modes.join(",")], {
      stdio: ["pipe", "pipe", "ignore"],
    });
    active = { pid, appPath, child, modes: [...modes], profileDir };

    let stdoutBuffer = "";
    await new Promise<void>((ready, reject) => {
      let settled = false;
      function failed() {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (active?.child === child) active = undefined;
        reject(
          new Error(
            "Could not start Ghostty command overlay. Check Accessibility access and reopen Ghostty.",
          ),
        );
      }
      const timeout = setTimeout(() => {
        child.kill();
        failed();
      }, 10_000);
      child.once("error", failed);
      child.once("exit", () => {
        if (!settled) failed();
        else if (active?.child === child) {
          active = undefined;
          hideHud(false);
        }
      });
      child.stdout.on("data", (chunk: Buffer) => {
        stdoutBuffer += chunk.toString("utf8");
        const lines = stdoutBuffer.split("\n");
        stdoutBuffer = lines.pop() ?? "";
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line) continue;
          if (!settled) {
            if (line === "ready") {
              settled = true;
              clearTimeout(timeout);
              ready();
              continue;
            }
            child.kill();
            failed();
            return;
          }
          try {
            const message = JSON.parse(line) as {
              type?: string;
              mode?: string;
              bounds?: GhosttyWindowBounds;
              title?: string;
              selectedError?: string;
            };
            if (
              message.type === "trigger" &&
              (message.mode === "natural-language-terminal" || message.mode === "fix-this-error")
            ) {
              void openForTrigger({
                mode: message.mode,
                ...(message.bounds ? { bounds: message.bounds } : {}),
                ...(typeof message.title === "string" ? { title: message.title } : {}),
                ...(typeof message.selectedError === "string"
                  ? { selectedError: message.selectedError }
                  : {}),
              });
            }
          } catch {
            // Ignore unexpected helper stdout lines.
          }
        }
      });
    });
  }

  return {
    prepare: () => resolveHelper(true),
    sync,
    stop,
  };
}
