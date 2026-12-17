import { FLUSH_EDITORS_EVENT } from "@agent-native/shell/unsavedEditors";

const TIMEOUT_MS = 400;
let syncCount = 0;

/**
 * The channel an editor frame answers on: PhotoCraft and its `photo-copy-*` session copies, or the
 * Crafts the host injects a reader into. FigCraft answers here only with its original tabs, since the
 * unified tab strip already reports its documents.
 */
export function dirtyChannel(editorId: string, unifiedTabs: boolean) {
  if (editorId === "photocraft" || editorId.startsWith("photo-copy-")) return "photocraft:dirty";
  if (
    ["wordcraft", "gridcraft", "deckcraft"].includes(editorId) ||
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
        if (dirty === undefined) frame.removeAttribute("data-unsaved-changes");
        else frame.dataset.unsavedChanges = String(dirty);
        resolve(dirty !== undefined);
      };
      const timer = setTimeout(() => settle(undefined), TIMEOUT_MS);
      waiting.set(syncId, settle);
      if (guest) guest.postMessage({ channel, syncId }, origin);
      else settle(undefined);
    });
  const onFlush = (event: Event) => {
    (event as CustomEvent<{ pending: Promise<boolean>[] }>).detail.pending.push(sync());
  };
  host.addEventListener("message", onMessage as EventListener);
  host.addEventListener(FLUSH_EDITORS_EVENT, onFlush);
  return () => {
    host.removeEventListener("message", onMessage as EventListener);
    host.removeEventListener(FLUSH_EDITORS_EVENT, onFlush);
    frame.removeAttribute("data-unsaved-changes");
  };
}
