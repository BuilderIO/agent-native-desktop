import * as NodeEvents from "node:events";
import type { BrowserWindow, WebContents } from "electron";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  closeWorkspaceGuests,
  hasWorkspaceGuests,
  protectWorkspaceWindowClose,
  registerWorkspaceGuest,
} from "./WorkspaceAppClose.ts";

const cleanup: (() => void)[] = [];
afterEach(() => {
  cleanup.splice(0).forEach((stop) => stop());
  vi.useRealTimers();
});

function fixture(mode: "saved" | "dirty" | "pending" = "saved") {
  const owner = Object.assign(new NodeEvents.EventEmitter(), {
    isDestroyed: () => false,
    webContents: { executeJavaScript: vi.fn(async () => true) },
    close: vi.fn(),
  });
  let destroyed = false;
  const guest = Object.assign(new NodeEvents.EventEmitter(), {
    id: 71,
    hostWebContents: owner.webContents,
    isDestroyed: () => destroyed,
    close: vi.fn((_options: { waitForBeforeUnload: boolean }) => {
      if (mode === "saved") destroy();
      if (mode === "dirty") {
        guest.emit("will-prevent-unload", { preventDefault: bypass });
        let cancelled = false;
        // Electron guest delegates otherwise unload even when proceed is false.
        guest.emit(
          "-before-unload-fired",
          {
            preventDefault: () => {
              cancelled = true;
            },
          },
          false,
        );
        if (!cancelled) destroy();
      }
    }),
  });
  const bypass = vi.fn();
  const destroy = () => {
    destroyed = true;
    guest.emit("destroyed");
  };
  cleanup.push(destroy);
  registerWorkspaceGuest(guest as unknown as WebContents, owner as unknown as BrowserWindow);
  return { owner, guest, bypass, destroy };
}

describe("workspace app unload protection", () => {
  it("closes a saved guest through native beforeunload", async () => {
    const { guest } = fixture();
    expect(await closeWorkspaceGuests()).toBe(true);
    expect(guest.close).toHaveBeenCalledExactlyOnceWith({ waitForBeforeUnload: true });
    expect(hasWorkspaceGuests()).toBe(false);
  });

  it("retains a dirty guest and reports the veto without overriding it", async () => {
    const { guest, owner, bypass } = fixture("dirty");
    expect(await closeWorkspaceGuests()).toBe(false);
    expect(guest.isDestroyed()).toBe(false);
    expect(bypass).not.toHaveBeenCalled();
    expect(owner.webContents.executeJavaScript).toHaveBeenCalledWith(
      expect.stringContaining("agent-native-app-close-blocked"),
    );
  });

  it("coalesces repeated requests and keeps an unresponsive guest", async () => {
    vi.useFakeTimers();
    const { guest } = fixture("pending");
    const first = closeWorkspaceGuests();
    const second = closeWorkspaceGuests();
    expect(guest.close).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await first).toBe(false);
    expect(await second).toBe(false);
    expect(guest.isDestroyed()).toBe(false);
    expect(guest.listenerCount("will-prevent-unload")).toBe(0);
  });

  it("restricts shell requests to its own attachments", async () => {
    const first = fixture();
    const other = fixture("dirty");
    expect(await closeWorkspaceGuests(first.owner as unknown as BrowserWindow)).toBe(true);
    expect(other.guest.close).not.toHaveBeenCalled();
    expect(other.guest.isDestroyed()).toBe(false);
  });

  it("does not operate on a detached or reparented guest", async () => {
    const { guest } = fixture();
    guest.hostWebContents = { executeJavaScript: vi.fn(async () => true) };
    expect(await closeWorkspaceGuests()).toBe(true);
    expect(guest.close).not.toHaveBeenCalled();
  });

  it("prevents window closure while the page vetoes it", async () => {
    const { owner, guest } = fixture("dirty");
    protectWorkspaceWindowClose(owner as unknown as BrowserWindow);
    const preventDefault = vi.fn();
    owner.emit("close", { preventDefault });
    await Promise.resolve();
    await Promise.resolve();
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(owner.close).not.toHaveBeenCalled();
    expect(guest.isDestroyed()).toBe(false);
  });
});
