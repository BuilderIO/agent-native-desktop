import type { BrowserWindow, MessageBoxOptions, MessageBoxReturnValue } from "electron";

/**
 * Editors such as PhotoCraft, FigCraft and a PhotoCraft copy run as frames inside the host window, so
 * Electron's guest beforeunload veto never sees them. Their frames carry `data-unsaved-changes`
 * while a document has edits, and that is the only signal the window needs to ask before it goes.
 */
const UNSAVED_FRAMES_SCRIPT = `Array.from(document.querySelectorAll('iframe[data-unsaved-changes="true"]'), (frame) => frame.title || "")`;
const QUERY_TIMEOUT_MS = 1_000;

export interface UnsavedEditorsDeps {
  readonly showMessageBox: (
    window: BrowserWindow,
    options: MessageBoxOptions,
  ) => Promise<MessageBoxReturnValue>;
}

const watched = new Set<BrowserWindow>();
let deps: UnsavedEditorsDeps | undefined;

async function defaultShowMessageBox(window: BrowserWindow, options: MessageBoxOptions) {
  const { dialog } = await import("electron");
  return dialog.showMessageBox(window, options);
}

/** Registers a host window whose editors are asked about before the app or the window goes. */
export function watchUnsavedEditors(window: BrowserWindow): () => void {
  watched.add(window);
  const stop = () => {
    watched.delete(window);
  };
  window.once("closed", stop);
  return stop;
}

/** Test seam: replaces the native dialog. */
export function setUnsavedEditorsDeps(next: UnsavedEditorsDeps | undefined) {
  deps = next;
}

/** Titles of the open editors with unsaved changes; empty when the page cannot answer in time. */
export async function unsavedEditorNames(window: BrowserWindow): Promise<string[]> {
  if (window.isDestroyed()) return [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const reply = await Promise.race([
      window.webContents.executeJavaScript(UNSAVED_FRAMES_SCRIPT),
      new Promise<null>((resolve) => {
        // @effect-diagnostics-next-line globalTimers:off - Bound a renderer query outside the Effect runtime.
        timer = setTimeout(() => resolve(null), QUERY_TIMEOUT_MS);
      }),
    ]);
    return Array.isArray(reply)
      ? reply.filter((name): name is string => typeof name === "string")
      : [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/** Resolves true when it is fine to go on: nothing is unsaved, or the person chose to discard it. */
export async function confirmDiscardUnsavedEditors(
  windows: readonly BrowserWindow[],
  action: "quit" | "close",
): Promise<boolean> {
  let host: BrowserWindow | undefined;
  const names: string[] = [];
  for (const window of windows) {
    const found = await unsavedEditorNames(window);
    if (found.length === 0) continue;
    host ??= window;
    names.push(...found);
  }
  if (!host) return true;
  const labels = [...new Set(names.map((name) => name || "Untitled"))];
  const show = deps?.showMessageBox ?? defaultShowMessageBox;
  const { response } = await show(host, {
    type: "warning",
    buttons: ["Cancel", action === "quit" ? "Discard and Quit" : "Discard and Close"],
    defaultId: 0,
    cancelId: 0,
    message: action === "quit" ? "Quit with unsaved changes?" : "Close with unsaved changes?",
    detail: `${labels.join(", ")} ${labels.length === 1 ? "has" : "have"} changes that are not saved. Save or export your work first, or discard it.`,
  });
  return response === 1;
}

/** Null when no window is watched, so a quit with nothing open never waits. */
export function confirmUnsavedEditorsQuit(): Promise<boolean> | null {
  const windows = [...watched].filter((window) => !window.isDestroyed());
  return windows.length ? confirmDiscardUnsavedEditors(windows, "quit") : null;
}
