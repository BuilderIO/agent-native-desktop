import { describe, expect, it } from "vite-plus/test";
import { compactShortcutLabel, compactVoiceShortcutLabel } from "./voice-shortcut.ts";

// Source app.tsx:863-888: the popover's Dictate hint names the configured voice shortcut.
// The port hardcoded "Fn", so a user who picked "both" or a custom shortcut saw the wrong label.
describe("compactVoiceShortcutLabel", () => {
  it("maps each source voice shortcut preference to its label", () => {
    expect(compactVoiceShortcutLabel("fn", "", true)).toBe("Fn");
    expect(compactVoiceShortcutLabel("cmd-shift-space", "", true)).toBe("⌘⇧Space");
    expect(compactVoiceShortcutLabel("ctrl-shift-space", "", true)).toBe("⌃⇧Space");
    expect(compactVoiceShortcutLabel("both", "", true)).toBe("Fn / ⌘⇧Space");
  });

  it("uses the custom shortcut only for the custom preference", () => {
    expect(compactVoiceShortcutLabel("custom", "Cmd+Shift+D", true)).toBe("⌘⇧D");
    expect(compactVoiceShortcutLabel("custom", "", true)).toBe("Custom");
    expect(compactVoiceShortcutLabel("fn", "Cmd+Shift+D", true)).toBe("Fn");
  });

  it("falls back to Fn for an unknown or absent preference", () => {
    expect(compactVoiceShortcutLabel("", "", true)).toBe("Fn");
    expect(compactVoiceShortcutLabel("something-else", "", true)).toBe("Fn");
  });

  it("uses spaces instead of glyphs off macOS", () => {
    expect(compactVoiceShortcutLabel("cmd-shift-space", "", false)).toBe("Cmd Shift Space");
    expect(compactShortcutLabel("Cmd+Shift+L", false)).toBe("Cmd Shift L");
  });
});

describe("compactShortcutLabel", () => {
  it("renders modifier glyphs on macOS and words elsewhere", () => {
    expect(compactShortcutLabel("Cmd+Shift+Space", true)).toBe("⌘⇧Space");
    expect(compactShortcutLabel("Alt+Shift+C", true)).toBe("⌥⇧C");
    expect(compactShortcutLabel("Cmd+Shift+Space", false)).toBe("Cmd Shift Space");
  });
});
