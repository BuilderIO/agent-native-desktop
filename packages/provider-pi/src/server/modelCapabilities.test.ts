import { modelSupportsImages } from "@t3tools/shared/model";
import { describe, expect, it } from "vite-plus/test";
import { piModelCapabilities } from "./modelCapabilities.ts";

describe("piModelCapabilities image modality", () => {
  it("marks vision models with supportsImages=true", () => {
    const caps = piModelCapabilities({ id: "claude", input: ["text", "image"] }, undefined);
    expect(caps.supportsImages).toBe(true);
    expect(modelSupportsImages(caps)).toBe(true);
  });

  it("marks text-only models with supportsImages=false", () => {
    const caps = piModelCapabilities({ id: "text-only", input: ["text"] }, undefined);
    expect(caps.supportsImages).toBe(false);
    expect(modelSupportsImages(caps)).toBe(false);
  });

  it("leaves supportsImages undefined when input modalities are absent", () => {
    const caps = piModelCapabilities({ id: "unknown" }, undefined);
    expect(caps.supportsImages).toBeUndefined();
    expect(modelSupportsImages(caps)).toBe(true);
  });
});
