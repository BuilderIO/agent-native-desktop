import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import { expect, it } from "vite-plus/test";
import { photoImportScript } from "./PhotoImport.ts";

const origin = "t3code-dev://app";
it("only opens the file drop channel on a dedicated pinned PhotoCraft copy", () => {
  const pin = artcraftCatalog.find((app) => app.id === "photocraft")!.web!;
  const base = "t3code-dev://photocraft.artcraft.invalid/";
  const url = new URL(base + "?photoCopy");
  expect(photoImportScript(url, pin, origin)).toContain("photocraft:import");
  expect(photoImportScript(new URL(base), pin, origin)).toBe("");
  expect(photoImportScript(url, { ...pin, version: "other" }, origin)).toBe("");
  expect(photoImportScript(url, { ...pin, sha256: "other" }, origin)).toBe("");
});
