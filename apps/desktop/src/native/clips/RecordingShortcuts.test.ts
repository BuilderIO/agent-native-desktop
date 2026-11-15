import { describe, expect, it } from "vite-plus/test";
import { DEFAULT_RECORDING_SHORTCUTS, recordingShortcuts } from "./RecordingShortcuts.ts";

const defaults = { ...DEFAULT_RECORDING_SHORTCUTS, popover: null };

describe("recording control shortcuts", () => {
  it("uses the source defaults when nothing is saved, and has no popover default", () => {
    expect(recordingShortcuts({})).toEqual(defaults);
    expect(recordingShortcuts(undefined)).toEqual(defaults);
  });

  it("registers the person's saved pause and cancel accelerators", () => {
    expect(
      recordingShortcuts({ pauseShortcut: "Alt+Shift+9", cancelShortcut: " Alt+Shift+8 " }),
    ).toEqual({ ...defaults, pause: "Alt+Shift+9", cancel: "Alt+Shift+8" });
  });

  it("registers the saved start/stop and popover accelerators", () => {
    expect(
      recordingShortcuts({ recordShortcut: "Ctrl+Shift+9", popoverShortcut: "Ctrl+Shift+8" }),
    ).toMatchObject({ record: "Ctrl+Shift+9", popover: "Ctrl+Shift+8" });
  });

  it("falls back to the default for a blank or malformed saved value", () => {
    expect(recordingShortcuts({ pauseShortcut: "  ", cancelShortcut: "not a shortcut" })).toEqual(
      defaults,
    );
    expect(
      recordingShortcuts({
        pauseShortcut: "Alt+Shift+",
        recordShortcut: "nonsense",
        cancelShortcut: 7 as never,
      }),
    ).toEqual(defaults);
  });
});
