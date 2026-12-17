import { describe, expect, it } from "vite-plus/test";
import { readAppSelection } from "./appSelection";

const base = { id: "l1", title: "Layer", documentId: "d1", kind: "layer" };

describe("readAppSelection PhotoCraft layer metadata", () => {
  it("keeps a single layer with width and height", () => {
    expect(
      readAppSelection({ ...base, metadata: { count: 1, width: 240, height: 240 } })?.metadata,
    ).toEqual({
      count: 1,
      width: 240,
      height: 240,
    });
  });
  it("keeps multi-selection and empty-bounds layers that omit width and height", () => {
    for (const metadata of [
      { count: 2, visible: true },
      { count: 1, visible: true },
    ]) {
      expect(readAppSelection({ ...base, metadata })?.metadata).toEqual(metadata);
    }
  });
  it("still rejects null metadata values", () => {
    expect(readAppSelection({ ...base, metadata: { count: 2, width: null } })).toBeNull();
  });
});
