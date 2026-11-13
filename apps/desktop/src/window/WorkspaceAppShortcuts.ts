import type { PreviewForwardedShortcut } from "@t3tools/contracts";
import { matchesKeybindingShortcut } from "@t3tools/shared/keybindings";
import type { BrowserWindow, WebContents } from "electron";

import { MENU_ACTION_CHANNEL } from "../ipc/channels.ts";

// An app page keeps its own shortcuts; only chords that act on the shell around it are taken from it.
const APP_GUEST_COMMANDS: ReadonlySet<string> = new Set(["workspaceApp.toggleChat", "chat.new"]);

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
    const forwarded = shortcuts().find(
      ({ command, shortcut }) =>
        APP_GUEST_COMMANDS.has(command) &&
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
