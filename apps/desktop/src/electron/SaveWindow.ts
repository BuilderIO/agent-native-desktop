// oxlint-disable effecttsgo/global-timers -- The focus wait and its delays run outside the Effect runtime.
import type * as Electron from "electron";
import { isConfirmingUnsavedEditors } from "../window/UnsavedEditors.ts";

export interface SaveWindowOwner {
  readonly isDestroyed?: () => boolean;
  readonly isFocused?: () => boolean;
  readonly flashFrame?: (flag: boolean) => void;
}

export interface SaveWindowContents {
  readonly mainFrame?: {
    readonly framesInSubtree?: readonly {
      readonly isDestroyed?: () => boolean;
      readonly executeJavaScript: (code: string) => Promise<unknown>;
    }[];
  };
}

const HOLD_TIMEOUT_MS = 500;
const SETTLE_MS = 50;

const confirming = (owner: SaveWindowOwner) =>
  isConfirmingUnsavedEditors(owner as unknown as Electron.BrowserWindow);

/**
 * Waits for focus, or `"closed"` once the window closes or its work is discarded. The `focus` event
 * alone can't be trusted: macOS skips it when an attached sheet closes, and sends it when the app
 * comes back with a sheet still up, where a new Save window would never appear or answer.
 */
function waitForWindowFocus(
  owner: SaveWindowOwner,
  discarded: AbortSignal | undefined,
): Promise<"focused" | "closed"> {
  if (discarded?.aborted || owner.isDestroyed?.()) return Promise.resolve("closed");
  if (typeof owner.isFocused !== "function") return Promise.resolve("focused");
  if (owner.isFocused() && !confirming(owner)) return Promise.resolve("focused");
  const emitter = owner as {
    on?: (event: string, listener: () => void) => unknown;
    removeListener?: (event: string, listener: () => void) => unknown;
  };
  if (typeof emitter.on !== "function") return Promise.resolve("focused");
  return new Promise((resolve) => {
    const check = () => {
      if (owner.isDestroyed?.()) done("closed");
      else if (!confirming(owner) && owner.isFocused?.()) done("focused");
    };
    const timer = setInterval(check, 200);
    const done = (outcome: "focused" | "closed") => {
      clearInterval(timer);
      if (!owner.isDestroyed?.()) owner.flashFrame?.(false);
      emitter.removeListener?.("focus", check);
      emitter.removeListener?.("closed", onClosed);
      discarded?.removeEventListener("abort", onClosed);
      resolve(outcome);
    };
    const onClosed = () => done("closed");
    emitter.on!("focus", check);
    emitter.on!("closed", onClosed);
    discarded?.addEventListener("abort", onClosed);
    if (!owner.isFocused?.()) owner.flashFrame?.(true);
  });
}

// Serialized into every frame. Answers a page's Open request with the browser's own `cancel`.
export function installOpenHold(change: 1 | -1) {
  const page = window as typeof window & { agentNativeOpenHold?: { count: number } };
  let hold = page.agentNativeOpenHold;
  if (!hold) {
    const state = { count: 0 };
    hold = state;
    Object.defineProperty(page, "agentNativeOpenHold", { value: state });
    const refuse = (input: unknown) => {
      if (state.count < 1 || !(input instanceof HTMLInputElement) || input.type !== "file")
        return false;
      queueMicrotask(() => input.dispatchEvent(new Event("cancel", { bubbles: true })));
      return true;
    };
    window.addEventListener(
      "click",
      (event) => {
        if (refuse(event.composedPath()[0])) event.preventDefault();
      },
      true,
    );
    // Editors often click a file field that was never added to the page.
    const click = HTMLElement.prototype.click;
    HTMLInputElement.prototype.click = function () {
      if (!refuse(this)) click.call(this);
    };
  }
  hold.count = Math.max(0, hold.count + change);
}

// Chromium allows one Open window per page and waits for its answer. macOS silently drops one that
// is requested while a Save window is up, so every later Open would do nothing until a restart.
export async function holdOpenWindows(contents: SaveWindowContents): Promise<() => void> {
  const frames = [...(contents.mainFrame?.framesInSubtree ?? [])];
  const run = (change: 1 | -1) =>
    Promise.allSettled(
      frames.map(async (frame) => {
        if (frame.isDestroyed?.()) return;
        await frame.executeJavaScript(`(${installOpenHold.toString()})(${change});`);
      }),
    );
  let timer: ReturnType<typeof setTimeout> | undefined;
  // A busy page must not keep the Save window from opening.
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, HOLD_TIMEOUT_MS);
  });
  await Promise.race([run(1), timeout]);
  clearTimeout(timer);
  return () => void run(-1);
}

/** Opens a Save window once nothing else is attached, and keeps Open windows away until it closes. */
export async function openSaveWindow<Result>(
  owner: SaveWindowOwner | undefined,
  contents: SaveWindowContents,
  show: () => Promise<Result>,
  options: {
    readonly discarded?: AbortSignal | undefined;
    readonly hold?: typeof holdOpenWindows | undefined;
  } = {},
): Promise<Result | "closed"> {
  if (!owner) return show();
  const release = await (options.hold ?? holdOpenWindows)(contents);
  try {
    do {
      if ((await waitForWindowFocus(owner, options.discarded)) === "closed") return "closed";
      // An Open window requested just before the hold needs a moment to attach.
      await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
      if (options.discarded?.aborted || owner.isDestroyed?.()) return "closed";
    } while (owner.isFocused?.() === false || confirming(owner));
    return await show();
  } finally {
    release();
  }
}
