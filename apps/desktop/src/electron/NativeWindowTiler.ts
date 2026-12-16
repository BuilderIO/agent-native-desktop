// @effect-diagnostics nodeBuiltinImport:off -- Window placement drives macOS System Events through osascript.
import * as NodeChildProcess from "node:child_process";
import * as HostProcess from "@t3tools/shared/HostProcess";

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Agent Native keeps the left sidebar and chat; the native app gets the rest. */
const SHELL_WIDTH_RATIO = 0.38;

/** Splits a display's work area into the shell (left) and the native app (right), with no gap or overlap. */
export function tileRects(workArea: Rect, ratio = SHELL_WIDTH_RATIO): { left: Rect; right: Rect } {
  const leftWidth = Math.round(workArea.width * ratio);
  return {
    left: { ...workArea, width: leftWidth },
    right: {
      x: workArea.x + leftWidth,
      y: workArea.y,
      width: workArea.width - leftWidth,
      height: workArea.height,
    },
  };
}

// Waits for the app's first window, then places it. Arguments arrive as argv so names never touch the script text.
const PLACE_SCRIPT = `on run argv
  set procName to item 1 of argv
  set px to (item 2 of argv) as integer
  set py to (item 3 of argv) as integer
  set pw to (item 4 of argv) as integer
  set ph to (item 5 of argv) as integer
  tell application "System Events"
    repeat 40 times
      if exists process procName then
        tell process procName
          if (count of windows) > 0 then
            set position of window 1 to {px, py}
            set size of window 1 to {pw, ph}
            set position of window 1 to {px, py}
            return "ok"
          end if
        end tell
      end if
      delay 0.5
    end repeat
  end tell
  return "timeout"
end run`;

export type NativeWindowMode = "docked" | "side-by-side" | "off";

const nativeWindowModes: readonly NativeWindowMode[] = ["docked", "side-by-side", "off"];

export interface TileWindow {
  readonly getBounds: () => Rect;
  readonly getContentBounds: () => Rect;
  readonly on: (event: DockEvent, listener: () => void) => unknown;
  readonly removeListener: (event: DockEvent, listener: () => void) => unknown;
  readonly setBounds: (bounds: Rect) => void;
  readonly isFullScreen: () => boolean;
  readonly isDestroyed: () => boolean;
}

export type DockEvent = "move" | "resize" | "minimize" | "restore" | "hide" | "show" | "closed";

export interface NativeWindowTilerOptions {
  readonly platform?: NodeJS.Platform;
  /** Work area of the display that best matches these bounds. */
  readonly workAreaFor: (bounds: Rect) => Rect;
  /** Runs osascript; rejects when it fails, such as when Accessibility is not granted. */
  readonly runScript?: (script: string, args: readonly string[]) => Promise<string>;
  /** Read at each launch. Defaults to docked; AGENT_NATIVE_NATIVE_WINDOW_MODE overrides it. */
  readonly mode?: () => NativeWindowMode;
}

export type TileResult =
  | { readonly tiled: true }
  | { readonly tiled: false; readonly reason: string };

const defaultRunScript = (script: string, args: readonly string[]) =>
  new Promise<string>((resolve, reject) => {
    NodeChildProcess.execFile(
      "/usr/bin/osascript",
      ["-e", script, ...args],
      { timeout: 30_000 },
      (error, stdout) => (error ? reject(error) : resolve(stdout.trim())),
    );
  });

export const defaultNativeWindowMode = (): NativeWindowMode => {
  const value = process.env.AGENT_NATIVE_NATIVE_WINDOW_MODE;
  return nativeWindowModes.find((mode) => mode === value) ?? "docked";
};

// Moves an already placed window, or shows and hides the whole app. Never waits.
const MOVE_SCRIPT = `on run argv
  set procName to item 1 of argv
  tell application "System Events"
    if not (exists process procName) then return "gone"
    tell process procName
      if (count of windows) is 0 then return "gone"
      set position of window 1 to {(item 2 of argv) as integer, (item 3 of argv) as integer}
      set size of window 1 to {(item 4 of argv) as integer, (item 5 of argv) as integer}
      set visible to true
    end tell
  end tell
  return "ok"
end run`;

const HIDE_SCRIPT = `on run argv
  tell application "System Events"
    if exists process (item 1 of argv) then set visible of process (item 1 of argv) to false
  end tell
  return "ok"
end run`;

/** The native app covers the right pane of the shell's content area. */
export function dockRect(contentBounds: Rect): Rect {
  return tileRects(contentBounds).right;
}

export interface NativeDock {
  /** Hides the native window (another tab, a host modal or drawer) or puts it back over the pane. */
  readonly setHidden: (hidden: boolean) => void;
  readonly dispose: () => void;
}

const DOCK_EVENTS: readonly DockEvent[] = [
  "move",
  "resize",
  "minimize",
  "restore",
  "hide",
  "show",
  "closed",
];

/** Places a just-launched native app next to or over Agent Native. Every method is safe: failures are results. */
export function createNativeWindowTiler(options: NativeWindowTilerOptions) {
  const platform = options.platform ?? HostProcess.Platform.defaultValue();
  const runScript = options.runScript ?? defaultRunScript;
  const mode = options.mode ?? defaultNativeWindowMode;
  const docks = new Map<string, { shell: TileWindow; dock: NativeDock }>();

  const rectArgs = (processName: string, rect: Rect) => [
    processName,
    String(Math.round(rect.x)),
    String(Math.round(rect.y)),
    String(Math.round(rect.width)),
    String(Math.round(rect.height)),
  ];

  async function sideBySide(shell: TileWindow, processName: string): Promise<TileResult> {
    const { left, right } = tileRects(options.workAreaFor(shell.getBounds()));
    // Place the native window first: without Accessibility it fails at once and the shell stays put.
    const placed = await runScript(PLACE_SCRIPT, rectArgs(processName, right));
    if (placed !== "ok") return { tiled: false, reason: "window-not-found" };
    if (shell.isDestroyed()) return { tiled: false, reason: "shell-unavailable" };
    shell.setBounds(left);
    return { tiled: true };
  }

  async function docked(shell: TileWindow, processName: string): Promise<TileResult> {
    docks.get(processName)?.dock.dispose();
    const placed = await runScript(
      PLACE_SCRIPT,
      rectArgs(processName, dockRect(shell.getContentBounds())),
    );
    if (placed !== "ok") return { tiled: false, reason: "window-not-found" };
    if (shell.isDestroyed()) return { tiled: false, reason: "shell-unavailable" };

    let hiddenByHost = false;
    let hiddenByShell = false;
    let latest = Promise.resolve();
    const apply = () => {
      latest = latest.then(async () => {
        try {
          if (shell.isDestroyed()) return;
          if (hiddenByHost || hiddenByShell) await runScript(HIDE_SCRIPT, [processName]);
          else
            await runScript(MOVE_SCRIPT, rectArgs(processName, dockRect(shell.getContentBounds())));
        } catch {
          // Accessibility was revoked or the app quit: leave both windows alone.
        }
      });
    };
    const onEvent = (event: DockEvent) => () => {
      if (event === "closed") return dispose();
      if (event === "minimize" || event === "hide") hiddenByShell = true;
      if (event === "restore" || event === "show") hiddenByShell = false;
      apply();
    };
    const listeners = DOCK_EVENTS.map((event) => [event, onEvent(event)] as const);
    function dispose() {
      for (const [event, listener] of listeners) shell.removeListener(event, listener);
      if (docks.get(processName)?.dock === dock) docks.delete(processName);
    }
    const dock: NativeDock = {
      setHidden(hidden) {
        if (hiddenByHost === hidden) return;
        hiddenByHost = hidden;
        apply();
      },
      dispose,
    };
    for (const [event, listener] of listeners) shell.on(event, listener);
    docks.set(processName, { shell, dock });
    return { tiled: true };
  }

  async function tile(shell: TileWindow, processName: string): Promise<TileResult> {
    if (platform !== "darwin") return { tiled: false, reason: "unsupported-platform" };
    try {
      const current = mode();
      if (current === "off") return { tiled: false, reason: "disabled" };
      if (shell.isDestroyed() || shell.isFullScreen())
        return { tiled: false, reason: "shell-unavailable" };
      return current === "docked"
        ? await docked(shell, processName)
        : await sideBySide(shell, processName);
    } catch {
      return { tiled: false, reason: "accessibility-unavailable" };
    }
  }

  /** The renderer calls this when the native app's tab is not showing or a host modal is open. */
  function setHidden(processName: string, hidden: boolean) {
    docks.get(processName)?.dock.setHidden(hidden);
  }

  return { tile, setHidden };
}
