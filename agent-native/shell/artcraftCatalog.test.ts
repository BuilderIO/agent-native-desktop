import { describe, expect, it } from "vite-plus/test";
import { artcraftCatalog } from "./artcraftCatalog";

describe("ArtCraft catalog", () => {
  it("uses a unique storage key and an upstream source for every app", () => {
    expect(new Set(artcraftCatalog.map((app) => app.id)).size).toBe(artcraftCatalog.length);
    for (const app of artcraftCatalog) {
      expect(app.id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      const source = new URL(app.source);
      expect(source.origin).toBe("https://github.com");
      expect(source.pathname.split("/").at(-1)).toBe(app.id);
    }
  });

  it("pins web builds to a release in their source repo with a SHA-256 digest", () => {
    for (const app of artcraftCatalog) {
      const web = app.web;
      if (!web) continue;
      expect(web.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(web.sha256).toMatch(/^[0-9a-f]{64}$/);
      const name = app.id === "craft-launcher" ? "artcraft-launcher" : app.id;
      expect(web.url).toBe(
        `${app.source}/releases/download/v${web.version}/${name}-web-${web.version}.zip`,
      );
    }
  });

  it("separates hosted editors, package installs and source-only listings", () => {
    expect(
      artcraftCatalog
        .filter((app) => app.url)
        .map((app) => app.url)
        .sort(),
    ).toEqual(["https://app.getartcraft.com/", "https://app.solidcraft.io/"]);
    for (const id of ["figcraft", "photocraft"]) {
      expect(artcraftCatalog.find((app) => app.id === id)).toMatchObject({
        url: "",
        web: { url: expect.stringMatching(/\.zip$/) },
      });
    }
    expect(
      artcraftCatalog
        .filter((app) => !app.web && !app.url)
        .map((app) => app.id)
        .sort(),
    ).toEqual(["anicraft", "fontcraft", "loopcraft", "stencilcraft"]);
  });
});
