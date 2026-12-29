import {
  localWebModListings,
  guestModListings,
  nativeToolListings,
} from "@t3tools/shared/storeModListings";
import { GUEST_STARTER_APPS } from "@agent-native/shell/appProfile";
import { editorSourceById } from "@agent-native/shell/editorSources";
import { desktopSourcePackages, sourcePackages } from "@agent-native/shell/sourcePackages";
import { splitApprovalSummaryDetail } from "@t3tools/shared/appActionApproval";
import { describe, expect, it } from "vite-plus/test";

import {
  describeStoreCall,
  searchGitHubApps,
  searchStoreApps,
  storeSearchCatalog,
  suggestStoreMods,
} from "./storeSearch.ts";

const names = (query: string) => searchStoreApps(query, undefined).map((app) => app.name);
const ids = (query?: string) => searchStoreApps(query, undefined).map((app) => app.id);

describe("store search", () => {
  it("finds OpenWhispr by name and both transcript workflows in Audio", () => {
    expect(ids("OpenWhispr")[0]).toBe("openwhispr");
    expect(ids("replace repeated names")).toContain("openwhispr");
    expect(ids("caption reading speed")).toContain("openwhispr");
    expect(searchStoreApps("OpenWhispr", "Audio")[0]?.mods).toEqual([
      expect.stringMatching(/^Fix transcript terms:/),
      expect.stringMatching(/^Check captions:/),
    ]);
  });

  it("finds Anarlog and both meeting review tools in Audio", () => {
    expect(ids("Anarlog")[0]).toBe("anarlog");
    expect(ids("apple speech")).toContain("anarlog");
    expect(searchStoreApps("Anarlog", "Audio")[0]?.mods).toEqual([
      expect.stringMatching(/^Check summary details:/),
      expect.stringMatching(/^Find missed notes:/),
    ]);
    for (const query of ["verify dates and amounts", "missing memo lines"]) {
      expect(ids(query)).toContain("anarlog");
      expect(suggestStoreMods(query, "Audio").some((app) => app.id === "anarlog")).toBe(true);
    }
  });

  it("fills all three suggestion slots across meeting and transcript tools", () => {
    const matches = suggestStoreMods(
      "check names against transcript correct speaker labels replace repeated names",
      "Audio",
    );
    expect(matches.flatMap((app) => app.mods)).toHaveLength(3);
    expect(matches.map((app) => app.id).sort()).toEqual(["anarlog", "meetily", "openwhispr"]);
  });

  it("finds Meetily Community and both meeting copy tools in Audio", () => {
    expect(ids("Meetily")[0]).toBe("meetily");
    expect(ids("manual speaker labels")).toContain("meetily");
    expect(ids("replace misspelled names")).toContain("meetily");
    expect(searchStoreApps("Meetily", "Audio")[0]?.mods).toEqual([
      expect.stringMatching(/^Correct transcript:/),
      expect.stringMatching(/^Label speakers:/),
    ]);
    expect(searchStoreApps("Meetily", "Drawing").some((app) => app.id === "meetily")).toBe(false);
  });

  it("finds Handy and the tools for editing a copy of a transcript", () => {
    expect(ids("Handy")[0]).toBe("handy");
    expect(ids("Handy spoken formatting")[0]).toBe("handy");
    expect(ids("Handy voice snippets")[0]).toBe("handy");
    expect(searchStoreApps("Handy", "Audio")[0]?.mods).toEqual([
      expect.stringMatching(/^Spoken formatting:/),
      expect.stringMatching(/^Voice snippets:/),
    ]);
  });

  it("finds Hex by name and by its local transcription and vocabulary tools", () => {
    expect(ids("Hex")[0]).toBe("hex");
    expect(ids("speech to text")).toContain("hex");
    expect(ids("text to speech")).not.toContain("hex");
    expect(ids("favorite hex colors")).not.toContain("hex");
    expect(ids("transcribe multiple recordings")[0]).toBe("hex");
    expect(ids("import names from text")[0]).toBe("hex");
    expect(searchStoreApps("Hex", "Audio")[0]?.mods).toEqual([
      expect.stringMatching(/^Batch transcription:/),
      expect.stringMatching(/^Vocabulary from writing:/),
    ]);
    expect(searchStoreApps("Hex", "Drawing").some((app) => app.id === "hex")).toBe(false);
  });

  it("keeps the suggested mod on its own host and respects category filters", () => {
    const results = suggestStoreMods("mic pop finder", undefined);
    expect(results).toHaveLength(1);
    expect(results[0]?.id).toBe("audacity");
    expect(results[0]?.mods).toEqual([expect.stringMatching(/^Detect plosives:/)]);
    expect(suggestStoreMods("mic pop finder", "Drawing")).toEqual([]);
    expect(suggestStoreMods("export my timeline captions as an SRT file", undefined)).toEqual([]);
    expect(suggestStoreMods("snooze a T3 chat until tomorrow morning", undefined)).toEqual([]);
  });
  it.each([
    ["pivot table", "univer"],
    ["latex", "excalidraw"],
    ["double sided scans", "pdfcraft"],
    ["acronym checker", "wordcraft"],
    ["t3", "t3"],
    ["t3 cod", "t3"],
    ["T3 Code", "t3"],
    ["Simple Sidebar", "t3"],
    ["photoshop", "photocraft"],
    ["figma", "figcraft"],
    ["video editor", "filmcraft"],
    ["whiteboard", "excalidraw"],
    ["sql", "dbeaver"],
    ["Command K chat", "ghostty"],
    ["Ghostty Cmd+K chat", "ghostty"],
    ["fix terminal errors", "ghostty"],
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
    ["snooze tabs", "zen"],
    ["link scrolling", "zen"],
    ["smart history", "zen"],
    ["compare selected tabs", "brave"],
    ["Route comments", "code-server"],
    ["Compare answers", "open-webui"],
    ["Collect code", "open-webui"],
    ["prompt preflight", "openclaw"],
    ["redacted summary", "openclaw"],
    ["edit .xlsx", "gridcraft"],
    ["youtube timestamps", "filmcraft"],
    ["Graphviz Shortest route", "graphviz"],
    ["shortest-route", "graphviz"],
    ["Clips Loop selection", "clips"],
    ["clips-loop-selection", "clips"],
    ["SVG-Edit Merge shades", "svgedit"],
    ["zoom clicks", "filmcraft"],
    ["midi every other note", "soundcraft"],
    ["strum chords", "soundcraft"],
    ["estimate pacing", "deckcraft"],
    ["DeckCraft flag overflow", "deckcraft"],
    ["Presenton flag overflow", "presenton"],
    ["OpenDesign check tap targets", "opendesign"],
    ["find repeats", "wordcraft"],
    ["check acronyms", "wordcraft"],
  ])("ranks %s first for the intended task", (query, id) => {
    expect(ids(query)[0]).toBe(id);
  });

  it("returns both hosts before partial matches for the shared Flag overflow title", () => {
    expect(ids("flag overflow").slice(0, 2).sort()).toEqual(["deckcraft", "presenton"]);
  });

  it("finds each local and guest mod once on its own host by ID", () => {
    const rows = [
      ...localWebModListings,
      ...nativeToolListings,
      ...Object.entries(GUEST_STARTER_APPS).map(([id, appId]) => ({
        appId,
        id,
        name: guestModListings[id as keyof typeof guestModListings].name,
      })),
    ];
    for (const { appId, id, name } of rows) {
      const app = storeSearchCatalog.find((entry) => entry.id === appId);
      const key = appId + ":" + id;
      expect(
        app?.mods.filter((mod) => mod.id === id),
        key,
      ).toEqual([expect.objectContaining({ title: name })]);
      expect(ids(key)[0], key).toBe(appId);
    }
  });

  it("names the app and mods an approval is about, with the exact call behind it", () => {
    const patches = editorSourceById("photocraft")!.additionalReviewedPatches!;
    const darkroom = `photocraft:${patches.find(({ name }) => name === "Darkroom Layout")!.sha256}`;
    const install = { app: "photocraft", mods: [darkroom] };
    const summary = (tool: string, input: unknown) =>
      splitApprovalSummaryDetail(describeStoreCall(tool, input))?.summary;
    expect(describeStoreCall("app_install_mod", install)).toBe(
      `Install Darkroom Layout in PhotoCraft\n\n${JSON.stringify(install)}`,
    );
    expect(summary("app_install_mod", { ...install, mods: [darkroom, "photocraft:gone"] })).toBe(
      "Install Darkroom Layout and 1 other mod in PhotoCraft",
    );
    expect(summary("agent_native_app_get", { app: "photocraft", action: "get" })).toBe(
      "Install PhotoCraft",
    );
    expect(describeStoreCall("app_remove_mod", install)).toBe(
      `Remove Darkroom Layout from PhotoCraft\n\n${JSON.stringify(install)}`,
    );
    expect(summary("agent_native_app_open", { app: "photocraft" })).toBe("Open PhotoCraft");
    expect(summary("agent_native_app_open", { app: "photocraft", type: "New words" })).toBe(
      "agent_native_app_open",
    );
    expect(summary("app_remove_mod", { ...install, force: true })).toBe("app_remove_mod");
  });

  it("ranks every eligible full name first and never expands the selected category", () => {
    for (const app of searchStoreApps(undefined, undefined)) {
      expect(ids(app.name)[0]).toBe(app.id);
    }
    const owners = new Map<string, Set<string>>();
    for (const app of storeSearchCatalog) {
      for (const { title } of app.mods) {
        const idsForTitle = owners.get(title) ?? new Set<string>();
        idsForTitle.add(app.id);
        owners.set(title, idsForTitle);
      }
    }
    for (const [name, matches] of owners) {
      expect(new Set(ids(name).slice(0, matches.size)), name).toEqual(matches);
    }
    expect(searchStoreApps("photoshop", "drawing")).toEqual([]);
    expect(ids("ad blocker")[0]).toBe("brave");
    expect(ids("split screen web browser")[0]).toBe("zen");
    expect(ids("git gui")).toEqual([]);
    expect(ids("important mail")[0]).toBe("mail-2");
  });

  it("ranks eligible third-party intents without matching excluded workspace apps", () => {
    expect(ids("visual studio code")[0]).toBe("code-server");
    expect(ids("inspector")[0]).toBe("chrome-devtools");
    expect(ids("ui workshop")[0]).toBe("storybook");
    expect(ids("finder")[0]).toBe("rustyfiles");
    expect(ids("pixelmator")[0]).toBe("compositor");
    expect(ids("xcode")[0]).toBe("codeedit");
    expect(ids("vim")[0]).toBe("lapce");
    expect(ids("terminal emulator")[0]).toBe("ghostty");
    expect(ids("folder sync")[0]).toBe("syncthing");
    expect(ids("ai image generator")[0]).toBe("comfyui");
    for (const query of [
      "forms",
      "survey",
      "slack",
      "meeting notes",
      "notion",
      "make slides",
      "decks",
    ]) {
      const matches = ids(query);
      for (const hidden of [
        "forms-2",
        "slack-2",
        "meeting-notes-2",
        "content-2",
        "decks-2",
        "slides",
      ]) {
        expect(matches).not.toContain(hidden);
      }
    }
  });

  it("finds apps by the task, not just the name", () => {
    expect(names("edit a PSD")[0]).toBe("PhotoCraft");
    expect(names("draw a diagram")).toContain("Excalidraw");
    expect(names("Word")[0]).toBe("WordCraft");
    expect(names("query sql database")).toContain("DBeaver");
    expect(names("sync gmail")).toContain("Agent-Native Mail");
    expect(names("edit excel spreadsheet")[0]).toBe("GridCraft");
  });

  it.each([
    ["Cursor mode", "zed"],
    ["Compare syntax", "zed"],
    ["Compare results", "dbeaver"],
    ["Copy Mermaid", "dbeaver"],
    ["Export Markdown", "appflowy"],
    ["AppFlowy Agent mentions", "appflowy"],
  ])("offers the Store mod %s on its own app", (query, id) => {
    expect(ids(query)[0]).toBe(id);
  });

  it.each([
    ["Fig Craft", "figcraft"],
    ["Photo Craft", "photocraft"],
    ["Open Pencil", "openpencil"],
    ["Open Web UI", "open-webui"],
    ["Zen Browser", "zen"],
    ["Mermaid Live Editor", "mermaid"],
    ["Super Productivity", "super-productivity"],
    ["excaldiraw", "excalidraw"],
  ])("finds %s despite spacing or a slip of the fingers", (query, id) => {
    expect(ids(query)[0]).toBe(id);
  });

  it("finds every Store app when its name is written with its spaces removed or added", () => {
    const strip = (name: string) => name.replace(/[\s-]+/g, "");
    const split = (name: string) => name.replace(/([a-z])([A-Z])/g, "$1 $2");
    for (const { id, name } of storeSearchCatalog) {
      for (const variant of [strip(name), split(name)])
        expect(ids(variant), `${name} written as "${variant}"`).toContain(id);
    }
  });

  it("returns reviewed mods and honors the category filter", () => {
    const [excalidraw] = searchStoreApps("excalidraw", undefined);
    expect(excalidraw?.mods.join()).not.toContain("Fixed Dark Mode");
    expect(excalidraw?.mods.join()).toContain("Code window");
    expect(excalidraw?.mods.join()).toContain("Present frames");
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
      "immich",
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
    for (const alias of [
      "VS Code",
      "vscode",
      "VS Code OSS",
      "VS Code (OSS)",
      "Visual Studio Code",
      "Code OSS",
      "VS Code (Open Source)",
    ]) {
      const [first] = searchStoreApps(alias, undefined);
      expect(first?.id, alias).toBe("code-server");
      expect(first?.name, alias).toBe("VS Code (OSS)");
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
    expect(searchStoreApps("musescore", undefined)[0]?.mods.join()).toContain("Find parallels");
    expect(searchStoreApps("musescore", undefined)[0]?.mods.join()).toContain("Check page turns");
    expect(searchStoreApps("helio", undefined)[0]?.mods.join()).toContain("Custom scale");
    expect(searchStoreApps("audacity", undefined)[0]?.mods.join()).toContain("Detect plosives");
    expect(searchStoreApps("audacity", undefined)[0]?.mods.join()).toContain("Tame sibilance");
    expect(ids("de-esser")[0]).toBe("audacity");
    expect(ids("label microphone thumps")[0]).toBe("audacity");
    expect(searchStoreApps("opendaw", undefined)[0]?.mods.join()).toContain("Strip silence");
    expect(ids("ynab")[0]).toBe("actual-budget");
    expect(searchStoreApps("actual budget", undefined)[0]?.mods.join()).toContain("Check balances");
    expect(ids("find possible duplicates")[0]).toBe("actual-budget");
    expect(ids("pireel")[0]).toBe("pireel");
    expect(ids("import srt")[0]).toBe("pireel");
    expect(searchStoreApps("pireel", undefined)[0]?.mods.join()).toContain("Import captions");
    expect(searchStoreApps("pireel", undefined)[0]?.mods.join()).toContain("Find and replace");
    expect(names("vertical tabs browser")).toContain("Zen Browser");
    expect(names("block trackers browser")).toContain("Brave Browser");
    for (const [id, active, retired] of [
      ["zen", "Snooze tabs", "Compact sidebar"],
      ["brave", "Compare selected tabs", "Vertical tabs"],
      ["zed", "Ask from Zed", "Focused editor defaults"],
      ["ghostty", "Toggle tabs", "macOS comfort"],
      ["lapce", "Review changes", "Vim controls"],
      ["codeedit", "Review changes", "Option as Meta"],
      ["compositor", "Compare edits", "Match Mac appearance"],
      ["rustyfiles", "Compare folders", "Solid windows"],
    ] as const) {
      const offers = searchStoreApps(id, undefined)[0]?.mods.join();
      expect(offers, id).toContain(active);
      expect(offers, id).not.toContain(retired);
    }
    expect(searchStoreApps("univer", undefined)[0]?.mods.join()).toContain("Formula Helper");
    expect(searchStoreApps("Google Photos", "Photography")[0]).toMatchObject({
      id: "immich",
      mods: [
        expect.stringContaining("Library shortcuts"),
        expect.stringContaining("Selection focus"),
        expect.stringContaining("Blur thumbnails"),
        expect.stringContaining("Rank sharpness"),
        expect.stringContaining("Compare details"),
      ],
    });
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
      "dispatch",
      "mixxx",
      "mailspring",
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
    expect(names("t3")[0]).toBe("T3 Code");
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
        importHint: "Import from GitHub in Apps & Mods: acme/notes",
      },
    ]);
  });

  it("keeps native-app source mods out of chat search while keeping their other mods", () => {
    for (const appId of ["zed", "ghostty", "vscode"]) {
      const entry = storeSearchCatalog.find((app) => app.id === appId);
      const sourceModTitles = Object.values(sourcePackages)
        .filter(({ manifest }) => manifest.app === appId && manifest.kind === "source")
        .map(({ manifest }) => manifest.title);
      expect(sourceModTitles.length).toBeGreaterThan(0);
      for (const title of sourceModTitles) {
        expect(
          desktopSourcePackages.some(
            ({ manifest }) => manifest.app === appId && manifest.title === title,
          ),
          `desktopSourcePackages must exclude ${appId}: ${title}`,
        ).toBe(false);
        expect(entry?.mods.map((mod) => mod.title) ?? [], `${appId}: ${title}`).not.toContain(
          title,
        );
      }
    }
    // Non-source (preset / native tool) mods for Zed and Ghostty stay searchable.
    expect(storeSearchCatalog.find((app) => app.id === "zed")?.mods.map((m) => m.title)).toContain(
      "Cursor mode",
    );
    expect(
      storeSearchCatalog.find((app) => app.id === "ghostty")?.mods.map((m) => m.title).length,
    ).toBeGreaterThan(0);
  });

  it("rejects when GitHub is unreachable so no match is never confused with a failed search", async () => {
    const down = (async () =>
      new Response("rate limited", { status: 403 })) as unknown as typeof fetch;
    await expect(searchGitHubApps("notes", down, 1_765_000_000_000)).rejects.toThrow("403");
  });
});
