import { FIRST_PAINT_SCRIPT } from "@agent-native/shell/firstPaint";
import type { BrowserWindow, WebContents } from "electron";
import type * as NodeEvents from "node:events";

const guests = new Map<WebContents, BrowserWindow>();
const pending = new WeakMap<WebContents, Promise<boolean>>();
const closedListeners = new Set<(owner: BrowserWindow, guestId: number) => void>();
export function observeWorkspaceGuestClosed(
  listener: (owner: BrowserWindow, guestId: number) => void,
): () => void {
  closedListeners.add(listener);
  return () => {
    closedListeners.delete(listener);
  };
}

/** Called only by the host after it recognizes an app session. */
export function registerWorkspaceGuest(guest: WebContents, owner: BrowserWindow): void {
  if (guests.has(guest)) return;
  guests.set(guest, owner);
  // Electron 44.10.0 delegates guest closure to this internal event and otherwise
  // ignores the page's false result. Keep the native veto; never override it via
  // will-prevent-unload.preventDefault(), which would discard the page instead.
  // See electron_api_web_contents.cc::BeforeUnloadFired in the pinned runtime.
  (guest as unknown as NodeEvents.EventEmitter).on(
    "-before-unload-fired",
    (event: Electron.Event, proceed: boolean) => {
      if (!proceed) event.preventDefault();
    },
  );
  guest.once("destroyed", () => {
    guests.delete(guest);
    for (const listener of closedListeners) listener(owner, guest.id);
  });
}

function ownedGuests(owner?: BrowserWindow): WebContents[] {
  return [...guests].flatMap(([guest, host]) => {
    if (guest.isDestroyed() || host.isDestroyed() || guest.hostWebContents !== host.webContents) {
      guests.delete(guest);
      return [];
    }
    return !owner || host === owner ? [guest] : [];
  });
}

export function hasWorkspaceGuests(owner?: BrowserWindow): boolean {
  return ownedGuests(owner).length > 0;
}

/** For native owners of an individual guest. Renderer requests must go through closeWorkspaceGuest. */
export function closeGuest(guest: WebContents): Promise<boolean> {
  const existing = pending.get(guest);
  if (existing) return existing;
  const owner = guests.get(guest);
  const result = new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (closed: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      guest.removeListener("destroyed", destroyed);
      guest.removeListener("will-prevent-unload", blocked);
      if (!closed && owner && !owner.isDestroyed()) {
        void owner.webContents
          .executeJavaScript(
            `window.dispatchEvent(new CustomEvent("agent-native-app-close-blocked", {detail: {guestId: ${guest.id}}}))`,
          )
          .catch(() => {});
      }
      resolve(closed);
    };
    const destroyed = () => finish(true);
    // Do not preventDefault here: that would override the page's veto.
    const blocked = () => finish(false);
    // oxlint-disable-next-line effecttsgo/global-timers -- Bound a native Electron event pair outside the Effect runtime.
    const timer = setTimeout(() => finish(false), 5_000);
    guest.once("destroyed", destroyed);
    guest.once("will-prevent-unload", blocked);
    try {
      guest.close({ waitForBeforeUnload: true });
    } catch {
      finish(false);
    }
  });
  pending.set(guest, result);
  void result.then(() => pending.delete(guest));
  return result;
}

export async function closeWorkspaceGuest(owner: BrowserWindow, guestId: number): Promise<boolean> {
  const guest = ownedGuests(owner).find((candidate) => candidate.id === guestId);
  return guest ? closeGuest(guest) : false;
}

/**
 * Runs the fixed paint probe in the guest's frame. Unlike `<webview>.executeJavaScript`,
 * this does not wait for the page to stop loading.
 */
export async function awaitWorkspaceGuestFirstPaint(
  owner: BrowserWindow,
  guestId: number,
): Promise<boolean> {
  const guest = ownedGuests(owner).find((candidate) => candidate.id === guestId);
  return guest ? (await guest.mainFrame.executeJavaScript(FIRST_PAINT_SCRIPT)) === true : false;
}

/** Targets come exclusively from host-owned attachments, never renderer IDs. */
export async function closeWorkspaceGuests(owner?: BrowserWindow): Promise<boolean> {
  for (const guest of ownedGuests(owner)) {
    if (!(await closeGuest(guest))) return false;
  }
  return !hasWorkspaceGuests(owner);
}

/**
 * `confirmDiscard` runs first when a window closes by itself: it resolves false when the person
 * keeps a window with unsaved editor changes open. A quit asks before it destroys windows.
 */
export function protectWorkspaceWindowClose(
  window: BrowserWindow,
  confirmDiscard?: (window: BrowserWindow) => Promise<boolean>,
  shouldCheck: () => boolean = () => true,
): void {
  let checking = false;
  let released = false;
  window.on("close", (event) => {
    if (released || !shouldCheck()) return;
    if (!confirmDiscard && !hasWorkspaceGuests(window)) return;
    event.preventDefault();
    if (checking) return;
    checking = true;
    void (async () => {
      try {
        if (confirmDiscard && !(await confirmDiscard(window))) return;
        if (hasWorkspaceGuests(window) && !(await closeWorkspaceGuests(window))) return;
        if (window.isDestroyed()) return;
        released = true;
        window.close();
      } catch {
        // Keep the window open; the person can try again.
      } finally {
        checking = false;
        released = false;
      }
    })();
  });
}
