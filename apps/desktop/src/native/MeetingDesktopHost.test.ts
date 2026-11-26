import * as NodeEvents from "node:events";
import type { createMeetingFlow } from "@agent-native/native/meetings";
import type * as Electron from "electron";
import { expect, it, vi } from "vite-plus/test";
import { bootDesktopMeetingCapture, createMeetingDesktopHost } from "./MeetingDesktopHost.ts";
import { readMeetingPermissionStatuses } from "./MeetingPermissionStatus.ts";
import type { SettingsWindow } from "../permissions/MacSettingsWindow.ts";

const area = { x: 0, y: 0, width: 1200, height: 900 };

it("warns at ten minutes and stops at fifteen through the desktop host without transcript progress", async () => {
  vi.useFakeTimers();
  const lines: string[] = [];
  const helper = Object.assign(new NodeEvents.EventEmitter(), {
    request: async () => ({ started: true }),
    stop: async () => {},
  });
  const session = {
    fetch: async () => Response.json({ userId: "owner", email: "qa@example.invalid" }),
  };
  let flow!: Parameters<typeof createMeetingFlow>[0];
  const stop = vi.fn(async () => flow.onState("ready"));
  const host = bootDesktopMeetingCapture({
    electron: {
      BrowserWindow: class {
        webContents = { on() {}, setWindowOpenHandler() {} };
        isDestroyed = () => false;
        destroy() {}
        hide() {}
        showInactive() {}
        setBounds() {}
        setFocusable() {}
        async loadURL() {}
      },
      Tray: class {
        setTitle() {}
        setToolTip() {}
        setContextMenu() {}
        destroy() {}
      },
      Menu: { buildFromTemplate: (entries) => entries },
      screen: {
        getDisplayNearestPoint: () => ({ workArea: area, bounds: area }),
        getCursorScreenPoint: () => ({ x: 0, y: 0 }),
      },
    },
    trayIcon: "",
    executable: "",
    stateDir: "",
    origin: "https://example.invalid",
    session: () => session,
    selectedNoteId: () => null,
    permissionGranted: async () => true,
    calendarPolling: false,
    createDetectionHelper: () => helper,
    createFlow: (options) => {
      flow = options;
      return {
        start: async () => {},
        startNew: async () => {
          options.onRecordingNote?.("note-a");
          options.onRecordingSession?.({ documentId: "note-a", clientRecordingId: "recording-a" });
          options.onState("recording");
        },
        stop,
        discardRecording: async () => {},
        cancel: async () => {},
        dispose: async () => {},
      };
    },
    openNote() {},
    openNotes() {},
    openSettings() {},
    openQuickChat() {},
    onError() {},
    log: (line) => lines.push(line),
  });
  const warnings = () => lines.filter((line) => line.includes('"event":"quiet.warned"'));
  try {
    await host.enable();
    await host.startRecording();
    await vi.advanceTimersByTimeAsync(10 * 60_000 - 1);
    expect(warnings()).toHaveLength(0);
    flow.onAudioLevels?.({
      documentId: "note-a",
      clientRecordingId: "recording-a",
      microphone: 0.05,
      system: 0,
      systemEnabled: true,
      microphoneMuted: null,
      systemMuted: null,
    });
    await vi.advanceTimersByTimeAsync(1);
    expect(warnings()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5 * 60_000 - 1);
    expect(stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(stop).toHaveBeenCalledOnce();
  } finally {
    await host.dispose();
    vi.useRealTimers();
  }
});

function fixture(
  setup?: Parameters<typeof createMeetingDesktopHost>[0]["setup"],
  backgroundProof = true,
  settings?: Parameters<typeof createMeetingDesktopHost>[0]["settings"],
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
  let microphone: "granted" | "denied" = "granted";
  let accessibility: "granted" | "denied" = "granted";
  const requestAccessibility = vi.fn();
  const stop = vi.fn();
  let observed: ((value: SettingsWindow) => void) | undefined;
  const open = vi.fn(async () => {});
  const closeSettings = vi.fn();
  const revoked = vi.fn();
  const errors = vi.fn();
  const changed = vi.fn();
  let recording = () => false;
  const permissions = vi.fn(
    async (): Promise<
      import("@agent-native/native/meeting-desktop-electron").PermissionStatuses
    > => ({ microphone, "system-audio": "denied", accessibility, calendar: "unknown" }),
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
    backgroundProof,
    owner: () => ({ contents: contents as unknown as Electron.WebContents, key, scope }),
    capturePermissions: () => ({ microphone, "system-audio": "denied", accessibility }),
    requestAccessibility,
    permissions,
    ...(setup ? { setup } : {}),
    ...(settings ? { settings } : {}),
    openPermissionSettings: open,
    closePermissionSettings: closeSettings,
    watchSettings: (changed) => {
      observed = changed;
      return stop;
    },
    openNotes() {},
    recording: () => recording(),
    onPermissionsChanged: () => changed(),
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
    requestAccessibility,
    accessibility: (value: "granted" | "denied") => {
      accessibility = value;
    },
    denyMicrophone: () => {
      microphone = "denied";
    },
    setRecording: (value: () => boolean) => {
      recording = value;
    },
    permissionsChanged: changed,
  };
}

it("opens an explicit access status view with all grants and no setup provider", async () => {
  const f = fixture(undefined, false);
  f.permissions.mockResolvedValue({
    microphone: "granted",
    "system-audio": "granted",
    accessibility: "granted",
    calendar: "granted",
  });
  try {
    await f.host.showPermissions();
    expect(f.windows).toHaveLength(1);
    const guide = f.windows[0]!;
    expect(guide.html).toContain("Meeting access");
    expect(guide.showInactive).toHaveBeenCalledOnce();
    expect(guide.hide).not.toHaveBeenCalled();
    expect(f.open).not.toHaveBeenCalled();
    f.action(guide, "/refresh");
    await vi.waitFor(() => expect(guide.showInactive).toHaveBeenCalledTimes(2));
    expect(f.permissions).toHaveBeenCalledTimes(2);
    expect(guide.hide).not.toHaveBeenCalled();
    f.action(guide, "/dismiss");
    await vi.waitFor(() => expect(guide.hide).toHaveBeenCalledOnce());
  } finally {
    f.host.dispose();
  }
});

it("shows persisted meeting settings and routes updates through the supplied guarded adapter", async () => {
  const read = vi.fn(
    async (): Promise<
      import("@agent-native/native/meeting-desktop-electron").MeetingPreferences
    > => ({
      version: 1,
      autoDetect: true,
      notificationLeadSeconds: 60,
      systemAudio: true,
      transcriptionLanguage: "en",
      calendarIds: null,
    }),
  );
  const update = vi.fn(async (input) => input);
  const openCalendars = vi.fn();
  const f = fixture(undefined, true, { read, update, openCalendars });
  try {
    await f.host.showSettings();
    expect(read).toHaveBeenCalledOnce();
    const settings = f.windows[0]!;
    expect(settings.html).toContain("Microphone + system");
    f.action(settings, "/audio");
    await vi.waitFor(() => expect(update).toHaveBeenCalledOnce());
    expect(update.mock.calls[0]![0]).toMatchObject({ systemAudio: false });
    await vi.waitFor(() => expect(settings.html).toContain("Microphone only"));
    expect(settings.html).toContain("Transcription language");
    expect(settings.html).toContain("Select the language you speak in meetings.");
    const languages = () =>
      [
        ...settings.html.matchAll(
          /aria-current="(\w+)" href="[^"]*\/language\/([^"/]+)">([^<]+)<\/a>/g,
        ),
      ].map(([, selected, value, label]) => [value, label, selected]);
    expect(languages()).toEqual([
      ["en", "English (best quality)", "true"],
      ["multi", "Multi-language", "false"],
    ]);
    f.action(settings, "/language/multi");
    await vi.waitFor(() => expect(languages()).toContainEqual(["multi", "Multi-language", "true"]));
    expect(update.mock.calls[1]![0]).toMatchObject({
      systemAudio: false,
      transcriptionLanguage: "multi",
    });
    f.action(settings, "/language/en");
    await vi.waitFor(() =>
      expect(languages()).toContainEqual(["en", "English (best quality)", "true"]),
    );
    expect(update.mock.calls[2]![0]).toMatchObject({ transcriptionLanguage: "en" });
  } finally {
    f.host.dispose();
  }
});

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

it("reads setup state without granting access and scopes notification retry to the current owner", async () => {
  const read = vi.fn(async () => ({
    calendar: "not-connected" as const,
    notifications: "unknown" as const,
  }));
  const connect = vi.fn(async (current: () => boolean) => {
    expect(current()).toBe(true);
  });
  const enable = vi.fn(async (current: () => boolean) => {
    expect(current()).toBe(true);
  });
  const f = fixture({ read, connectCalendar: connect, enableNotifications: enable });
  try {
    await f.host.showPermissions();
    expect(read).toHaveBeenCalledOnce();
    expect(enable).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
    const window = f.windows[0]!;
    expect(window.html).toContain("Not connected");
    f.action(window, "/enable-notifications");
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(enable).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(window.html).toContain("/connect-calendar"));
    f.switchScope();
    f.action(window, "/connect-calendar");
    expect(connect).not.toHaveBeenCalled();
  } finally {
    f.host.dispose();
  }
});

it("setup probe failure stays unavailable and late setup reads cannot paint for a replacement owner", async () => {
  const read = vi.fn(
    async (): Promise<
      import("@agent-native/native/meeting-desktop-electron").MeetingSetupState
    > => {
      throw new Error("private probe detail");
    },
  );
  const f = fixture({ read, connectCalendar: async () => {}, enableNotifications: async () => {} });
  try {
    await f.host.showPermissions();
    expect(f.windows[0]!.html).toContain("Unavailable");
    expect(f.windows[0]!.html).not.toContain("private probe detail");
    let release!: (value: { calendar: "connected"; notifications: "granted" }) => void;
    read.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const pending = f.host.showPermissions();
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    const html = f.windows[0]!.html;
    f.switchScope();
    release({ calendar: "connected", notifications: "granted" });
    await pending;
    expect(f.windows[0]!.html).toBe(html);
  } finally {
    f.host.dispose();
  }
});

it("keeps the surfaces and the recording when a permission flaps mid-call", async () => {
  using _timers = { [Symbol.dispose]: () => vi.useRealTimers() };
  vi.useFakeTimers();
  const f = fixture();
  try {
    await f.host.showPermissions();
    f.setRecording(() => true);
    f.denyMicrophone();
    await vi.advanceTimersByTimeAsync(2000);
    // The original reprograms content protection and keeps going; tearing the widget and the
    // recording down on a status flap is the reported "widget disappears after a couple of minutes".
    expect(f.revoked).not.toHaveBeenCalled();
    expect(f.windows.some((window) => window.destroyed)).toBe(false);
    expect(f.permissionsChanged).toHaveBeenCalled();
  } finally {
    f.host.dispose();
  }
});

it("opens Speaker tags setup only on demand and reflects an optional grant in place", async () => {
  vi.useFakeTimers();
  const f = fixture(undefined, true, {
    read: async () => ({
      version: 1,
      autoDetect: true,
      notificationLeadSeconds: 60,
      systemAudio: true,
      transcriptionLanguage: "en",
      calendarIds: null,
    }),
    update: async (settings) => settings,
    openCalendars() {},
  });
  try {
    f.accessibility("denied");
    await f.host.showSettings();
    const settings = f.windows[0]!;
    expect(settings.html).toContain("Speaker tags");
    expect(settings.html).toContain("Identify who is speaking in your calls");
    expect(f.requestAccessibility).not.toHaveBeenCalled();
    f.action(settings, "/speaker-tags");
    expect(f.requestAccessibility).toHaveBeenCalledOnce();
    expect(f.open).toHaveBeenCalledWith("accessibility", expect.any(Function));
    f.accessibility("granted");
    await vi.advanceTimersByTimeAsync(2000);
    expect(settings.html).toContain("Enabled");
    expect(settings.html).not.toContain("/speaker-tags");
    expect(f.revoked).not.toHaveBeenCalled();
    expect(f.permissionsChanged).toHaveBeenCalledOnce();
  } finally {
    f.host.dispose();
    vi.useRealTimers();
  }
});

it("keeps audio permission setup open when Accessibility is granted", async () => {
  using _timers = { [Symbol.dispose]: () => vi.useRealTimers() };
  vi.useFakeTimers();
  const f = fixture();
  try {
    f.accessibility("denied");
    await f.host.showPermissions();
    f.action(f.windows[0]!, "/open/system-audio");
    await Promise.resolve();
    expect(f.open).toHaveBeenCalledWith("system-audio", expect.any(Function));
    f.accessibility("granted");
    await vi.advanceTimersByTimeAsync(2000);
    expect(f.stop).not.toHaveBeenCalled();
    expect(f.permissionsChanged).toHaveBeenCalledOnce();
  } finally {
    f.host.dispose();
  }
});

it("rebinds a new note when the optional Accessibility grant changed", async () => {
  const f = fixture();
  try {
    f.accessibility("denied");
    await f.host.showPermissions();
    f.accessibility("granted");
    f.switchNote();
    f.host.refreshOwner();
    expect(f.revoked).not.toHaveBeenCalled();
    expect(f.windows[0]?.destroyed).toBe(true);
  } finally {
    f.host.dispose();
  }
});
