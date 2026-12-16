import {
  isAppTabShortcut,
  WORKSPACE_APP_SHELL_COMMANDS,
  type PreviewForwardedShortcut,
} from "@t3tools/contracts";
import { matchesKeybindingShortcut } from "@t3tools/shared/keybindings";
import type { BrowserWindow, WebContents } from "electron";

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
