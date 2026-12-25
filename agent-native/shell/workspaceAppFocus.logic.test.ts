import { describe, expect, it, vi } from "vite-plus/test";

import {
  appFocusBlock,
  createChromeClickArm,
  createGuestFrameFocusIntent,
  focusGuestFrame,
  isShellChromeTarget,
  keepAppKeyboardFocus,
  type FocusDocument,
  type FocusElement,
} from "./workspaceAppFocus.logic";

// A selector list names the thing an element is by one of its tokens.
function element(...tokens: string[]): FocusElement {
  const self: FocusElement = {
    closest: (selector) => (tokens.some((token) => selector.includes(token)) ? self : null),
  };
  return self;
}

const composer = element("composer-editor", "textarea");
const renameInput = element("textarea");
const sidebarRow = element("sidebar-container");
const webviewEl = element("webview");

function fakeDocument(active: FocusElement | null, overlay = false) {
  const listeners = new Map<string, Set<(event: { target: unknown }) => void>>();
  const doc = {
    activeElement: active,
    visibilityState: "visible",
    querySelector: (selector: string) => (overlay && selector.includes('role="menu"') ? {} : null),
    addEventListener: (type: string, listener: (event: { target: unknown }) => void) => {
      listeners.set(type, (listeners.get(type) ?? new Set()).add(listener));
    },
    removeEventListener: (type: string, listener: (event: { target: unknown }) => void) => {
      listeners.get(type)?.delete(listener);
    },
    emit: (type: string, target: unknown = null) =>
      listeners.get(type)?.forEach((listener) => listener({ target })),
    listenerCount: () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0),
  };
  return doc satisfies FocusDocument & Record<string, unknown>;
}

describe("appFocusBlock", () => {
  it("lets the app take focus from shell chrome and the app itself", () => {
    expect(appFocusBlock(fakeDocument(null))).toBeNull();
    expect(appFocusBlock(fakeDocument(sidebarRow))).toBeNull();
    expect(appFocusBlock(fakeDocument(webviewEl))).toBeNull();
  });

  it("keeps focus in the composer, other text fields and open keyboard-driven overlays", () => {
    expect(appFocusBlock(fakeDocument(composer))).toBe("composer");
    expect(appFocusBlock(fakeDocument(composer, true), { composerYields: true })).toBe("overlay");
    expect(appFocusBlock(fakeDocument(renameInput))).toBe("typing");
    expect(appFocusBlock(fakeDocument(sidebarRow, true))).toBe("overlay");
  });

  it("looks through open shadow roots", () => {
    const host: FocusElement = { closest: () => null, shadowRoot: { activeElement: renameInput } };
    expect(appFocusBlock(fakeDocument(host))).toBe("typing");
  });
});

describe("focusGuestFrame", () => {
  const frame = (
    overrides: Partial<{
      inert: boolean;
      isConnected: boolean;
      inertParent: boolean;
      visible: boolean;
    }> = {},
  ) => ({
    focus: vi.fn(),
    contentWindow: { focus: vi.fn() },
    inert: overrides.inert ?? false,
    isConnected: overrides.isConnected ?? true,
    closest: (selector: string) =>
      overrides.inertParent && selector.includes("[inert]") ? {} : null,
    checkVisibility: () => overrides.visible ?? true,
  });
  it("focuses the guest iframe and its window after an app switch or load", () => {
    const guest = frame();
    expect(focusGuestFrame(fakeDocument(sidebarRow), guest)).toBe(true);
    expect(guest.focus).toHaveBeenCalledOnce();
    expect(guest.contentWindow.focus).toHaveBeenCalledOnce();
  });
  it("leaves focus with the composer, text fields, overlays, blurred/hidden windows, inert parents and moved focus", () => {
    const body = element("body");
    const button = element("button");
    for (const doc of [
      fakeDocument(composer),
      fakeDocument(renameInput),
      fakeDocument(sidebarRow, true),
      { ...fakeDocument(null), visibilityState: "hidden" },
      { ...fakeDocument(null), hasFocus: () => false },
    ]) {
      const guest = frame();
      expect(focusGuestFrame(doc, guest)).toBe(false);
      expect(guest.focus).not.toHaveBeenCalled();
      expect(guest.contentWindow.focus).not.toHaveBeenCalled();
    }
    for (const blocked of [
      frame({ inert: true }),
      frame({ inertParent: true }),
      frame({ visible: false }),
      frame({ isConnected: false }),
    ]) {
      expect(focusGuestFrame(fakeDocument(null), blocked)).toBe(false);
      expect(blocked.focus).not.toHaveBeenCalled();
      expect(blocked.contentWindow.focus).not.toHaveBeenCalled();
    }
    const moved = frame();
    expect(
      focusGuestFrame({ ...fakeDocument(button), body }, moved, { expectedActive: sidebarRow }),
    ).toBe(false);
    expect(moved.focus).not.toHaveBeenCalled();
    // An unmounted opener resets focus to body without moving it to another control.
    const removedOpener: FocusElement = { closest: () => null, isConnected: false };
    const afterUnmount = frame();
    expect(
      focusGuestFrame({ ...fakeDocument(body), body }, afterUnmount, {
        expectedActive: removedOpener,
      }),
    ).toBe(true);
    expect(afterUnmount.focus).toHaveBeenCalledOnce();
    expect(focusGuestFrame(fakeDocument(null), null)).toBe(false);
  });
});

describe("createGuestFrameFocus", () => {
  function setup(active: FocusElement | null = sidebarRow) {
    const doc = fakeDocument(active);
    const blurListeners = new Set<() => void>();
    const win = {
      addEventListener: (_type: "blur", listener: () => void) => void blurListeners.add(listener),
      removeEventListener: (_type: "blur", listener: () => void) =>
        void blurListeners.delete(listener),
      emitBlur: () => blurListeners.forEach((listener) => listener()),
    };
    const guest = {
      focus: vi.fn(),
      contentWindow: { focus: vi.fn() },
      dataset: { editorId: "deckcraft" },
      inert: false,
      isConnected: true,
      closest: () => null,
      checkVisibility: () => true,
    };
    const pending = new Set<() => void>();
    const afterPaint = (run: () => void) => {
      pending.add(run);
      return () => void pending.delete(run);
    };
    const flushPaint = () => {
      const batch = [...pending];
      pending.clear();
      for (const run of batch) run();
    };
    const intent = createGuestFrameFocusIntent({ doc, win, afterPaint });
    return { doc, win, guest, intent, flushPaint, blurListeners };
  }

  it("focuses once on load and ignores subsequent unrequested or background loads", () => {
    const { doc, guest, intent, flushPaint, blurListeners } = setup();
    intent.request("deckcraft");
    // Before load commits, visibility alone waits for the load event.
    expect(intent.fulfill("deckcraft", guest, "visible")).toBe(false);
    flushPaint();
    expect(guest.focus).not.toHaveBeenCalled();
    expect(intent.fulfill("deckcraft", guest, "load")).toBe(true);
    flushPaint();
    expect(guest.focus).toHaveBeenCalledOnce();
    expect(guest.contentWindow.focus).toHaveBeenCalledOnce();
    expect(doc.listenerCount()).toBe(0);
    expect(blurListeners.size).toBe(0);
    // Unrequested or background reloads after the opening finished must never move focus again.
    expect(intent.fulfill("deckcraft", guest, "load")).toBe(false);
    flushPaint();
    expect(guest.focus).toHaveBeenCalledOnce();
    // A subsequent manual opening (e.g. after closing an agent-updated app) focuses again.
    const nextGuest = { ...guest, focus: vi.fn(), contentWindow: { focus: vi.fn() } };
    intent.request("deckcraft");
    expect(intent.fulfill("deckcraft", nextGuest, "load")).toBe(true);
    flushPaint();
    expect(nextGuest.focus).toHaveBeenCalledOnce();
  });

  it("waits for the next load on Reload App even when the frame was already loaded", () => {
    const { guest, intent, flushPaint } = setup();
    intent.fulfill("deckcraft", guest, "load");
    intent.request(guest, { waitForLoad: true });
    expect(intent.fulfill("deckcraft", guest, "visible")).toBe(false);
    expect(intent.fulfill("deckcraft", guest, "load")).toBe(true);
    flushPaint();
    expect(guest.focus).toHaveBeenCalledOnce();
  });

  it("cancels a pending wish on any key press, click, focus change elsewhere, or window blur", () => {
    for (const interrupt of [
      ({ doc }: ReturnType<typeof setup>) => doc.emit("keydown", sidebarRow),
      ({ doc }: ReturnType<typeof setup>) => doc.emit("pointerdown", sidebarRow),
      ({ doc }: ReturnType<typeof setup>) => doc.emit("click", sidebarRow),
      ({ doc }: ReturnType<typeof setup>) => doc.emit("focusin", element("button")),
      ({ win }: ReturnType<typeof setup>) => win.emitBlur(),
    ]) {
      const fixture = setup();
      fixture.intent.request("deckcraft");
      interrupt(fixture);
      expect(fixture.intent.pending()).toBe(false);
      expect(fixture.intent.fulfill("deckcraft", fixture.guest, "load")).toBe(false);
      fixture.flushPaint();
      expect(fixture.guest.focus).not.toHaveBeenCalled();
      expect(fixture.doc.listenerCount()).toBe(0);
    }
  });

  it("keeps the wish live when focus enters the target frame itself or an old frame unmounts during reopen", () => {
    const { doc, win, guest, intent, flushPaint } = setup();
    const oldFrame = { ...guest, focus: vi.fn(), contentWindow: { focus: vi.fn() } };
    intent.request("deckcraft");
    // Unmounting the old frame during Reopen must not clear the string-targeted wish for the new frame.
    intent.cancel(oldFrame);
    expect(intent.pending("deckcraft")).toBe(true);
    doc.activeElement = guest as unknown as FocusElement;
    doc.emit("focusin", guest);
    win.emitBlur();
    expect(intent.fulfill("deckcraft", guest, "load")).toBe(true);
    flushPaint();
    expect(guest.focus).toHaveBeenCalledOnce();
    expect(guest.contentWindow.focus).toHaveBeenCalledOnce();
  });
});

describe("isShellChromeTarget", () => {
  it("covers sidebar rows, tabs and the app header only", () => {
    expect(isShellChromeTarget(sidebarRow)).toBe(true);
    expect(isShellChromeTarget(element("tablist"))).toBe(true);
    expect(isShellChromeTarget(element("data-workspace-app-header"))).toBe(true);
    expect(isShellChromeTarget(element("data-opens-chat", "data-workspace-app-header"))).toBe(
      false,
    );
    expect(isShellChromeTarget(composer)).toBe(false);
    expect(isShellChromeTarget(null)).toBe(false);
  });
});

describe("keepAppKeyboardFocus", () => {
  function setup(active: FocusElement | null, overlay = false) {
    const doc = fakeDocument(active, overlay);
    const guestListeners = new Set<() => void>();
    const guest = {
      focus: vi.fn(),
      blur: vi.fn(),
      addEventListener: (_type: "dom-ready", listener: () => void) => guestListeners.add(listener),
      removeEventListener: (_type: "dom-ready", listener: () => void) =>
        guestListeners.delete(listener),
    };
    const winListeners = new Set<() => void>();
    const win = {
      addEventListener: (_type: "focus", listener: () => void) => winListeners.add(listener),
      removeEventListener: (_type: "focus", listener: () => void) => winListeners.delete(listener),
    };
    let queued: (() => void) | null = null;
    const afterPaint = (run: () => void) => {
      queued = run;
      return () => {
        if (queued === run) queued = null;
      };
    };
    const paint = () => {
      const run = queued;
      queued = null;
      run?.();
    };
    let timer: (() => void) | null = null;
    const after = (run: () => void) => {
      timer = run;
      return () => {
        if (timer === run) timer = null;
      };
    };
    const expire = () => {
      const run = timer;
      timer = null;
      run?.();
    };
    const arm = createChromeClickArm(after);
    const stop = keepAppKeyboardFocus(guest, { doc, win, afterPaint, arm });
    return { doc, guest, guestListeners, win, winListeners, paint, expire, stop, arm };
  }

  it("focuses the app when its pane opens", () => {
    const t = setup(sidebarRow);
    expect(t.guest.focus).not.toHaveBeenCalled();
    t.paint();
    expect(t.guest.focus).toHaveBeenCalledOnce();
  });

  it("hands a global app shortcut to the shown guest even with its side composer focused", () => {
    const t = setup(composer);
    t.paint();
    expect(t.guest.focus).not.toHaveBeenCalled();
    t.arm.arm();
    t.paint();
    expect(t.guest.focus).toHaveBeenCalledOnce();
    t.doc.emit("focusin", composer);
    t.paint();
    expect(t.guest.focus).toHaveBeenCalledTimes(2);
    t.doc.emit("keydown", composer);
    t.doc.emit("focusin", composer);
    t.paint();
    expect(t.guest.focus).toHaveBeenCalledTimes(2);
    t.stop();
    t.arm.arm();
    t.paint();
    expect(t.guest.focus).toHaveBeenCalledTimes(2);
  });

  it("leaves the composer alone when it holds focus", () => {
    const t = setup(composer);
    t.paint();
    for (const listener of t.winListeners) listener();
    t.paint();
    expect(t.guest.focus).not.toHaveBeenCalled();
  });

  it("refocuses on window focus, guest load, and a tab becoming visible", () => {
    const t = setup(webviewEl);
    t.paint();
    for (const listener of t.winListeners) listener();
    t.paint();
    for (const listener of t.guestListeners) listener();
    t.paint();
    t.doc.emit("visibilitychange");
    t.paint();
    expect(t.guest.focus).toHaveBeenCalledTimes(4);
  });

  // regression: focus handed to the guest mid-press blurred the window and every sidebar row click was lost
  it("holds every handoff until a press in the shell is released", () => {
    const t = setup(sidebarRow);
    t.paint();
    t.guest.focus.mockClear();
    t.doc.emit("pointerdown", sidebarRow);
    for (const listener of t.winListeners) listener();
    t.paint();
    for (const listener of t.guestListeners) listener();
    t.paint();
    t.doc.emit("visibilitychange");
    t.paint();
    expect(t.guest.focus).not.toHaveBeenCalled();
    t.doc.emit("pointerup", sidebarRow);
    t.paint();
    expect(t.guest.focus).toHaveBeenCalledOnce();
    t.doc.emit("pointerdown", sidebarRow);
    t.doc.emit("pointercancel", sidebarRow);
    t.paint();
    expect(t.guest.focus).toHaveBeenCalledOnce();
  });

  it("hands focus back after a shell chrome click but not after a click elsewhere", () => {
    const t = setup(sidebarRow);
    t.paint();
    t.guest.focus.mockClear();
    t.doc.emit("click", composer);
    t.paint();
    expect(t.guest.focus).not.toHaveBeenCalled();
    t.doc.emit("click", sidebarRow);
    t.paint();
    expect(t.guest.focus).toHaveBeenCalledOnce();
  });

  it("takes focus back from the composer after a shell chrome click, not after other events", () => {
    const t = setup(composer);
    t.doc.emit("click", sidebarRow);
    t.paint();
    expect(t.guest.focus).toHaveBeenCalledOnce();
    t.guest.focus.mockClear();
    t.expire();
    for (const listener of t.winListeners) listener();
    t.paint();
    expect(t.guest.focus).not.toHaveBeenCalled();
  });

  it("hands back the composer autofocus that lands after a chrome click, until the person acts", () => {
    const t = setup(sidebarRow);
    t.doc.emit("click", sidebarRow);
    t.paint();
    t.guest.focus.mockClear();
    (t.doc as { activeElement: FocusElement | null }).activeElement = composer;
    t.doc.emit("focusin", composer);
    t.paint();
    expect(t.guest.focus).toHaveBeenCalledOnce();
    t.guest.focus.mockClear();
    t.doc.emit("pointerdown", composer);
    t.doc.emit("focusin", composer);
    t.paint();
    expect(t.guest.focus).not.toHaveBeenCalled();
  });

  it("keeps handing back the composer after the click switched to another app's pane", () => {
    const first = setup(sidebarRow);
    first.doc.emit("click", sidebarRow);
    first.stop();
    const guest = {
      focus: vi.fn(),
      blur: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    const doc = fakeDocument(composer);
    const win = { addEventListener: vi.fn(), removeEventListener: vi.fn() };
    let queued: (() => void) | null = null;
    keepAppKeyboardFocus(guest, {
      doc,
      win,
      afterPaint: (run) => {
        queued = run;
        return () => {};
      },
      arm: first.arm,
    });
    (queued as (() => void) | null)?.();
    expect(guest.focus).toHaveBeenCalledOnce();
  });

  it("stops handing back the composer when the arming window ends", () => {
    const t = setup(sidebarRow);
    t.doc.emit("click", sidebarRow);
    t.paint();
    t.expire();
    t.guest.focus.mockClear();
    (t.doc as { activeElement: FocusElement | null }).activeElement = composer;
    t.doc.emit("focusin", composer);
    t.paint();
    expect(t.guest.focus).not.toHaveBeenCalled();
  });

  it("still keeps a text field focused after a shell chrome click", () => {
    const t = setup(renameInput);
    t.doc.emit("click", sidebarRow);
    t.paint();
    expect(t.guest.focus).not.toHaveBeenCalled();
  });

  it("does not take focus while a menu is open, then takes it when focus moves on", () => {
    const t = setup(sidebarRow, true);
    t.paint();
    expect(t.guest.focus).not.toHaveBeenCalled();
    (t.doc as { querySelector: (selector: string) => unknown }).querySelector = () => null;
    t.doc.emit("focusin");
    t.paint();
    expect(t.guest.focus).toHaveBeenCalledOnce();
  });

  it("does not defer to the next focus change when a text field holds focus", () => {
    const t = setup(renameInput);
    t.paint();
    t.doc.emit("focusin");
    t.paint();
    expect(t.guest.focus).not.toHaveBeenCalled();
  });

  it("releases the hidden guest and cancels queued focus before another pane takes over", () => {
    const t = setup(sidebarRow);
    t.paint();
    t.doc.emit("click", sidebarRow);
    t.stop();
    expect(t.guest.blur).toHaveBeenCalledOnce();
    t.paint();
    expect(t.guest.focus).toHaveBeenCalledOnce();
    expect(t.doc.listenerCount()).toBe(0);
    expect(t.guestListeners.size).toBe(0);
    expect(t.winListeners.size).toBe(0);
  });
});
