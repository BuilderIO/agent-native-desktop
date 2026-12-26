import {
  CHECK_CHAT_IMAGES_EVENT,
  FLUSH_EDITORS_EVENT,
  protectedEditors,
  type EditorProtection,
} from "@agent-native/shell/unsavedEditors";
import type {
  BrowserWindow,
  MessageBoxOptions,
  MessageBoxReturnValue,
  WebContents,
} from "electron";
import { msg } from "gt-i18n";
import { m } from "../i18n/messages.ts";

type UnsavedWork = EditorProtection | "chatImages";

/**
 * Editor frames sit inside the host window, so Electron's guest beforeunload never sees them.
 * They report `data-unsaved-changes`; frames that report nothing, or whose "false" the guest did
 * not confirm just now, count as possibly unsaved.
 */
const EDITOR_FRAMES_SCRIPT = `(async () => {
  const pending = [];
  window.dispatchEvent(new CustomEvent(${JSON.stringify(FLUSH_EDITORS_EVENT)}, { detail: { pending } }));
  const synced = (await Promise.all(pending)).every(Boolean);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const unsavedChatImages = !window.dispatchEvent(new Event(${JSON.stringify(CHECK_CHAT_IMAGES_EVENT)}, { cancelable: true }));
  return { synced, unsavedChatImages, frames: Array.from(document.querySelectorAll("iframe[data-launcher-app-frame]"), (frame) => ({ id: frame.dataset.editorId || "", title: frame.title || "", unsaved: frame.dataset.unsavedChanges ?? null })) };
})()`;
// Some pages only set the event's returnValue, which works on the browser's own event type alone.
const LEAVE_SCRIPT = `(() => {
  const event = document.createEvent("BeforeUnloadEvent");
  event.initEvent("beforeunload", false, true);
  window.dispatchEvent(event);
  return event.defaultPrevented || event.returnValue !== "";
})()`;
const QUERY_TIMEOUT_MS = 1_000;

export interface UnsavedEditorsDeps {
  readonly showMessageBox: (
    window: BrowserWindow,
    options: MessageBoxOptions,
  ) => Promise<MessageBoxReturnValue>;
}

const watched = new Set<BrowserWindow>();
const views = new Map<WebContents, { window: BrowserWindow; title: string }>();
const pendingSaves = new Map<
  symbol,
  { window: BrowserWindow; title: string; onDiscard: (() => void) | undefined }
>();
/** Windows whose unsaved work the person is being asked about right now. */
const confirming = new Map<BrowserWindow, number>();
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

/** Registers an app shown in its own view, whose page can tell whether leaving it would lose work. */
export function watchUnsavedView(window: BrowserWindow, contents: WebContents, title: string) {
  views.set(contents, { window, title });
  contents.once("destroyed", () => views.delete(contents));
}

/**
 * Registers a staged editor save waiting for confirmation so quit, close, and updates protect it.
 * `onDiscard` runs when the person chooses to discard the window's unsaved work.
 */
export function watchPendingSave(
  window: BrowserWindow,
  title: string,
  onDiscard?: () => void,
): () => void {
  const token = Symbol("pending-save");
  pendingSaves.set(token, { window, title, onDiscard });
  return () => {
    pendingSaves.delete(token);
  };
}

export function isConfirmingUnsavedEditors(window: BrowserWindow): boolean {
  return confirming.has(window);
}

/** Test seam: replaces the native dialog. */
export function setUnsavedEditorsDeps(next: UnsavedEditorsDeps | undefined) {
  deps = next;
}

/** The page's answer, or null when it fails or takes too long. */
async function ask(contents: WebContents, script: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      contents.executeJavaScript(script),
      new Promise<null>((resolve) => {
        // oxlint-disable-next-line effecttsgo/global-timers -- Bound a renderer query outside the Effect runtime.
        timer = setTimeout(() => resolve(null), QUERY_TIMEOUT_MS);
      }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function readEditors(window: BrowserWindow): Promise<UnsavedWork[] | null> {
  const reply = await ask(window.webContents, EDITOR_FRAMES_SCRIPT);
  const editors = protectedEditors(reply);
  return editors && reply.unsavedChatImages === true ? [...editors, "chatImages"] : editors;
}

/** Apps in their own view that would lose work, or that did not say they wouldn't. */
async function readViews(window: BrowserWindow): Promise<EditorProtection[]> {
  const open = [...views].filter(([, view]) => view.window === window);
  const leaving = await Promise.all(open.map(([contents]) => ask(contents, LEAVE_SCRIPT)));
  return open
    .filter((_, index) => leaving[index] !== false)
    .map(([, { title }]) => ({ title, known: false }));
}

/**
 * The open editors that warrant a question. A live window that cannot be read, even after one
 * retry (a busy renderer under load), counts as possibly unsaved rather than as clean.
 */
async function editorsToConfirm(window: BrowserWindow): Promise<UnsavedWork[]> {
  if (window.isDestroyed()) return [];
  const apps = await readViews(window);
  const saves: EditorProtection[] = [...pendingSaves.values()]
    .filter((entry) => entry.window === window)
    .map(({ title }) => ({ title, known: true }));
  const answer = (await readEditors(window)) ?? (await readEditors(window));
  if (answer) return [...answer, ...apps, ...saves];
  return window.isDestroyed()
    ? []
    : [{ title: "Your open editors", known: false }, ...apps, ...saves];
}

/** Resolves true when it is fine to go on: nothing to protect, or the person chose to discard it. */
export async function confirmDiscardUnsavedEditors(
  windows: readonly BrowserWindow[],
  action: "quit" | "close" | "restart" | "reload",
): Promise<boolean> {
  for (const window of windows) confirming.set(window, (confirming.get(window) ?? 0) + 1);
  try {
    return await runConfirmDiscardUnsavedEditors(windows, action);
  } finally {
    for (const window of windows) {
      const left = (confirming.get(window) ?? 1) - 1;
      if (left > 0) confirming.set(window, left);
      else confirming.delete(window);
    }
  }
}

async function runConfirmDiscardUnsavedEditors(
  windows: readonly BrowserWindow[],
  action: "quit" | "close" | "restart" | "reload",
): Promise<boolean> {
  let host: BrowserWindow | undefined;
  const editors: EditorProtection[] = [];
  let chatImages = false;
  for (const window of windows) {
    const found = await editorsToConfirm(window);
    if (found.length === 0) continue;
    host ??= window;
    for (const item of found) {
      if (item === "chatImages") chatImages = true;
      else editors.push(item);
    }
  }
  if (!host) return true;
  const label = (editor: EditorProtection) => editor.title || "Untitled";
  const known = [...new Set(editors.filter((editor) => editor.known).map(label))];
  const unknown = [...new Set(editors.filter((editor) => !editor.known).map(label))].filter(
    (name) => !known.includes(name),
  );
  const verb = { quit: "Quit", close: "Close", restart: "Restart", reload: "Reload" }[action];
  const detail = [
    known.length
      ? `${known.join(", ")} ${known.length === 1 ? "has" : "have"} changes that are not saved.`
      : "",
    unknown.length
      ? `${unknown.join(", ")} may ${known.length ? "also " : ""}have changes that are not saved.`
      : "",
    editors.length ? "Save or export your work first, or discard it." : "",
    chatImages
      ? m(msg("Some chat images are not saved yet. Cancel to keep them, or discard them."))
      : "",
  ]
    .filter(Boolean)
    .join(" ");
  const show = deps?.showMessageBox ?? defaultShowMessageBox;
  const { response } = await show(host, {
    type: "warning",
    buttons: ["Cancel", `Discard and ${verb}`],
    defaultId: 0,
    cancelId: 0,
    message:
      chatImages || known.length
        ? `${verb} with unsaved changes?`
        : `${verb} with possibly unsaved changes?`,
    detail,
  });
  if (response === 1) {
    for (const save of pendingSaves.values()) if (windows.includes(save.window)) save.onDiscard?.();
  }
  return response === 1;
}

export function hasWatchedEditorWindows(): boolean {
  return [...watched].some((window) => !window.isDestroyed());
}

/** Null when no window is watched, so a quit with nothing open never waits. */
export function confirmUnsavedEditorsQuit(
  action: "quit" | "restart" = "quit",
): Promise<boolean> | null {
  const windows = [...watched].filter((window) => !window.isDestroyed());
  return windows.length ? confirmDiscardUnsavedEditors(windows, action) : null;
}

/**
 * Flushes every watched editor window (including FigCraft's IndexedDB session snapshot) and
 * resolves `true` when no open editor reports unsaved or unknown changes.
 */
export async function flushWatchedEditors(): Promise<boolean> {
  const windows = [...watched].filter((window) => !window.isDestroyed());
  for (const window of windows) {
    if ((await editorsToConfirm(window)).length > 0) return false;
  }
  return true;
}
