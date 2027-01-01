import { expect, it } from "vite-plus/test";

import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";

import { bulletsFor, descriptionFor, noteFor, summaryFor } from "./storeDescriptions";
import { categorizedAppIds } from "./storeCollections";

const t3Kinds = [
  "j3-code",
  "foyer",
  "foyer-fleet",
  "foyer-activity",
  "workspace-panel",
  "image-switcher",
  "captains",
  "simple-sidebar",
  "thread-compaction",
  "browser-element-picker",
  "agent-inbox",
  "inbox",
  "sidebar",
  "rows",
  "titles",
  "stay",
  "corners",
  "scrollbar",
];

it.each(t3Kinds)("%s has a one-line summary", (kind) => {
  const summary = summaryFor(kind);
  expect(summary).toBeDefined();
  expect(summary!.length).toBeLessThanOrEqual(64);
  expect(summary!.match(/[.!?]/g)).toHaveLength(1);
  const detail = descriptionFor(kind);
  if (detail) expect(detail.length).toBeGreaterThan(summary!.length);
});

const listed = categorizedAppIds.filter((id) => bulletsFor(id));

it("puts every app in exactly one category and describes each listing", () => {
  expect(new Set(categorizedAppIds).size).toBe(categorizedAppIds.length);
  for (const app of artcraftCatalog) expect(categorizedAppIds, app.id).toContain(app.id);
  for (const id of categorizedAppIds) expect(descriptionFor(id), id).toBeDefined();
});

it("lists scannable key features for the apps in every category", () => {
  expect(listed.length).toBeGreaterThan(55);
  for (const id of listed) {
    const bullets = bulletsFor(id)!;
    expect(bullets.length, id).toBeGreaterThanOrEqual(4);
    expect(bullets.length, id).toBeLessThanOrEqual(6);
    for (const bullet of bullets) {
      expect(bullet.length, `${id}: ${bullet}`).toBeLessThanOrEqual(90);
      expect(bullet, id).not.toMatch(/[.—–]$/);
    }
  }
});

it("keeps each overview to two sentences without dashes", () => {
  for (const id of listed) {
    const about = descriptionFor(id)!;
    expect(about.match(/[.!?](?:\s|$)/g), id).toHaveLength(2);
    expect(`${about} ${bulletsFor(id)!.join(" ")} ${noteFor(id) ?? ""}`, id).not.toMatch(/[—–]/);
  }
});

it("gives mods a description only, never the app feature list", () => {
  for (const kind of t3Kinds) expect(bulletsFor(kind), kind).toBeUndefined();
});
