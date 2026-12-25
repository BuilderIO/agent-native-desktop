import {
  isAppTabShortcut,
  WORKSPACE_APP_SHELL_COMMANDS,
  type PreviewForwardedShortcut,
} from "@t3tools/contracts";
import { isLauncherPaletteShortcut, matchesKeybindingShortcut } from "@t3tools/shared/keybindings";
import type { BrowserWindow, WebContents, WebContentsView } from "electron";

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
    if (input.key.toLowerCase() === "p") {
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
