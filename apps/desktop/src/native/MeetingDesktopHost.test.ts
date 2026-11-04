import * as NodeEvents from "node:events";
import type * as Electron from "electron";
import { expect, it, vi } from "vite-plus/test";
import { createMeetingDesktopHost } from "./MeetingDesktopHost.ts";
import { readMeetingPermissionStatuses } from "./MeetingPermissionStatus.ts";
import type { SettingsWindow } from "../permissions/MacSettingsWindow.ts";

const area = { x: 0, y: 0, width: 1200, height: 900 };
function fixture(
  options: {
    permissionKinds?: readonly import("@agent-native/native/meeting-desktop-electron").PermissionKind[];
  } = {},
) {
  const windows: Window[] = [];
  class Window {
    destroyed = false;
    html = "";
    webContents = Object.assign(new NodeEvents.EventEmitter(), {
      setWindowOpenHandler() {},
      executeJavaScript: async () => true,
    });
    readonly options: unknown;
    constructor(options: unknown) {
      this.options = options;
      windows.push(this);
    }
    isDestroyed() {
      return this.destroyed;
    }
    destroy() {
      this.destroyed = true;
    }
    hide = vi.fn();
    showInactive = vi.fn();
    setFocusable() {}
    setBounds() {}
    setIgnoreMouseEvents() {}
    setContentProtection() {}
    setVisibleOnAllWorkspaces() {}
    setAlwaysOnTop() {}
    async loadURL(url: string) {
      this.html = decodeURIComponent(url.slice(url.indexOf(",") + 1));
    }
  }
  const capture = vi.fn(async (): Promise<{ toPNG(): Buffer }> => ({
    toPNG: () => Buffer.alloc(0),
  }));
  const contents = { capturePage: capture };
  let key = "note-a";
  let scope = {};
  type CaptureStatus = "granted" | "denied";
  const device: {
    microphone: CaptureStatus;
    "system-audio": CaptureStatus;
    accessibility: CaptureStatus;
  } = { microphone: "granted", "system-audio": "denied", accessibility: "granted" };
  const stop = vi.fn();
  let observed: ((value: SettingsWindow) => void) | undefined;
  const open = vi.fn(async () => {});
  const closeSettings = vi.fn();
  const revoked = vi.fn();
  const errors = vi.fn();
  const permissions = vi.fn(
    async (): Promise<
      import("@agent-native/native/meeting-desktop-electron").PermissionStatuses
    > => ({ ...device, calendar: "unknown" }),
  );
  const host = createMeetingDesktopHost({
    electron: {
      BrowserWindow: Window,
      nativeImage: {},
      screen: {
        getDisplayMatching: () => ({ bounds: area, workArea: area }),
        getDisplayNearestPoint: () => ({ workArea: area }),
        getCursorScreenPoint: () => ({ x: 100, y: 100 }),
      },
    } as unknown as Pick<typeof Electron, "BrowserWindow" | "nativeImage" | "screen">,
    platform: "darwin",
    backgroundProof: true,
    ...(options.permissionKinds ? { permissionKinds: options.permissionKinds } : {}),
    owner: () => ({ contents: contents as unknown as Electron.WebContents, key, scope }),
    capturePermissions: () => ({ ...device }),
    permissions,
    openPermissionSettings: open,
    closePermissionSettings: closeSettings,
    watchSettings: (changed) => {
      observed = changed;
      return stop;
    },
    openNotes() {},
    onRevoked: revoked,
    onError: errors,
  });
  const action = (window: Window, end: string) => {
    const url = [...window.html.matchAll(/href="([^"]+)"/g)]
      .map((m) => m[1]!)
      .find((url) => url.endsWith(end));
    expect(url).toBeDefined();
    window.webContents.emit("will-navigate", { preventDefault() {} }, url);
  };
  return {
    host,
    windows,
    action,
    stop,
    open,
    revoked,
    errors,
    capture,
    permissions,
    observe: (value: SettingsWindow) => observed!(value),
    switchScope: () => {
      scope = {};
    },
    switchNote: () => {
      key = "note-b";
    },
    denyMicrophone: () => {
      device.microphone = "denied";
    },
    grantDevices: () => {
      device.microphone = "granted";
      device["system-audio"] = "granted";
      device.accessibility = "granted";
    },
  };
}

it("binds Settings tracking to the current guide and destroys its overlays on note or account invalidation", async () => {
  const f = fixture();
  try {
    await f.host.showPermissions();
    const guide = f.windows[0]!;
    f.action(guide, "/open/system-audio");
    await vi.waitFor(() =>
      expect(f.open).toHaveBeenCalledWith("system-audio", expect.any(Function)),
    );
    f.observe({ ...area, frontmost: true });
    await vi.waitFor(() => expect(f.windows).toHaveLength(2));
    expect(f.windows.every((window) => window.showInactive.mock.calls.length === 0)).toBe(true);
    f.action(guide, "/dismiss");
    expect(f.stop).toHaveBeenCalledOnce();
    f.switchNote();
    f.host.refreshOwner();
    expect(f.windows.every((window) => window.destroyed)).toBe(true);
    expect(f.revoked).not.toHaveBeenCalled();
    f.action(guide, "/open/system-audio");
    expect(f.open).toHaveBeenCalledOnce();
    await f.host.showPermissions();
    expect(f.windows.at(-1)!.destroyed).toBe(false);
  } finally {
    f.host.dispose();
  }
  expect(f.windows.every((window) => window.destroyed)).toBe(true);
});

it("drops a captured note when the owner changes before capture settles", async () => {
  const f = fixture();
  let resolve!: (value: { toPNG(): Buffer }) => void;
  f.capture.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  try {
    const pending = f.host.showPreview({ x: 100, y: 100, width: 400, height: 400 });
    f.switchNote();
    f.host.invalidate();
    resolve({
      toPNG: () => {
        throw new Error("Stale capture must not be encoded");
      },
    });
    await pending;
    expect(f.windows).toHaveLength(0);
  } finally {
    f.host.dispose();
  }
});

it("revokes permission-bound surfaces when a previously granted permission is removed", async () => {
  using _timers = { [Symbol.dispose]: () => vi.useRealTimers() };
  vi.useFakeTimers();
  const f = fixture();
  try {
    await f.host.showPermissions();
    f.denyMicrophone();
    await vi.advanceTimersByTimeAsync(2000);
    expect(f.revoked).toHaveBeenCalledOnce();
    expect(f.windows.every((window) => window.destroyed)).toBe(true);
  } finally {
    f.host.dispose();
  }
});

it("maps native permission evidence conservatively without requesting grants", async () => {
  const preferences = {
    getMediaAccessStatus: (kind: string) =>
      kind === "microphone" ? "restricted" : "not-determined",
    isTrustedAccessibilityClient: vi.fn(() => false),
  } as unknown as Electron.SystemPreferences;
  expect(await readMeetingPermissionStatuses(preferences, async () => "write-only")).toEqual({
    microphone: "denied",
    "system-audio": "unknown",
    accessibility: "denied",
    calendar: "unknown",
  });
  expect(
    (
      await readMeetingPermissionStatuses(preferences, async () => ({
        status: "ok",
        permission: "granted",
        granted: true,
      }))
    ).calendar,
  ).toBe("granted");
  expect(
    (
      await readMeetingPermissionStatuses(preferences, async () => ({
        status: "unavailable",
        permission: "granted",
      }))
    ).calendar,
  ).toBe("unknown");
  expect(preferences.isTrustedAccessibilityClient).toHaveBeenCalledWith(false);
  expect(
    (
      await readMeetingPermissionStatuses(preferences, async () => {
        throw new Error("Unavailable");
      })
    ).calendar,
  ).toBe("unknown");
});

it("does not resurrect a dismissed guide or orphan a watcher when Settings opens overlap", async () => {
  const f = fixture();
  let resolve!: () => void;
  f.open.mockImplementationOnce(
    () =>
      new Promise<void>((done) => {
        resolve = done;
      }),
  );
  try {
    await f.host.showPermissions();
    const guide = f.windows[0]!;
    f.action(guide, "/open/system-audio");
    f.action(guide, "/dismiss");
    resolve();
    await vi.waitFor(() => expect(f.open).toHaveBeenCalledOnce());
    await f.host.showPermissions();
    f.action(guide, "/open/system-audio");
    await vi.waitFor(() => expect(f.open).toHaveBeenCalledTimes(2));
    f.host.invalidate();
    expect(f.stop).toHaveBeenCalledTimes(1);
  } finally {
    f.host.dispose();
  }
});

it("keeps detection scope on note navigation and still revokes on permission loss or workspace replacement", async () => {
  using _timers = { [Symbol.dispose]: () => vi.useRealTimers() };
  vi.useFakeTimers();
  const f = fixture();
  try {
    f.host.observe();
    f.switchNote();
    f.host.refreshOwner();
    expect(f.revoked).not.toHaveBeenCalled();
    f.denyMicrophone();
    await vi.advanceTimersByTimeAsync(2000);
    expect(f.revoked).toHaveBeenCalledOnce();
    f.host.observe();
    f.switchScope();
    f.host.refreshOwner();
    expect(f.revoked).toHaveBeenCalledTimes(2);
  } finally {
    f.host.dispose();
  }
});

it("a stalled optional calendar probe cannot delay capture-permission revocation", async () => {
  using _timers = { [Symbol.dispose]: () => vi.useRealTimers() };
  vi.useFakeTimers();
  const f = fixture();
  let resolve!: (value: Awaited<ReturnType<typeof f.permissions>>) => void;
  f.permissions.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  try {
    const pending = f.host.showPermissions();
    f.denyMicrophone();
    await vi.advanceTimersByTimeAsync(2000);
    expect(f.revoked).toHaveBeenCalledOnce();
    resolve({
      microphone: "granted",
      "system-audio": "granted",
      accessibility: "granted",
      calendar: "unknown",
    });
    await pending;
    expect(f.windows).toHaveLength(0);
  } finally {
    f.host.dispose();
  }
});

it("permission loss before note navigation cannot become a new monitoring baseline", () => {
  const f = fixture();
  try {
    f.host.observe();
    f.denyMicrophone();
    f.switchNote();
    f.host.refreshOwner();
    expect(f.revoked).toHaveBeenCalledOnce();
  } finally {
    f.host.dispose();
  }
});

it("shows an all-granted device status for the production three-kind guide", async () => {
  const f = fixture({ permissionKinds: ["microphone", "system-audio", "accessibility"] });
  f.grantDevices();
  try {
    await f.host.showPermissions();
    expect(f.windows).toHaveLength(1);
    const guide = f.windows[0]!;
    expect(guide.html).toContain("All requested device permissions are allowed.");
    expect(guide.html).not.toContain("Calendar");
    expect(guide.html).not.toMatch(/href="[^"]*\/open\//);
    // Status is an explicit view, not the repair default: the card is repainted, not torn down.
    expect(guide.destroyed).toBe(false);
  } finally {
    f.host.dispose();
  }
});

it("keeps the all-granted status window across an explicit refresh without reopening", async () => {
  const f = fixture({ permissionKinds: ["microphone", "system-audio", "accessibility"] });
  f.grantDevices();
  try {
    await f.host.showPermissions();
    const guide = f.windows[0]!;
    f.action(guide, "/refresh");
    await vi.waitFor(() => expect(f.permissions.mock.calls.length).toBeGreaterThanOrEqual(2));
    await vi.waitFor(() =>
      expect(f.windows[0]!.html).toContain("All requested device permissions are allowed."),
    );
    expect(f.windows).toHaveLength(1);
    expect(guide.destroyed).toBe(false);
  } finally {
    f.host.dispose();
  }
});

it("closes the all-granted status and lets an explicit reopen repaint it", async () => {
  const f = fixture({ permissionKinds: ["microphone", "system-audio", "accessibility"] });
  f.grantDevices();
  try {
    await f.host.showPermissions();
    const guide = f.windows[0]!;
    f.action(guide, "/dismiss");
    await vi.waitFor(() => expect(guide.hide).toHaveBeenCalled());
    await f.host.showPermissions();
    const reopened = f.windows.at(-1)!;
    expect(reopened.destroyed).toBe(false);
    expect(reopened.html).toContain("All requested device permissions are allowed.");
  } finally {
    f.host.dispose();
  }
});

it("a stale owner between status and refresh never opens a settings prompt", async () => {
  const f = fixture({ permissionKinds: ["microphone", "system-audio", "accessibility"] });
  f.grantDevices();
  try {
    await f.host.showPermissions();
    const guide = f.windows[0]!;
    f.switchNote();
    f.host.refreshOwner();
    f.action(guide, "/refresh");
    await Promise.resolve();
    expect(f.open).not.toHaveBeenCalled();
  } finally {
    f.host.dispose();
  }
});

it("rechecking the three granted device permissions repaints status instead of hiding", async () => {
  const f = fixture({ permissionKinds: ["microphone", "system-audio", "accessibility"] });
  f.grantDevices();
  try {
    await f.host.showPermissions();
    const guide = f.windows[0]!;
    expect(guide.html).toContain("All requested device permissions are allowed.");
    // Recheck with the guide still visible: a status repaint must never tear the card down.
    await f.host.showPermissions();
    expect(guide.destroyed).toBe(false);
    expect(guide.html).toContain("All requested device permissions are allowed.");
  } finally {
    f.host.dispose();
  }
});
