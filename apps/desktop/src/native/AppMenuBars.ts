import { bootMeetingMenuBar } from "@agent-native/native/meeting-desktop-electron";

type MeetingOptions = Parameters<typeof bootMeetingMenuBar>[0];
export const menuBarDefaults = { meetings: true, clips: true, calendar: false };
export type MenuBarPreferences = typeof menuBarDefaults;

const PRODUCT_NAME = "Agent-Native";

export type ClipsMenuState = {
  recordingActive: boolean;
  meetingActive: boolean;
  guidesVisible: boolean;
  version: string;
};

export type ClipsMenuHandlers = {
  openRecording(): void;
  stopRecording(): void;
  toggleRegionGuides(): void;
  toggleDevTools(): void;
  quit(): void;
};

export type ClipsMenuItemTemplate = {
  type?: string;
  label?: string;
  enabled?: boolean;
  checked?: boolean;
  accelerator?: string;
  click?(): void;
};

/**
 * The Clips menu-bar menu, item for item from src-tauri/src/tray.rs build_menu_with_meetings (234-309). Two source rows
 * are absent: the meetings submenu and "Paste Last Dictation", which needs the dictation adapter this port lacks - a dead
 * row is worse than a missing one. Only the product name is replaced, per the copy rule.
 */
export function clipsMenuTemplate(
  state: ClipsMenuState,
  handlers: ClipsMenuHandlers,
  product = "Agent-Native",
): ClipsMenuItemTemplate[] {
  const stopLabel = state.meetingActive
    ? "Stop meeting notes"
    : state.recordingActive
      ? "Stop recording"
      : "No active recording";
  return [
    { label: "New recording…", click: () => handlers.openRecording() },
    { type: "separator" },
    {
      label: stopLabel,
      enabled: state.recordingActive || state.meetingActive,
      click: () => handlers.stopRecording(),
    },
    {
      label: "Show region guides on screen",
      type: "checkbox",
      checked: state.guidesVisible,
      click: () => handlers.toggleRegionGuides(),
    },
    { label: "Toggle DevTools", accelerator: "Cmd+Alt+I", click: () => handlers.toggleDevTools() },
    { type: "separator" },
    { label: `${product} v${state.version}`, enabled: false },
    { type: "separator" },
    { label: `Quit ${product}`, click: () => handlers.quit() },
  ];
}

export function bootAppMenuBars(options: {
  meeting: MeetingOptions;
  menu: MeetingOptions["electron"]["Menu"];
  icons: { calendar: string; clips: string };
  preferences?: Partial<MenuBarPreferences>;
  openCalendar(): void;
  openClips(bounds?: { x: number; y: number; width: number; height: number }): void;
  /** Built fresh on every right-click so the stop label, its enabled state and the guides check are current. */
  clipsMenu?(openRecording: () => void): ClipsMenuItemTemplate[];
  /** Source src-tauri/src/tray.rs 111-137: idle uses the template icon, a recording swaps in a stop glyph. */
  clipsIcons?: { idle: unknown; recording: unknown };
  /** Source tray.rs 421-434: a click while a recording runs stops it; otherwise the popover toggles. */
  clipsClick?(): void;
}) {
  let preferences = { ...menuBarDefaults, ...options.preferences };
  // The meeting notes item stays hidden until the Meetings lab is turned on, whatever the saved preference says.
  let meetingsLab = false;
  const meeting = bootMeetingMenuBar({ ...options.meeting, enabled: false });
  type Tray = InstanceType<MeetingOptions["electron"]["Tray"]>;
  let calendar: Tray | undefined;
  type ClipsTray = Tray & {
    on?(event: string, callback: () => void): unknown;
    popUpContextMenu?(menu: unknown): void;
    setImage?(image: unknown): void;
  };
  let clips: ClipsTray | undefined;
  let clipsRecording = false;
  let calendarTitle = "";
  let calendarMenu: unknown;
  let disposed = false;
  /** Source tray.rs 111-150 `apply_tray_mode`: icon, macOS title and tooltip follow the live recording. */
  const applyClipsRecording = (active: boolean, title: string | null) => {
    if (!clips) return;
    if (clipsRecording !== active) {
      clipsRecording = active;
      const image = active ? options.clipsIcons?.recording : options.clipsIcons?.idle;
      if (image) clips.setImage?.(image);
      // Source tray.rs 140-146: the idle tooltip is the product name and the recording one is
      // "<product> — Recording (click to stop)". Only the name changes here, per the copy rule.
      // oxlint-disable-next-line t3code/no-em-dash-copy -- source tooltip punctuation, name replaced
      clips.setToolTip(active ? `${PRODUCT_NAME} — Recording (click to stop)` : PRODUCT_NAME);
    }
    if (title === null) clips.setTitle("");
    else clips.setTitle(title);
  };
  const draw = () => {
    if (disposed) return;
    meeting.setEnabled(meetingsLab && preferences.meetings);
    if (!preferences.calendar) {
      calendar?.destroy();
      calendar = undefined;
    } else {
      if (!calendar) {
        calendar = new options.meeting.electron.Tray(options.icons.calendar);
        calendar.setToolTip("Calendar");
      }
      calendar.setTitle(calendarTitle);
      calendar.setContextMenu(
        calendarMenu ??
          options.menu.buildFromTemplate([
            {
              label: "Open Calendar",
              click: () => {
                if (!disposed && preferences.calendar) options.openCalendar();
              },
            },
            { label: "Connect your calendar to see upcoming events", enabled: false },
          ]),
      );
    }
    if (!preferences.clips) {
      clips?.destroy();
      clips = undefined;
    } else if (!clips) {
      clips = new options.meeting.electron.Tray(
        (options.clipsIcons?.idle ?? options.icons.clips) as never,
      ) as ClipsTray;
      clips.setTitle("");
      clips.setToolTip(PRODUCT_NAME);
      const openRecorder = () => {
        if (!disposed && preferences.clips) options.openClips(clips?.getBounds?.());
      };
      clips.on?.("click", options.clipsClick ?? openRecorder);
      const recordingMenu = () => {
        const items: ClipsMenuItemTemplate[] = options.clipsMenu?.(openRecorder) ?? [
          { label: "Start recording…", click: openRecorder },
        ];
        return options.menu.buildFromTemplate(items as never);
      };
      clips.on?.("right-click", () => clips?.popUpContextMenu?.(recordingMenu()));
    }
  };
  draw();
  return {
    ...meeting,
    preferences: () => ({ ...preferences }),
    setPreferences(next: MenuBarPreferences) {
      if (disposed) throw new Error("Menu bar is closed");
      preferences = { ...next };
      draw();
    },
    setMeetingsLab(enabled: boolean) {
      if (disposed || meetingsLab === enabled) return;
      meetingsLab = enabled;
      draw();
    },
    calendarTray: {
      setTitle(value: string) {
        calendarTitle = value;
        calendar?.setTitle(value);
      },
      setToolTip(value: string) {
        calendar?.setToolTip(value);
      },
      setContextMenu(value: unknown) {
        calendarMenu = value;
        calendar?.setContextMenu(value);
      },
      release() {
        calendarTitle = "";
        calendarMenu = undefined;
        draw();
      },
    },
    clipsTray: {
      /** `active` drives the icon and tooltip; `title` is the macOS menu-bar text (null clears it). */
      setRecording(active: boolean, title: string | null) {
        if (disposed) return;
        applyClipsRecording(active, title);
        if (clips && clipsRecording !== active) clipsRecording = active;
      },
    },
    inspectItems: () => ({
      count: Number(!!calendar) + Number(!!clips) + Number(!meeting.inspect().destroyed),
      preferences: { ...preferences },
      meeting: meeting.inspect(),
      calendar: calendar
        ? { title: calendar.getTitle?.() ?? null, bounds: calendar.getBounds?.() }
        : null,
      clips: clips ? { bounds: clips.getBounds?.() } : null,
    }),
    dispose() {
      if (disposed) return;
      disposed = true;
      meeting.dispose();
      calendar?.destroy();
      clips?.destroy();
      calendar = undefined;
      clips = undefined;
    },
  };
}
