import { describe, expect, it } from "vite-plus/test";
import { clipsRecordingIcon } from "./DesktopNative.ts";

// Source src-tauri/src/tray.rs 24-53 `stop_square_icon`: a filled rounded square at 62% of the icon, centred, with a corner
// radius of 28% of that square (truncated for the corner centres, float for the distance test) - and the icon is only that
// square. A macOS template image paints from alpha alone.
function draw(size: { width: number; height: number }) {
  let captured: { buffer: Buffer; width: number; height: number } | undefined;
  const image = clipsRecordingIcon(size, {
    createFromBuffer(buffer: Buffer, options: { width: number; height: number }) {
      captured = { buffer, width: options.width, height: options.height };
      return { setTemplateImage: () => {} };
    },
  });
  expect(image).toBeDefined();
  const { buffer, width, height } = captured!;
  return {
    buffer,
    width,
    height,
    alphaAt: (x: number, y: number) => buffer[(y * width + x) * 4 + 3],
    rgbZeroAt: (x: number, y: number) =>
      [0, 1, 2].every((channel) => buffer[(y * width + x) * 4 + channel] === 0),
  };
}

describe("clips recording menu-bar glyph", () => {
  it("draws the source's rounded square at the icon's own size", () => {
    const { buffer, width, height, alphaAt, rgbZeroAt } = draw({ width: 16, height: 16 });
    expect([width, height]).toEqual([16, 16]);
    expect(buffer.length).toBe(16 * 16 * 4);
    // side = round(16 * 0.62) = 10, centred at columns and rows 3..12.
    expect(alphaAt(2, 8)).toBe(0);
    expect(alphaAt(3, 8)).toBe(255);
    expect(alphaAt(8, 8)).toBe(255);
    expect(alphaAt(13, 8)).toBe(0);
    expect(alphaAt(8, 2)).toBe(0);
    expect(alphaAt(8, 13)).toBe(0);
    // The square's corners are rounded away, exactly as the source's corner test does.
    expect(alphaAt(3, 3)).toBe(0);
    expect(alphaAt(12, 12)).toBe(0);
    // Template images paint from alpha only.
    expect(rgbZeroAt(8, 8)).toBe(true);
  });

  it("scales with the icon instead of assuming 16px", () => {
    const { width, alphaAt } = draw({ width: 22, height: 22 });
    expect(width).toBe(22);
    // side = round(22 * 0.62) = 14, centred at 4..17.
    expect(alphaAt(3, 11)).toBe(0);
    expect(alphaAt(4, 11)).toBe(255);
    expect(alphaAt(10, 10)).toBe(255);
    expect(alphaAt(18, 11)).toBe(0);
  });
});
