import { expect, it } from "vite-plus/test";
import { firstSetupNote, previewLocked } from "./ReviewedAction";
import type { ReviewedMod } from "./useReviewedMods";

it("matches both editor and T3 preview lock messages", () => {
  expect(previewLocked({ disabledReason: "Keep or discard your preview first." })).toBe(true);
  expect(previewLocked({ disabledReason: "Keep or discard your T3 preview first." })).toBe(true);
  expect(previewLocked({ disabledReason: "Update T3 before installing." })).toBe(false);
  expect(previewLocked({})).toBe(false);
});

it("shows the first-setup note for a first Get but never for an update", () => {
  const gt = ((text: string) => text) as Parameters<typeof firstSetupNote>[1];
  const item: ReviewedMod = {
    id: "excalidraw:a",
    appId: "excalidraw",
    name: "Code window",
    description: "",
    canUndo: false,
    installed: false,
    phase: "building",
    setupGB: 4,
  };
  expect(firstSetupNote(item, gt)).toContain("first time only");
  expect(
    firstSetupNote({ ...item, installed: true, updateAvailable: true, operation: "update" }, gt),
  ).toBeUndefined();
});
