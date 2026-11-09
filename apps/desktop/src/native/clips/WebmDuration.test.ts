import { describe, expect, it } from "vite-plus/test";

import { injectWebmDuration, shouldPatchWebmDuration } from "./WebmDuration.ts";

// Generated from the reference implementation (source pin 810b9e08, lib/webm-duration.ts) over the tiny EBML
// fixtures below and stored as data: `expected` is the reference's own output bytes, never its code. Cases that
// the reference leaves alone keep their input as the expected value.
const CASES = [
  {
    name: "basic",
    durationMs: 4321,
    input:
      "1a45dfa3884286810142f78101185380679e1549a966922ad7b1830f42404d808878313030303030301f43b67582434c",
    expected:
      "1a45dfa3884286810142f78101185380679e1549a9669d2ad7b1830f42404d8088783130303030303044898840b0e100000000001f43b67582434c",
  },
  {
    name: "existingDuration",
    durationMs: 2500,
    input:
      "1a45dfa3884286810142f7810118538067a91549a966922ad7b1830f42404d8088783130303030303044898800000000000000001f43b67582434c",
    expected:
      "1a45dfa3884286810142f7810118538067a91549a9669d2ad7b1830f42404d8088783130303030303044898840a388000000000044898800000000000000001f43b67582434c",
  },
  {
    name: "noInfo",
    durationMs: 1000,
    input: "1a45dfa3884286810142f7810118538067871f43b67582434c",
    expected: "1a45dfa3884286810142f7810118538067871f43b67582434c",
  },
  {
    name: "notEbml",
    durationMs: 1000,
    input: "74686973206973206e6f742065626d6c20617420616c6c",
    expected: "74686973206973206e6f742065626d6c20617420616c6c",
  },
  {
    name: "zeroDuration",
    durationMs: 0,
    input:
      "1a45dfa3884286810142f78101185380679e1549a966922ad7b1830f42404d808878313030303030301f43b67582434c",
    expected:
      "1a45dfa3884286810142f78101185380679e1549a966922ad7b1830f42404d808878313030303030301f43b67582434c",
  },
  {
    name: "defaultScale",
    durationMs: 1500,
    input:
      "1a45dfa3884286810142f78101185380679e1549a966924d808f6f6e6c79206d7578696e67206170701f43b67582434c",
    expected:
      "1a45dfa3884286810142f78101185380679e1549a9669d4d808f6f6e6c79206d7578696e672061707044898840977000000000001f43b67582434c",
  },
  {
    name: "longInfo",
    durationMs: 99999,
    input:
      "1a45dfa3884286810142f781011853806740f71549a966922ad7b1830f42404d808878313030303030301549a96640d32ad7b1830f42404d8040c841414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141411f43b67582434c",
    expected:
      "1a45dfa3884286810142f781011853806740f71549a9669d2ad7b1830f42404d8088783130303030303044898840f869f0000000001549a96640d32ad7b1830f42404d8040c841414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141414141411f43b67582434c",
  },
] as const;

const bytes = (hex: string) =>
  Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
const hex = (value: Uint8Array) =>
  Array.from(value, (b) => b.toString(16).padStart(2, "0")).join("");

describe("webm duration", () => {
  it("matches the reference bytes for every fixture", () => {
    for (const c of CASES) {
      const input = bytes(c.input);
      const patched = injectWebmDuration(input, c.durationMs);
      expect(hex(patched), c.name).toBe(c.expected);
      // A no-op must hand back the same array, not a copy: the caller keeps its file untouched.
      if (c.expected === c.input) expect(patched).toBe(input);
    }
  });

  it("never touches a file it cannot parse", () => {
    const junk = Uint8Array.from([0, 1, 2, 3]);
    expect(injectWebmDuration(junk, 1000)).toBe(junk);
    expect(injectWebmDuration(new Uint8Array(), 1000)).toEqual(new Uint8Array());
  });

  it("carries the source's guards for when a patch is attempted", () => {
    expect(shouldPatchWebmDuration("video/webm;codecs=vp8,opus", 1000, 1024)).toBe(true);
    expect(shouldPatchWebmDuration("video/mp4", 1000, 1024)).toBe(false);
    expect(shouldPatchWebmDuration("video/webm", 0, 1024)).toBe(false);
    expect(shouldPatchWebmDuration("video/webm", 1000, 1500 * 1024 * 1024 + 1)).toBe(false);
  });
});
