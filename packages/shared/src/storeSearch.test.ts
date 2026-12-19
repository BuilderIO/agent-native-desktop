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
