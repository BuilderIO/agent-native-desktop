// oxlint-disable effecttsgo/global-date, effecttsgo/global-timers -- Quit save-settle and bounded renderer queries coordinate native timers outside the Effect runtime.
import {
  CHECK_CHAT_IMAGES_EVENT,
  CHECK_INSTALLS_EVENT,
  DISCARD_EDITORS_EVENT,
  FLUSH_EDITORS_EVENT,
  QUITTING_EVENT,
  protectedEditors,
  type EditorProtection,
} from "@agent-native/shell/unsavedEditors";
import type { QuitShortcutHintEvent } from "@t3tools/contracts/ipc";
import type {
  BrowserWindow,
  MessageBoxOptions,
  MessageBoxReturnValue,
  MouseInputEvent,
  WebContents,
  WebContentsView,
  WebFrameMain,
} from "electron";
import { msg } from "gt-i18n";
import { m } from "../i18n/messages.ts";
import { QUIT_SHORTCUT_CHANNEL } from "../ipc/channels.ts";
import { isQuitShortcutInput, type QuitHoldKeyInput } from "./QuitHold.ts";
import {
  clearRecentQuitView,
  focusedAppView,
  restoreAppViewOnAttach,
} from "./WorkspaceAppShortcuts.ts";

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
  return { synced, unsavedChatImages, installs: names, frames: Array.from(document.querySelectorAll("iframe[data-launcher-app-frame]"), (frame) => ({ id: frame.dataset.editorId || "", title: frame.title || "", unsaved: frame.dataset.unsavedChanges ?? null, synced: frame.dataset.unsavedSync === "ok" ? true : frame.dataset.unsavedSync === "stale" ? false : undefined })) };
})()`;
// Some pages only set the event's returnValue, which works on the browser's own event type alone.
const LEAVE_SCRIPT = `(() => {
  const event = document.createEvent("BeforeUnloadEvent");
  event.initEvent("beforeunload", false, true);
  window.dispatchEvent(event);
  return event.defaultPrevented || event.returnValue !== "";
})()`;
// Move focus out of any active field (including an embedded editor iframe) so blur-triggered
// saves start immediately, and remember the element in case the person cancels the quit.
const BLUR_ACTIVE_SCRIPT = `(() => {
  const active = document.activeElement;
  if (!active || active === document.body || active === document.documentElement) {
    delete window.__anQuitFocus;
    return false;
  }
  const tag = active.tagName;
  const editable =
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    tag === "IFRAME" ||
    active.isContentEditable === true;
  window.__anQuitFocus = active;
  if (typeof active.blur === "function") active.blur();
  return tag === "IFRAME" ? "app" : editable ? "field" : false;
})()`;
const RESTORE_FOCUS_SCRIPT = `(() => {
  const target = window.__anQuitFocus;
  delete window.__anQuitFocus;
  if (target && target.isConnected && typeof target.focus === "function") {
    target.focus();
    return true;
  }
  return false;
})()`;

export const QUIT_SETTLE_AFTER_INPUT_MS = 2_500;
export const QUIT_BLUR_INPUT_WINDOW_MS = 60_000;
export const QUIT_SAVING_HINT_DELAY_MS = 500;
const QUIT_QUERY_TIMEOUT_MS = 1_000;
export const QUIT_TOTAL_WAIT_CAP_MS = 4_000;

export interface UnsavedViewTarget {
  readonly contents: WebContents;
  readonly title: string;
}

export interface UnsavedEditorsDeps {
  readonly showMessageBox?: (
    window: BrowserWindow,
    options: MessageBoxOptions,
  ) => Promise<MessageBoxReturnValue>;
  readonly notifySaving?: (window: BrowserWindow, hint: QuitShortcutHintEvent) => void;
  readonly now?: () => number;
}

interface SavedFocus {
  readonly window: BrowserWindow;
  readonly view?: WebContentsView | undefined;
  readonly guest?: WebContents | undefined;
  readonly blurredHost: boolean;
}

const watched = new Set<BrowserWindow>();
const views = new Map<WebContents, { window: BrowserWindow; title: string; check: string }>();
function viewCheck(contents: WebContents) {
  return views.get(contents)?.check ?? LEAVE_SCRIPT;
}
const lastInputAt = new WeakMap<BrowserWindow, number>();
// Counts input that can edit, so a check can tell whether an early answer may be out of date.
let edits = 0;
const focusedGuests = new WeakMap<BrowserWindow, WebContents>();
interface ConfirmKey {
  readonly kind: "views" | "windows";
  readonly owner?: BrowserWindow;
  readonly action: "quit" | "close" | "restart" | "reload";
  readonly targets: ReadonlySet<object>;
}

interface PendingConfirm {
  readonly key: ConfirmKey;
  promise: Promise<boolean>;
}

const pendingSaves = new Map<
  symbol,
  { window: BrowserWindow; title: string; onDiscard: (() => void) | undefined }
>();
let deps: UnsavedEditorsDeps | undefined;
const pendingConfirms: PendingConfirm[] = [];

function currentTime() {
  return deps?.now?.() ?? Date.now();
}

function revealConcealedWindow(window: BrowserWindow) {
  if (window.isDestroyed?.()) return;
  (window as { setOpacity?: (opacity: number) => void }).setOpacity?.(1);
}

export function revealWatchedWindows() {
  for (const window of watched) revealConcealedWindow(window);
}

function sendSavingHint(window: BrowserWindow, hint: QuitShortcutHintEvent) {
  if (window.isDestroyed?.()) return;
  if (hint.state === "saving") revealConcealedWindow(window);
  if (deps?.notifySaving) {
    deps.notifySaving(window, hint);
    return;
  }
  const contents = window.webContents as
    | { send?: (channel: string, value: unknown) => void }
    | undefined;
  contents?.send?.(QUIT_SHORTCUT_CHANNEL, hint);
}

async function defaultShowMessageBox(window: BrowserWindow, options: MessageBoxOptions) {
  const { dialog } = await import("electron");
  return dialog.showMessageBox(window, options);
}

/** Drawing needs no keyboard. `before-mouse-event`, unlike `input-event`, also covers app iframes. */
function notePointer(_event: unknown, { type, modifiers }: MouseInputEvent) {
  if (
    type === "mouseDown" ||
    type === "mouseUp" ||
    (type === "mouseMove" && modifiers?.includes("leftbuttondown"))
  )
    edits += 1;
}

/** Registers a host window whose editors are asked about before the app or the window goes. */
export function watchUnsavedEditors(window: BrowserWindow): () => void {
  watched.add(window);
  const clearGuest = () => {
    focusedGuests.delete(window);
  };
  const contents = window.webContents as {
    on?: (event: string, listener: (...args: never[]) => void) => void;
    removeListener?: (event: string, listener: (...args: never[]) => void) => void;
  };
  contents.on?.("focus", clearGuest);
  contents.on?.("before-mouse-event", notePointer);
  const stop = () => {
    watched.delete(window);
    focusedGuests.delete(window);
    contents.removeListener?.("focus", clearGuest);
    contents.removeListener?.("before-mouse-event", notePointer);
  };
  window.once("closed", stop);
  return stop;
}

/** Registers an app shown in its own view, whose page can tell whether leaving it would lose work. */
export function watchUnsavedView(
  window: BrowserWindow,
  contents: WebContents,
  title: string,
  check = LEAVE_SCRIPT,
) {
  views.set(contents, { window, title, check });
  contents.on("before-mouse-event", notePointer);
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

/** Records real keyboard input in a window or its views; ignores quit shortcut keys. */
export function noteWindowInput(
  window: BrowserWindow,
  input: QuitHoldKeyInput,
  platform: NodeJS.Platform,
) {
  if (input.type !== "keyDown") return;
  if (isQuitShortcutInput(input, platform)) return;
  noteEditorInput(window);
}

export function noteEditorInput(window: BrowserWindow) {
  clearRecentQuitView(window);
  lastInputAt.set(window, currentTime());
  edits += 1;
}

// Paste, IME and programmatic insertion can produce trusted text input without a keydown.
// Keep only its time inside the guest. Reading on leave also covers a tab that lost focus.
const autosaving = new WeakSet<WebFrameMain>();
export function watchTextAutosave(frame: WebFrameMain, selector: string) {
  autosaving.add(frame);
  void frame
    .executeJavaScript(`
    window.addEventListener("input", event => {
      if (event.isTrusted && event.target?.matches?.(${JSON.stringify(selector)}))
        window.__anLastTextEdit = Date.now();
    }, true);
  `)
    .catch(() => undefined);
}

async function autosaveUntil(frames: readonly WebFrameMain[], deadline: number) {
  const times = await Promise.all(
    frames
      .filter((frame) => autosaving.has(frame))
      .map((frame) => ask(frame, "window.__anLastTextEdit", remainingFor(deadline))),
  );
  const now = currentTime();
  let until = 0;
  for (const time of times) {
    if (typeof time === "number" && time > 0 && time <= now)
      until = Math.max(until, time + QUIT_SETTLE_AFTER_INPUT_MS);
  }
  return until;
}

/** Tracks an embedded webview guest receiving keyboard focus so quit can blur and restore it. */
export function noteFocusedGuest(window: BrowserWindow, contents: WebContents) {
  focusedGuests.set(window, contents);
  contents.once("destroyed", () => {
    if (focusedGuests.get(window) === contents) focusedGuests.delete(window);
  });
}

/** True while Desktop is settling saves or confirming unsaved work before quit/close/reload. */
export function isConfirmingUnsavedEditors(window?: BrowserWindow): boolean {
  if (!window) return pendingConfirms.length > 0;
  return pendingConfirms.some(({ key }) =>
    key.kind === "windows" ? key.targets.has(window) : key.owner === window,
  );
}

/** Test seam: replaces the native dialog, saving hint sink, or clock. */
export function setUnsavedEditorsDeps(next: UnsavedEditorsDeps | undefined) {
  deps = next;
}

/** The page's answer, or null when it fails or takes too long. */
async function ask(
  contents: WebContents | WebFrameMain,
  script: string,
  timeoutMs = QUIT_QUERY_TIMEOUT_MS,
) {
  if (timeoutMs <= 0 || typeof contents.executeJavaScript !== "function") return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      contents.executeJavaScript(script),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function activeGuest(window: BrowserWindow): WebContents | undefined {
  // A separate app window keeps its original owner for the single quit confirmation.
  for (const [contents, view] of views) {
    if (view.window === window && !contents.isDestroyed?.() && contents.isFocused?.())
      return contents;
  }
  const guest = focusedGuests.get(window);
  if (!guest || guest.isDestroyed?.()) {
    focusedGuests.delete(window);
    return undefined;
  }
  return guest;
}

function remainingFor(deadline: number): number {
  return Math.max(0, Math.min(QUIT_QUERY_TIMEOUT_MS, deadline - currentTime()));
}

/**
 * Moves focus out of any focused app view, guest webview, or active input field so blur-triggered
 * saves begin, and returns what to restore if the person cancels.
 */
async function blurWindowBeforeLeave(
  window: BrowserWindow,
  deadline: number,
): Promise<{ saved: SavedFocus; triggeredBlurSave: boolean; blurredApp: boolean }> {
  const view = focusedAppView(window);
  const guest = view ? undefined : activeGuest(window);
  const hostContents = window.webContents as WebContents & {
    focus?: () => void;
    isFocused?: () => boolean;
  };
  let triggeredBlurSave = false;
  let blurredApp = false;
  let blurredHost = false;

  const didBlur = (value: unknown) => value === true || value === "field" || value === "app";
  const lastInput = lastInputAt.get(window) ?? 0;
  if (view && !view.webContents.isDestroyed?.()) {
    const blurred = await ask(view.webContents, BLUR_ACTIVE_SCRIPT, remainingFor(deadline));
    hostContents.focus?.();
    triggeredBlurSave = didBlur(blurred);
    blurredApp = triggeredBlurSave;
  } else if (guest) {
    const blurred = await ask(guest, BLUR_ACTIVE_SCRIPT, remainingFor(deadline));
    hostContents.focus?.();
    triggeredBlurSave = didBlur(blurred);
    blurredApp = triggeredBlurSave;
  } else if (hostContents.isFocused?.() || lastInput > 0) {
    const blurred = await ask(window.webContents, BLUR_ACTIVE_SCRIPT, remainingFor(deadline));
    blurredHost = true;
    triggeredBlurSave = didBlur(blurred);
    blurredApp = blurred === "app";
  }

  return {
    saved: { window, view, guest, blurredHost },
    triggeredBlurSave,
    blurredApp,
  };
}

async function restoreFocusAfterCancel(savedList: readonly SavedFocus[]) {
  for (const saved of savedList) {
    if (saved.window.isDestroyed()) continue;
    revealConcealedWindow(saved.window);
    if (saved.view && !saved.view.webContents.isDestroyed?.()) {
      if (saved.window.contentView?.children?.includes(saved.view)) {
        saved.view.webContents.focus?.();
        await ask(saved.view.webContents, RESTORE_FOCUS_SCRIPT, QUIT_QUERY_TIMEOUT_MS);
      } else {
        const targetView = saved.view;
        restoreAppViewOnAttach(saved.window, targetView, () => {
          void ask(targetView.webContents, RESTORE_FOCUS_SCRIPT, QUIT_QUERY_TIMEOUT_MS);
        });
      }
    } else if (saved.guest && !saved.guest.isDestroyed?.()) {
      saved.guest.focus?.();
      await ask(saved.guest, RESTORE_FOCUS_SCRIPT, QUIT_QUERY_TIMEOUT_MS);
    } else if (saved.blurredHost) {
      const hostContents = saved.window.webContents as WebContents & { focus?: () => void };
      hostContents.focus?.();
      await ask(saved.window.webContents, RESTORE_FOCUS_SCRIPT, QUIT_QUERY_TIMEOUT_MS);
    }
  }
}

async function readEditors(window: BrowserWindow, deadline: number): Promise<UnsavedWork[] | null> {
  const reply = await ask(window.webContents, EDITOR_FRAMES_SCRIPT, remainingFor(deadline));
  const editors = protectedEditors(reply);
  if (!editors) return null;
  const installs: unknown[] = Array.isArray(reply.installs) ? reply.installs : [];
  return [
    ...editors,
    ...(reply.unsavedChatImages === true ? (["chatImages"] as const) : []),
    ...installs.flatMap((name) => (typeof name === "string" ? [{ installing: name }] : [])),
  ];
}

function didBlurField(value: unknown) {
  return value === true || value === "field" || value === "app";
}

/** Queries isolated app views; explicit vetoes are known, timeouts are unknown. */
async function probeViews(
  targets: readonly UnsavedViewTarget[],
  deadline: number,
): Promise<EditorProtection[]> {
  const live = targets.filter(({ contents }) => !contents.isDestroyed?.());
  if (live.length === 0) return [];
  const leaving = await Promise.all(
    live.map(({ contents }) => ask(contents, viewCheck(contents), remainingFor(deadline))),
  );
  const found: EditorProtection[] = [];
  for (let index = 0; index < live.length; index += 1) {
    const { contents, title } = live[index]!;
    const answer = leaving[index];
    if (answer === false) continue;
    if (answer === true) {
      found.push({ title, known: true });
      continue;
    }
    if (contents.isDestroyed?.()) continue;
    found.push({ title, known: false });
  }
  return found;
}

/** Apps in their own view that would lose work, or that did not say they wouldn't. */
async function readViews(window: BrowserWindow, deadline: number): Promise<EditorProtection[]> {
  const open = [...views]
    .filter(([, view]) => view.window === window)
    .map(([contents, { title }]) => ({ contents, title }));
  if (open.length === 0) return [];
  return probeViews(open, deadline);
}

/**
 * The open editors that warrant a question. A live window that cannot be read, even after one
 * retry (a busy renderer under load), counts as possibly unsaved rather than as clean.
 */
async function editorsToConfirm(window: BrowserWindow, deadline: number): Promise<UnsavedWork[]> {
  if (window.isDestroyed?.()) return [];
  const apps = await readViews(window, deadline);
  let answer = await readEditors(window, deadline);
  if (!answer && remainingFor(deadline) > 0) {
    answer = await readEditors(window, deadline);
  }
  const saves: EditorProtection[] = [...pendingSaves.values()]
    .filter((entry) => entry.window === window)
    .map(({ title }) => ({ title, known: true }));
  if (answer) return [...answer, ...apps, ...saves];
  return window.isDestroyed?.()
    ? []
    : [{ title: "Your open editors", known: false }, ...apps, ...saves];
}

interface Finding {
  readonly window: BrowserWindow;
  readonly work: UnsavedWork;
}

/**
 * Everything that warrants a question. An editor can answer "clean" and be edited while a slower one
 * is still being asked, so this starts over until a whole pass sees no input. Past the deadline
 * nothing answers, which ends the loop with a warning.
 */
async function findUnsavedWork(
  windows: readonly BrowserWindow[],
  installs: boolean,
  deadline: number,
): Promise<Finding[]> {
  let found: Finding[] = [];
  let asked: number;
  do {
    asked = edits;
    const earlier = found;
    found = [];
    for (const window of windows) {
      for (const work of await editorsToConfirm(window, deadline)) {
        if (installs || work === "chatImages" || !("installing" in work))
          found.push({ window, work });
      }
    }
    // A pass that ran out of time may miss what the one before it found.
    if (remainingFor(deadline) === 0) found.push(...earlier);
  } while (edits !== asked);
  return found;
}

async function promptDiscardUnsaved(
  host: BrowserWindow,
  action: "quit" | "close" | "restart" | "reload",
  editors: readonly EditorProtection[],
  chatImages: boolean,
  installs?: ReadonlySet<string>,
): Promise<boolean> {
  if (host.isDestroyed?.()) return false;
  revealConcealedWindow(host);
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
    unknown.length ? `Desktop couldn't check ${unknown.join(", ")} for unsaved changes.` : "",
    editors.length ? "Save or export your work first, or discard it." : "",
    chatImages
      ? m(msg("Some chat images are not saved yet. Cancel to keep them, or discard them."))
      : "",
    installs?.size ? m(msg`Still installing: ${{ names: [...installs].join(", ") }}.`) : "",
  ]
    .filter(Boolean)
    .join(" ");
  const unsaved = chatImages || editors.length > 0;
  const show = deps?.showMessageBox ?? defaultShowMessageBox;
  // A native sheet may never answer after its parent window disappears.
  const closed = Promise.withResolvers<boolean>();
  const cancel = () => closed.resolve(false);
  host.on("closed", cancel);
  try {
    const answer = show(host, {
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
    }).then(({ response }) => response === 1 && !host.isDestroyed?.());
    return await Promise.race([closed.promise, answer]);
  } finally {
    host.removeListener("closed", cancel);
  }
}

async function runConfirmDiscardUnsavedEditors(
  windows: readonly BrowserWindow[],
  action: "quit" | "close" | "restart" | "reload",
): Promise<boolean> {
  const live = windows.filter((window) => !window.isDestroyed());
  if (live.length === 0) return true;

  const start = currentTime();
  const totalDeadline = start + QUIT_TOTAL_WAIT_CAP_MS;
  let savingShown = false;
  const savingTimer = setTimeout(() => {
    savingShown = true;
    for (const window of live) sendSavingHint(window, { state: "saving" });
  }, QUIT_SAVING_HINT_DELAY_MS);

  const savedFocus: SavedFocus[] = [];
  const leaving = action === "quit" || action === "restart";
  let found: Finding[];

  try {
    let settleUntil = 0;
    for (const window of live) {
      if (window.isDestroyed()) continue;
      const { saved, triggeredBlurSave, blurredApp } = await blurWindowBeforeLeave(
        window,
        totalDeadline,
      );
      savedFocus.push(saved);
      const now = currentTime();
      const lastInput = lastInputAt.get(window) ?? 0;
      const inputTarget = lastInput > 0 ? lastInput + QUIT_SETTLE_AFTER_INPUT_MS : 0;
      const blurWithinWindow = blurredApp || now - lastInput < QUIT_BLUR_INPUT_WINDOW_MS;
      const blurTarget =
        lastInput > 0 && triggeredBlurSave && blurWithinWindow
          ? now + QUIT_SETTLE_AFTER_INPUT_MS
          : 0;
      if (window.isDestroyed() || window.webContents.isDestroyed?.()) continue;
      const frames = [...(window.webContents.mainFrame?.frames ?? [])];
      for (const [contents, owner] of views) {
        if (owner.window === window && !contents.isDestroyed?.()) frames.push(contents.mainFrame);
      }
      settleUntil = Math.max(
        settleUntil,
        inputTarget,
        blurTarget,
        await autosaveUntil(frames, totalDeadline),
      );
    }

    const waitMs = Math.min(settleUntil, totalDeadline) - currentTime();
    if (waitMs > 0) await sleep(waitMs);

    found = await findUnsavedWork(live, leaving, totalDeadline);
  } finally {
    clearTimeout(savingTimer);
    if (savingShown) {
      for (const window of live) sendSavingHint(window, { state: "up" });
    }
  }

  const accepted = new Set<string>();
  const key = ({ window, work }: Finding) => JSON.stringify([live.indexOf(window), work]);
  while (found.some((finding) => !accepted.has(key(finding)))) {
    const asked = edits;
    const editors: EditorProtection[] = [];
    const installs = new Set<string>();
    for (const { work } of found) {
      if (work === "chatImages") continue;
      if ("installing" in work) installs.add(work.installing);
      else editors.push(work);
    }
    const chatImages = found.some(({ work }) => work === "chatImages");
    const host = found[0]!.window;
    if (!(await promptDiscardUnsaved(host, action, editors, chatImages, installs))) {
      if (savedFocus.some((saved) => saved.view || saved.guest || saved.blurredHost)) {
        await restoreFocusAfterCancel(savedFocus);
      }
      return false;
    }
    if (edits === asked) break;
    // The dialog blocks only its own window. Work added in another one meanwhile was not agreed to.
    for (const finding of found) {
      const { window, work } = finding;
      accepted.add(key(finding));
      if (work !== "chatImages" && "known" in work)
        accepted.add(key({ window, work: { ...work, known: false } }));
    }
    found = await findUnsavedWork(live, leaving, currentTime() + QUIT_TOTAL_WAIT_CAP_MS);
  }
  for (const window of live) clearRecentQuitView(window);
  return true;
}

async function runConfirmCloseUnsavedViews(
  window: BrowserWindow,
  targets: readonly UnsavedViewTarget[],
  action: "close" | "reload" | "flush",
): Promise<boolean> {
  if (window.isDestroyed?.()) return false;
  const live = targets.filter(({ contents }) => !contents.isDestroyed?.());
  if (live.length === 0) return true;

  const launcher = views.get(live[0]!.contents)?.window ?? window;
  const start = currentTime();
  const totalDeadline = start + QUIT_TOTAL_WAIT_CAP_MS;
  let savingShown = false;
  const savingTimer = setTimeout(() => {
    savingShown = true;
    sendSavingHint(launcher, { state: "saving" });
  }, QUIT_SAVING_HINT_DELAY_MS);

  const blurred: WebContents[] = [];
  let editors: EditorProtection[] = [];

  try {
    let triggeredBlurSave = false;
    for (const { contents } of live) {
      if (contents.isDestroyed?.()) continue;
      const result = await ask(contents, BLUR_ACTIVE_SCRIPT, remainingFor(totalDeadline));
      if (didBlurField(result)) {
        blurred.push(contents);
        triggeredBlurSave = true;
      }
    }
    const now = currentTime();
    // A separate editor hosts its own dialog but inherits input tracking from its launcher.
    let lastInput = lastInputAt.get(window) ?? 0;
    for (const { contents } of live) {
      const owner = views.get(contents)?.window;
      if (owner) lastInput = Math.max(lastInput, lastInputAt.get(owner) ?? 0);
    }
    const inputTarget = lastInput > 0 ? lastInput + QUIT_SETTLE_AFTER_INPUT_MS : 0;
    const blurTarget =
      action !== "flush" && lastInput > 0 && triggeredBlurSave
        ? now + QUIT_SETTLE_AFTER_INPUT_MS
        : 0;
    const autosaveTarget = await autosaveUntil(
      live
        .filter(({ contents }) => !contents.isDestroyed?.())
        .map(({ contents }) => contents.mainFrame),
      totalDeadline,
    );
    const waitMs =
      Math.min(Math.max(inputTarget, blurTarget, autosaveTarget), totalDeadline) - currentTime();
    if (waitMs > 0) await sleep(waitMs);

    editors = await probeViews(live, totalDeadline);
  } finally {
    clearTimeout(savingTimer);
    if (savingShown) sendSavingHint(launcher, { state: "up" });
  }

  if (window.isDestroyed?.()) return false;
  if (action === "flush" || editors.length === 0) return true;
  const confirmed = await promptDiscardUnsaved(window, action, editors, false);
  if (!confirmed) {
    for (const contents of blurred) {
      if (contents.isDestroyed?.()) continue;
      (contents as WebContents & { focus?: () => void }).focus?.();
      await ask(contents, RESTORE_FOCUS_SCRIPT, QUIT_QUERY_TIMEOUT_MS);
    }
    return false;
  }
  return true;
}

/**
 * Checks isolated app views before closing or reloading them.
 * Same-question calls join; different questions wait and run a fresh check.
 */
export function confirmCloseUnsavedViews(
  window: BrowserWindow,
  targets: readonly UnsavedViewTarget[],
  action: "close" | "reload" = "close",
): Promise<boolean> {
  const live = targets.filter(({ contents }) => !contents.isDestroyed?.());
  if (window.isDestroyed?.()) return Promise.resolve(false);
  if (live.length === 0) return Promise.resolve(true);
  return enqueueConfirm(
    {
      kind: "views",
      owner: window,
      action,
      targets: new Set(live.map(({ contents }) => contents)),
    },
    () => {
      const remaining = live.filter(({ contents }) => !contents.isDestroyed?.());
      if (window.isDestroyed?.()) return Promise.resolve(false);
      if (remaining.length === 0) return Promise.resolve(true);
      return runConfirmCloseUnsavedViews(window, remaining, action);
    },
  );
}

/**
 * Gives an isolated app view one bounded chance to flush pending edits via blur and its registered check
 * without prompting (used after an outer confirmation such as Uninstall or tab close).
 */
export async function flushUnsavedView(contents: WebContents): Promise<void> {
  const view = views.get(contents);
  if (view)
    await runConfirmCloseUnsavedViews(view.window, [{ contents, title: view.title }], "flush");
}

/**
 * Probes an isolated app view without showing a dialog.
 * Returns true if the view objects to leaving, undefined if it does not answer.
 */
export async function checkUnsavedView(contents: WebContents): Promise<boolean | undefined> {
  if (contents.isDestroyed?.()) return false;
  const answer = await ask(contents, viewCheck(contents), QUIT_QUERY_TIMEOUT_MS);
  if (typeof answer === "boolean") return answer;
  return contents.isDestroyed?.() ? false : undefined;
}

function sameConfirmKey(a: ConfirmKey, b: ConfirmKey): boolean {
  if (
    a.kind !== b.kind ||
    a.owner !== b.owner ||
    a.action !== b.action ||
    a.targets.size !== b.targets.size
  )
    return false;
  for (const target of a.targets) {
    if (!b.targets.has(target)) return false;
  }
  return true;
}

function enqueueConfirm(key: ConfirmKey, run: () => Promise<boolean>): Promise<boolean> {
  const existing = pendingConfirms.find((entry) => sameConfirmKey(entry.key, key));
  if (existing) return existing.promise;
  const previous = pendingConfirms.at(-1)?.promise;
  const start = previous
    ? async () => {
        let previousConfirmed = true;
        try {
          previousConfirmed = await previous;
        } catch {
          previousConfirmed = false;
        }
        // Cancel on the open dialog also drops a waiting quit/restart without popping a second one.
        if (!previousConfirmed && (key.action === "quit" || key.action === "restart")) return false;
        return run();
      }
    : run;
  const entry: PendingConfirm = { key, promise: Promise.resolve(false) };
  const finish = () => {
    const index = pendingConfirms.indexOf(entry);
    if (index >= 0) pendingConfirms.splice(index, 1);
  };
  const task = start().then(
    (result) => {
      finish();
      return result;
    },
    (error) => {
      finish();
      throw error;
    },
  );
  entry.promise = task;
  pendingConfirms.push(entry);
  return task;
}

/** Resolves true when it is fine to go on: nothing to protect, or the person chose to discard it. */
export function confirmDiscardUnsavedEditors(
  windows: readonly BrowserWindow[],
  action: "quit" | "close" | "restart" | "reload",
  deferDiscard?: (discard: () => void) => void,
): Promise<boolean> {
  const live = windows.filter((window) => !window.isDestroyed?.());
  if (live.length === 0) return Promise.resolve(true);
  return enqueueConfirm({ kind: "windows", action, targets: new Set(live) }, async () => {
    const accepted = await runConfirmDiscardUnsavedEditors(live, action);
    if (accepted) {
      const saves = [...pendingSaves].filter(([, save]) => live.includes(save.window));
      const discard = () => {
        for (const [token, save] of saves) if (pendingSaves.has(token)) save.onDiscard?.();
        return tellDiscard(live, true);
      };
      // Together, so a page that never answers holds up the quit only once.
      const told: Promise<void>[] = [];
      if (deferDiscard) deferDiscard(() => void discard());
      else told.push(discard());
      if (action === "quit" || action === "restart") told.push(tellQuitting(true));
      await Promise.all(told);
    }
    return accepted;
  });
}

export async function runningChatTitles() {
  const script = `(() => {
    const chats = [];
    window.dispatchEvent(new CustomEvent(${JSON.stringify(CHECK_INSTALLS_EVENT)}, { detail: { chats } }));
    return chats;
  })()`;
  const replies: unknown[] = await Promise.all(
    [...watched]
      .filter((window) => !window.isDestroyed())
      .map((window) => ask(window.webContents, script)),
  );
  return [
    ...new Set(
      replies.flatMap((reply) =>
        Array.isArray(reply)
          ? reply.filter((title): title is string => typeof title === "string")
          : [],
      ),
    ),
  ];
}

export function hasWatchedEditorWindows(): boolean {
  return [...watched].some((window) => !window.isDestroyed());
}

/** Null when no window is watched, so a quit with nothing open never waits. */
export function confirmUnsavedEditorsQuit(
  action: "quit" | "restart" = "quit",
  deferDiscard?: (discard: () => void) => void,
): Promise<boolean> | null {
  const windows = [...watched].filter((window) => !window.isDestroyed());
  return windows.length ? confirmDiscardUnsavedEditors(windows, action, deferDiscard) : null;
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

/** Editors with unsaved work drop the copies they keep of it, or keep it again after all. */
async function tellDiscard(windows: readonly BrowserWindow[], discard: boolean) {
  const script = `(async () => {
    const pending = [];
    window.dispatchEvent(new CustomEvent(${JSON.stringify(DISCARD_EDITORS_EVENT)}, { detail: { discard: ${discard}, pending } }));
    await Promise.all(pending);
  })()`;
  await Promise.all(
    windows
      .filter((window) => !window.isDestroyed?.())
      .map((window) => ask(window.webContents, script)),
  );
}

/** An accepted quit did not go through, so the windows stay. */
export function withdrawQuit() {
  void tellQuitting(false);
  void tellDiscard([...watched], false);
}

/**
 * Flushes every watched editor window (including FigCraft's IndexedDB session snapshot) and
 * resolves `true` when no open editor reports unsaved or unknown changes and no window had recent
 * typing that may still be debouncing a save.
 */
export async function flushWatchedEditors(): Promise<boolean> {
  const now = currentTime();
  const windows = [...watched].filter((window) => !window.isDestroyed());
  const deadline = now + QUIT_TOTAL_WAIT_CAP_MS;
  const asked = edits;
  for (const window of windows) {
    const lastInput = lastInputAt.get(window) ?? 0;
    if (lastInput > 0 && now - lastInput < QUIT_SETTLE_AFTER_INPUT_MS) return false;
    if ((await editorsToConfirm(window, deadline)).length > 0) return false;
  }
  return edits === asked;
}
