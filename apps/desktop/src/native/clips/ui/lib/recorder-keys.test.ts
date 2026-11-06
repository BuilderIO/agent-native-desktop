import { describe, expect, it } from "vite-plus/test";
import { pillEscapeAction } from "./recorder-keys.ts";

// Source lib/recorder-shortcuts.ts recorderShortcutAction: Escape stops a live recording, and only
// dismisses an open confirmation of the pill's own.
describe("recording pill Escape", () => {
  it("stops a live recording", () => {
    expect(pillEscapeAction(false, true)).toBe("stop");
  });
  it("dismisses the pill's own confirmation instead of stopping", () => {
    expect(pillEscapeAction(true, true)).toBe("confirm");
  });
  it("does nothing when the pill is not live", () => {
    expect(pillEscapeAction(false, false)).toBeNull();
    expect(pillEscapeAction(true, false)).toBeNull();
  });
});
