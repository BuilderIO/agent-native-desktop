import {
  DISCARD_EDITORS_EVENT,
  FLUSH_EDITORS_EVENT,
  injectedDirtyEditors,
  reloadEditorFrame,
  type DiscardEditors,
  type FlushEditors,
} from "@agent-native/shell/unsavedEditors";

const TIMEOUT_MS = 400;
const HIDDEN_TIMEOUT_MS = 800;
let syncCount = 0;

// These bring their work back after a restart and report only a cancelled save. Their "false" is too
// little to reload them without asking, because the last seconds may not be stored yet.
const RESTORED = ["filmcraft", "effectcraft", "lightcraft"];

// These keep copies of unsaved work to bring back after a crash, and drop them when told.
const KEEPING = new Set(["cadcraft", "deckcraft", "designcraft", "gridcraft"]);
const DISCARD_TIMEOUT_MS = 500;

/**
 * The channel an editor frame answers on: PhotoCraft and its `photo-copy-*` session copies, or the
 * Crafts the host injects a reader into. FigCraft answers here only with its original tabs, since the
 * unified tab strip already reports its documents.
 */
export function dirtyChannel(editorId: string, unifiedTabs: boolean) {
  if (editorId === "photocraft" || editorId.startsWith("photo-copy-")) return "photocraft:dirty";
  if (editorId === "figcraft" && unifiedTabs) return undefined;
  if (editorId === "notecraft" || injectedDirtyEditors.has(editorId)) return "agent-native:dirty";
  return undefined;
}

// FigCraft's last valid report, whichever of its two kinds of tabs gave it. A page that stops or
// cannot be read says nothing about work it reported as unsaved, so only its next valid report, or
// closing the frame, settles that.
let figcraftDirty: boolean | undefined;
const dirtyListeners = new Set<() => void>();
export function subscribeToFigcraftDirty(listener: () => void) {
  dirtyListeners.add(listener);
  return () => dirtyListeners.delete(listener);
}
export const readFigcraftDirty = () => figcraftDirty;
/** Undefined means FigCraft could not be read. */
export function reportFigcraftDirty(dirty: boolean | undefined) {
  const next = dirty ?? (figcraftDirty || undefined);
  if (next === figcraftDirty) return;
  figcraftDirty = next;
  for (const listener of dirtyListeners) listener();
}
export function forgetFigcraftDirty() {
  figcraftDirty = undefined;
}

function report(frame: HTMLIFrameElement, dirty: boolean | undefined) {
  if (dirty !== undefined) frame.dataset.unsavedChanges = String(dirty);
  else if (frame.dataset.unsavedChanges !== "true") frame.removeAttribute("data-unsaved-changes");
  if (frame.dataset.editorId === "figcraft") reportFigcraftDirty(dirty);
}

const answering = new Map<Element, number>();

/**
 * A hidden pane has no layout, which pauses its editor's drawing loop, so it never answers. This lays
 * the pane out unseen (`data-answering` in index.css) until released.
 */
export function wakeFrame(frame: HTMLIFrameElement) {
  const hidden: Element[] = [];
  let pane = frame.parentElement?.closest(".hidden");
  while (pane) {
    hidden.push(pane);
    pane = pane.parentElement?.closest(".hidden");
  }
  for (const element of hidden) {
    answering.set(element, (answering.get(element) ?? 0) + 1);
    element.setAttribute("data-answering", "");
  }
  return {
    timeoutMs: hidden.length ? HIDDEN_TIMEOUT_MS : TIMEOUT_MS,
    release: () => {
      for (const element of hidden.splice(0)) {
        const left = answering.get(element)! - 1;
        if (left) answering.set(element, left);
        else {
          answering.delete(element);
          element.removeAttribute("data-answering");
        }
      }
    },
  };
}

/**
 * Asks an editor frame for unsaved work on each editor flush. Only a reply echoing the request id
 * counts. Silence turns a clean frame into an unknown one, but known unsaved work stays known.
 */
export function connectEditorDirty(
  host: Window,
  frame: HTMLIFrameElement,
  origin: string,
  channel: string,
): () => void {
  const probe = dirtyProbe(host, frame, origin, channel);
  const onFlush = (event: Event) => {
    const { pending, frame: only } = (event as CustomEvent<FlushEditors>).detail;
    if (!only || only === frame) pending.push(probe.sync());
  };
  // A frame that never confirmed unsaved work may hold more than the person was told about.
  const onDiscard = (event: Event) => {
    const { discard, pending, frame: only } = (event as CustomEvent<DiscardEditors>).detail;
    if ((only && only !== frame) || frame.dataset.unsavedChanges !== "true") return;
    if (KEEPING.has(frame.dataset.editorId ?? "")) pending.push(probe.discard(discard));
  };
  host.addEventListener(FLUSH_EDITORS_EVENT, onFlush);
  host.addEventListener(DISCARD_EDITORS_EVENT, onDiscard);
  return () => {
    probe.disconnect();
    host.removeEventListener(FLUSH_EDITORS_EVENT, onFlush);
    host.removeEventListener(DISCARD_EDITORS_EVENT, onDiscard);
    // The same FigCraft page may only be changing its kind of tabs.
    if (frame.dataset.editorId === "figcraft") report(frame, undefined);
    else frame.removeAttribute("data-unsaved-changes");
    frame.removeAttribute("data-unsaved-sync");
  };
}

// Ask exactly the frame about to be remounted, including a hidden tab from
// another conversation. Never trust an earlier flush or a different frame.
export async function editorSaved(id: string) {
  return !!(await savedFrame(id));
}

async function savedFrame(id: string) {
  if (RESTORED.includes(id)) return false;
  const frames = () =>
    [...document.querySelectorAll<HTMLIFrameElement>("iframe[data-editor-id]")].filter(
      (frame) => frame.dataset.editorId === id,
    );
  const [frame, other] = frames();
  if (!frame || other || (id !== "photocraft" && frame.dataset.unsavedChanges === "true"))
    return false;
  const src = frame.src;
  const url = URL.parse(src);
  if (!url || url.origin === "null") return false;
  const probe = dirtyProbe(
    window,
    frame,
    url.origin,
    dirtyChannel(id, false) ?? "agent-native:dirty",
  );
  try {
    if (!(await probe.sync())) return false;
    const current = frames();
    return (
      current.length === 1 &&
      current[0] === frame &&
      frame.src === src &&
      frame.dataset.unsavedChanges === "false" &&
      frame
    );
  } catch {
    return false;
  } finally {
    probe.disconnect();
  }
}

// Keep the iframe (and its beforeunload handler) intact. A copy is never a reload target.
export async function refreshPhotoCraft(current: () => boolean) {
  const frame = await savedFrame("photocraft");
  if (!frame || !current()) return false;
  reloadEditorFrame(frame);
  return true;
}

function dirtyProbe(host: Window, frame: HTMLIFrameElement, origin: string, channel: string) {
  const waiting = new Map<number, (dirty: boolean | undefined) => void>();
  let discarded: (() => void) | undefined;
  const onMessage = (event: MessageEvent) => {
    const data = event.data as {
      channel?: unknown;
      syncId?: unknown;
      dirty?: unknown;
      discarded?: unknown;
    } | null;
    if (
      event.source !== frame.contentWindow ||
      event.origin !== origin ||
      data?.channel !== channel
    )
      return;
    if (data.discarded === true) discarded?.();
    if (typeof data.syncId !== "number" || typeof data.dirty !== "boolean") return;
    waiting.get(data.syncId)?.(data.dirty);
  };
  const sync = () =>
    new Promise<boolean>((resolve) => {
      const guest = frame.contentWindow;
      const syncId = ++syncCount;
      const wake = wakeFrame(frame);
      const settle = (dirty: boolean | undefined) => {
        clearTimeout(timer);
        waiting.delete(syncId);
        wake.release();
        report(frame, dirty);
        frame.dataset.unsavedSync = dirty === undefined ? "stale" : "ok";
        resolve(dirty !== undefined);
      };
      const timer = setTimeout(() => settle(undefined), wake.timeoutMs);
      waiting.set(syncId, settle);
      try {
        if (guest) guest.postMessage({ channel, syncId }, origin);
        else settle(undefined);
      } catch {
        // An unsent request must not leave the last answer standing.
        settle(undefined);
      }
    });
  // Settles when the frame says its copies are gone, or soon after if it doesn't.
  const discard = (value: boolean) =>
    new Promise<void>((resolve) => {
      const settle = () => {
        clearTimeout(timer);
        discarded = undefined;
        resolve();
      };
      const timer = setTimeout(settle, value ? DISCARD_TIMEOUT_MS : 0);
      if (value) discarded = settle;
      frame.contentWindow?.postMessage({ channel, discard: value }, origin);
    });
  host.addEventListener("message", onMessage as EventListener);
  return {
    sync,
    discard,
    disconnect: () => {
      host.removeEventListener("message", onMessage as EventListener);
      for (const settle of waiting.values()) settle(undefined);
    },
  };
}
