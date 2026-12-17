import { describe, expect, it } from "vite-plus/test";

import { searchGitHubApps, searchStoreApps } from "./storeSearch.ts";

const names = (query: string) => searchStoreApps(query, undefined).map((app) => app.name);
const ids = (query?: string) => searchStoreApps(query, undefined).map((app) => app.id);

describe("store search", () => {
  it.each([
    ["photoshop", "photocraft"],
    ["figma", "figcraft"],
    ["video editor", "filmcraft"],
    ["whiteboard", "excalidraw"],
    ["sql", "dbeaver"],
    ["compress png", "squoosh"],
    ["make slides", "deckcraft"],
    ["email client", "mail-2"],
    ["remove background", "photocraft"],
    ["edit video", "filmcraft"],
    ["flowchart", "mermaid"],
    ["database browser", "dbeaver"],
    ["shrink jpeg", "squoosh"],
    ["presentation", "deckcraft"],
    ["email", "mail-2"],
    ["markdown notes", "stackedit"],
    ["json viewer", "jsoncrack"],
    ["fotoshop", "photocraft"],
    ["excalidrw", "excalidraw"],
    ["keynote", "deckcraft"],
    ["miro", "excalidraw"],
    ["premiere pro", "filmcraft"],
    ["notion", "appflowy"],
    ["screen recorder", "clips"],
    ["edit .xlsx", "gridcraft"],
  ])("ranks %s first for the intended task", (query, id) => {
    expect(ids(query)[0]).toBe(id);
  });

  it("ranks every eligible full name first and never expands the selected category", () => {
    for (const app of searchStoreApps(undefined, undefined)) {
      expect(ids(app.name)[0]).toBe(app.id);
      for (const mod of app.mods) expect(ids(mod.split(": ")[0])[0]).toBe(app.id);
    }
    expect(searchStoreApps("photoshop", "drawing")).toEqual([]);
    expect(ids("ad blocker")[0]).toBe("brave");
    expect(ids("split screen web browser")[0]).toBe("zen");
    expect(ids("git gui")).toEqual([]);
    expect(ids("important mail")[0]).toBe("mail-2");
  });

  it("finds apps by the task, not just the name", () => {
    expect(names("edit a PSD")[0]).toBe("PhotoCraft");
    expect(names("draw a diagram")).toContain("Excalidraw");
    expect(names("Word")[0]).toBe("WordCraft");
    expect(names("query sql database")).toContain("DBeaver");
    expect(names("sync gmail")).toContain("Agent-Native Mail");
    expect(names("edit excel spreadsheet")[0]).toBe("GridCraft");
  });

  it("returns reviewed mods and honors the category filter", () => {
    const [excalidraw] = searchStoreApps("excalidraw", undefined);
    expect(excalidraw?.mods.join()).toContain("Fixed Dark Mode");
    expect(excalidraw?.mods.join()).toContain("Code window");
    const [photocraft] = searchStoreApps("photocraft", undefined);
    expect(photocraft?.mods.join()).toContain("Darkroom Layout");
    expect(photocraft?.mods.join()).toContain("History wipe");
    expect(searchStoreApps("", "drawing").every((app) => app.category === "Drawing")).toBe(true);
    expect(searchStoreApps("", "drawing").length).toBeGreaterThan(0);
  });

  it("respects hidden and off-store apps from the live Store catalog", () => {
    const allIds = new Set(ids());
    for (const hiddenId of [
      "merge-2",
      "content-2",
      "slack-2",
      "tasks-2",
      "t3",
      "dispatch",
      "mailspring",
      "agent-native-git",
      "skyline",
      "zed",
      "ghostty",
      "univer",
      "pixelorama",
      "readest",
      "marimo",
      "fontcraft",
      "memos",
    ]) {
      expect(allIds.has(hiddenId)).toBe(false);
    }
    expect(ids("merge")).not.toContain("merge-2");
    expect(ids("docs")).not.toContain("content-2");
    expect(ids("Agent-Native")).not.toContain("t3");
    expect(ids("Agent-Native")).not.toContain("dispatch");
  });

  it("returns no Store apps when only stopwords appear alongside an unmatched task", () => {
    expect(searchStoreApps("a tool for quantum chemistry", undefined)).toEqual([]);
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
            license: { spdx_id: "MIT" },
            pushed_at: "2020-01-01T00:00:00Z",
            description: null,
            archived: true,
          },
          {
            full_name: "x/forked",
            stargazers_count: 300,
            license: { spdx_id: "Apache-2.0" },
            pushed_at: "2026-11-01T00:00:00Z",
            description: "A fork",
            fork: true,
          },
          {
            full_name: "x/unlicensed",
            stargazers_count: 800,
            license: null,
            pushed_at: "2026-11-01T00:00:00Z",
            description: "No license",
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
