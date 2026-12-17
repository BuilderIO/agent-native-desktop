import type { BrowserWindow, MessageBoxOptions, MessageBoxReturnValue } from "electron";

/**
 * Editor frames sit inside the host window, so Electron's guest beforeunload never sees them.
 * They report `data-unsaved-changes`; frames that report nothing, or whose "false" the guest did
 * not confirm just now, count as possibly unsaved.
 */
const EDITOR_FRAMES_SCRIPT = `(async () => {
  const pending = [];
  window.dispatchEvent(new CustomEvent("agent-native:flush-editors", { detail: { pending } }));
  const synced = (await Promise.all(pending)).every(Boolean);
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { synced, frames: Array.from(document.querySelectorAll("iframe[data-launcher-app-frame]"), (frame) => ({ id: frame.dataset.editorId || "", title: frame.title || "", unsaved: frame.dataset.unsavedChanges ?? null })) };
})()`;
const QUERY_TIMEOUT_MS = 1_000;

type EditorProtection = { readonly title: string; readonly known: boolean };

/** Editors that may hold work without telling the host: stock FigCraft, PhotoCraft and its copies. */
function reportsNothing(id: string) {
  return id === "figcraft" || id === "photocraft" || id.startsWith("photo-copy-");
}

/** Null when the page's answer cannot be read; a clean page answers with an empty list. */
function protectedEditors(reply: unknown): EditorProtection[] | null {
  if (!reply || typeof reply !== "object") return null;
  const { synced, frames } = reply as Record<string, unknown>;
  if (typeof synced !== "boolean" || !Array.isArray(frames)) return null;
  const found: EditorProtection[] = [];
  for (const frame of frames) {
    if (!frame || typeof frame !== "object") return null;
    const { id, title, unsaved } = frame as Record<string, unknown>;
    const name = typeof title === "string" ? title : "";
    if (unsaved === "true") found.push({ title: name, known: true });
    else if (unsaved === "false" && !synced) found.push({ title: name, known: false });
    else if (unsaved === null && typeof id === "string" && reportsNothing(id))
      found.push({ title: name, known: false });
  }
  return found;
}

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

async function readEditors(window: BrowserWindow): Promise<EditorProtection[] | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const reply = await Promise.race([
      window.webContents.executeJavaScript(EDITOR_FRAMES_SCRIPT),
      new Promise<null>((resolve) => {
        // @effect-diagnostics-next-line globalTimers:off - Bound a renderer query outside the Effect runtime.
        timer = setTimeout(() => resolve(null), QUERY_TIMEOUT_MS);
      }),
    ]);
    return protectedEditors(reply);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The open editors that warrant a question. A live window that cannot be read, even after one
 * retry (a busy renderer under load), counts as possibly unsaved rather than as clean.
 */
async function editorsToConfirm(window: BrowserWindow): Promise<EditorProtection[]> {
  if (window.isDestroyed()) return [];
  const answer = (await readEditors(window)) ?? (await readEditors(window));
  if (answer) return answer;
  return window.isDestroyed() ? [] : [{ title: "Your open editors", known: false }];
}

/** Resolves true when it is fine to go on: nothing to protect, or the person chose to discard it. */
export async function confirmDiscardUnsavedEditors(
  windows: readonly BrowserWindow[],
  action: "quit" | "close",
): Promise<boolean> {
  let host: BrowserWindow | undefined;
  const editors: EditorProtection[] = [];
  for (const window of windows) {
    const found = await editorsToConfirm(window);
    if (found.length === 0) continue;
    host ??= window;
    editors.push(...found);
  }
  if (!host) return true;
  const label = (editor: EditorProtection) => editor.title || "Untitled";
  const known = [...new Set(editors.filter((editor) => editor.known).map(label))];
  const unknown = [...new Set(editors.filter((editor) => !editor.known).map(label))].filter(
    (name) => !known.includes(name),
  );
  const verb = action === "quit" ? "Quit" : "Close";
  const detail = [
    known.length
      ? `${known.join(", ")} ${known.length === 1 ? "has" : "have"} changes that are not saved.`
      : "",
    unknown.length
      ? `${unknown.join(", ")} may ${known.length ? "also " : ""}have changes that are not saved.`
      : "",
    "Save or export your work first, or discard it.",
  ]
    .filter(Boolean)
    .join(" ");
  const show = deps?.showMessageBox ?? defaultShowMessageBox;
  const { response } = await show(host, {
    type: "warning",
    buttons: ["Cancel", `Discard and ${verb}`],
    defaultId: 0,
    cancelId: 0,
    message: known.length
      ? `${verb} with unsaved changes?`
      : `${verb} with possibly unsaved changes?`,
    detail,
  });
  return response === 1;
}

export function hasWatchedEditorWindows(): boolean {
  return [...watched].some((window) => !window.isDestroyed());
}

/** Null when no window is watched, so a quit with nothing open never waits. */
export function confirmUnsavedEditorsQuit(): Promise<boolean> | null {
  const windows = [...watched].filter((window) => !window.isDestroyed());
  return windows.length ? confirmDiscardUnsavedEditors(windows, "quit") : null;
}
