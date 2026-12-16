import { expect, it } from "vite-plus/test";
import { previewLocked } from "./ReviewedAction";

it("matches both editor and T3 preview lock messages", () => {
  expect(previewLocked({ disabledReason: "Keep or discard your preview first." })).toBe(true);
  expect(previewLocked({ disabledReason: "Keep or discard your T3 preview first." })).toBe(true);
  expect(previewLocked({ disabledReason: "Update T3 before installing." })).toBe(false);
  expect(previewLocked({})).toBe(false);
});
