import { describe, expect, it } from "vite-plus/test";

import { searchGitHubApps, searchStoreApps } from "./storeSearch.ts";

const names = (query: string) => searchStoreApps(query, undefined).map((app) => app.name);
const ids = (query?: string) => searchStoreApps(query, undefined).map((app) => app.id);

describe("store search", () => {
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

  it("finds newly listed desktop apps, mods and Code OSS aliases", () => {
    const allIds = new Set(ids());
    for (const liveId of [
      "zed",
      "ghostty",
      "lapce",
      "codeedit",
      "compositor",
      "rustyfiles",
      "zen",
      "brave",
      "univer",
      "code-server",
      "memos",
      "syncthing",
      "openclaw",
      "open-webui",
      "comfyui",
      "opendaw",
      "musescore",
      "helio",
      "audacity",
    ]) {
      expect(allIds.has(liveId), liveId).toBe(true);
    }
    for (const alias of ["VS Code", "vscode", "Visual Studio Code"]) {
      expect(ids(alias)[0], alias).toBe("code-server");
    }
    for (const alias of ["Ableton Live", "Logic Pro", "GarageBand", "openDAW"]) {
      expect(ids(alias)[0], alias).toBe("opendaw");
    }
    for (const alias of ["Sibelius", "Finale", "Dorico", "MuseScore"]) {
      expect(ids(alias)[0], alias).toBe("musescore");
    }
    for (const alias of ["FL Studio", "piano roll", "Helio"]) {
      expect(ids(alias)[0], alias).toBe("helio");
    }
    for (const alias of ["Adobe Audition", "Audacity"]) {
      expect(ids(alias)[0], alias).toBe("audacity");
    }
    expect(searchStoreApps("musescore", undefined)[0]?.mods.join()).toContain(
      "New score on launch",
    );
    expect(searchStoreApps("helio", undefined)[0]?.mods.join()).toContain("Custom scale");
    expect(searchStoreApps("audacity", undefined)[0]?.mods.join()).toContain("Larger controls");
    expect(searchStoreApps("opendaw", undefined)[0]?.mods.join()).toContain("Compact count-in");
    expect(names("vertical tabs browser")).toContain("Zen Browser");
    expect(names("block trackers browser")).toContain("Brave Browser");
    expect(searchStoreApps("zen", undefined)[0]?.mods.join()).toContain("Compact sidebar");
    expect(searchStoreApps("brave", undefined)[0]?.mods.join()).toContain("Vertical tabs");
    expect(searchStoreApps("zed", undefined)[0]?.mods.join()).toContain("Focused editor defaults");
    expect(searchStoreApps("ghostty", undefined)[0]?.mods.join()).toContain("macOS comfort");
    expect(searchStoreApps("lapce", undefined)[0]?.mods.join()).toContain("Vim controls");
    expect(searchStoreApps("codeedit", undefined)[0]?.mods.join()).toContain("Option as Meta");
    expect(searchStoreApps("compositor", undefined)[0]?.mods.join()).toContain("Show Navigator");
    expect(searchStoreApps("rustyfiles", undefined)[0]?.mods.join()).toContain("Solid windows");
    expect(searchStoreApps("univer", undefined)[0]?.mods.join()).toContain("Formula Helper");
  });

  it("respects hidden and off-store apps from the live Store catalog", () => {
    const allIds = new Set(ids());
    for (const id of ["design", "clips", "mail-2", "calendar-2"]) {
      expect(allIds.has(id)).toBe(true);
    }
    for (const hiddenId of [
      "forms-2",
      "meeting-notes-2",
      "decks-2",
      "slides",
      "merge-2",
      "content-2",
      "slack-2",
      "tasks-2",
      "t3",
      "dispatch",
      "mailspring",
      "agent-native-git",
      "skyline",
      "pixelorama",
      "readest",
      "marimo",
      "fontcraft",
    ]) {
      expect(allIds.has(hiddenId)).toBe(false);
    }
    expect(ids("merge")).not.toContain("merge-2");
    expect(ids("docs")).not.toContain("content-2");
    expect(ids("forms")).not.toContain("forms-2");
    expect(ids("slides")).toContain("openslide");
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
