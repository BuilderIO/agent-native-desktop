import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

export type EditCommand = "cut" | "copy" | "paste" | "selectAll";

const FIRST_RESPONDER_ACTIONS: Record<EditCommand, string> = {
  cut: "cut:",
  copy: "copy:",
  paste: "paste:",
  selectAll: "selectAll:",
};

const EXEC_COMMAND_SCRIPTS: Record<EditCommand, string> = {
  cut: 'document.execCommand("cut")',
  copy: 'document.execCommand("copy")',
  paste: 'document.execCommand("paste")',
  selectAll: 'document.execCommand("selectAll")',
};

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

/** Runs an Edit menu command where the person last pressed, else where Chromium has focus. */
export const runEditCommand = (command: EditCommand, platform: string) =>
  Effect.suspend(() => {
    const focused = Electron.webContents.getFocusedWebContents();
    const host = strandedHost(focused);
    if (host) {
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
