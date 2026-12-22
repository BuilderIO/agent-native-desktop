// oxlint-disable effecttsgo/global-timers, effecttsgo/node-builtin-import -- the proof harness schedules retries and reads argv outside the Effect runtime.
import { app, autoUpdater, BrowserWindow, globalShortcut, powerMonitor } from "electron";

import { createRelayProof } from "../../apps/desktop/src/preview/RelayProof";
import { createUpdateProof } from "../../apps/desktop/src/updates/UpdateProof";
import { proofProjectActivationRequest, proofProjectRoot } from "./proofProject";
import * as NodeInspector from "node:inspector";

const accelerator = "CommandOrControl+Alt+Shift+F11";
const startedAt = new Date().toISOString();
let registration: "pending" | "registered" | "failed" | "cleaned" | "disabled" = "pending";
let failure: string | null = null;
let lastToggle: { source: "os" | "direct"; windowId: number } | null = null;
let installed = false;
type AppShortcutsProofDriver = {
  inspect: () => unknown;
  invoke: (accelerator: string) => Promise<string>;
  prepare: (state: {
    visible: boolean;
    frontmost: boolean;
    appKey: string | null;
  }) => Promise<void>;
};
let appShortcutsDriver: AppShortcutsProofDriver | undefined;

function eligibleWindow(id?: number): BrowserWindow {
  const windows = BrowserWindow.getAllWindows();
  const window =
    id === undefined
      ? windows.find((item) => !item.isDestroyed() && item.webContents.getURL() !== "")
      : windows.find((item) => item.id === id);
  if (
    !window ||
    window.isDestroyed() ||
    window.webContents.isDestroyed() ||
    !window.webContents.getURL()
  ) {
    throw new Error("No owned, loaded window available for proof toggle");
  }
  return window;
}

function toggle(source: "os" | "direct", id?: number): void {
  const window = eligibleWindow(id);
  if (window.isVisible()) window.hide();
  else window.showInactive();
  lastToggle = { source, windowId: window.id };
}

function urlOrigin(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

function inspect() {
  return {
    appName: app.getName(),
    userData: app.getPath("userData"),
    home: process.env.HOME ?? null,
    path: process.env.PATH ?? null,
    startedAt,
    processId: process.pid,
    inspectorUrl: NodeInspector.url() ?? null,
    shortcut: {
      accelerator,
      registration,
      failure,
      lastToggle: lastToggle ? { ...lastToggle } : null,
    },
    windows: BrowserWindow.getAllWindows()
      .filter((window) => !window.isDestroyed() && !window.webContents.isDestroyed())
      .map((window) => {
        const preferences = window.webContents.getLastWebPreferences();
        return {
          id: window.id,
          processId: window.webContents.getOSProcessId(),
          webContentsId: window.webContents.id,
          mediaSourceId: window.getMediaSourceId(),
          visible: window.isVisible(),
          focused: window.isFocused(),
          origin: urlOrigin(window.webContents.getURL()),
          preferences: {
            preload: preferences?.preload ?? null,
            contextIsolation: preferences?.contextIsolation ?? null,
            nodeIntegration: preferences?.nodeIntegration ?? null,
            partition: preferences?.partition ?? null,
          },
        };
      }),
  };
}

export function installMainHarness(): void {
  if (installed) throw new Error("Proof harness already installed");
  if (app.isReady()) throw new Error("Proof harness must install before app ready");
  installed = true;
  if (!process.argv.includes("--agent-native-verify")) {
    if (require("node:os").platform() === "linux")
      app.commandLine.appendSwitch("password-store", "basic");
    else app.commandLine.appendSwitch("use-mock-keychain");
  }
  app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");
  const port = (option: string, fallback: number) => {
    const value = process.argv
      .find((argument) => argument.startsWith(`--${option}=`))
      ?.split("=")[1];
    if (value === undefined) return fallback;
    if (!/^[0-9]{4,5}$/.test(value) || Number(value) < 1024 || Number(value) > 65535)
      throw new Error("Invalid proof port");
    return Number(value);
  };
  app.commandLine.appendSwitch(
    "remote-debugging-port",
    String(port("agent-native-cdp-port", 9419)),
  );
  NodeInspector.open(port("agent-native-inspector-port", 9418), "127.0.0.1", false);
  const relayProof = createRelayProof();
  const updateProof = process.argv.includes("--agent-native-proof-update")
    ? createUpdateProof(autoUpdater, () => powerMonitor.getSystemIdleTime())
    : undefined;
  Object.defineProperty(globalThis, "__agentNativeProof", {
    configurable: false,
    writable: false,
    value: Object.freeze({
      inspect,
      async captureHiddenPage(url: string) {
        const matches = BrowserWindow.getAllWindows().filter(
          (win) =>
            !win.isDestroyed() &&
            !win.webContents.isDestroyed() &&
            win.webContents.getURL() === url,
        );
        const [win] = matches;
        if (matches.length !== 1 || !win || win.isVisible() || win.isFocused()) return null;
        // Request a fresh surface. The first copy can still be the previous route.
        const contents = win.webContents;
        contents.invalidate();
        await contents.capturePage();
        await contents.executeJavaScript(
          "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))",
        );
        const image = await contents.capturePage();
        if (image.isEmpty() || win.isDestroyed() || win.webContents.getURL() !== url) return null;
        return image.toPNG().toString("base64");
      },
      previewRelay: relayProof.previewRelay,
      ...(updateProof && { updates: updateProof.updates }),
      toggleOwnedWindow: (id: number) => toggle("direct", id),
      attachAppShortcuts: (driver: AppShortcutsProofDriver) => {
        if (!process.argv.includes("--agent-native-background-proof"))
          throw new Error("Background proof required");
        if (appShortcutsDriver) throw new Error("Shortcut proof already attached");
        appShortcutsDriver = driver;
      },
      appShortcuts: Object.freeze({
        inspect: () => appShortcutsDriver?.inspect() ?? null,
        invoke: (key: string) => {
          if (!appShortcutsDriver) throw new Error("Shortcut proof unavailable");
          return appShortcutsDriver.invoke(key);
        },
        prepare: (state: { visible: boolean; frontmost: boolean; appKey: string | null }) => {
          if (!appShortcutsDriver) throw new Error("Shortcut proof unavailable");
          return appShortcutsDriver.prepare(state);
        },
      }),
    }),
  });
  const cleanup = () => {
    relayProof.dispose();
    updateProof?.dispose();
    if (registration === "registered") globalShortcut.unregister(accelerator);
    registration = "cleaned";
    NodeInspector.close();
  };
  app.once("before-quit", cleanup);
  app.once("will-quit", cleanup);
  // A proof launch that names a project folder asks the renderer to open it through the app's
  // OWN activation path - the same request a Finder "open with" or a deep link produces - so a
  // proof profile can reach thread-level rows without a native folder picker.
  const proofProject = proofProjectRoot(process.argv, require("node:fs"));
  if (proofProject !== null) {
    void app.whenReady().then(async () => {
      for (let attempt = 0; attempt < 6; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 2500));
        const window = BrowserWindow.getAllWindows()[0];
        if (window === undefined) continue;
        window.webContents.send(
          "desktop:app-activation-request",
          proofProjectActivationRequest(
            `proof-project-${attempt}`,
            proofProject,
            require("node:os").platform(),
          ),
        );
      }
    });
  }
  void app
    .whenReady()
    .then(() => {
      if (registration === "cleaned") return;
      if (process.argv.includes("--agent-native-proof-no-shortcut")) {
        registration = "disabled";
        return;
      }
      try {
        if (
          !globalShortcut.register(accelerator, () => {
            try {
              toggle("os");
            } catch (error) {
              failure = error instanceof Error ? error.message : String(error);
            }
          })
        ) {
          registration = "failed";
          failure = "Electron rejected shortcut registration";
          return;
        }
        registration = "registered";
      } catch (error) {
        registration = "failed";
        failure = error instanceof Error ? error.message : String(error);
      }
    })
    .catch((error: unknown) => {
      registration = "failed";
      failure = error instanceof Error ? error.message : String(error);
    });
}
