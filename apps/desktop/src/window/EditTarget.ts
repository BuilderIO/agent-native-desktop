import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

export type EditCommand = "undo" | "redo" | "cut" | "copy" | "paste" | "selectAll";

type StrandedHostCommand = "cut" | "copy" | "paste" | "selectAll";
type AppKeyEditCommand = "undo" | "redo" | "selectAll";

interface RunEditCommandOptions {
  readonly triggeredByAccelerator?: boolean;
}

const FIRST_RESPONDER_ACTIONS: Record<EditCommand, string> = {
  undo: "undo:",
  redo: "redo:",
  cut: "cut:",
  copy: "copy:",
  paste: "paste:",
  selectAll: "selectAll:",
};

const EXEC_COMMAND_SCRIPTS: Record<StrandedHostCommand, string> = {
  cut: 'document.execCommand("cut")',
  copy: 'document.execCommand("copy")',
  paste: 'document.execCommand("paste")',
  selectAll: 'document.execCommand("selectAll")',
};

interface AppKeyShortcut {
  readonly keyCode: string;
  readonly code: string;
  readonly shiftKey: boolean;
}

const APP_KEY_SHORTCUTS: Record<AppKeyEditCommand, AppKeyShortcut> = {
  undo: { keyCode: "z", code: "KeyZ", shiftKey: false },
  redo: { keyCode: "z", code: "KeyZ", shiftKey: true },
  selectAll: { keyCode: "a", code: "KeyA", shiftKey: false },
};

const KEY_PROBE_SYMBOL = "agent-native.editMenuKeyProbe";
const KEY_PROBE_TIMEOUT_MS = 150;

class EditCommandError extends Schema.TaggedError<EditCommandError>()("EditCommandError", {
  command: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Could not run the ${this.command} edit command.`;
  }
}

// The contents each host window's last press landed in: the host page or one of its <webview>s.
const lastPressed = new WeakMap<Electron.WebContents, Electron.WebContents>();
// Serializes app-key edit commands per WebContents so rapid clicks each observe their own keydown.
const editKeyQueue = new WeakMap<Electron.WebContents, Promise<void>>();

/** Remembers which of `host` and its guests a person pressed last. */
export function trackEditTarget(host: Electron.WebContents, contents: Electron.WebContents): void {
  contents.on("before-mouse-event", (_event, mouse) => {
    if (mouse.type === "mouseDown" && !host.isDestroyed()) lastPressed.set(host, contents);
  });
}

/**
 * The host page a person pressed after a <webview>, which Chromium leaves focused: a press on the
 * host's own text moves no focus, so a native edit command would act on the page they left.
 */
function strandedHost(
  focused: Electron.WebContents | null | undefined,
): Electron.WebContents | null {
  const host = focused?.hostWebContents;
  if (!host || host.isDestroyed() || lastPressed.get(host) !== host) return null;
  return host;
}

function isStrandedHostCommand(command: EditCommand): command is StrandedHostCommand {
  return command in EXEC_COMMAND_SCRIPTS;
}

function isAppKeyEditCommand(command: EditCommand): command is AppKeyEditCommand {
  return command in APP_KEY_SHORTCUTS;
}

/**
 * Returns the focused frame when focus is inside an app (an embedded app iframe, a <webview> guest,
 * or an embedded app WebContentsView), and null for host chat/fields, Desktop windows, or dialogs.
 */
function focusedAppFrame(
  focused: Electron.WebContents | null | undefined,
): Electron.WebFrameMain | null {
  if (!focused || focused.isDestroyed()) return null;
  if (focused.hostWebContents) {
    return focused.focusedFrame ?? focused.mainFrame ?? null;
  }
  if (focused.focusedFrame && focused.focusedFrame !== focused.mainFrame) {
    return focused.focusedFrame;
  }
  const type = focused.getType?.();
  if (type === "webview" || type === "browserView") {
    return focused.focusedFrame ?? focused.mainFrame ?? null;
  }
  const ownerWindow = Electron.BrowserWindow?.fromWebContents?.(focused);
  if (ownerWindow && ownerWindow.webContents !== focused) {
    return focused.focusedFrame ?? focused.mainFrame ?? null;
  }
  return null;
}

function buildKeyProbeInstallScript(
  shortcut: AppKeyShortcut,
  metaKey: boolean,
  ctrlKey: boolean,
): string {
  const key = JSON.stringify(shortcut.keyCode);
  const code = JSON.stringify(shortcut.code);
  const shift = JSON.stringify(shortcut.shiftKey);
  const meta = JSON.stringify(metaKey);
  const ctrl = JSON.stringify(ctrlKey);
  const sym = JSON.stringify(KEY_PROBE_SYMBOL);
  return `(() => {
    const sym = Symbol.for(${sym});
    const prev = window[sym];
    if (prev && typeof prev.cleanup === "function") prev.cleanup();
    let settled = false;
    let resolvePromise;
    const promise = new Promise((resolve) => { resolvePromise = resolve; });
    let timer = 0;
    const finish = (prevented) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolvePromise(Boolean(prevented));
    };
    const onKeyDown = (event) => {
      const eventKey = typeof event.key === "string" ? event.key.toLowerCase() : "";
      if (
        (event.code !== ${code} && eventKey !== ${key}) ||
        Boolean(event.metaKey) !== ${meta} ||
        Boolean(event.ctrlKey) !== ${ctrl} ||
        Boolean(event.shiftKey) !== ${shift} ||
        Boolean(event.altKey)
      ) {
        return;
      }
      window.removeEventListener("keydown", onKeyDown, true);
      queueMicrotask(() => finish(event.defaultPrevented));
    };
    const cleanup = () => {
      clearTimeout(timer);
      window.removeEventListener("keydown", onKeyDown, true);
      if (window[sym] && window[sym].cleanup === cleanup) delete window[sym];
    };
    window.addEventListener("keydown", onKeyDown, true);
    timer = setTimeout(() => finish(false), ${KEY_PROBE_TIMEOUT_MS});
    window[sym] = { cleanup, promise };
    return true;
  })()`;
}

const READ_KEY_PROBE_SCRIPT = `(() => {
  const sym = Symbol.for(${JSON.stringify(KEY_PROBE_SYMBOL)});
  const probe = window[sym];
  return probe && probe.promise ? probe.promise : false;
})()`;

const CLEANUP_KEY_PROBE_SCRIPT = `(() => {
  const sym = Symbol.for(${JSON.stringify(KEY_PROBE_SYMBOL)});
  const probe = window[sym];
  if (probe && typeof probe.cleanup === "function") probe.cleanup();
})()`;

/**
 * Sends the same key chord the user presses on the keyboard to a focused app frame, and falls back
 * to the native edit command only when the app did not preventDefault() the keydown.
 */
async function dispatchAppEditKey(
  focused: Electron.WebContents,
  appFrame: Electron.WebFrameMain,
  command: AppKeyEditCommand,
  platform: string,
): Promise<void> {
  const shortcut = APP_KEY_SHORTCUTS[command];
  const isDarwin = platform === "darwin";
  const modifiers: Array<"meta" | "control" | "shift"> = [isDarwin ? "meta" : "control"];
  if (shortcut.shiftKey) modifiers.push("shift");

  if (appFrame.detached || typeof appFrame.executeJavaScript !== "function") {
    if (!focused.isDestroyed()) runNativeEditCommand(focused, command, platform);
    return;
  }

  let probeInstalled = false;
  try {
    probeInstalled = Boolean(
      await appFrame.executeJavaScript(
        buildKeyProbeInstallScript(shortcut, isDarwin, !isDarwin),
        false,
      ),
    );
  } catch {
    probeInstalled = false;
  }

  if (!probeInstalled) {
    if (!focused.isDestroyed()) runNativeEditCommand(focused, command, platform);
    return;
  }

  if (
    focused.isDestroyed() ||
    appFrame.detached ||
    (focused.focusedFrame ?? focused.mainFrame) !== appFrame
  ) {
    if (!appFrame.detached) {
      await appFrame.executeJavaScript(CLEANUP_KEY_PROBE_SCRIPT, false).catch(() => {});
    }
    return;
  }

  try {
    focused.sendInputEvent({ type: "rawKeyDown", keyCode: shortcut.keyCode, modifiers });
    focused.sendInputEvent({ type: "keyUp", keyCode: shortcut.keyCode, modifiers });
  } catch {
    await appFrame.executeJavaScript(CLEANUP_KEY_PROBE_SCRIPT, false).catch(() => {});
    if (!focused.isDestroyed()) runNativeEditCommand(focused, command, platform);
    return;
  }

  let prevented = false;
  try {
    prevented = Boolean(await appFrame.executeJavaScript(READ_KEY_PROBE_SCRIPT, false));
  } catch {
    prevented = false;
  }

  if (
    !prevented &&
    !focused.isDestroyed() &&
    !appFrame.detached &&
    (focused.focusedFrame ?? focused.mainFrame) === appFrame
  ) {
    runNativeEditCommand(focused, command, platform);
  }
}

function enqueueAppEditKey(
  focused: Electron.WebContents,
  appFrame: Electron.WebFrameMain,
  command: AppKeyEditCommand,
  platform: string,
): Promise<void> {
  const previous = editKeyQueue.get(focused) ?? Promise.resolve();
  const current = previous
    .catch(() => {})
    .then(() => dispatchAppEditKey(focused, appFrame, command, platform));
  editKeyQueue.set(focused, current);
  return current.finally(() => {
    if (editKeyQueue.get(focused) === current) editKeyQueue.delete(focused);
  });
}

/** Runs an Edit menu command where the person last pressed, else where Chromium has focus. */
export const runEditCommand = (
  command: EditCommand,
  platform: string,
  options?: RunEditCommandOptions,
) =>
  Effect.suspend(() => {
    const focused = Electron.webContents.getFocusedWebContents();
    const host = strandedHost(focused);
    if (host) {
      if (!isStrandedHostCommand(command)) {
        return Effect.sync(() => runNativeEditCommand(focused, command, platform));
      }
      // A mounted guest can still report focus after the composer takes the caret.
      // Chromium denies scripted paste, so use native paste only with the host frame focused.
      if (command === "paste" && host.focusedFrame === host.mainFrame) {
        return Effect.sync(() => host.paste());
      }
      // WebContents.copy() and its siblings act on the focused frame, which is still the guest's.
      return Effect.tryPromise({
        try: () => host.executeJavaScript(EXEC_COMMAND_SCRIPTS[command], true),
        catch: (cause) => new EditCommandError({ command, cause }),
      }).pipe(Effect.asVoid);
    }

    if (options?.triggeredByAccelerator !== true && isAppKeyEditCommand(command)) {
      const appFrame = focusedAppFrame(focused);
      if (focused && appFrame) {
        return Effect.tryPromise({
          try: () => enqueueAppEditKey(focused, appFrame, command, platform),
          catch: (cause) => new EditCommandError({ command, cause }),
        });
      }
    }

    return Effect.sync(() => runNativeEditCommand(focused, command, platform));
  });

function runNativeEditCommand(
  focused: Electron.WebContents | null,
  command: EditCommand,
  platform: string,
): void {
  // The first responder also covers native text fields, such as a dialog's.
  if (platform === "darwin") {
    Electron.Menu.sendActionToFirstResponder(FIRST_RESPONDER_ACTIONS[command]);
  } else if (focused && !focused.isDestroyed()) {
    focused[command]();
  }
}
