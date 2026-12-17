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
  expect(firstSetupNote(item, gt)).toBe("Downloading source and tools (first time only)");
  expect(firstSetupNote(item, gt, "downloading")).toBe(
    "Downloading source and tools (first time only)",
  );
  expect(firstSetupNote(item, gt, "installing")).toBe("Installing tools (first time only)");
  expect(firstSetupNote(item, gt, "building")).toBe("Building (first time only)");
  // With no report between two setup jobs, the installer's own phase still says it is building.
  expect(firstSetupNote({ ...item, phase: "building" }, gt)).toBe("Building (first time only)");
});

it("sets the time expectation up front for a Rust first build, and never for other apps", () => {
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
  expect(firstSetupNote(item, gt)).toContain("First build can take a few minutes");
  expect(firstSetupNote(item, gt, "building")).toContain("can take a few minutes");
  expect(firstSetupNote({ ...item, appId: "excalidraw" }, gt, "building")).not.toContain("minutes");
});
