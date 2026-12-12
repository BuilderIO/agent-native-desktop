import { describe, expect, it } from "vite-plus/test";
import { bootAppMenuBars, clipsMenuTemplate, menuBarDefaults } from "./AppMenuBars.ts";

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
    // A fresh install shows Clips only: meeting notes wait for the Meetings lab.
    expect([...live].map((tray) => tray.icon)).toEqual(["record"]);
    bars.setMeetingsLab(true);
    expect([...live].map((tray) => tray.icon).sort()).toEqual(["notes", "record"]);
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
    bars.setMeetingsLab(false);
    expect([...live].map((tray) => tray.icon)).toEqual(["record"]);
    bars.dispose();
    bars.dispose();
    expect(live.size).toBe(0);
    expect(all.every((tray) => tray.destroyed === 1)).toBe(true);
  });
});

describe("clips menu-bar menu", () => {
  const base = {
    recordingActive: false,
    meetingActive: false,
    guidesVisible: false,
    version: "0.2.402",
  };
  const handlers = () => {
    const calls: string[] = [];
    return {
      calls,
      handlers: {
        openRecording: () => calls.push("open"),
        stopRecording: () => calls.push("stop"),
        toggleRegionGuides: () => calls.push("guides"),
        toggleDevTools: () => calls.push("devtools"),
        quit: () => calls.push("quit"),
      },
    };
  };

  // Source src-tauri/src/tray.rs build_menu_with_meetings 234-309: these items, in this order. Two source rows are
  // absent on purpose: the meetings submenu (no meetings section in this build) and "Paste Last Dictation" (needs the
  // dictation adapter the port does not have; a NEED, not a dead menu row).
  it("draws the source's items, in the source's order, with the host's name", () => {
    const items = clipsMenuTemplate(base, handlers().handlers);
    expect(items.map((item) => item.label ?? item.type)).toEqual([
      "New recording…",
      "separator",
      "No active recording",
      "Show region guides on screen",
      "Toggle DevTools",
      "separator",
      "Agent-Native v0.2.402",
      "separator",
      "Quit Agent-Native",
    ]);
    expect(items[3]!.type).toBe("checkbox");
    expect(items[4]!.accelerator).toBe("Cmd+Alt+I");
    expect(items[6]!.enabled).toBe(false);
  });

  it("labels the stop item by what is actually running, and only enables it then", () => {
    expect(
      clipsMenuTemplate({ ...base, recordingActive: true }, handlers().handlers)[2],
    ).toMatchObject({
      label: "Stop recording",
      enabled: true,
    });
    expect(
      clipsMenuTemplate({ ...base, meetingActive: true }, handlers().handlers)[2],
    ).toMatchObject({
      label: "Stop meeting notes",
      enabled: true,
    });
    expect(clipsMenuTemplate(base, handlers().handlers)[2]!.enabled).toBe(false);
  });

  it("checks the guides row from the saved config and calls the handler", () => {
    const { calls, handlers: h } = handlers();
    const shown = clipsMenuTemplate({ ...base, guidesVisible: true }, h);
    expect(shown[3]!.checked).toBe(true);
    shown[0]!.click!();
    shown[2]!.click!();
    shown[3]!.click!();
    shown[4]!.click!();
    shown[8]!.click!();
    expect(calls).toEqual(["open", "stop", "guides", "devtools", "quit"]);
  });
});

// Source src-tauri/src/tray.rs 111-150 apply_tray_mode + 421-434 click handling: while a recording runs the menu-bar item
// shows a stop glyph, the recording tooltip and the elapsed title, and a click stops instead of opening the recorder.
describe("clips menu-bar recording state", () => {
  it("swaps the glyph, tooltip and title with the recording, and routes a click to the caller", () => {
    const trays: {
      icon: unknown;
      titles: string[];
      tooltips: string[];
      images: unknown[];
      clicks: (() => void)[];
    }[] = [];
    class Tray {
      readonly state = {
        icon: undefined as unknown,
        titles: [] as string[],
        tooltips: [] as string[],
        images: [] as unknown[],
        clicks: [] as (() => void)[],
      };
      constructor(icon: string) {
        this.state.icon = icon;
        trays.push(this.state);
      }
      setTitle(title: string) {
        this.state.titles.push(title);
      }
      setToolTip(tip: string) {
        this.state.tooltips.push(tip);
      }
      setContextMenu() {}
      destroy() {}
      setImage(image: unknown) {
        this.state.images.push(image);
      }
      on(event: string, callback: () => void) {
        if (event === "click") this.state.clicks.push(callback);
      }
      getBounds() {
        return { x: 0, y: 0, width: 22, height: 22 };
      }
    }
    const calls: string[] = [];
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
      icons: { calendar: "calendar", clips: "clips-idle" },
      clipsIcons: { idle: "idle-image", recording: "recording-image" },
      clipsClick: () => {
        calls.push("click");
      },
      openCalendar() {},
      openClips() {
        calls.push("open");
      },
    });
    expect(trays).toHaveLength(1);
    const clips = trays[0]!;
    expect(clips.icon).toBe("idle-image");
    bars.clipsTray.setRecording(true, "⏸ 00:07");
    expect(clips.images).toEqual(["recording-image"]);
    expect(clips.tooltips.at(-1)).toBe("Agent-Native — Recording (click to stop)");
    expect(clips.titles.at(-1)).toBe("⏸ 00:07");
    bars.clipsTray.setRecording(false, null);
    expect(clips.images).toEqual(["recording-image", "idle-image"]);
    expect(clips.tooltips.at(-1)).toBe("Agent-Native");
    expect(clips.titles.at(-1)).toBe("");
    clips.clicks[0]!();
    expect(calls).toEqual(["click"]);
  });
});
