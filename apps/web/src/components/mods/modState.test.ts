import { expect, it, vi } from "vite-plus/test";

import {
  activeStarterModsByApp,
  changeModStatus,
  discoverMods,
  allowsRemoteActivation,
  modStatus,
} from "./modState";

vi.mock("../onboarding/starterCatalog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../onboarding/starterCatalog")>()),
  STARTER_MODS: (await import("./catalog.test-fixtures")).FIXTURE_MODS,
}));

it("moves a mod between installed, paused, and available without affecting other selections", () => {
  const id = "docs-editorial-seo";
  const starting = {
    enabledStarterMods: ["mail-priority-inbox"],
    pausedStarterMods: [],
  };
  const installed = changeModStatus(starting, id, "installed");
  expect(modStatus(installed, id)).toBe("installed");

  const paused = changeModStatus(installed, id, "paused");
  expect(modStatus(paused, id)).toBe("paused");
  expect(paused.enabledStarterMods).toEqual(starting.enabledStarterMods);

  const resumed = changeModStatus(paused, id, "installed");
  expect(resumed).toEqual(installed);
  expect(changeModStatus(resumed, id, "available")).toEqual(starting);
  expect(changeModStatus(paused, id, "available")).toEqual(starting);
});

it("shows only catalog entries for the selected app, without the onboarding fallback", () => {
  expect(discoverMods("content-2").map((mod) => mod.id)).toEqual([
    "docs-editorial-seo",
    "content-undo-one-change",
  ]);
  expect(discoverMods("mail-2").map((mod) => mod.id)).toEqual(["mail-triage-lanes"]);
  expect(discoverMods("all")).toContainEqual(discoverMods("content-2")[0]);
});

it("sends each app its own enabled mods and clears paused mods", () => {
  const enabledStarterMods = [
    "docs-editorial-seo",
    "mail-triage-lanes",
    "content-undo-one-change",
    "mail-priority-inbox",
  ];
  expect(activeStarterModsByApp({ enabledStarterMods, pausedStarterMods: [] })).toEqual({
    "content-2": ["docs-editorial-seo", "content-undo-one-change"],
    "mail-2": ["mail-triage-lanes"],
  });
  expect(
    activeStarterModsByApp({
      enabledStarterMods,
      pausedStarterMods: ["docs-editorial-seo", "mail-triage-lanes"],
    }),
  ).toEqual({
    "content-2": ["content-undo-one-change"],
    "mail-2": [],
  });
});

it("routes Assistant Mentions to Docs and Team Chat only after local opt-in, and clears both on pause", () => {
  const id = "local-assistant-mentions";
  const catalog = [{ ...discoverMods("all")[0]!, id, appCatalogId: "dispatch" }];
  const empty = { enabledStarterMods: [], pausedStarterMods: [] };
  expect(allowsRemoteActivation(empty, id)).toBe(false);
  expect(allowsRemoteActivation(empty, "mail-priority-inbox")).toBe(true);
  const installed = changeModStatus(empty, id, "installed");
  expect(allowsRemoteActivation(installed, id)).toBe(true);
  expect(activeStarterModsByApp(installed, catalog)).toEqual({
    "content-2": [id],
    "slack-2": [id],
  });
  const paused = changeModStatus(installed, id, "paused");
  expect(allowsRemoteActivation(paused, id)).toBe(false);
  expect(activeStarterModsByApp(paused, catalog)).toEqual({ "content-2": [], "slack-2": [] });
});
