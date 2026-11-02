import { describe, expect, it } from "vite-plus/test";
import { bootAppMenuBars, menuBarDefaults } from "./AppMenuBars.ts";

describe("per-app menu bar ownership", () => {
  it("creates only enabled items, preserves feeds across toggles and destroys each once", () => {
    const live = new Set<Tray>();
    const all: Tray[] = [];
    class Tray {
      title = "";
      destroyed = 0;
      menu: unknown;
      readonly icon: string;
      clicks: (() => void)[] = [];
      rightClicks: (() => void)[] = [];
      constructor(icon: string) {
        this.icon = icon;
        live.add(this);
        all.push(this);
      }
      setTitle(value: string) {
        this.title = value;
      }
      getTitle() {
        return this.title;
      }
      setToolTip() {}
      on(event: string, callback: () => void) {
        if (event === "click") this.clicks.push(callback);
        if (event === "right-click") this.rightClicks.push(callback);
      }
      popUpContextMenu(menu: unknown) {
        this.menu = menu;
      }
      setContextMenu(value: unknown) {
        this.menu = value;
      }
      destroy() {
        this.destroyed++;
        live.delete(this);
      }
    }
    let recordings = 0;
    const bars = bootAppMenuBars({
      menu: { buildFromTemplate: (entries) => entries },
      meeting: {
        electron: { Tray, Menu: { buildFromTemplate: (entries) => entries } },
        icon: "notes",
        version: "test",
        schedule: false,
        actions: { open() {}, newNote() {}, settings() {}, quit() {}, openMeeting() {} },
        onError(error) {
          throw error;
        },
      },
      icons: { calendar: "calendar", clips: "record" },
      openCalendar() {},
      openClips() {
        recordings++;
      },
    });
    expect(bars.preferences()).toEqual({ meetings: true, clips: true, calendar: false });
    expect([...live].map((tray) => tray.icon)).toEqual(["notes", "record"]);
    all.find((tray) => tray.icon === "record")!.rightClicks[0]!();
    const recordingMenu = all.find((tray) => tray.icon === "record")!.menu as { click(): void }[];
    recordingMenu[0]!.click();
    expect(recordings).toBe(1);
    const recorder = all.find((tray) => tray.icon === "record")!;
    expect(recorder.clicks).toHaveLength(1);
    recorder.clicks[0]!();
    expect(recordings).toBe(2);
    bars.calendarTray.setTitle("QA event in 5m");
    bars.calendarTray.setContextMenu(["upcoming"]);
    bars.setPreferences({ ...menuBarDefaults, calendar: true });
    expect(live.size).toBe(3);
    expect(all.find((tray) => tray.icon === "calendar")?.title).toBe("QA event in 5m");
    bars.setPreferences({ ...menuBarDefaults, calendar: true });
    expect(live.size).toBe(3);
    expect(all.length).toBe(3);
    bars.meetingTray.release();
    bars.calendarTray.release();
    expect(live.size).toBe(3);
    bars.setPreferences({ meetings: false, clips: false, calendar: false });
    expect(live.size).toBe(0);
    bars.setPreferences(menuBarDefaults);
    expect(live.size).toBe(2);
    bars.dispose();
    bars.dispose();
    expect(live.size).toBe(0);
    expect(all.every((tray) => tray.destroyed === 1)).toBe(true);
  });
});
