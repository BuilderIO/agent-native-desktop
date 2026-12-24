import { expect, it } from "vite-plus/test";
import { getGT } from "gt-react/testing";
import { firstSetupNote, newerVersionNote, previewLocked } from "./ReviewedAction";
import type { ReviewedMod } from "./useReviewedMods";

const testGt = await getGT();

it("matches both editor and T3 preview lock messages", () => {
  expect(previewLocked({ disabledReason: "Keep or discard your preview first." })).toBe(true);
  expect(previewLocked({ disabledReason: "Keep or discard your T3 preview first." })).toBe(true);
  expect(previewLocked({ disabledReason: "Update T3 before installing." })).toBe(false);
  expect(previewLocked({})).toBe(false);
});

it("shows the first-setup note for a first Get but never for an update", () => {
  const gt = testGt;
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
  const gt = testGt;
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
  const download = "Downloading app files. Happens once.";
  expect(firstSetupNote(item, gt)).toBe(download);
  expect(firstSetupNote(item, gt, "downloading")).toBe(download);
  expect(firstSetupNote(item, gt, "installing")).toBe("Setting up build tools. Happens once.");
  expect(firstSetupNote(item, gt, "building")).toBe("Building the app.");
  expect(firstSetupNote(item, gt, "building", { cold: true })).toBe(
    "Slowest the first time. Then seconds.",
  );
  // With no report between two setup jobs, the installer's own phase still says it is building.
  expect(firstSetupNote({ ...item, phase: "building" }, gt)).toBe("Building the app.");
  // A build this Mac has timed before quotes that time instead of the first-build warning.
  expect(
    firstSetupNote({ ...item, phase: "building" }, gt, "building", {
      cold: false,
      lastMs: 240_000,
    }),
  ).toBe("Last build took 4 minutes.");
});

it("makes no first-time claim in any phase", () => {
  const gt = testGt;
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

it("says how to get a newer version only while the older one is installed and idle", () => {
  const item: ReviewedMod = {
    id: "squoosh:a",
    appId: "squoosh",
    name: "Mod",
    description: "",
    canUndo: false,
    installed: true,
    removeToUpdate: true,
    phase: "installed",
  };
  expect(newerVersionNote(item, testGt)).toBe("Remove to get the new version.");
  expect(newerVersionNote({ ...item, phase: "building" }, testGt)).toBeUndefined();
  expect(newerVersionNote({ ...item, installed: false }, testGt)).toBeUndefined();
  const { removeToUpdate: _, ...current } = item;
  expect(newerVersionNote(current, testGt)).toBeUndefined();
});
