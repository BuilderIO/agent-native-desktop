import { PNG } from "pngjs";
import { harmonize } from "./harmonize.ts";

export const maxBytes = 16 * 1024 * 1024;
const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

// oxlint-disable-next-line effecttsgo/extends-native-error -- The standalone pixel worker has no Effect runtime. Only its two fixed codes cross the boundary.
export class ImageProblem extends Error {
  readonly code: "invalid_image" | "too_large";
  constructor(code: "invalid_image" | "too_large") {
    super(code);
    this.code = code;
  }
}

// Check IHDR before allocating a pixel buffer. Decode and re-encode the crop
// and stencil to discard metadata, extra chunks and any appended bytes.
function decode(bytes: Buffer) {
  if (bytes.length > maxBytes) throw new ImageProblem("too_large");
  if (
    bytes.length < 33 ||
    !bytes.subarray(0, 8).equals(signature) ||
    bytes.readUInt32BE(8) !== 13 ||
    bytes.toString("ascii", 12, 16) !== "IHDR" ||
    bytes[24] !== 8 ||
    bytes[28] !== 0
  )
    throw new ImageProblem("invalid_image");
  const width = bytes.readUInt32BE(16),
    height = bytes.readUInt32BE(20);
  if (width > 2048 || height > 2048) throw new ImageProblem("too_large");
  if (!width || !height) throw new ImageProblem("invalid_image");
  // Reject extra headers before allowing a decoder to allocate using them.
  for (let pos = 33; pos < bytes.length;) {
    if (pos + 12 > bytes.length || bytes.toString("ascii", pos + 4, pos + 8) === "IHDR")
      throw new ImageProblem("invalid_image");
    pos += 12 + bytes.readUInt32BE(pos);
    if (pos > bytes.length) throw new ImageProblem("invalid_image");
  }
  try {
    return PNG.sync.read(bytes, { checkCRC: true });
  } catch {
    throw new ImageProblem("invalid_image");
  }
}

function encode(image: PNG) {
  const png = PNG.sync.write(image);
  if (png.length > maxBytes) throw new ImageProblem("too_large");
  return png;
}

function read(base64: string) {
  if (!base64.length || base64.length > Math.ceil(maxBytes / 3) * 4)
    throw new ImageProblem("too_large");
  const bytes = Buffer.from(base64, "base64");
  if (bytes.toString("base64") !== base64) throw new ImageProblem("invalid_image");
  return decode(bytes);
}

export function prepare(image: string, mask: string) {
  const source = read(image),
    stencil = read(mask);
  const { width, height } = source;
  if (stencil.width !== width || stencil.height !== height) throw new ImageProblem("invalid_image");
  const sanitized = new PNG({ width, height });
  sanitized.data.set(source.data);
  const coverage = new Uint8Array(width * height);
  for (let i = 0; i < coverage.length; i++) {
    const p = 4 * i;
    const v = stencil.data[p]!;
    if (v !== stencil.data[p + 1] || v !== stencil.data[p + 2] || stencil.data[p + 3] !== 255)
      throw new ImageProblem("invalid_image");
    coverage[i] = v;
    if (!source.data[p + 3]) sanitized.data.fill(0, p, p + 3);
  }
  if (!coverage.some(Boolean)) throw new ImageProblem("invalid_image");
  return { source, coverage, image: encode(sanitized), mask: encode(stencil) };
}

// Codex returns a model-sized image. Reject a changed framing and normalize
// the accepted aspect ratio before handing it to the strict compositor.
export function resizeCodex(bytes: Uint8Array, width: number, height: number) {
  const raw = decode(Buffer.from(bytes));
  if (raw.width === width && raw.height === height) return raw;
  if (Math.abs(raw.width * height - raw.height * width) > 0.015 * raw.width * height)
    throw new ImageProblem("invalid_image");
  const out = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    const fy = Math.max(0, ((y + 0.5) * raw.height) / height - 0.5),
      y0 = Math.floor(fy),
      y1 = Math.min(y0 + 1, raw.height - 1);
    for (let x = 0; x < width; x++) {
      const fx = Math.max(0, ((x + 0.5) * raw.width) / width - 0.5),
        x0 = Math.floor(fx),
        x1 = Math.min(x0 + 1, raw.width - 1);
      const u = fx - x0,
        v = fy - y0;
      for (let c = 0; c < 4; c++) {
        const top = 4 * (y0 * raw.width + x0) + c,
          bottom = 4 * (y1 * raw.width + x0) + c,
          dx = 4 * (x1 - x0);
        out.data[4 * (y * width + x) + c] = Math.round(
          (raw.data[top]! * (1 - u) + raw.data[top + dx]! * u) * (1 - v) +
            (raw.data[bottom]! * (1 - u) + raw.data[bottom + dx]! * u) * v,
        );
      }
    }
  }
  return out;
}

export function composite(input: ReturnType<typeof prepare>, generated: PNG) {
  const { source, coverage } = input;
  if (generated.width !== source.width || generated.height !== source.height)
    throw new ImageProblem("invalid_image");
  harmonize(source.data, generated.data, coverage, source.width);
  for (let i = 0; i < coverage.length; i++) {
    const weight = coverage[i]! / 255;
    for (let c = 0; c < 4; c++) {
      const p = 4 * i + c;
      generated.data[p] = Math.round(source.data[p]! * (1 - weight) + generated.data[p]! * weight);
    }
  }
  return encode(generated).toString("base64");
}
