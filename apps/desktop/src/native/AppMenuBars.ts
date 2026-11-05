import { bootMeetingMenuBar } from "@agent-native/native/meeting-desktop-electron";

type MeetingOptions = Parameters<typeof bootMeetingMenuBar>[0];
export const menuBarDefaults = { meetings: true, clips: true, calendar: false };
export type MenuBarPreferences = typeof menuBarDefaults;

export function bootAppMenuBars(options: {
  meeting: MeetingOptions;
  menu: MeetingOptions["electron"]["Menu"];
  icons: { calendar: string; clips: string };
  preferences?: Partial<MenuBarPreferences>;
  openCalendar(): void;
  openClips(bounds?: { x: number; y: number; width: number; height: number }): void;
}) {
  let preferences = { ...menuBarDefaults, ...options.preferences };
  const meeting = bootMeetingMenuBar({ ...options.meeting, enabled: preferences.meetings });
  type Tray = InstanceType<MeetingOptions["electron"]["Tray"]>;
  let calendar: Tray | undefined;
  let clips:
    | (Tray & {
        on?(event: string, callback: () => void): unknown;
        popUpContextMenu?(menu: unknown): void;
      })
    | undefined;
  let calendarTitle = "";
  let calendarMenu: unknown;
  let disposed = false;
  const draw = () => {
    if (disposed) return;
    meeting.setEnabled(preferences.meetings);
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
      clips = new options.meeting.electron.Tray(options.icons.clips);
      clips.setTitle("");
      clips.setToolTip("Clips");
      const openRecorder = () => {
        if (!disposed && preferences.clips) options.openClips(clips?.getBounds?.());
      };
      clips.on?.("click", openRecorder);
      const recordingMenu = options.menu.buildFromTemplate([
        {
          label: "Start recording…",
          click: openRecorder,
        },
      ]);
      clips.on?.("right-click", () => clips?.popUpContextMenu?.(recordingMenu));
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
