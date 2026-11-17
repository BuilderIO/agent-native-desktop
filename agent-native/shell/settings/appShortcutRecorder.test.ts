import { describe, expect, it, vi } from "vite-plus/test";

import {
  decideRecorderKey,
  formatAcceleratorDisplay,
  isModifierOnlyKey,
  type RecorderKeyEvent,
} from "./AppShortcuts";

const base: RecorderKeyEvent = {
  key: "",
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
};

describe("app shortcut recorder", () => {
  it("treats each modifier as a modifier-only key that must not end recording", () => {
    for (const key of ["Control", "Alt", "Shift", "Meta", "Command", "Option"]) {
      expect(isModifierOnlyKey({ key })).toBe(true);
      expect(decideRecorderKey({ ...base, key })).toEqual({ type: "ignore" });
    }
  });

  it("cancels on Escape instead of recording it", () => {
    expect(decideRecorderKey({ ...base, key: "Escape" })).toEqual({ type: "cancel" });
  });

  it("commits the canonical accelerator for a real modifier combination", () => {
    expect(decideRecorderKey({ ...base, key: "k", ctrlKey: true, shiftKey: true })).toEqual({
      type: "commit",
      accelerator: "Control+Shift+K",
    });
    expect(decideRecorderKey({ ...base, key: "F11", metaKey: true, altKey: true })).toEqual({
      type: "commit",
      accelerator: "Alt+Command+F11",
    });
  });

  it("keeps recording when the shared converter rejects the key", () => {
    expect(decideRecorderKey({ ...base, key: "Unidentified" })).toEqual({ type: "ignore" });
  });

  it("routes keys through the injected converter so the decision stays pure", () => {
    const toAccelerator = vi.fn(() => "Control+J");
    expect(decideRecorderKey({ ...base, key: "j", ctrlKey: true }, toAccelerator)).toEqual({
      type: "commit",
      accelerator: "Control+J",
    });
    expect(toAccelerator).toHaveBeenCalledTimes(1);
    const rejected = vi.fn(() => null);
    expect(decideRecorderKey({ ...base, key: "j", ctrlKey: true }, rejected)).toEqual({
      type: "ignore",
    });
  });
});

describe("accelerator display", () => {
  it("renders platform symbols on macOS and labels elsewhere", () => {
    expect(formatAcceleratorDisplay("Control+Alt+Shift+K", "darwin")).toBe("\u2303\u2325\u21e7K");
    expect(formatAcceleratorDisplay("Control+Alt+Shift+K", "win32")).toBe("Ctrl+Alt+Shift+K");
    expect(formatAcceleratorDisplay("CommandOrControl+Space", "darwin")).toBe("\u2318Space");
    expect(formatAcceleratorDisplay("CommandOrControl+Space", "linux")).toBe("Ctrl+Space");
  });

  it("reports an unset binding without inventing a shortcut", () => {
    expect(formatAcceleratorDisplay(null, "darwin")).toBe("Not set");
    expect(formatAcceleratorDisplay("", "darwin")).toBe("Not set");
  });
});
