import { PNG } from "pngjs";
import { expect, it } from "vite-plus/test";
import { composite, prepare, resizeCodex } from "./pixels.ts";

const encode = (data: number[]) => {
  const image = new PNG({ width: data.length / 4, height: 1 });
  image.data.set(data);
  return PNG.sync.write(image).toString("base64");
};
const photo = encode([15, 30, 45, 0, 40, 50, 60, 255, 20, 30, 40, 255]);
const mask = encode([0, 0, 0, 255, 128, 128, 128, 255, 255, 255, 255, 255]);

it("preserves every protected channel and blends gray coverage exactly once", () => {
  const input = prepare(photo, mask);
  const generated = new PNG({ width: 3, height: 1 });
  generated.data.fill(255);
  const result = PNG.sync.read(Buffer.from(composite(input, generated), "base64"));
  expect([...result.data]).toEqual([15, 30, 45, 0, 148, 153, 158, 255, 255, 255, 255, 255]);
  expect([...PNG.sync.read(input.image).data.subarray(0, 4)]).toEqual([0, 0, 0, 0]);
});

it("refuses invalid stencils, a size change, and excessive dimensions before decode", () => {
  const input = prepare(photo, mask);
  expect(() => prepare(photo, photo)).toThrow("invalid_image");
  expect(() => prepare(photo, encode([0, 0, 0, 255]))).toThrow("invalid_image");
  expect(() => composite(input, new PNG({ width: 2, height: 1 }))).toThrow("invalid_image");
  expect(() => resizeCodex(Buffer.from(photo, "base64"), 600, 600)).toThrow("invalid_image");
  const oversized = Buffer.from(photo, "base64");
  oversized.writeUInt32BE(2049, 16);
  expect(() => prepare(oversized.toString("base64"), mask)).toThrow("too_large");
});
