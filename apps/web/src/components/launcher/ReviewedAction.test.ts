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
  expect(firstSetupNote(item, gt)).toBeTruthy();
  expect(
    firstSetupNote({ ...item, installed: true, updateAvailable: true, operation: "update" }, gt),
  ).toBeUndefined();
});

it("follows the host's stage instead of staying on the download note", () => {
  const gt = ((text: string) => text) as Parameters<typeof firstSetupNote>[1];
  const item: ReviewedMod = {
    id: "excalidraw:a",
    appId: "excalidraw",
    name: "Code window",
    description: "",
    canUndo: false,
    installed: false,
    phase: "preparing",
    setupGB: 4,
  };
  const download = "Downloading source and tools. This can take a few minutes.";
  expect(firstSetupNote(item, gt)).toBe(download);
  expect(firstSetupNote(item, gt, "downloading")).toBe(download);
  expect(firstSetupNote(item, gt, "installing")).toBe("Installing tools…");
  expect(firstSetupNote(item, gt, "building")).toBe("Integrating… This can take a few minutes.");
  // With no report between two setup jobs, the installer's own phase still says it is building.
  expect(firstSetupNote({ ...item, phase: "building" }, gt)).toBe(
    "Integrating… This can take a few minutes.",
  );
});

it("makes no first-time claim in any phase", () => {
  const gt = ((text: string) => text) as Parameters<typeof firstSetupNote>[1];
  const item: ReviewedMod = {
    id: "figcraft:a",
    appId: "figcraft",
    name: "Mod",
    description: "",
    canUndo: false,
    installed: false,
    phase: "preparing",
    setupGB: 11,
  };
  for (const stage of [undefined, "downloading", "installing", "building"] as const)
    expect(firstSetupNote(item, gt, stage)).not.toMatch(/first/i);
});
