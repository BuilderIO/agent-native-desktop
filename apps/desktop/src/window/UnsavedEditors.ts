import {
  CHECK_CHAT_IMAGES_EVENT,
  CHECK_INSTALLS_EVENT,
  FLUSH_EDITORS_EVENT,
  QUITTING_EVENT,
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

type UnsavedWork = EditorProtection | "chatImages" | { readonly installing: string };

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
  const names = [];
  window.dispatchEvent(new CustomEvent(${JSON.stringify(CHECK_INSTALLS_EVENT)}, { detail: { names } }));
  return { synced, unsavedChatImages, installs: names, frames: Array.from(document.querySelectorAll("iframe[data-launcher-app-frame]"), (frame) => ({ id: frame.dataset.editorId || "", title: frame.title || "", unsaved: frame.dataset.unsavedChanges ?? null })) };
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
const pendingSaves = new Map<symbol, { window: BrowserWindow; title: string }>();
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

/** Registers a staged editor save waiting for confirmation so quit, close, and updates protect it. */
export function watchPendingSave(window: BrowserWindow, title: string): () => void {
  const token = Symbol("pending-save");
  pendingSaves.set(token, { window, title });
  return () => {
    pendingSaves.delete(token);
  };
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
  if (!editors) return null;
  const installs: unknown[] = Array.isArray(reply.installs) ? reply.installs : [];
  return [
    ...editors,
    ...(reply.unsavedChatImages === true ? (["chatImages"] as const) : []),
    ...installs.flatMap((name) => (typeof name === "string" ? [{ installing: name }] : [])),
  ];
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
  let host: BrowserWindow | undefined;
  const editors: EditorProtection[] = [];
  let chatImages = false;
  const installs = new Set<string>();
  for (const window of windows) {
    // Installs run in the host, so only quitting ends them.
    const found = (await editorsToConfirm(window)).filter(
      (item) =>
        action === "quit" ||
        action === "restart" ||
        item === "chatImages" ||
        !("installing" in item),
    );
    if (found.length === 0) continue;
    host ??= window;
    for (const item of found) {
      if (item === "chatImages") chatImages = true;
      else if ("installing" in item) installs.add(item.installing);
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
    installs.size ? m(msg`Still installing: ${{ names: [...installs].join(", ") }}.`) : "",
  ]
    .filter(Boolean)
    .join(" ");
  const unsaved = chatImages || editors.length > 0;
  const show = deps?.showMessageBox ?? defaultShowMessageBox;
  const { response } = await show(host, {
    type: "warning",
    buttons: ["Cancel", unsaved ? `Discard and ${verb}` : verb],
    defaultId: 0,
    cancelId: 0,
    message: !unsaved
      ? `${verb} during an install?`
      : chatImages || known.length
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
export function confirmUnsavedEditorsQuit(
  action: "quit" | "restart" = "quit",
): Promise<boolean> | null {
  const windows = [...watched].filter((window) => !window.isDestroyed());
  if (!windows.length) return null;
  return confirmDiscardUnsavedEditors(windows, action).then(async (accepted) => {
    if (accepted) await tellQuitting(true);
    return accepted;
  });
}

/** Ending the running turns must read as this quit, not as the person's Stop. */
async function tellQuitting(quitting: boolean) {
  const script = `void window.dispatchEvent(new CustomEvent(${JSON.stringify(QUITTING_EVENT)}, { detail: { quitting: ${quitting} } }))`;
  await Promise.all(
    [...watched]
      .filter((window) => !window.isDestroyed())
      .map((window) => ask(window.webContents, script)),
  );
}

/** An accepted quit did not go through, so the windows stay. */
export function withdrawQuit() {
  void tellQuitting(false);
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
