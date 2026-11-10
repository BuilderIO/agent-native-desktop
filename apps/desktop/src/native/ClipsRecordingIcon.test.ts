import { describe, expect, it } from "vite-plus/test";
import { clipsRecordingIcon } from "./DesktopNative.ts";

// Source src-tauri/src/tray.rs 24-53 draws a filled rounded square over the base template icon for the recording state.
// This checks the pixels we hand to Electron: 16x16, alpha only (a template image), opaque inside, clear at the corners.
describe("clips recording menu-bar glyph", () => {
  it("draws a 16x16 alpha-only rounded square", () => {
    let captured: { buffer: Buffer; width: number; height: number } | undefined;
    const image = clipsRecordingIcon({
      createFromBuffer(buffer: Buffer, options: { width: number; height: number }) {
        captured = { buffer, width: options.width, height: options.height };
        return { setTemplateImage: () => {} };
      },
    });
    expect(image).toBeDefined();
    expect(captured).toBeDefined();
    const { buffer, width, height } = captured!;
    expect([width, height]).toEqual([16, 16]);
    expect(buffer.length).toBe(16 * 16 * 4);
    const alphaAt = (x: number, y: number) => buffer[(y * 16 + x) * 4 + 3];
    // Template images paint from alpha alone, so every set pixel carries no colour.
    for (let y = 0; y < 16; y++)
      for (let x = 0; x < 16; x++) {
        const offset = (y * 16 + x) * 4;
        expect(buffer[offset]).toBe(0);
        expect(buffer[offset + 1]).toBe(0);
        expect(buffer[offset + 2]).toBe(0);
      }
    expect(alphaAt(0, 0)).toBe(0);
    expect(alphaAt(15, 15)).toBe(0);
    expect(alphaAt(8, 8)).toBe(255);
    expect(alphaAt(3, 8)).toBe(255);
    expect(alphaAt(2, 8)).toBe(0);
  });
});
