import { FLUSH_EDITORS_EVENT, reloadEditorFrame } from "@agent-native/shell/unsavedEditors";

const TIMEOUT_MS = 400;
let syncCount = 0;

// These bring their work back after a restart and report only a cancelled save. Their "false" is too
// little to reload them without asking, because the last seconds may not be stored yet.
const RESTORED = ["filmcraft", "effectcraft", "lightcraft"];

/**
 * The channel an editor frame answers on: PhotoCraft and its `photo-copy-*` session copies, or the
 * Crafts the host injects a reader into. FigCraft answers here only with its original tabs, since the
 * unified tab strip already reports its documents.
 */
export function dirtyChannel(editorId: string, unifiedTabs: boolean) {
  if (editorId === "photocraft" || editorId.startsWith("photo-copy-")) return "photocraft:dirty";
  if (
    [
      "wordcraft",
      "gridcraft",
      "deckcraft",
      "notecraft",
      "mailcraft",
      "solidcraft",
      "pdfcraft",
    ].includes(editorId) ||
    RESTORED.includes(editorId) ||
    (editorId === "figcraft" && !unifiedTabs)
  )
    return "agent-native:dirty";
  return undefined;
}

/**
 * Asks an editor frame for unsaved work on each editor flush. Only a reply echoing the request id
 * counts. Anything else, including silence, removes `data-unsaved-changes` so the frame stays protected.
 */
export function connectEditorDirty(
  host: Window,
  frame: HTMLIFrameElement,
  origin: string,
  channel: string,
): () => void {
  const probe = dirtyProbe(host, frame, origin, channel);
  const onFlush = (event: Event) => {
    (event as CustomEvent<{ pending: Promise<boolean>[] }>).detail.pending.push(probe.sync());
  };
  host.addEventListener(FLUSH_EDITORS_EVENT, onFlush);
  return () => {
    probe.disconnect();
    host.removeEventListener(FLUSH_EDITORS_EVENT, onFlush);
    frame.removeAttribute("data-unsaved-changes");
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
  const waiting = new Map<number, (dirty: boolean) => void>();
  const onMessage = (event: MessageEvent) => {
    const data = event.data as { channel?: unknown; syncId?: unknown; dirty?: unknown } | null;
    if (
      event.source !== frame.contentWindow ||
      event.origin !== origin ||
      data?.channel !== channel ||
      typeof data.syncId !== "number" ||
      typeof data.dirty !== "boolean"
    )
      return;
    waiting.get(data.syncId)?.(data.dirty);
  };
  const sync = () =>
    new Promise<boolean>((resolve) => {
      const guest = frame.contentWindow;
      const syncId = ++syncCount;
      const settle = (dirty: boolean | undefined) => {
        clearTimeout(timer);
        waiting.delete(syncId);
        if (dirty === undefined) {
          frame.removeAttribute("data-unsaved-changes");
          frame.dataset.unsavedSync = "stale";
        } else {
          frame.dataset.unsavedChanges = String(dirty);
          frame.dataset.unsavedSync = "ok";
        }
        resolve(dirty !== undefined);
      };
      const timer = setTimeout(() => settle(undefined), TIMEOUT_MS);
      waiting.set(syncId, settle);
      if (guest) guest.postMessage({ channel, syncId }, origin);
      else settle(undefined);
    });
  host.addEventListener("message", onMessage as EventListener);
  return {
    sync,
    disconnect: () => host.removeEventListener("message", onMessage as EventListener),
  };
}
