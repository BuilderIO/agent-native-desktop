import { describe, expect, it } from "@effect/vitest";
import { shouldAutoApplyUpdate } from "./autoApply.ts";

describe("shouldAutoApplyUpdate", () => {
  it.each([
    [true, true, 600, false, false],
    [true, false, 600, false, true],
    [false, false, 600, false, false],
    [true, false, 599, false, false],
    [true, false, 0, true, true],
    [true, true, 0, true, false],
  ])(
    "enabled=%s busy=%s idle=%s hidden=%s",
    (enabled, busy, idleSeconds, allWindowsHidden, expected) => {
      expect(shouldAutoApplyUpdate({ enabled, busy, idleSeconds, allWindowsHidden })).toBe(
        expected,
      );
    },
  );
});
