import { describe, expect, it } from "@effect/vitest";
import { shouldAutoApplyUpdate } from "./autoApply.ts";

describe("shouldAutoApplyUpdate", () => {
  it.each([
    [true, true, 600, false],
    [true, false, 600, true],
    [false, false, 600, false],
    [true, false, 599, false],
  ])("enabled=%s busy=%s idle=%s", (enabled, busy, idleSeconds, expected) => {
    expect(shouldAutoApplyUpdate({ enabled, busy, idleSeconds })).toBe(expected);
  });
});
