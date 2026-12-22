// oxlint-disable effecttsgo/node-builtin-import -- Window placement drives macOS System Events through osascript.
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
export function tileRects(
  workArea: Rect,
  minimumWidth = 0,
  preferredWidth = 0,
): { left: Rect; right: Rect } {
  const leftWidth = Math.max(
    minimumWidth,
    preferredWidth,
    Math.round(workArea.width * SHELL_WIDTH_RATIO),
  );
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
  set targetKey to item 1 of argv
  set px to (item 2 of argv) as integer
  set py to (item 3 of argv) as integer
  set pw to (item 4 of argv) as integer
  set ph to (item 5 of argv) as integer
  tell application "System Events"
    repeat 40 times
      if targetKey starts with "pid:" then
        set targetPID to (text 5 thru -1 of targetKey) as integer
        set candidates to (every application process whose unix id is targetPID)
      else
        set candidates to (every application process whose name is targetKey)
      end if
      if (count of candidates) is 1 then
        tell item 1 of candidates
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
  readonly getMinimumSize: () => number[];
  readonly setBounds: (bounds: Rect) => void;
  readonly isVisible: () => boolean;
  readonly isMinimized: () => boolean;
  readonly isFullScreen: () => boolean;
  readonly isDestroyed: () => boolean;
  /** Only a window the person is using may be rearranged by a launch. */
  readonly isFocused?: () => boolean;
}

export interface TileOptions {
  /** Least shell width that still fits the chat beside its app picker. */
  readonly shellWidth?: number;
  /** Least width the native app needs; below it nothing moves. */
  readonly nativeMinimumWidth?: number;
}

export interface NativeWindowTilerOptions {
  readonly platform?: NodeJS.Platform;
  /** Work area of the display that best matches these bounds. */
  readonly workAreaFor: (bounds: Rect) => Rect;
  /** Runs osascript; rejects when it fails, such as when Accessibility is not granted. */
  readonly runScript?: (script: string, args: readonly string[]) => Promise<string>;
  /** Read at each launch. Defaults to side by side; AGENT_NATIVE_NATIVE_WINDOW_MODE overrides it. */
  readonly mode?: () => NativeWindowMode;
  /** Calls back once when the process is gone. Returns a cancel function. */
  readonly onProcessExit?: (pid: number, callback: () => void) => () => void;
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

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

const defaultOnProcessExit = (pid: number, callback: () => void) => {
  // oxlint-disable-next-line effecttsgo/global-timers -- Watches one native app process for exit.
  const timer = setInterval(() => {
    if (isAlive(pid)) return;
    clearInterval(timer);
    callback();
  }, 2_000);
  timer.unref();
  return () => clearInterval(timer);
};

export const defaultNativeWindowMode = (): NativeWindowMode => {
  const value = process.env.AGENT_NATIVE_NATIVE_WINDOW_MODE;
  return nativeWindowModes.find((mode) => mode === value) ?? "side-by-side";
};

/** Places a just-launched native app next to Agent Native. Every method is safe: failures are results. */
export function createNativeWindowTiler(options: NativeWindowTilerOptions) {
  const platform = options.platform ?? HostProcess.Platform.defaultValue();
  const runScript = options.runScript ?? defaultRunScript;
  const mode = options.mode ?? defaultNativeWindowMode;
  const onProcessExit = options.onProcessExit ?? defaultOnProcessExit;
  // Processes whose placement is still in effect, so a second Open never re-snapshots a tiled shell.
  const tiledPids = new Set<number>();

  const rectArgs = (processName: string, rect: Rect) => [
    processName,
    String(Math.round(rect.x)),
    String(Math.round(rect.y)),
    String(Math.round(rect.width)),
    String(Math.round(rect.height)),
  ];

  function unavailable(shell: TileWindow): TileResult | undefined {
    if (mode() === "off") return { tiled: false, reason: "disabled" };
    if (shell.isFocused && !shell.isFocused()) return { tiled: false, reason: "shell-not-focused" };
    if (shell.isDestroyed() || !shell.isVisible() || shell.isMinimized() || shell.isFullScreen())
      return { tiled: false, reason: "shell-unavailable" };
    return undefined;
  }

  async function sideBySide(
    shell: TileWindow,
    processName: string,
    tileOptions: TileOptions,
    pid?: number,
  ): Promise<TileResult> {
    const initial = shell.getBounds();
    const [minimumWidth, minimumHeight] = shell.getMinimumSize();
    const { left, right } = tileRects(
      options.workAreaFor(initial),
      minimumWidth,
      tileOptions.shellWidth,
    );
    if (
      right.width <= 0 ||
      right.width < (tileOptions.nativeMinimumWidth ?? 0) ||
      left.height < (minimumHeight ?? 0)
    )
      return { tiled: false, reason: "insufficient-space" };
    // Place the native window first: without Accessibility it fails at once and the shell stays put.
    const placed = await runScript(PLACE_SCRIPT, rectArgs(processName, right));
    if (placed !== "ok") return { tiled: false, reason: "window-not-found" };
    // The native app can take seconds to open. Keep any layout the user chose in the meantime.
    const stopped = unavailable(shell);
    if (stopped) return stopped;
    const current = shell.getBounds();
    if (
      current.x !== initial.x ||
      current.y !== initial.y ||
      current.width !== initial.width ||
      current.height !== initial.height
    )
      return { tiled: false, reason: "shell-changed" };
    shell.setBounds(left);
    if (pid !== undefined) {
      tiledPids.add(pid);
      onProcessExit(pid, () => {
        tiledPids.delete(pid);
        if (shell.isDestroyed() || shell.isMinimized() || shell.isFullScreen()) return;
        const now = shell.getBounds();
        // Only undo our own layout; a shell the person moved since stays where they put it.
        if (
          now.x === left.x &&
          now.y === left.y &&
          now.width === left.width &&
          now.height === left.height
        )
          shell.setBounds(initial);
      });
    }
    return { tiled: true };
  }

  async function tile(
    shell: TileWindow,
    processName: string,
    tileOptions: TileOptions = {},
    pid?: number,
  ): Promise<TileResult> {
    if (platform !== "darwin") return { tiled: false, reason: "unsupported-platform" };
    try {
      const stopped = unavailable(shell);
      if (stopped) return stopped;
      return await sideBySide(shell, processName, tileOptions, pid);
    } catch {
      return { tiled: false, reason: "accessibility-unavailable" };
    }
  }

  function tileProcess(
    shell: TileWindow,
    pid: number,
    tileOptions?: TileOptions,
  ): Promise<TileResult> {
    if (!Number.isSafeInteger(pid) || pid <= 0)
      return Promise.resolve({ tiled: false, reason: "invalid-pid" });
    if (tiledPids.has(pid)) return Promise.resolve({ tiled: false, reason: "already-tiled" });
    return tile(shell, `pid:${pid}`, tileOptions, pid);
  }

  return { tile, tileProcess };
}
