import { expect, it, vi } from "vite-plus/test";
import {
  cleanSelectedText,
  createNativeSelectedTextReader,
  MAX_NATIVE_SELECTION_CHARS,
} from "./NativeSelectedText.ts";

it("reads the selected text of AppFlowy through System Events", async () => {
  const runScript = vi.fn(async () => "Launch plan\n");
  const read = createNativeSelectedTextReader({ platform: "darwin", runScript });
  expect(await read("AppFlowy")).toBe("Launch plan");
  expect(runScript).toHaveBeenCalledWith(expect.stringContaining("AXSelectedText"), ["AppFlowy"]);
});

it("returns nothing off macOS, for other apps, and when Accessibility is refused", async () => {
  const runScript = vi.fn(async () => "secret");
  expect(await createNativeSelectedTextReader({ platform: "linux", runScript })("AppFlowy")).toBe(
    "",
  );
  expect(await createNativeSelectedTextReader({ platform: "darwin", runScript })("DBeaver")).toBe(
    "",
  );
  expect(runScript).not.toHaveBeenCalled();
  const refused = createNativeSelectedTextReader({
    platform: "darwin",
    runScript: async () => {
      throw new Error("osascript is not allowed assistive access. (-1719)");
    },
  });
  expect(await refused("AppFlowy")).toBe("");
});

it("drops blank, control-character and oversized selections", () => {
  expect(cleanSelectedText("  \n")).toBe("");
  expect(cleanSelectedText("a\u0007b")).toBe("");
  expect(cleanSelectedText("line one\r\nline two")).toBe("line one\nline two");
  expect(cleanSelectedText("x".repeat(MAX_NATIVE_SELECTION_CHARS + 50))).toHaveLength(
    MAX_NATIVE_SELECTION_CHARS,
  );
});
