import { CalendarNative, defaults, type CalendarEvent, type CalendarSettings } from "./index.ts";

type TrayHandle = {
  setTitle?(value: string): void;
  setToolTip(value: string): void;
  setContextMenu(menu: unknown): void;
  destroy(): void;
};
type NativeNotification = {
  on(event: "click", listener: () => void): void;
  on(event: "failed", listener: (event: unknown, error: string) => void): void;
  show(): void;
};
type ElectronHost = {
  app: {
    setLoginItemSettings(settings: { openAtLogin: boolean }): void;
    getLoginItemSettings(): { openAtLogin: boolean };
  };
  Tray: new (icon: string) => TrayHandle;
  Menu: {
    buildFromTemplate(
      items: Array<{ label?: string; type?: "separator"; enabled?: boolean; click?: () => void }>,
    ): unknown;
  };
  Notification: {
    new (options: { title: string; body: string; silent: boolean }): NativeNotification;
    isSupported(): boolean;
  };
  globalShortcut: {
    register(shortcut: string, callback: () => void): boolean;
    unregister(shortcut: string): void;
  };
};
/** Call after app.whenReady(). Supply the Calendar session's fetch and a packaged tray icon. */
export function bootCalendarElectron(options: {
  electron: ElectronHost;
  platform: NodeJS.Platform;
  icon: string;
  trayFeed?: Omit<TrayHandle, "destroy"> & { release(): void };
  fetch: (url: string) => Promise<{ ok: boolean; status?: number; json: () => Promise<unknown> }>;
  openCalendar: (event?: CalendarEvent) => void;
  onError: (error: Error) => void;
  settings?: Partial<CalendarSettings>;
  persistSettings?: (settings: CalendarSettings) => void;
}) {
  const { app, Tray, Menu, Notification, globalShortcut } = options.electron;
  let settings = { ...defaults, ...options.settings };
  let tray: TrayHandle | undefined;
  let registered: string | null = null;
  let events: CalendarEvent[] = [];
  let disposed = false;
  const report = (error: unknown) =>
    options.onError(error instanceof Error ? error : new Error(String(error)));
  const draw = () => {
    if (disposed) return;
    if (!settings.enabled) {
      tray?.destroy();
      tray = undefined;
      return;
    }
    if (!tray) {
      const feed = options.trayFeed;
      tray = feed
        ? {
            setTitle: (value) => feed.setTitle?.(value),
            setToolTip: (value) => feed.setToolTip(value),
            setContextMenu: (menu) => feed.setContextMenu(menu),
            destroy: () => feed.release(),
          }
        : new Tray(options.icon);
      tray.setToolTip("Calendar");
    }
    const now = Date.now();
    const preview = settings.previewMinutesBeforeEvent;
    const visible = events
      .filter(
        (event) =>
          (settings.includeAllDayEvents || !event.allDay) &&
          (settings.includeEventsWithoutParticipants || (event.attendees?.length ?? 0) > 0) &&
          (settings.includeEventsWithoutDetails || !!(event.description || event.location)) &&
          (preview === "always" ||
            Date.parse(event.startAt) - now <= (preview === "start" ? 0 : Number(preview) * 60000)),
      )
      .sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt));
    const next = visible.find((event) => Date.parse(event.endAt) > now && !event.allDay);
    const minutes = next ? Math.max(0, Math.ceil((Date.parse(next.startAt) - now) / 60000)) : 0;
    tray.setTitle?.(
      next
        ? ` ${(next.title || "Event").slice(0, 18)} · ${minutes ? `in ${minutes}m` : "now"}`
        : "",
    );
    const items = visible.map((event) => ({
      label: [
        settings.showEventTime
          ? new Date(event.startAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
          : "",
        settings.showEventTitle ? event.title || "Untitled event" : "Event",
      ]
        .filter(Boolean)
        .join("  "),
      click: () => options.openCalendar(event),
    }));
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: "Open Calendar", click: () => options.openCalendar() },
        { type: "separator" },
        ...(items.length ? items : [{ label: "No upcoming events", enabled: false }]),
      ]),
    );
  };
  const calendar = new CalendarNative(
    {
      fetch: options.fetch,
      openCalendar: options.openCalendar,
      onError: report,
      onEvents: (value) => {
        events = value;
        draw();
      },
      notify: (event, sound) => {
        if (!Notification.isSupported()) {
          report(new Error("Native notifications are unavailable"));
          return;
        }
        const notification = new Notification({
          title: event.title || "Calendar event",
          body: `Starts ${new Date(event.startAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`,
          silent: sound === "none",
        });
        notification.on("click", () => options.openCalendar(event));
        notification.on("failed", (_event: unknown, error: string) =>
          report(new Error(`Calendar notification failed: ${error}`)),
        );
        notification.show();
      },
    },
    settings,
  );
  const setShortcut = (shortcut: string | null) => {
    if (shortcut === registered) return;
    if (shortcut) {
      if (!globalShortcut.register(shortcut, () => options.openCalendar()))
        throw new Error(`Could not register Calendar shortcut ${shortcut}`);
    }
    if (registered) globalShortcut.unregister(registered);
    registered = shortcut;
  };
  const setLogin = (enabled: boolean) => {
    if (options.platform !== "darwin" && options.platform !== "win32")
      throw new Error("Launch at login is unavailable on this platform");
    app.setLoginItemSettings({ openAtLogin: enabled });
    if (app.getLoginItemSettings().openAtLogin !== enabled)
      throw new Error("Launch at login was not accepted by the operating system");
  };
  try {
    setShortcut(settings.shortcut);
    draw();
  } catch (error) {
    report(error);
  }
  calendar.start();
  const titleTimer = setInterval(draw, 60000);
  titleTimer.unref();
  return {
    capabilities: {
      tray: true,
      shortcut: true,
      notifications: Notification.isSupported(),
      launchAtLogin: options.platform === "darwin" || options.platform === "win32",
      inviteNotifications: false,
      customNotificationSounds: false,
    },
    getSettings: () => ({ ...settings }),
    updateSettings(patch: Partial<CalendarSettings>) {
      if (disposed) throw new Error("Calendar integration is disposed");
      if (patch.shortcut !== undefined) setShortcut(patch.shortcut);
      if (patch.startAtLogin !== undefined && patch.startAtLogin !== settings.startAtLogin)
        setLogin(patch.startAtLogin);
      settings = { ...settings, ...patch };
      options.persistSettings?.(settings);
      calendar.updateSettings(patch);
      draw();
      return { ...settings };
    },
    refresh: () => calendar.refresh(),
    logout() {
      calendar.logout();
      events = [];
      draw();
    },
    dispose() {
      clearInterval(titleTimer);
      if (disposed) return;
      disposed = true;
      calendar.dispose();
      if (registered) globalShortcut.unregister(registered);
      registered = null;
      tray?.destroy();
      tray = undefined;
    },
  };
}
