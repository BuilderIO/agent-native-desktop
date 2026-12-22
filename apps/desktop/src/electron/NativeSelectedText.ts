// oxlint-disable effecttsgo/node-builtin-import -- Reading a native app's selection drives macOS System Events through osascript.
import * as NodeChildProcess from "node:child_process";
import * as HostProcess from "@t3tools/shared/HostProcess";

/** Only AppFlowy uses the process-name reader. Managed Ghostty requires its verified PID and bundle. */
const SELECTABLE_PROCESSES: ReadonlySet<string> = new Set(["AppFlowy"]);

/** The same cap the chat chip keeps, so a huge selection never travels further than it is shown. */
export const MAX_NATIVE_SELECTION_CHARS = 2000;

// Reads AXSelectedText of the process's focused element. Never waits, never activates the app.
const READ_SCRIPT = `on run argv
  set procName to item 1 of argv
  tell application "System Events"
    if not (exists process procName) then return ""
    try
      tell process procName
        set focused to value of attribute "AXFocusedUIElement"
        set picked to value of attribute "AXSelectedText" of focused
        if picked is missing value then return ""
        return picked
      end tell
    on error
      return ""
    end try
  end tell
end run`;

export interface NativeSelectedTextOptions {
  readonly platform?: NodeJS.Platform;
  /** Runs osascript; rejects when it fails, such as when Accessibility is not granted. */
  readonly runScript?: (script: string, args: readonly string[]) => Promise<string>;
}

const defaultRunScript = (script: string, args: readonly string[]) =>
  new Promise<string>((resolve, reject) => {
    NodeChildProcess.execFile(
      "/usr/bin/osascript",
      ["-e", script, ...args],
      { timeout: 5_000 },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });

/** Control characters other than layout whitespace make the text unfit to share. */
export function cleanSelectedText(raw: string): string {
  const text = raw.replace(/\r\n?/g, "\n").replace(/\n$/, "");
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if ((code < 32 && code !== 10 && code !== 9) || code === 127) return "";
  }
  return text.trim() ? text.slice(0, MAX_NATIVE_SELECTION_CHARS) : "";
}

/** Returns the highlighted text, or "" when nothing is selected or macOS refuses (no Accessibility, not macOS). */
export function createNativeSelectedTextReader(options: NativeSelectedTextOptions = {}) {
  const platform = options.platform ?? HostProcess.Platform.defaultValue();
  const runScript = options.runScript ?? defaultRunScript;
  return async function read(processName: string): Promise<string> {
    if (platform !== "darwin" || !SELECTABLE_PROCESSES.has(processName)) return "";
    try {
      return cleanSelectedText(await runScript(READ_SCRIPT, [processName]));
    } catch {
      return "";
    }
  };
}
