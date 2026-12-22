import { expect, it, vi } from "vite-plus/test";
import {
  cleanSelectedText,
  createNativeSelectedTextReader,
  MAX_NATIVE_SELECTION_CHARS,
} from "./NativeSelectedText.ts";

const selectionPid = async () => 73;

it("reads the selected text of AppFlowy through System Events", async () => {
  const runScript = vi.fn(async () => "Launch plan\n");
  const read = createNativeSelectedTextReader({ selectionPid, platform: "darwin", runScript });
  expect(await read("AppFlowy")).toBe("Launch plan");
  expect(runScript).toHaveBeenCalledWith(expect.stringContaining("unix id is targetPid"), ["73"]);
});

it("returns nothing off macOS, for other apps, and when Accessibility is refused", async () => {
  const runScript = vi.fn(async () => "secret");
  expect(
    await createNativeSelectedTextReader({ selectionPid, platform: "linux", runScript })(
      "AppFlowy",
    ),
  ).toBe("");
  expect(
    await createNativeSelectedTextReader({ selectionPid, platform: "darwin", runScript })(
      "DBeaver",
    ),
  ).toBe("");
  expect(runScript).not.toHaveBeenCalled();
  const refused = createNativeSelectedTextReader({
    selectionPid,
    platform: "darwin",
    runScript: async () => {
      throw new Error("osascript is not allowed assistive access. (-1719)");
    },
  });
  expect(await refused("AppFlowy")).toBe("");
});

it("skips an unverified window and discards text if the managed instance changes", async () => {
  const runScript = vi.fn(async () => "Launch plan");
  const pid = vi
    .fn<() => Promise<number | undefined>>()
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(73)
    .mockResolvedValueOnce(74);
  const read = createNativeSelectedTextReader({ selectionPid: pid, platform: "darwin", runScript });
  expect(await read("AppFlowy")).toBe("");
  expect(runScript).not.toHaveBeenCalled();
  expect(await read("AppFlowy")).toBe("");
  expect(runScript).toHaveBeenCalledTimes(1);
});

it("drops blank, control-character and oversized selections", () => {
  expect(cleanSelectedText("  \n")).toBe("");
  expect(cleanSelectedText("a\u0007b")).toBe("");
  expect(cleanSelectedText("line one\r\nline two")).toBe("line one\nline two");
  expect(cleanSelectedText("x".repeat(MAX_NATIVE_SELECTION_CHARS + 50))).toHaveLength(
    MAX_NATIVE_SELECTION_CHARS,
  );
});
