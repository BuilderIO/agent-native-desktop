import { describe, expect, it } from "vite-plus/test";

import { createStoreSearch } from "./storeSearch.ts";

const catalog = [
  { id: "figcraft", name: "FigCraft", text: "figcraft design editor", mods: ["Merge shades"] },
  { id: "openpencil", name: "OpenPencil", text: "openpencil design canvas", mods: [] },
  { id: "open-webui", name: "Open WebUI", text: "open-webui chat models", mods: [] },
  { id: "zen", name: "Zen Browser", text: "zen browser workspaces", mods: [] },
  { id: "sketchboard", name: "Sketchboard", text: "sketchboard whiteboard sketch", mods: [] },
  {
    id: "chartmaker",
    name: "Chartmaker Live Editor",
    text: "chartmaker flowchart diagrams",
    mods: [],
  },
  { id: "photocraft", name: "PhotoCraft", text: "photocraft photo editor", mods: [] },
  { id: "codeedit", name: "CodeEdit", text: "codeedit swift editor", mods: [] },
  { id: "opencode", name: "OpenCode", text: "opencode agent for local projects", mods: [] },
];

const search = createStoreSearch(catalog, ({ id, name, text, mods }) => ({ id, name, text, mods }));
const ids = (query: string) => search(query).map((app) => app.id);

describe("store search names written with different spacing", () => {
  it.each([
    ["Fig Craft", "figcraft"],
    ["fig craft", "figcraft"],
    ["Open Pencil", "openpencil"],
    ["Photo Craft", "photocraft"],
    ["OpenWebUI", "open-webui"],
    ["Open Web UI", "open-webui"],
    ["ZenBrowser", "zen"],
    ["ChartmakerLiveEditor", "chartmaker"],
    ["Code Edit", "codeedit"],
    ["Open Code", "opencode"],
  ])("finds %s first", (query, id) => {
    expect(ids(query)[0]).toBe(id);
  });

  it("finds a name that is only part of the request", () => {
    expect(ids("I want to use open pencil for a poster")[0]).toBe("openpencil");
  });

  it("keeps matching the words the person typed when no joined name exists", () => {
    expect(ids("zen browser")[0]).toBe("zen");
    expect(ids("flowchart")[0]).toBe("chartmaker");
    expect(ids("quantum chemistry lab")).toEqual([]);
  });
});

describe("store search typos", () => {
  it.each([
    ["sketchbaord", "sketchboard"],
    ["sketchbord", "sketchboard"],
    ["sketchboards", "sketchboard"],
    ["photcraft", "photocraft"],
    ["chartmkaer", "chartmaker"],
    ["flowchrat", "chartmaker"],
    ["whiteobard", "sketchboard"],
  ])("finds %s", (query, id) => {
    expect(ids(query)[0]).toBe(id);
  });

  it("does not turn an unrelated short word into a match", () => {
    expect(ids("brave")).toEqual([]);
    expect(ids("slide")).toEqual([]);
  });
});

describe("finding a mod by the problem it solves", () => {
  const mods = [
    { modFor: "audacity", name: "Detect plosives", text: "Label pops in a recording" },
    { modFor: "audacity", name: "Tame sibilance", text: "Soften harsh sounds" },
    { modFor: "pireel", name: "Find and replace", text: "Correct a name across captions" },
    { modFor: "excalidraw", name: "Fixed Dark Mode", text: "Keep ink and photo colors true" },
    { modFor: "univer", name: "Unpivot columns", text: "Month columns into rows" },
    { modFor: "pireel", name: "Import captions", text: "Import subtitles" },
  ];
  const find = createStoreSearch(mods, (row) => row);
  it.each([
    ["mic pop finder", "Detect plosives"],
    ["fix my subtitle typos", "Find and replace"],
    ["make the canvas easier on my eyes at night", "Fixed Dark Mode"],
  ])("returns the existing listing for %s", (query, title) => {
    expect(find(query).map((m) => m.name)).toEqual([title]);
  });
  it.each([
    "translate my subtitles to German",
    "export captions as SRT",
    "create a pivot table",
    "remove background noise",
    "quantum chemistry lab",
  ])("leaves %s empty", (query) => {
    expect(find(query)).toEqual([]);
  });
  it("never adds an unavailable mod or replaces an exact match", () => {
    const direct = { modFor: "another", name: "Mic pop finder", text: "" };
    expect(createStoreSearch([...mods, direct], (row) => row)("mic pop finder")).toEqual([direct]);
    expect(createStoreSearch(mods.slice(1), (row) => row)("mic pop finder")).toEqual([]);
  });
});
