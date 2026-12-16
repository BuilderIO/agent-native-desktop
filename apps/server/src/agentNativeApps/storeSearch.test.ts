import { describe, expect, it } from "vite-plus/test";

import { searchGitHubApps, searchStoreApps } from "./storeSearch.ts";

const names = (query: string) => searchStoreApps(query, undefined).map((app) => app.name);

describe("store search", () => {
  it("finds apps by the task, not just the name", () => {
    expect(names("edit a PSD")[0]).toBe("PhotoCraft");
    expect(names("draw a diagram")).toContain("Excalidraw");
    expect(names("Word")[0]).toBe("WordCraft");
  });

  it("returns reviewed mods and honors the category filter", () => {
    const [excalidraw] = searchStoreApps("excalidraw", undefined);
    expect(excalidraw?.mods.join()).toContain("Fixed Dark Mode");
    expect(searchStoreApps("", "drawing").every((app) => app.category === "Drawing")).toBe(true);
  });

  it("formats GitHub candidates and drops archived, fork and unlicensed noise", async () => {
    const fetchImpl = (async (url: string) => {
      expect(url).toContain("api.github.com/search/repositories");
      expect(decodeURIComponent(url)).toContain("sort=stars");
      return Response.json({
        items: [
          {
            full_name: "acme/notes",
            stargazers_count: 4200,
            license: { spdx_id: "MIT" },
            pushed_at: "2026-12-01T10:00:00Z",
            description: "Local-first notes",
          },
          {
            full_name: "x/old",
            stargazers_count: 9,
            license: null,
            pushed_at: "2020-01-01T00:00:00Z",
            description: null,
            archived: true,
          },
        ],
      });
    }) as unknown as typeof fetch;
    expect(await searchGitHubApps("local notes", fetchImpl, 1_765_000_000_000)).toEqual([
      {
        repo: "acme/notes",
        stars: 4200,
        license: "MIT",
        pushedAt: "2026-12-01",
        description: "Local-first notes",
        importHint: "Import from GitHub in the Store: acme/notes",
      },
    ]);
  });
});
