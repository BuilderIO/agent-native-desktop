/**
 * Launcher editor frames sit inside the host page, so the host asks them about unsaved work itself.
 * It dispatches this event with `detail.pending`; each listener pushes a promise that resolves true
 * once its frames' `data-unsaved-changes` is current, false when it could not confirm them.
 * With `detail.frame`, only that frame is asked.
 */
export const FLUSH_EDITORS_EVENT = "agent-native:flush-editors";

export type FlushEditors = {
  readonly pending: Promise<boolean>[];
  readonly frame?: HTMLIFrameElement;
};

/**
 * The person chose to lose unsaved work (`discard`), or the page stays after all. Editors that keep
 * copies of it drop them, so it doesn't come back at the next start. Listeners push a promise that
 * settles once their frame has. With `detail.frame`, only that frame is told.
 */
export const DISCARD_EDITORS_EVENT = "agent-native:discard-editors";

export type DiscardEditors = {
  readonly discard: boolean;
  readonly pending: Promise<void>[];
  readonly frame?: HTMLIFrameElement;
};

// The host checks the whole window after editor flushes. A cancelled event means chat images are still local to this renderer.
export const CHECK_CHAT_IMAGES_EVENT = "agent-native:check-chat-images";

// The host asks which installs a quit would interrupt. Listeners push their names to `detail.names`.
export const CHECK_INSTALLS_EVENT = "agent-native:check-installs";

// The person accepted a quit or restart, or it did not go through after all: `detail.quitting`.
export const QUITTING_EVENT = "agent-native:quitting";

// Tell the mounted editor which changes this navigation can acknowledge after paint.
export const RELOAD_EDITOR_EVENT = "agent-native:reload-editor";

export function reloadEditorFrame(frame: HTMLIFrameElement) {
  const guest = frame.contentWindow;
  if (!guest) return;
  frame.dispatchEvent(new Event(RELOAD_EDITOR_EVENT));
  guest.location.replace(frame.src);
}

export type EditorProtection = { readonly title: string; readonly known: boolean };

export const injectedDirtyEditors = new Set([
  "jspaint",
  "figcraft",
  "vectorcraft",
  "wordcraft",
  "pdfcraft",
  "gridcraft",
  "deckcraft",
  "soundcraft",
  "mailcraft",
  "solidcraft",
  "filmcraft",
  "effectcraft",
  "lightcraft",
  "materialcraft",
  "designcraft",
  "cadcraft",
  "texturecraft",
]);

const SILENT = new Set([
  ...injectedDirtyEditors,
  "photocraft",
  "notecraft",
  "openpencil",
  "openslide",
  "univer",
]);

const BEFOREUNLOAD_SIDE_EFFECT_APPS = new Set([
  // beforeunload posts `{ type: "tab-closing" }` to its SharedWorker (browser-preload/start.ts:96-98).
  "actual-budget",
  // beforeunload disposes its storage client (packages/frontend/apps/web/src/app.tsx:40-42).
  "affine",
  // beforeunload permanently sets `navigatingAway = true` (syncthingController.js:172-174).
  "syncthing",
  // beforeunload runs `mediaCacheService.destroyOnUnload`, clearing its cache and interval (mediaCacheService.ts:30, 195).
  "comfyui",
  // beforeunload calls `end()` on its encryption client socket (src/lib/encryption/client.ts:153).
  "open-webui",
  // beforeunload runs `doShutdown(...)`, firing onBeforeShutdown/onWillShutdown (browser/lifecycleService.ts:38, 61).
  "code-server",
  // Unpinned third-party website; cannot assume its beforeunload handler is side-effect-free.
  "worldmonitor",
]);

/**
 * Isolated web apps (AppTab) are checked via beforeunload by default unless their handler tears
 * down live state when the user might cancel.
 */
export function canCheckBeforeUnload(id: string) {
  return !BEFOREUNLOAD_SIDE_EFFECT_APPS.has(id);
}

export function watchesAppEdits(id: string) {
  return id === "code-server" || canCheckBeforeUnload(id);
}

/**
 * Editors that may hold work without telling the host: the Craft apps, PhotoCraft's copies, and the
 * source-built OpenPencil, Open Slide and Univer Sheets, which keep their unsaved state private.
 */
export function reportsNothing(id: string) {
  return SILENT.has(id) || id.startsWith("photo-copy-");
}

/**
 * The frames to protect, from `{ synced, frames: [{ id, title, unsaved, synced? }] }` read after a
 * flush. A frame reporting "false" that confirmed its own flush stays clean even when a different
 * editor timed out; one that did not confirm its flush, or a reportsNothing editor with no report
 * at all, counts as possibly unsaved. Null when the answer cannot be read; clean is empty.
 */
export function protectedEditors(reply: unknown): EditorProtection[] | null {
  if (!reply || typeof reply !== "object") return null;
  const { synced, frames } = reply as Record<string, unknown>;
  if (typeof synced !== "boolean" || !Array.isArray(frames)) return null;
  const found: EditorProtection[] = [];
  for (const frame of frames) {
    if (!frame || typeof frame !== "object") return null;
    const { id, title, unsaved, synced: frameSynced } = frame as Record<string, unknown>;
    const name = typeof title === "string" ? title : "";
    if (unsaved === "true") found.push({ title: name, known: true });
    else if (unsaved === "false") {
      if (frameSynced === false || (frameSynced !== true && !synced))
        found.push({ title: name, known: false });
    } else if (unsaved === null && typeof id === "string" && reportsNothing(id))
      found.push({ title: name, known: false });
  }
  return found;
}
