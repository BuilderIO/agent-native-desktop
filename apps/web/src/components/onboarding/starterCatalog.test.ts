import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_SELECTED_APP_IDS,
  DEFAULT_SELECTED_MOD_IDS,
  ONBOARDING_APPS,
  STARTER_MODS,
  filterStarterModsForApps,
  hasSelectedAlphaApp,
} from "./starterCatalog";

describe("starterCatalog", () => {
  it("preselects beta apps and leaves alpha apps unselected by default", () => {
    const betaIds = ONBOARDING_APPS.filter((app) => app.tier === "beta").map(
      (app) => app.catalogId,
    );
    const alphaIds = ONBOARDING_APPS.filter((app) => app.tier === "alpha").map(
      (app) => app.catalogId,
    );
    expect(DEFAULT_SELECTED_APP_IDS).toEqual(betaIds);
    expect(hasSelectedAlphaApp(new Set(DEFAULT_SELECTED_APP_IDS))).toBe(false);
    expect(hasSelectedAlphaApp(new Set([...DEFAULT_SELECTED_APP_IDS, alphaIds[0]!]))).toBe(true);
  });

  it("filters starter mods to selected apps and falls back when none match", () => {
    const docsOnly = filterStarterModsForApps(new Set(["content-2"]));
    expect(docsOnly.length).toBeGreaterThan(0);
    expect(docsOnly.every((mod) => mod.appCatalogId === "content-2")).toBe(true);

    const noModApp = filterStarterModsForApps(new Set(["calendar-2"]));
    expect(noModApp).toEqual(STARTER_MODS);
  });

  it("leaves starter mods off until selected", () => {
    expect(DEFAULT_SELECTED_MOD_IDS).toEqual([]);
  });
});
