import { useSyncExternalStore } from "react";
import { source } from "./sourceClient";

const FROZEN = "data-edition-switching";
/** Longest a switch keeps the editor's views from taking input, whatever happens to the request. */
export const FREEZE_LIMIT_MS = 30_000;
/**
 * Longest after the freeze that the main process may still switch. It stays well under
 * FREEZE_LIMIT_MS, so no switch the user agreed to can reload views that take input again.
 */
export const SWITCH_LIMIT_MS = 25_000;
const RELOAD_LIMIT_MS = 5_000;
const CANCEL_LIMIT_MS = 1_000;

// A photo copy is a PhotoCraft view: a PhotoCraft switch reloads it too.
const rootOf = (editorId: string) => (editorId.startsWith("photo-copy-") ? "photocraft" : editorId);

// How many switches hold each editor still. React keeps its frames inert while one does, so
// re-rendering cannot let a frozen view take input early.
const holds = new Map<string, number>();
const listeners = new Set<() => void>();
function hold(appId: string, by: number) {
  const count = (holds.get(appId) ?? 0) + by;
  if (count > 0) holds.set(appId, count);
  else holds.delete(appId);
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
/** True while a switch holds this editor's views, so its frames must stay inert. */
export function useEditionFrozen(editorId: string) {
  return useSyncExternalStore(subscribe, () => holds.has(rootOf(editorId)));
}

function editionFrames(appId: string) {
  const copies = appId === "photocraft" ? `, iframe[data-editor-id^="photo-copy-"]` : "";
  return [
    ...document.querySelectorAll<HTMLIFrameElement>(
      `iframe[data-launcher-app-frame][data-editor-id="${appId}"]${copies}`,
    ),
  ];
}

/**
 * Stops the editor's views in this window, photo copies and hidden ones included, from taking input
 * until `release`. After a switch, `release(true)` waits for each view to load the other version.
 * A view thaws only once no switch holds its editor.
 */
export function freezeFrames(appId: string) {
  // React keeps hidden candidates inert itself, and keeps every frame inert while this holds.
  const frames = editionFrames(appId).filter((frame) => !frame.inert);
  const loaded = frames.map(
    (frame) =>
      new Promise<void>((resolve) =>
        frame.addEventListener("load", () => resolve(), { once: true }),
      ),
  );
  for (const frame of frames) {
    frame.inert = true;
    frame.setAttribute(FROZEN, "");
  }
  hold(appId, 1);
  let done = false;
  return async (switched = false) => {
    if (done) return;
    if (switched)
      await Promise.race([
        Promise.all(loaded),
        new Promise((resolve) => setTimeout(resolve, RELOAD_LIMIT_MS)),
      ]);
    if (done) return;
    done = true;
    hold(appId, -1);
    if (holds.has(appId)) return;
    for (const frame of editionFrames(appId))
      if (frame.hasAttribute(FROZEN)) {
        frame.inert = false;
        frame.removeAttribute(FROZEN);
      }
  };
}

export type EditionFreeze = {
  /** Names this switch to the main process, which drops it once cancelled. */
  readonly switchId: string;
  /** The main process switches nothing from this moment on. */
  readonly expiresAt: number;
  /** False once the switch may no longer be sent: it expired or the freeze gave up. */
  live(): boolean;
  /** Has every other window hold the views still too. False unless each one answered in time. */
  hold(): Promise<boolean>;
  release(switched?: boolean): Promise<void>;
};

let switches = 0;

/**
 * Freezes the editor's views for one switch. If the switch has not finished by FREEZE_LIMIT_MS, it
 * first tells the main process to drop it, then lets the views take input again.
 */
export function freezeEdition(appId: string): EditionFreeze {
  const switchId = `${++switches}-${Math.random().toString(36).slice(2, 12)}`;
  const expiresAt = Date.now() + SWITCH_LIMIT_MS;
  const release = freezeFrames(appId);
  let given = false;
  const limit = setTimeout(async () => {
    given = true;
    await Promise.race([
      source({ action: "editorViewOriginal", id: appId, switchId, cancel: true }).catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, CANCEL_LIMIT_MS)),
    ]);
    await release();
  }, FREEZE_LIMIT_MS);
  return {
    switchId,
    expiresAt,
    live: () => !given && Date.now() < expiresAt,
    hold: async () => {
      const reply = await source({
        action: "editorViewOriginal",
        id: appId,
        hold: true,
        switchId,
        expiresAt,
      }).catch(() => undefined);
      return reply?.held === true && !given && Date.now() < expiresAt;
    },
    release: async (switched) => {
      if (given) return;
      given = true;
      clearTimeout(limit);
      // Unless the switch happened, the main process lets the other windows' views go.
      if (!switched)
        void source({ action: "editorViewOriginal", id: appId, switchId, cancel: true }).catch(
          () => {},
        );
      await release(switched);
    },
  };
}

// The main process freezes this window's views while a switch from another window may reload them.
const remote = new Map<string, (switched?: boolean) => Promise<void>>();
if (typeof window !== "undefined") {
  window.addEventListener("agent-native:edition-freeze", (event) => {
    const detail = (event as CustomEvent<{ id?: unknown; switchId?: unknown; held?: boolean }>)
      .detail;
    const { id, switchId } = detail;
    if (typeof id !== "string" || typeof switchId !== "string") return;
    // Answers the main process: only a window that holds its views lets the switch go on.
    detail.held = true;
    if (remote.has(switchId)) return;
    const release = freezeFrames(id);
    const limit = setTimeout(() => void thaw(), FREEZE_LIMIT_MS);
    const thaw = async (switched?: boolean) => {
      clearTimeout(limit);
      remote.delete(switchId);
      await release(switched);
    };
    remote.set(switchId, thaw);
  });
  window.addEventListener("agent-native:edition-thaw", (event) => {
    const { switchId, switched } = (
      event as CustomEvent<{ switchId?: unknown; switched?: unknown }>
    ).detail;
    if (typeof switchId === "string") void remote.get(switchId)?.(switched === true);
  });
}
