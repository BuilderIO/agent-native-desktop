import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

export type EditCommand = "undo" | "redo" | "cut" | "copy" | "paste" | "selectAll";

type StrandedHostCommand = "cut" | "copy" | "paste" | "selectAll";
type AppKeyEditCommand = "undo" | "redo" | "selectAll";

interface RunEditCommandOptions {
  readonly triggeredByAccelerator?: boolean;
}

interface RecordedKeyInput {
  readonly key: string;
  readonly code: string;
  readonly meta: boolean;
  readonly control: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
  readonly at: number;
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
  readonly key: string;
  readonly code: string;
  readonly keyCode: number;
  readonly shiftKey: boolean;
}

const APP_KEY_SHORTCUTS: Record<AppKeyEditCommand, AppKeyShortcut> = {
  undo: { key: "z", code: "KeyZ", keyCode: 90, shiftKey: false },
  redo: { key: "z", code: "KeyZ", keyCode: 90, shiftKey: true },
  selectAll: { key: "a", code: "KeyA", keyCode: 65, shiftKey: false },
};

const REAL_KEY_ACCEL_WINDOW_MS = 1000;
const MAX_RECORDED_REAL_KEYS = 20;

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
// Serializes app-key edit commands per WebContents so rapid menu clicks run in strict order.
const editKeyQueue = new WeakMap<Electron.WebContents, Promise<void>>();
// Tracks real keyboard edit shortcuts via before-input-event because macOS reports
// triggeredByAccelerator=true for keyboard menu navigation (Return) and AXPress too.
const trackedRealKeyContents = new WeakSet<Electron.WebContents>();
const recentRealEditKeys = new WeakMap<Electron.WebContents, Array<RecordedKeyInput>>();
let appContentsHooked = false;

function matchesRecordedCommand(
  recorded: RecordedKeyInput,
  command: AppKeyEditCommand,
  platform: string,
): boolean {
  if (recorded.alt) return false;
  const isDarwin = platform === "darwin";
  if (isDarwin ? !recorded.meta || recorded.control : !recorded.control || recorded.meta) {
    return false;
  }
  const shortcut = APP_KEY_SHORTCUTS[command];
  return (
    (recorded.key === shortcut.key || recorded.code === shortcut.code) &&
    recorded.shift === shortcut.shiftKey
  );
}

function trackRealEditKeys(contents: Electron.WebContents): void {
  if (trackedRealKeyContents.has(contents) || typeof contents.on !== "function") return;
  trackedRealKeyContents.add(contents);
  contents.on("before-input-event", (_event, input) => {
    if (input.type !== "keyDown" || input.isComposing || input.alt) return;
    if (!input.meta && !input.control) return;
    const key = input.key.toLowerCase();
    if (key !== "z" && key !== "a" && input.code !== "KeyZ" && input.code !== "KeyA") return;
    const now = performance.now();
    const list = (recentRealEditKeys.get(contents) ?? []).filter(
      (entry) => now - entry.at <= REAL_KEY_ACCEL_WINDOW_MS,
    );
    list.push({
      key,
      code: input.code,
      meta: input.meta,
      control: input.control,
      shift: input.shift,
      alt: input.alt,
      at: now,
    });
    if (list.length > MAX_RECORDED_REAL_KEYS) {
      list.splice(0, list.length - MAX_RECORDED_REAL_KEYS);
    }
    recentRealEditKeys.set(contents, list);
  });
}

function ensureAppEditKeyTracking(): void {
  if (appContentsHooked) return;
  appContentsHooked = true;
  if (typeof Electron.webContents?.getAllWebContents === "function") {
    for (const contents of Electron.webContents.getAllWebContents()) {
      if (!contents.isDestroyed()) trackRealEditKeys(contents);
    }
  }
  if (typeof Electron.app?.on === "function") {
    Electron.app.on("web-contents-created", (_event, contents) => {
      trackRealEditKeys(contents);
    });
  }
}

/** Remembers which of `host` and its guests a person pressed last. */
export function trackEditTarget(host: Electron.WebContents, contents: Electron.WebContents): void {
  ensureAppEditKeyTracking();
  trackRealEditKeys(contents);
  contents.on("before-mouse-event", (_event, mouse) => {
    if (mouse.type === "mouseDown" && !host.isDestroyed()) lastPressed.set(host, contents);
  });
}

/**
 * Distinguishes a genuine keyboard shortcut fallback from a menu invocation (including keyboard
 * menu Return and VoiceOver/AXPress, which macOS also flags with triggeredByAccelerator=true).
 */
function isRealKeyAccelerator(
  focused: Electron.WebContents | null,
  command: AppKeyEditCommand,
  platform: string,
  options: RunEditCommandOptions | undefined,
): boolean {
  if (options?.triggeredByAccelerator !== true) return false;
  if (!focused || focused.isDestroyed()) return true;
  if (!trackedRealKeyContents.has(focused)) return true;
  const existing = recentRealEditKeys.get(focused);
  if (!existing || existing.length === 0) return false;
  const now = performance.now();
  const fresh = existing.filter((entry) => now - entry.at <= REAL_KEY_ACCEL_WINDOW_MS);
  const matchIndex = fresh.findIndex((entry) => matchesRecordedCommand(entry, command, platform));
  if (matchIndex >= 0) {
    fresh.splice(matchIndex, 1);
    if (fresh.length > 0) recentRealEditKeys.set(focused, fresh);
    else recentRealEditKeys.delete(focused);
    return true;
  }
  if (fresh.length > 0) recentRealEditKeys.set(focused, fresh);
  else recentRealEditKeys.delete(focused);
  return false;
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

function buildDispatchKeyScript(shortcut: AppKeyShortcut, isDarwin: boolean): string {
  // On macOS, Cmd+Shift+Z delivers lowercase "z"; on Windows/Linux, Ctrl+Shift+Z delivers "Z".
  const key = JSON.stringify(
    !isDarwin && shortcut.shiftKey ? shortcut.key.toUpperCase() : shortcut.key,
  );
  const code = JSON.stringify(shortcut.code);
  const keyCode = JSON.stringify(shortcut.keyCode);
  const shift = JSON.stringify(shortcut.shiftKey);
  const meta = JSON.stringify(isDarwin);
  const ctrl = JSON.stringify(!isDarwin);
  return `(() => {
    let target = document.activeElement;
    while (
      target &&
      target.shadowRoot &&
      target.shadowRoot.activeElement &&
      target.shadowRoot.activeElement !== target
    ) {
      target = target.shadowRoot.activeElement;
    }
    target = target || document.body || window;
    const init = {
      key: ${key},
      code: ${code},
      keyCode: ${keyCode},
      which: ${keyCode},
      metaKey: ${meta},
      ctrlKey: ${ctrl},
      shiftKey: ${shift},
      altKey: false,
      bubbles: true,
      cancelable: true,
      composed: true,
    };
    const down = new KeyboardEvent("keydown", init);
    target.dispatchEvent(down);
    target.dispatchEvent(new KeyboardEvent("keyup", init));
    return down.defaultPrevented;
  })()`;
}

/**
 * Dispatches the shortcut keydown/keyup inside the focused app frame (including cross-origin
 * OOPIFs where WebContents.sendInputEvent does not reach the subframe), and runs the native edit
 * command only when the app did not preventDefault() the keydown.
 */
async function dispatchAppEditKey(
  focused: Electron.WebContents,
  appFrame: Electron.WebFrameMain,
  command: AppKeyEditCommand,
  platform: string,
): Promise<void> {
  const shortcut = APP_KEY_SHORTCUTS[command];
  const isDarwin = platform === "darwin";

  if (appFrame.detached || typeof appFrame.executeJavaScript !== "function") {
    if (!focused.isDestroyed()) runNativeEditCommand(focused, command, platform);
    return;
  }

  if (
    focused.isDestroyed() ||
    appFrame.detached ||
    (focused.focusedFrame ?? focused.mainFrame) !== appFrame
  ) {
    return;
  }

  let prevented = false;
  try {
    prevented = Boolean(
      await appFrame.executeJavaScript(buildDispatchKeyScript(shortcut, isDarwin), true),
    );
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
    ensureAppEditKeyTracking();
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

    if (
      isAppKeyEditCommand(command) &&
      !isRealKeyAccelerator(focused, command, platform, options)
    ) {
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
