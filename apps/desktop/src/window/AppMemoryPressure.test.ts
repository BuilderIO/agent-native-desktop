import { expect, it } from "vite-plus/test";
import { appMemoryPressure } from "./AppMemoryPressure.ts";
it("uses available memory or reclaimable macOS pages before evicting tabs", () => {
  expect(
    appMemoryPressure({ total: 16 * 1024 * 1024, free: 32 * 1024, purgeable: 1024 * 1024 }),
  ).toBe(false);
  expect(
    appMemoryPressure({ total: 16 * 1024 * 1024, free: 32 * 1024, available: 1024 * 1024 }),
  ).toBe(false);
  expect(appMemoryPressure({ total: 16 * 1024 * 1024, free: 32 * 1024 })).toBe(true);
  expect(appMemoryPressure({ total: 16 * 1024 * 1024, free: 1024 * 1024 })).toBe(false);
  expect(appMemoryPressure({ total: 0, free: 0 })).toBe(false);
  expect(appMemoryPressure({ total: 16 * 1024 * 1024, free: Number.NaN })).toBe(false);
});
