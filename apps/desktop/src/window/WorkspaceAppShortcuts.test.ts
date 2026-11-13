import * as NodeEvents from "node:events";
import type { BrowserWindow, WebContents } from "electron";
import type { PreviewForwardedShortcut } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { MENU_ACTION_CHANNEL } from "../ipc/channels.ts";
import { forwardWorkspaceAppShortcuts } from "./WorkspaceAppShortcuts.ts";

it.each(["chat.new", "workspaceApp.toggleChat", "preview.refresh"] as const)(
  "forwards only shell commands from an app guest: %s",
  (command) => {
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
  },
);
