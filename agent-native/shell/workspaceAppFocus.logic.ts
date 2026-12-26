// Shell rule: unless the chat composer (or another typing context) holds the keyboard, an open app's
// webview does, so the app's own keys (Mail's j/k, Calendar's t) work after any click in the shell.

const COMPOSER = '[data-testid="composer-editor"]';
const EDITABLE =
  'input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"]';
// A popup that is still mounted while it animates out has already closed.
const NOT_CLOSING = ":not([data-closed]):not([data-ending-style])";
const OPEN_OVERLAY = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[data-slot$="-popup"]:not([data-slot="tooltip-popup"])',
  "[data-mcp-app-fullscreen]",
]
  .map((selector) => `${selector}${NOT_CLOSING}`)
  .join(", ");
const SHELL_CHROME =
  '[data-slot="sidebar-container"], [data-slot="sidebar-rail"], [data-workspace-app-header], [role="tablist"], [role="tab"]';

export interface FocusElement {
  closest(selector: string): unknown;
  readonly isConnected?: boolean;
  shadowRoot?: { activeElement: FocusElement | null } | null;
}

export interface FocusDocument {
  readonly activeElement: FocusElement | null;
  querySelector(selector: string): unknown;
}

export interface FocusGuestFrameElement {
  focus(): void;
  readonly contentWindow?: { focus(): void } | null;
  readonly contentDocument?: { readonly readyState?: string } | null;
  readonly dataset?: { readonly editorId?: string };
  readonly inert?: boolean;
  readonly isConnected?: boolean;
  getAttribute?(name: string): string | null;
  closest?(selector: string): unknown;
  checkVisibility?(options?: { visibilityProperty?: boolean; opacityProperty?: boolean }): boolean;
}

export interface FocusGuestDocument extends FocusDocument {
  readonly visibilityState: string;
  readonly body?: FocusElement | null;
  readonly defaultView?: {
    readonly top?: {
      readonly document?: { hasFocus?(): boolean } | null;
    } | null;
  } | null;
  hasFocus?(): boolean;
}

function hostWindowInFront(doc: FocusGuestDocument): boolean {
  if (doc.hasFocus?.() === true) return true;
  try {
    const topDoc = doc.defaultView?.top?.document;
    if (topDoc && topDoc !== doc && typeof topDoc.hasFocus === "function") {
      return topDoc.hasFocus();
    }
  } catch {
    // Cross-origin ancestor: fall back to this document's focus state.
  }
  return doc.hasFocus?.() !== false;
}

export type AppFocusBlock = "composer" | "typing" | "overlay";

function deepActiveElement(doc: FocusDocument): FocusElement | null {
  let element = doc.activeElement;
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
  return element;
}

/**
 * What keeps the keyboard in the shell, or null when the app's webview should have it. The composer and
 * text fields (rename, search) keep it; so does anything open that is driven by the keyboard (menu, dialog,
 * command palette).
 */
export function appFocusBlock(
  doc: FocusDocument,
  /** The person clicked shell chrome, so composer focus is the thread opening's autofocus, not typing. */
  options: { readonly composerYields?: boolean } = {},
): AppFocusBlock | null {
  const active = deepActiveElement(doc);
  if (doc.querySelector(OPEN_OVERLAY)) return "overlay";
  if (active?.closest(COMPOSER)) return options.composerYields ? null : "composer";
  if (active?.closest(EDITABLE)) return "typing";
  return null;
}

/** Clicking a sidebar row, tab or app header returns the keyboard to the app. */
export function isShellChromeTarget(target: FocusElement | null): boolean {
  // The header's "Open chat" button is there to start typing in the composer it reveals.
  if (target?.closest("[data-opens-chat]")) return false;
  return target?.closest(SHELL_CHROME) != null;
}

/**
 * Gives a launcher guest iframe the keyboard when its app is opened or switched to, so typing and
 * shortcuts work without a click. Checks right before focusing that the window is in front, the
 * frame is visible with no inert ancestor, focus stayed where the opening started (when given),
 * and nothing in the shell holds the keyboard (composer, text field or open overlay).
 */
export function focusGuestFrame(
  doc: FocusGuestDocument,
  frame: FocusGuestFrameElement | null,
  options: { readonly expectedActive?: FocusElement | null } = {},
): boolean {
  if (!frame || frame.isConnected === false || frame.inert || doc.visibilityState !== "visible")
    return false;
  if (!hostWindowInFront(doc)) return false;
  if (frame.closest?.("[inert]") != null) return false;
  if (frame.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) === false)
    return false;
  if ("expectedActive" in options) {
    const expected = options.expectedActive;
    const expectedStillConnected =
      expected != null && (!("isConnected" in expected) || expected.isConnected !== false);
    const matchesExpected = expectedStillConnected
      ? doc.activeElement === expected
      : doc.activeElement === null || doc.activeElement === doc.body;
    if (!matchesExpected && doc.activeElement !== frame) return false;
  }
  if (appFocusBlock(doc) !== null) return false;
  try {
    frame.focus();
    // Cross-site iframe loads swap processes while leaving document.activeElement on the iframe,
    // making a second frame.focus() a no-op; focusing its window hands keyboard input to the guest.
    frame.contentWindow?.focus();
  } catch {
    return false;
  }
  return true;
}

export interface GuestFrameFocusHost {
  readonly doc: FocusGuestDocument & {
    addEventListener(
      type: string,
      listener: (event: { readonly target: unknown }) => void,
      capture?: boolean,
    ): void;
    removeEventListener(
      type: string,
      listener: (event: { readonly target: unknown }) => void,
      capture?: boolean,
    ): void;
  };
  readonly win: {
    addEventListener(type: "blur", listener: () => void): void;
    removeEventListener(type: "blur", listener: () => void): void;
  };
  readonly afterPaint: (run: () => void) => () => void;
}

export interface GuestFrameFocusIntent {
  /**
   * Records a one-shot wish to focus a guest iframe at the moment of the user's click or key press,
   * before any async opening or unsaved-work check begins. Any later key press, pointer interaction,
   * focus move elsewhere, or window blur cancels it.
   */
  request(
    target: string | FocusGuestFrameElement,
    options?: { readonly waitForLoad?: boolean },
  ): void;
  /** True while a wish is pending (optionally matching a specific target). */
  pending(target?: string | FocusGuestFrameElement): boolean;
  /**
   * Claims and delivers a matching wish once the target frame is visible and loaded (or on load).
   * Consumed at most once; unrequested reloads never move focus.
   */
  fulfill(
    editorId: string,
    frame: FocusGuestFrameElement | null,
    phase: "visible" | "load",
  ): boolean;
  /** Cancels a pending wish (unconditionally, or when it matches `target`). */
  cancel(target?: string | FocusGuestFrameElement): void;
}

/**
 * Document-scoped one-shot focus wish for launcher guest iframes. Recorded at the click or key
 * press that starts opening, switching to, or reloading an app; any user input or focus change
 * elsewhere in between cancels it, and unrequested or background reloads never move focus.
 */
export function createGuestFrameFocusIntent(host: GuestFrameFocusHost): GuestFrameFocusIntent {
  const { doc, win } = host;
  const loadedFrames = new WeakSet<FocusGuestFrameElement>();
  let wish: {
    readonly target: string | FocusGuestFrameElement;
    readonly expectedActive: FocusElement | null;
    readonly waitForLoad: boolean;
  } | null = null;
  let scheduledFrame: FocusGuestFrameElement | null = null;
  let cancelPaint: (() => void) | null = null;

  const isFrameLoaded = (frame: FocusGuestFrameElement) =>
    loadedFrames.has(frame) ||
    (frame.getAttribute?.("src") === "about:blank" &&
      frame.contentDocument?.readyState === "complete");

  const matches = (
    target: string | FocusGuestFrameElement,
    editorId: string,
    frame: FocusGuestFrameElement,
  ) => (typeof target === "string" ? target === editorId : target === frame);

  const matchesEventTarget = (eventTarget: unknown) => {
    if (!wish) return false;
    if (typeof wish.target !== "string") return eventTarget === wish.target;
    if (scheduledFrame && eventTarget === scheduledFrame) return true;
    return (
      eventTarget != null &&
      typeof eventTarget === "object" &&
      "dataset" in eventTarget &&
      (eventTarget as { dataset?: { editorId?: string } }).dataset?.editorId === wish.target
    );
  };

  const onKeyDown = () => {
    cancelAll();
  };
  const onPointerOrClick = (event: { readonly target: unknown }) => {
    if (!matchesEventTarget(event.target)) cancelAll();
  };
  const onFocusIn = (event: { readonly target: unknown }) => {
    if (!matchesEventTarget(event.target)) cancelAll();
  };
  const onWindowBlur = () => {
    // Focusing a cross-origin iframe blurs the host window while leaving activeElement on the frame.
    if (!matchesEventTarget(doc.activeElement)) cancelAll();
  };

  function detach() {
    doc.removeEventListener("keydown", onKeyDown, true);
    doc.removeEventListener("pointerdown", onPointerOrClick, true);
    doc.removeEventListener("click", onPointerOrClick, true);
    doc.removeEventListener("focusin", onFocusIn, true);
    win.removeEventListener("blur", onWindowBlur);
  }

  function cancelAll() {
    if (cancelPaint) {
      cancelPaint();
      cancelPaint = null;
    }
    scheduledFrame = null;
    if (wish) detach();
    wish = null;
  }

  return {
    request(target, options = {}) {
      cancelAll();
      wish = {
        target,
        expectedActive: doc.activeElement,
        waitForLoad: options.waitForLoad === true,
      };
      doc.addEventListener("keydown", onKeyDown, true);
      doc.addEventListener("pointerdown", onPointerOrClick, true);
      doc.addEventListener("click", onPointerOrClick, true);
      doc.addEventListener("focusin", onFocusIn, true);
      win.addEventListener("blur", onWindowBlur);
    },
    pending(target) {
      if (!wish) return false;
      return target === undefined || wish.target === target;
    },
    fulfill(editorId, frame, phase) {
      if (!frame) return false;
      if (phase === "load") loadedFrames.add(frame);
      if (!wish || !matches(wish.target, editorId, frame)) return false;
      if (phase === "visible" && (wish.waitForLoad || !isFrameLoaded(frame))) return false;
      const current = wish;
      cancelPaint?.();
      scheduledFrame = frame;
      cancelPaint = host.afterPaint(() => {
        cancelPaint = null;
        if (wish !== current) return;
        const expected = current.expectedActive;
        cancelAll();
        focusGuestFrame(doc, frame, { expectedActive: expected });
      });
      return true;
    },
    cancel(target) {
      if (!wish) return;
      if (target === undefined || wish.target === target || scheduledFrame === target) cancelAll();
    },
  };
}

let browserGuestFrameFocus: GuestFrameFocusIntent | null = null;

function defaultGuestFrameFocus(): GuestFrameFocusIntent | null {
  if (browserGuestFrameFocus) return browserGuestFrameFocus;
  if (typeof document === "undefined" || typeof window === "undefined") return null;
  browserGuestFrameFocus = createGuestFrameFocusIntent({
    doc: document,
    win: window,
    afterPaint: (run) => {
      const id = requestAnimationFrame(run);
      return () => cancelAnimationFrame(id);
    },
  });
  return browserGuestFrameFocus;
}

export function requestGuestFrameFocus(
  target: string | FocusGuestFrameElement,
  options?: { readonly waitForLoad?: boolean },
): void {
  defaultGuestFrameFocus()?.request(target, options);
}

export function fulfillGuestFrameFocus(
  editorId: string,
  frame: FocusGuestFrameElement | null,
  phase: "visible" | "load",
): boolean {
  return defaultGuestFrameFocus()?.fulfill(editorId, frame, phase) ?? false;
}

export function hasPendingGuestFrameFocus(target?: string | FocusGuestFrameElement): boolean {
  return defaultGuestFrameFocus()?.pending(target) ?? false;
}

export function cancelGuestFrameFocus(target?: string | FocusGuestFrameElement): void {
  defaultGuestFrameFocus()?.cancel(target);
}

export interface AppFocusGuest {
  focus(): void;
  blur(): void;
  addEventListener(type: "dom-ready", listener: () => void): void;
  removeEventListener(type: "dom-ready", listener: () => void): void;
}

export interface AppFocusHost {
  readonly doc: FocusDocument & {
    readonly visibilityState: string;
    addEventListener(
      type: string,
      listener: (event: { target: unknown }) => void,
      capture?: boolean,
    ): void;
    removeEventListener(
      type: string,
      listener: (event: { target: unknown }) => void,
      capture?: boolean,
    ): void;
  };
  readonly win: {
    addEventListener(type: "focus", listener: () => void): void;
    removeEventListener(type: "focus", listener: () => void): void;
  };
  /** Runs after the next paint, so a click's own focus changes (menus, rename fields) have landed. */
  readonly afterPaint: (run: () => void) => () => void;
  /** Shared by every pane: a click that switches apps unmounts the pane that saw it. */
  readonly arm: ChromeClickArm;
}

// A thread opened from the sidebar focuses its composer a few frames after the click; that autofocus
// is handed back to the app unless the person has pressed or clicked something since.
const CHROME_CLICK_ARM_MS = 2000;

export interface ChromeClickArm {
  readonly onArm: (request: () => void) => () => void;
  readonly armed: () => boolean;
  readonly arm: () => void;
  readonly disarm: () => void;
}

export function createChromeClickArm(
  after: (run: () => void, ms: number) => () => void,
): ChromeClickArm {
  const listeners = new Set<() => void>();
  let armed = false;
  let cancel: (() => void) | null = null;
  const disarm = () => {
    armed = false;
    cancel?.();
    cancel = null;
  };
  return {
    onArm: (request) => {
      listeners.add(request);
      return () => listeners.delete(request);
    },
    armed: () => armed,
    arm: () => {
      disarm();
      armed = true;
      cancel = after(disarm, CHROME_CLICK_ARM_MS);
      for (const request of listeners) request();
    },
    disarm,
  };
}

/**
 * Keeps keyboard focus in a shown app's webview. Reacts to events only: the pane appearing, the guest
 * loading, the window or tab regaining focus, and clicks on shell chrome. The guest keeps whatever
 * element it last focused.
 */
export function keepAppKeyboardFocus(guest: AppFocusGuest, host: AppFocusHost): () => void {
  const { doc, win } = host;
  let cancel: (() => void) | null = null;
  // An open overlay defers the handoff to the next focus change, which is where it returns focus when it closes.
  let deferred = false;
  const { arm } = host;
  // Taking focus back while a shell press is down blurs the window, and the sidebar then cancels the
  // press and swallows its click (every row looks dead). Hold the handoff until the press is released.
  let pressing = false;
  let heldByPress = false;
  const hand = () => {
    cancel = null;
    if (pressing) {
      heldByPress = true;
      return;
    }
    if (doc.querySelector("[data-sidebar-resizing]")) return;
    const block = appFocusBlock(doc, { composerYields: arm.armed() });
    deferred = block === "overlay";
    if (block !== null) return;
    try {
      guest.focus();
    } catch {
      // Not attached yet; dom-ready asks again.
    }
  };
  const request = () => {
    cancel?.();
    cancel = host.afterPaint(hand);
  };
  // Captured, so the target is read before the click's own handlers re-render it (a button that flips label).
  const onClick = (event: { target: unknown }) => {
    if (!isShellChromeTarget(event.target as FocusElement | null)) return;
    arm.arm();
  };
  const onFocusIn = () => {
    if (deferred) request();
    else if (arm.armed() && appFocusBlock(doc) === "composer") request();
  };
  const onVisible = () => {
    if (doc.visibilityState === "visible") request();
  };
  const onPress = () => {
    arm.disarm();
    pressing = true;
  };
  const onRelease = () => {
    pressing = false;
    if (!heldByPress) return;
    heldByPress = false;
    request();
  };
  const stop = arm.onArm(request);
  guest.addEventListener("dom-ready", request);
  win.addEventListener("focus", request);
  doc.addEventListener("click", onClick, true);
  doc.addEventListener("focusin", onFocusIn);
  doc.addEventListener("visibilitychange", onVisible);
  doc.addEventListener("pointerdown", onPress, true);
  doc.addEventListener("pointerup", onRelease, true);
  doc.addEventListener("pointercancel", onRelease, true);
  doc.addEventListener("keydown", arm.disarm, true);
  request();
  return () => {
    stop();
    cancel?.();
    doc.removeEventListener("pointerdown", onPress, true);
    doc.removeEventListener("pointerup", onRelease, true);
    doc.removeEventListener("pointercancel", onRelease, true);
    doc.removeEventListener("keydown", arm.disarm, true);
    guest.removeEventListener("dom-ready", request);
    win.removeEventListener("focus", request);
    doc.removeEventListener("click", onClick, true);
    doc.removeEventListener("focusin", onFocusIn);
    doc.removeEventListener("visibilitychange", onVisible);
    // Electron can keep routing keys to a hidden webview even after its sibling gets DOM focus.
    guest.blur();
  };
}
