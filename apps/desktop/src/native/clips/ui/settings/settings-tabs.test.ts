import { describe, expect, it } from "vite-plus/test";
import { settingsTabAvailable } from "./settings-tabs.ts";

// Source app.tsx:7772-7783. Those six terms are the whole list; "labs" is deliberately absent,
// so clicking Labs resets the window to General exactly like the current Clips app.
describe("settings tab availability", () => {
  const off = { meetingsEnabled: false, dictationEnabled: false };

  it("always allows general, recording, rewind and advanced", () => {
    expect(settingsTabAvailable("general", off)).toBe(true);
    expect(settingsTabAvailable("recording", off)).toBe(true);
    expect(settingsTabAvailable("rewind", off)).toBe(true);
    expect(settingsTabAvailable("advanced", off)).toBe(true);
  });

  it("allows the lab-gated tabs only while their lab is on", () => {
    expect(settingsTabAvailable("meetings", off)).toBe(false);
    expect(settingsTabAvailable("dictation", off)).toBe(false);
    expect(settingsTabAvailable("meetings", { ...off, meetingsEnabled: true })).toBe(true);
    expect(settingsTabAvailable("dictation", { ...off, dictationEnabled: true })).toBe(true);
  });

  it("never allows labs, because the source list omits it", () => {
    expect(settingsTabAvailable("labs", off)).toBe(false);
    expect(settingsTabAvailable("labs", { meetingsEnabled: true, dictationEnabled: true })).toBe(
      false,
    );
  });
});
