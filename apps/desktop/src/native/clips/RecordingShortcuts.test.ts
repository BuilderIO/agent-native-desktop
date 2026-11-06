import { describe, expect, it } from "vite-plus/test";
import { DEFAULT_RECORDING_SHORTCUTS, recordingShortcuts } from "./RecordingShortcuts.ts";

describe("recording control shortcuts", () => {
  it("uses the source defaults when nothing is saved", () => {
    expect(recordingShortcuts({})).toEqual(DEFAULT_RECORDING_SHORTCUTS);
    expect(recordingShortcuts(undefined)).toEqual(DEFAULT_RECORDING_SHORTCUTS);
  });

  it("registers the person's saved pause and cancel accelerators", () => {
    expect(
      recordingShortcuts({ pauseShortcut: "Alt+Shift+9", cancelShortcut: " Alt+Shift+8 " }),
    ).toEqual({
      pause: "Alt+Shift+9",
      restart: "Alt+Shift+R",
      cancel: "Alt+Shift+8",
    });
  });

  it("falls back to the default for a blank or malformed saved value", () => {
    expect(recordingShortcuts({ pauseShortcut: "  ", cancelShortcut: "not a shortcut" })).toEqual(
      DEFAULT_RECORDING_SHORTCUTS,
    );
    expect(recordingShortcuts({ pauseShortcut: "Alt+Shift+", cancelShortcut: 7 as never })).toEqual(
      DEFAULT_RECORDING_SHORTCUTS,
    );
  });
});
