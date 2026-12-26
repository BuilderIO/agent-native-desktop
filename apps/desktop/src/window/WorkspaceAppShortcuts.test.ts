import * as NodeEvents from "node:events";
import type { BrowserWindow, WebContents, WebContentsView } from "electron";
import type { PreviewForwardedShortcut } from "@t3tools/contracts/keybindings";
import { expect, it, vi } from "vite-plus/test";
import { PRINT_EDITORS } from "../electron/EditorPrintGuest.ts";
import { MENU_ACTION_CHANNEL } from "../ipc/channels.ts";
import { makeQuitShortcutHandler } from "./QuitHold.ts";
import {
  attachAppView,
  focusedAppView,
  forwardPaletteShortcuts,
  forwardWorkspaceAppShortcuts,
  registerPaletteHost,
  registerQuitShortcutHost,
} from "./WorkspaceAppShortcuts.ts";

it.each([
  "thread.jump.1",
  "thread.next",
  "workspaceApp.toggleChat",
  "workspaceApp.reload",
  "sidebar.toggle",
  "preview.refresh",
] as const)("forwards only shell commands from an app guest: %s", (command) => {
  const guest = new NodeEvents.EventEmitter();
  const owner = {
    isDestroyed: () => false,
    webContents: { focus: vi.fn(), send: vi.fn() },
  };
  const shortcut: PreviewForwardedShortcut = {
    command,
    shortcut: {
      key: "n",
      modKey: true,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
    },
  };
  forwardWorkspaceAppShortcuts(
    guest as unknown as WebContents,
    owner as unknown as BrowserWindow,
    () => [shortcut],
    "darwin",
  );
  const event = { defaultPrevented: false, preventDefault: vi.fn() };
  const input = {
    type: "keyDown",
    key: "n",
    code: "KeyN",
    meta: true,
    control: false,
    shift: false,
    alt: false,
    isComposing: false,
    isAutoRepeat: false,
  };
  guest.emit("before-input-event", event, input);
  if (command === "preview.refresh") {
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(owner.webContents.send).not.toHaveBeenCalled();
  } else {
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(owner.webContents.focus).toHaveBeenCalledOnce();
    expect(owner.webContents.send).toHaveBeenCalledExactlyOnceWith(MENU_ACTION_CHANNEL, command);
    guest.emit("before-input-event", event, { ...input, isAutoRepeat: true });
    expect(owner.webContents.send).toHaveBeenCalledOnce();
  }
});

it.each([
  { key: "Escape", code: "Escape", meta: false },
  { key: "k", code: "KeyK", meta: true },
])("leaves $key with the focused app page", ({ key, code, meta }) => {
  const guest = new NodeEvents.EventEmitter();
  const owner = {
    isDestroyed: () => false,
    webContents: { focus: vi.fn(), send: vi.fn() },
  };
  const palette: PreviewForwardedShortcut = {
    command: "commandPalette.toggle",
    shortcut: {
      key: "k",
      modKey: true,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
    },
  };
  forwardWorkspaceAppShortcuts(
    guest as unknown as WebContents,
    owner as unknown as BrowserWindow,
    () => [palette],
    "darwin",
  );
  const event = { defaultPrevented: false, preventDefault: vi.fn() };
  guest.emit("before-input-event", event, {
    type: "keyDown",
    key,
    code,
    meta,
    control: false,
    shift: false,
    alt: false,
    isComposing: false,
    isAutoRepeat: false,
  });
  expect(event.preventDefault).not.toHaveBeenCalled();
  expect(owner.webContents.focus).not.toHaveBeenCalled();
  expect(owner.webContents.send).not.toHaveBeenCalled();
});

it("leaves Cmd+N with the focused app page", () => {
  const guest = new NodeEvents.EventEmitter();
  const owner = {
    isDestroyed: () => false,
    webContents: { focus: vi.fn(), send: vi.fn() },
  };
  const chatNew: PreviewForwardedShortcut = {
    command: "chat.new",
    shortcut: {
      key: "n",
      modKey: true,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
    },
  };
  forwardWorkspaceAppShortcuts(
    guest as unknown as WebContents,
    owner as unknown as BrowserWindow,
    () => [chatNew],
    "darwin",
  );
  const event = { defaultPrevented: false, preventDefault: vi.fn() };
  guest.emit("before-input-event", event, {
    type: "keyDown",
    key: "n",
    code: "KeyN",
    meta: true,
    control: false,
    shift: false,
    alt: false,
    isComposing: false,
    isAutoRepeat: false,
  });
  expect(event.preventDefault).not.toHaveBeenCalled();
  expect(owner.webContents.send).not.toHaveBeenCalled();
});

it("forwards Cmd+Option+C from an app guest to the Browser menu action", () => {
  const guest = new NodeEvents.EventEmitter();
  const owner = {
    isDestroyed: () => false,
    webContents: { focus: vi.fn(), send: vi.fn() },
  };
  const shortcut: PreviewForwardedShortcut = {
    command: "browser.open",
    shortcut: {
      key: "c",
      modKey: true,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: true,
    },
  };
  forwardWorkspaceAppShortcuts(
    guest as unknown as WebContents,
    owner as unknown as BrowserWindow,
    () => [shortcut],
    "darwin",
  );
  const event = { defaultPrevented: false, preventDefault: vi.fn() };
  guest.emit("before-input-event", event, {
    type: "keyDown",
    key: "c",
    code: "KeyC",
    meta: true,
    control: false,
    shift: false,
    alt: true,
    isComposing: false,
    isAutoRepeat: false,
  });
  expect(event.preventDefault).toHaveBeenCalledOnce();
  expect(owner.webContents.focus).toHaveBeenCalledOnce();
  expect(owner.webContents.send).toHaveBeenCalledExactlyOnceWith(
    MENU_ACTION_CHANNEL,
    "browser.open",
  );
});

it.each([
  { focus: "launcher editor iframe", sent: true },
  { focus: "host page", sent: false },
])("forwards Cmd+R from the $focus in the host window only for a subframe", ({ sent }) => {
  const mainFrame = {};
  const guest = Object.assign(new NodeEvents.EventEmitter(), {
    mainFrame,
    focusedFrame: sent ? {} : mainFrame,
  });
  const owner = {
    isDestroyed: () => false,
    webContents: guest as unknown as WebContents,
  };
  Object.assign(guest, { focus: vi.fn(), send: vi.fn() });
  const reload: PreviewForwardedShortcut = {
    command: "workspaceApp.reload",
    shortcut: {
      key: "r",
      modKey: true,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
    },
  };
  forwardWorkspaceAppShortcuts(
    guest as unknown as WebContents,
    owner as unknown as BrowserWindow,
    () => [reload],
    "darwin",
  );
  const event = { defaultPrevented: false, preventDefault: vi.fn() };
  guest.emit("before-input-event", event, {
    type: "keyDown",
    key: "r",
    code: "KeyR",
    meta: true,
    control: false,
    shift: false,
    alt: false,
    isComposing: false,
    isAutoRepeat: false,
  });
  expect(event.preventDefault).toHaveBeenCalledTimes(sent ? 1 : 0);
  expect((guest as unknown as { send: ReturnType<typeof vi.fn> }).send).toHaveBeenCalledTimes(
    sent ? 1 : 0,
  );
});

it.each([
  { key: "[", code: "BracketLeft", shift: false, command: "navigation.back" as const, sent: true },
  {
    key: "]",
    code: "BracketRight",
    shift: false,
    command: "navigation.forward" as const,
    sent: true,
  },
  { key: "{", code: "BracketLeft", shift: true, command: "navigation.back" as const, sent: false },
  {
    key: "}",
    code: "BracketRight",
    shift: true,
    command: "navigation.forward" as const,
    sent: false,
  },
])(
  "Cmd+[ and Cmd+] from an app guest: $key shift=$shift",
  ({ key, code, shift, command, sent }) => {
    const guest = new NodeEvents.EventEmitter();
    const owner = {
      isDestroyed: () => false,
      webContents: { focus: vi.fn(), send: vi.fn() },
    };
    const shortcut: PreviewForwardedShortcut = {
      command,
      shortcut: {
        key: command === "navigation.back" ? "[" : "]",
        modKey: true,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
      },
    };
    forwardWorkspaceAppShortcuts(
      guest as unknown as WebContents,
      owner as unknown as BrowserWindow,
      () => [shortcut],
      "darwin",
    );
    const event = { defaultPrevented: false, preventDefault: vi.fn() };
    guest.emit("before-input-event", event, {
      type: "keyDown",
      key,
      code,
      meta: true,
      control: false,
      shift,
      alt: false,
      isComposing: false,
      isAutoRepeat: false,
    });
    if (sent)
      expect(owner.webContents.send).toHaveBeenCalledExactlyOnceWith(MENU_ACTION_CHANNEL, command);
    else expect(owner.webContents.send).not.toHaveBeenCalled();
  },
);

it.each(["k", "i", "p"])("takes Cmd+%s once from an embedded guest only", (key) => {
  const guest = new NodeEvents.EventEmitter();
  const host = { isDestroyed: () => false, focus: vi.fn(), send: vi.fn() };
  let embedded = false;
  forwardPaletteShortcuts(guest as unknown as WebContents, () =>
    embedded ? (host as unknown as WebContents) : undefined,
  );
  const input = { type: "keyDown", key, meta: true };
  const event = { preventDefault: vi.fn() };
  guest.emit("before-input-event", event, input);
  embedded = true;
  for (const change of [
    { isComposing: true },
    { shift: true },
    { alt: true },
    { control: true },
    { type: "keyUp" },
  ]) {
    guest.emit("before-input-event", event, { ...input, ...change });
  }
  expect(event.preventDefault).not.toHaveBeenCalled();
  guest.emit("before-input-event", event, { ...input, isAutoRepeat: true });
  expect(host.send).not.toHaveBeenCalled();
  guest.emit("before-input-event", event, input);
  expect(event.preventDefault).toHaveBeenCalledTimes(2);
  expect(host.focus).toHaveBeenCalledOnce();
  expect(host.send).toHaveBeenCalledExactlyOnceWith(MENU_ACTION_CHANNEL, "commandPalette.toggle");
});

it.each(PRINT_EDITORS)(
  "routes Cmd+P, Cmd+K and Cmd+I to the command palette inside the %s editor",
  (editorId) => {
    const mainFrame = { origin: "t3code://app", url: "t3code://app/" };
    const editorFrame = {
      origin: `t3code://${editorId}.artcraft.invalid`,
      url: `t3code://${editorId}.artcraft.invalid/?control`,
    };
    const host = Object.assign(new NodeEvents.EventEmitter(), {
      isDestroyed: () => false,
      mainFrame,
      focusedFrame: editorFrame,
      getURL: () => mainFrame.url,
      focus: vi.fn(),
      send: vi.fn(),
    });
    registerPaletteHost({ webContents: host } as unknown as BrowserWindow);

    for (const key of ["p", "k", "i"] as const) {
      const paletteEvent = { defaultPrevented: false, preventDefault: vi.fn() };
      host.emit("before-input-event", paletteEvent, {
        type: "keyDown",
        key,
        meta: true,
        control: false,
        alt: false,
        shift: false,
        isComposing: false,
        isAutoRepeat: false,
      });
      expect(paletteEvent.preventDefault).toHaveBeenCalledOnce();
    }
    expect(host.send).toHaveBeenCalledTimes(3);
    expect(host.send).toHaveBeenNthCalledWith(1, MENU_ACTION_CHANNEL, "commandPalette.toggle");
    expect(host.send).toHaveBeenNthCalledWith(2, MENU_ACTION_CHANNEL, "commandPalette.toggle");
    expect(host.send).toHaveBeenNthCalledWith(3, MENU_ACTION_CHANNEL, "commandPalette.toggle");
  },
);

it("keeps Cmd+P opening the palette in non-print editors, in chat beside WordCraft, and on untrusted origins", () => {
  const mainFrame = { origin: "t3code://app", url: "t3code://app/" };
  const wordcraftFrame = {
    origin: "t3code://wordcraft.artcraft.invalid",
    url: "t3code://wordcraft.artcraft.invalid/",
  };
  const host = Object.assign(new NodeEvents.EventEmitter(), {
    isDestroyed: () => false,
    mainFrame: { ...mainFrame, framesInSubtree: [mainFrame, wordcraftFrame] },
    focusedFrame: {
      origin: "t3code://figcraft.artcraft.invalid",
      url: "t3code://figcraft.artcraft.invalid/",
    },
    getURL: () => mainFrame.url,
    focus: vi.fn(),
    send: vi.fn(),
  });
  registerPaletteHost({ webContents: host } as unknown as BrowserWindow);

  const emitCmdP = () => {
    const event = { defaultPrevented: false, preventDefault: vi.fn() };
    host.emit("before-input-event", event, {
      type: "keyDown",
      key: "p",
      meta: true,
      control: false,
      alt: false,
      shift: false,
      isComposing: false,
      isAutoRepeat: false,
    });
    return event;
  };

  // Another editor (FigCraft) still forwards Cmd+P to the palette.
  const otherEditorEvent = emitCmdP();
  expect(otherEditorEvent.preventDefault).toHaveBeenCalledOnce();
  expect(host.send).toHaveBeenCalledTimes(1);

  // Wrong scheme, non-default port, or opaque origin cannot bypass palette forwarding.
  for (const untrusted of [
    { origin: "https://wordcraft.artcraft.invalid", url: "https://wordcraft.artcraft.invalid/" },
    {
      origin: "t3code://wordcraft.artcraft.invalid:8080",
      url: "t3code://wordcraft.artcraft.invalid:8080/",
    },
    { origin: "null", url: "t3code://wordcraft.artcraft.invalid/" },
  ]) {
    host.focusedFrame = untrusted;
    const event = emitCmdP();
    expect(event.preventDefault).toHaveBeenCalledOnce();
  }
  expect(host.send).toHaveBeenCalledTimes(4);

  // Chat focused beside an open WordCraft frame: focusedFrame is mainFrame, so before-input-event
  // leaves Cmd+P for the host renderer's command palette handler (not swallowed by subframe logic).
  host.focusedFrame = host.mainFrame;
  const chatEvent = emitCmdP();
  expect(chatEvent.preventDefault).not.toHaveBeenCalled();
  expect(host.send).toHaveBeenCalledTimes(4);
});

it("returns the keyboard to the app view that had it when the window is active again", () => {
  const children: unknown[] = [];
  const host = new NodeEvents.EventEmitter();
  const window = Object.assign(new NodeEvents.EventEmitter(), {
    webContents: host,
    contentView: { children, addChildView: (view: unknown) => children.push(view) },
  });
  const guest = Object.assign(new NodeEvents.EventEmitter(), { focus: vi.fn() });
  const view = { webContents: guest } as unknown as WebContentsView;
  // Electron restores the host page first, then reports the window as focused.
  const switchAppAndBack = () => {
    window.emit("blur");
    host.emit("focus");
    window.emit("focus");
  };
  attachAppView(window as unknown as BrowserWindow, view);

  switchAppAndBack();
  expect(guest.focus).not.toHaveBeenCalled();

  guest.emit("focus");
  switchAppAndBack();
  expect(guest.focus).toHaveBeenCalledOnce();

  guest.emit("focus");
  host.emit("focus");
  switchAppAndBack();
  expect(guest.focus).toHaveBeenCalledOnce();

  guest.emit("focus");
  window.emit("blur");
  children.length = 0;
  window.emit("focus");
  expect(guest.focus).toHaveBeenCalledOnce();
});

it.each(["hold", "double-click"] as const)(
  "applies %s Cmd+Q inside an attached app view, focuses host while detached, and restores focus on re-attach",
  async (mode) => {
    const children: unknown[] = [];
    const host = Object.assign(new NodeEvents.EventEmitter(), { focus: vi.fn() });
    const window = Object.assign(new NodeEvents.EventEmitter(), {
      isDestroyed: () => false,
      webContents: host,
      contentView: {
        children,
        addChildView: (view: unknown) => {
          if (!children.includes(view)) children.push(view);
        },
      },
    });
    const guest = Object.assign(new NodeEvents.EventEmitter(), {
      isDestroyed: () => false,
      focus: vi.fn(),
    });
    const view = { webContents: guest } as unknown as WebContentsView;

    const quit = vi.fn();
    const notifications: unknown[] = [];
    const inputs: string[] = [];
    const quitHandler = makeQuitShortcutHandler({
      platform: "darwin",
      getMode: () => Promise.resolve(mode),
      notify: (hint) => notifications.push(hint),
      concealWindow: vi.fn(),
      quit,
    });
    host.on("before-input-event", quitHandler);
    registerQuitShortcutHost(window as unknown as BrowserWindow, quitHandler, (input) =>
      inputs.push(input.key),
    );
    attachAppView(window as unknown as BrowserWindow, view);
    guest.emit("focus");

    const cmdQ = {
      type: "keyDown",
      key: "q",
      code: "KeyQ",
      meta: true,
      control: false,
      alt: false,
      shift: false,
      isAutoRepeat: false,
    };
    const firstEvent = { defaultPrevented: false, preventDefault: vi.fn() };
    guest.emit("before-input-event", firstEvent, cmdQ);
    await Promise.resolve();
    await Promise.resolve();

    expect(firstEvent.preventDefault).toHaveBeenCalledOnce();
    expect(host.focus).toHaveBeenCalledOnce();
    expect(quit).not.toHaveBeenCalled();
    expect(notifications).toEqual([{ state: "down", mode }]);
    expect(inputs).toEqual(["q"]);

    // The quit overlay now detaches the view; repeats and a second Cmd+Q go to the focused host
    // while the view is detached. Only double-click mode quits on the second press.
    children.length = 0;
    expect(focusedAppView(window as unknown as BrowserWindow)).toBe(view);

    const repeatEvent = { defaultPrevented: false, preventDefault: vi.fn() };
    host.emit("before-input-event", repeatEvent, { ...cmdQ, isAutoRepeat: true });
    await Promise.resolve();
    expect(repeatEvent.preventDefault).toHaveBeenCalledOnce();
    expect(quit).not.toHaveBeenCalled();

    host.emit(
      "before-input-event",
      { defaultPrevented: false, preventDefault: vi.fn() },
      { ...cmdQ, type: "keyUp" },
    );
    const secondEvent = { defaultPrevented: false, preventDefault: vi.fn() };
    host.emit("before-input-event", secondEvent, cmdQ);
    await Promise.resolve();
    await Promise.resolve();
    expect(secondEvent.preventDefault).toHaveBeenCalledOnce();
    expect(quit).toHaveBeenCalledTimes(mode === "double-click" ? 1 : 0);
    host.emit(
      "before-input-event",
      { defaultPrevented: false, preventDefault: vi.fn() },
      { ...cmdQ, type: "keyUp" },
    );

    // Re-attaching the view after the overlay closes gives keyboard focus back.
    attachAppView(window as unknown as BrowserWindow, view);
    expect(guest.focus).toHaveBeenCalledOnce();
  },
);
