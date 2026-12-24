// Estimate a color correction from nearby unselected 8px blocks, then
// continue smooth gradients and missing grain just inside the boundary.
export function harmonize(src: Uint8Array, out: Uint8Array, mask: Uint8Array, width: number) {
  const cols = Math.floor(width / 8),
    rows = Math.floor(mask.length / width / 8);
  if (!cols || !rows) return;
  const n = cols * rows;
  const lut = new Float64Array(511 * 4);
  const byte = (v: number) => Math.min(255, Math.max(0, Math.round(v)));
  function sample(k: number) {
    const x = k % cols,
      y = Math.floor(k / cols);
    const mean = [0, 0, 0],
      input = [0, 0, 0];
    let selected = false,
      opaque = true,
      sq = 0,
      grain = 0,
      generated = 0;
    for (let j = 0; j < 8; j++) {
      let a0 = 0,
        b0 = 0;
      for (let i = 0; i < 8; i++) {
        const p = (y * 8 + j) * width + x * 8 + i;
        selected ||= mask[p] !== 0;
        opaque &&= src[4 * p + 3] === 255;
        let a = 0,
          b = 0;
        for (let c = 0; c < 3; c++) {
          const s = src[4 * p + c]!,
            t = out[4 * p + c]!;
          input[c]! += s / 64;
          mean[c]! += t / 64;
          sq += (s * s) / 64;
          a += s / 3;
          b += t / 3;
        }
        if (i) {
          grain += (a - a0) ** 2 / 112;
          generated += (b - b0) ** 2 / 112;
        }
        a0 = a;
        b0 = b;
      }
    }
    const delta = input.map((v, c) => v - mean[c]!);
    const variance = (sq - input.reduce((sum, v) => sum + v * v, 0)) / 3;
    return { x, y, mean, delta, variance, selected, opaque, grain, generated };
  }
  for (let k = 0; k < n; k++) {
    const { selected, opaque, mean, delta } = sample(k);
    if (selected || !opaque || delta.some((v) => Math.abs(v) >= 36)) continue;
    const center = 255 + mean[2]! - mean[0]!;
    for (let b = Math.max(0, Math.floor(center) - 23); b <= Math.min(510, center + 24); b++) {
      const weight = 1 - Math.abs(center - b) / 24;
      for (let c = 0; c < 3; c++) lut[4 * b + c]! += delta[c]! * weight;
      lut[4 * b + 3]! += weight;
    }
  }
  for (let p = 0; p < out.length; p += 4) {
    const b = 4 * (255 + out[p + 2]! - out[p]!);
    for (let c = 0; c < 3; c++)
      out[p + c] = byte(
        out[p + c]! + Math.min(24, Math.max(-24, lut[b + c]! / (lut[b + 3]! + 12))),
      );
  }
  const cells = Array.from({ length: n }, (_, k) => sample(k));
  const field = new Float64Array(4 * n),
    weights = new Float64Array(n).fill(0.045);
  for (const cell of cells) {
    const { x, y, delta, mean, selected, opaque, variance } = cell;
    if (selected || !opaque || variance >= 81 || delta.some((v) => Math.abs(v) >= 18)) continue;
    let near = false;
    for (let j = Math.max(0, y - 2); j <= Math.min(rows - 1, y + 2); j++)
      for (let i = Math.max(0, x - 2); i <= Math.min(cols - 1, x + 2); i++)
        near ||= cells[j * cols + i]!.selected;
    if (!near) continue;
    for (let j = Math.max(0, y - 19); j <= Math.min(rows - 1, y + 19); j++)
      for (let i = Math.max(0, x - 19); i <= Math.min(cols - 1, x + 19); i++) {
        const k = j * cols + i,
          d = (x - i) ** 2 + (y - j) ** 2;
        if (d >= 400) continue;
        let dist = 0;
        for (let c = 0; c < 3; c++) dist += (cells[k]!.mean[c]! - mean[c]!) ** 2;
        const weight = ((1 - d / 400) ** 2 / (1 + d / 6)) * Math.max(0, 1 - dist / 4900) ** 2;
        weights[k]! += weight;
        for (let c = 0; c < 3; c++) field[4 * k + c]! += weight * delta[c]!;
        field[4 * k + 3]! += weight * Math.min(36, cell.grain);
      }
  }
  for (let k = 0; k < n; k++) {
    for (let c = 0; c < 4; c++) field[4 * k + c]! /= weights[k]!;
    field[4 * k + 3] = Math.sqrt(Math.max(0, field[4 * k + 3]! - cells[k]!.generated));
  }
  for (let p = 0; p < mask.length; p++) {
    if (!mask[p]) continue;
    const x = Math.min(cols - 1, Math.max(0, ((p % width) + 0.5) / 8 - 0.5));
    const y = Math.min(rows - 1, Math.max(0, (Math.floor(p / width) + 0.5) / 8 - 0.5));
    const x0 = Math.floor(x),
      y0 = Math.floor(y),
      u = x - x0,
      v = y - y0;
    const interp = (c: number) => {
      const row = (j: number) =>
        field[(j * cols + x0) * 4 + c]! * (1 - u) +
        field[(j * cols + Math.min(cols - 1, x0 + 1)) * 4 + c]! * u;
      return row(y0) * (1 - v) + row(Math.min(rows - 1, y0 + 1)) * v;
    };
    let t = Math.imul(p ^ (p >>> 16), 0x7feb352d);
    t = Math.imul(t ^ (t >>> 15), 0x846ca68b);
    const noise = (((t ^ (t >>> 16)) >>> 8) / 16777216 - 0.5) * 3.4641016 * interp(3);
    for (let c = 0; c < 3; c++) out[p * 4 + c] = byte(out[p * 4 + c]! + interp(c) + noise);
  }
}
