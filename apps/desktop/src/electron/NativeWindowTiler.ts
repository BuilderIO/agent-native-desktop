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

export type NativeWindowMode = "side-by-side" | "off";

const nativeWindowModes: readonly NativeWindowMode[] = ["side-by-side", "off"];

export interface TileWindow {
  readonly getBounds: () => Rect;
  readonly setBounds: (bounds: Rect) => void;
  readonly isFullScreen: () => boolean;
  readonly isDestroyed: () => boolean;
}

export interface NativeWindowTilerOptions {
  readonly platform?: NodeJS.Platform;
  /** Work area of the display that best matches these bounds. */
  readonly workAreaFor: (bounds: Rect) => Rect;
  /** Runs osascript; rejects when it fails, such as when Accessibility is not granted. */
  readonly runScript?: (script: string, args: readonly string[]) => Promise<string>;
  /** Read at each launch. Defaults to side by side; AGENT_NATIVE_NATIVE_WINDOW_MODE overrides it. */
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
  return nativeWindowModes.find((mode) => mode === value) ?? "side-by-side";
};

/** Places a just-launched native app next to Agent Native. Every method is safe: failures are results. */
export function createNativeWindowTiler(options: NativeWindowTilerOptions) {
  const platform = options.platform ?? HostProcess.Platform.defaultValue();
  const runScript = options.runScript ?? defaultRunScript;
  const mode = options.mode ?? defaultNativeWindowMode;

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

  async function tile(shell: TileWindow, processName: string): Promise<TileResult> {
    if (platform !== "darwin") return { tiled: false, reason: "unsupported-platform" };
    try {
      const current = mode();
      if (current === "off") return { tiled: false, reason: "disabled" };
      if (shell.isDestroyed() || shell.isFullScreen())
        return { tiled: false, reason: "shell-unavailable" };
      return await sideBySide(shell, processName);
    } catch {
      return { tiled: false, reason: "accessibility-unavailable" };
    }
  }

  return { tile };
}
