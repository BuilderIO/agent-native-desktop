import {
  isAppTabShortcut,
  WORKSPACE_APP_SHELL_COMMANDS,
  type PreviewForwardedShortcut,
} from "@t3tools/contracts/keybindings";
import { isLauncherPaletteShortcut, matchesKeybindingShortcut } from "@t3tools/shared/keybindings";
import type {
  BrowserWindow,
  Event as ElectronEvent,
  Input,
  WebContents,
  WebContentsView,
} from "electron";

import { hostPrintingEnabled } from "@agent-native/shell/editorSources";
import { isPrintableEditorOrigin } from "../electron/EditorPrintGuest.ts";
import { MENU_ACTION_CHANNEL } from "../ipc/channels.ts";

const APP_GUEST_COMMANDS: ReadonlySet<string> = new Set(WORKSPACE_APP_SHELL_COMMANDS);

/**
 * A key pressed inside an app page never reaches the host window. Send the shell's own chords to the
 * host as menu actions, the way preview tabs already do.
 */
export function forwardWorkspaceAppShortcuts(
  guest: WebContents,
  owner: BrowserWindow,
  shortcuts: () => ReadonlyArray<PreviewForwardedShortcut>,
  platform: string,
): void {
  guest.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || input.isComposing || event.defaultPrevented) return;
    if (owner.isDestroyed()) return;
    const inHost = guest === owner.webContents;
    if (inHost && (!guest.focusedFrame || guest.focusedFrame === guest.mainFrame)) return;
    const forwarded = shortcuts().find(
      ({ command, shortcut }) =>
        ((inHost
          ? command === "workspaceApp.newTab" || command === "workspaceApp.reload"
          : APP_GUEST_COMMANDS.has(command)) ||
          isAppTabShortcut(command, shortcut)) &&
        matchesKeybindingShortcut(
          {
            key: input.key,
            code: input.code,
            metaKey: input.meta,
            ctrlKey: input.control,
            shiftKey: input.shift,
            altKey: input.alt,
          },
          shortcut,
          platform === "darwin" ? "MacIntel" : platform,
        ),
    );
    if (!forwarded) return;
    event.preventDefault();
    if (input.isAutoRepeat) return;
    // DOM focus in the renderer cannot by itself release the guest's native keyboard focus.
    owner.webContents.focus();
    owner.webContents.send(MENU_ACTION_CHANNEL, forwarded.command);
  });
}

export function forwardPaletteShortcuts(
  guest: WebContents,
  getHost: () => WebContents | undefined,
) {
  guest.on("before-input-event", (event, input) => {
    if (
      event.defaultPrevented ||
      input.type !== "keyDown" ||
      input.isComposing ||
      !isLauncherPaletteShortcut({
        key: input.key,
        metaKey: input.meta,
        ctrlKey: input.control,
        altKey: input.alt,
        shiftKey: input.shift,
      })
    )
      return;
    const host = getHost();
    if (!host || host.isDestroyed()) return;
    if (hostPrintingEnabled && input.key.toLowerCase() === "p") {
      const frame = guest.focusedFrame;
      const frameOrigin =
        frame?.origin !== undefined && frame.origin !== "" ? frame.origin : frame?.url;
      const hostUrl = host.mainFrame?.url || host.getURL?.();
      if (isPrintableEditorOrigin(frameOrigin, hostUrl)) return;
    }
    event.preventDefault();
    if (input.isAutoRepeat) return;
    host.focus();
    host.send(MENU_ACTION_CHANNEL, "commandPalette.toggle");
  });
}

const paletteHosts = new WeakSet<BrowserWindow>();
export function registerPaletteHost(window: BrowserWindow) {
  paletteHosts.add(window);
  const host = window.webContents;
  forwardPaletteShortcuts(host, () =>
    host.focusedFrame && host.focusedFrame !== host.mainFrame ? host : undefined,
  );
  host.on("did-attach-webview", (_event, guest) => forwardPaletteShortcuts(guest, () => host));
}

const viewWindows = new WeakMap<WebContentsView, BrowserWindow>();
const keyboardViews = new WeakMap<BrowserWindow, { view?: WebContentsView | undefined }>();
const quitShortcutHosts = new WeakMap<
  BrowserWindow,
  {
    readonly auxiliary?: boolean;
    readonly onQuit: (event: ElectronEvent, input: Input) => void;
    readonly onInput?: ((input: Input) => void) | undefined;
  }
>();
const quitBoundViews = new WeakSet<WebContentsView>();
const recentQuitViews = new WeakMap<BrowserWindow, WebContentsView>();
const pendingViewRestore = new WeakMap<
  WebContentsView,
  { readonly window: BrowserWindow; readonly onAttach?: (() => void) | undefined }
>();

export function inheritQuitShortcutHost(window: BrowserWindow, owner: BrowserWindow) {
  const host = quitShortcutHosts.get(owner);
  if (host) quitShortcutHosts.set(window, { ...host, auxiliary: true });
}

/** Registers the host window's quit shortcut and input tracker so embedded app views obey the same quit rule. */
export function registerQuitShortcutHost(
  window: BrowserWindow,
  onQuit: (event: ElectronEvent, input: Input) => void,
  onInput?: (input: Input) => void,
) {
  quitShortcutHosts.set(window, { onQuit, onInput });
}

/**
 * The attached child WebContentsView currently holding keyboard focus in `window`, or the view
 * that just received a quit shortcut before the quit overlay temporarily detached it.
 */
export function focusedAppView(window: BrowserWindow): WebContentsView | undefined {
  const view = keyboardViews.get(window)?.view;
  if (view && !view.webContents.isDestroyed?.() && window.contentView.children.includes(view)) {
    return view;
  }
  const quitView = recentQuitViews.get(window);
  if (quitView && !quitView.webContents.isDestroyed?.()) return quitView;
  recentQuitViews.delete(window);
  return undefined;
}

/** Clears any remembered quit-overlay view target once the host takes real input or quit finishes. */
export function clearRecentQuitView(window: BrowserWindow) {
  recentQuitViews.delete(window);
}

/** Restores keyboard focus to `view` as soon as the renderer re-attaches it after an overlay closes. */
export function restoreAppViewOnAttach(
  window: BrowserWindow,
  view: WebContentsView,
  onAttach?: () => void,
) {
  pendingViewRestore.set(view, { window, onAttach });
}
/**
 * On macOS Electron gives a reactivated window's keyboard to its host page, even when an app view
 * had it, so typing after switching apps went nowhere. Hand it back to the view that had it.
 */
function keepViewKeyboard(window: BrowserWindow, view: WebContentsView) {
  if (!keyboardViews.has(window)) {
    const keyboard: { view?: WebContentsView | undefined } = {};
    keyboardViews.set(window, keyboard);
    let last: WebContentsView | undefined;
    window.webContents.on("focus", () => {
      keyboard.view = undefined;
    });
    window.on("blur", () => {
      last = keyboard.view;
    });
    window.on("focus", () => {
      if (last && window.contentView.children.includes(last)) last.webContents.focus();
      last = undefined;
    });
  }
  if (!viewWindows.has(view))
    view.webContents.on("focus", () => {
      const keyboard = keyboardViews.get(viewWindows.get(view)!);
      if (keyboard) keyboard.view = view;
    });
  viewWindows.set(view, window);
}

// Local tabs move between the launcher and separate windows. Only an embedded view yields
// its shortcuts. The renderer detaches it while a dialog covers its slot.
const embedded = new WeakMap<WebContentsView, { window: BrowserWindow; restore: boolean }>();
export function attachAppView(window: BrowserWindow, view: WebContentsView) {
  window.contentView.addChildView(view);
  keepViewKeyboard(window, view);
  if (!quitBoundViews.has(view)) {
    quitBoundViews.add(view);
    view.webContents.on("before-input-event", (event, input) => {
      const owner = viewWindows.get(view);
      if (!owner || owner.isDestroyed() || !owner.contentView.children.includes(view)) return;
      const host = quitShortcutHosts.get(owner);
      if (!host) return;
      host.onInput?.(input);
      let prevented = false;
      host.onQuit(
        {
          preventDefault: () => {
            prevented = true;
            event.preventDefault();
          },
        } as ElectronEvent,
        input,
      );
      if (prevented) {
        if (host.auxiliary) return;
        recentQuitViews.set(owner, view);
        pendingViewRestore.set(view, { window: owner });
        // The quit overlay detaches this view; focus the host so repeats and a second Cmd+Q
        // still hit quitShortcutHandler instead of the native menu's quit role.
        (owner.webContents as { focus?: () => void }).focus?.();
      }
    });
  }
  const restore = pendingViewRestore.get(view);
  if (restore) {
    pendingViewRestore.delete(view);
    if (restore.window === window && !view.webContents.isDestroyed?.()) {
      view.webContents.focus?.();
      restore.onAttach?.();
    }
  }
  if (!paletteHosts.has(window)) return;
  const previous = embedded.get(view);
  if (previous) {
    if (previous.restore && previous.window === window) view.webContents.focus();
    previous.window = window;
    previous.restore = false;
    return;
  }
  const owner = { window, restore: false };
  embedded.set(view, owner);
  forwardPaletteShortcuts(view.webContents, () => {
    if (owner.window.isDestroyed() || !owner.window.contentView.children.includes(view)) return;
    owner.restore = true;
    return owner.window.webContents;
  });
}
