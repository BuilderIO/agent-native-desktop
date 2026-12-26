import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import sharp from "sharp";

import { storeSearchCatalog } from "../apps/server/src/agentNativeApps/storeSearch.ts";

interface CatalogSnapshot {
  schemaVersion: number;
  apps: Array<{ id: string; categoryId: string; storeListed: boolean }>;
  categories: Array<{ id: string; appIds: string[] }>;
  mods: Array<{ id: string; appId: string; name: string; icon?: string }>;
  counts: { apps: number; categories: number; mods: number };
}

const parseCatalog = (json: string) => JSON.parse(json) as CatalogSnapshot;
const normalize = (title: string) => title.toLowerCase().replace(/[^a-z0-9]/g, "");

const run = Effect.fn("test.storeCatalog.run")(function* (cwd: string) {
  const path = yield* Path.Path;
  const script = path.join(import.meta.dirname, "../apps/desktop/scripts/export-store-catalog.ts");
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(ChildProcess.make("node", ["--no-warnings", script], { cwd }));
  return yield* Effect.all(
    {
      stdout: child.stdout.pipe(Stream.decodeText(), Stream.mkString),
      stderr: child.stderr.pipe(Stream.decodeText(), Stream.mkString),
      code: child.exitCode,
    },
    { concurrency: "unbounded" },
  );
}, Effect.scoped);

it.layer(NodeServices.layer)("Desktop Store catalog", (it) => {
  it.effect("keeps the VS Code (OSS) launcher icons in sync with the Store", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const apps = path.join(import.meta.dirname, "../apps");
      const svg = yield* fs.readFile(
        path.join(apps, "web/src/components/launcher/icons/hosted/code-server.svg"),
      );
      // Update after copying the master: shasum -a 256 packages/docs/public/store-preview/icons/code-server.svg
      const digest = yield* Effect.promise(() =>
        crypto.subtle.digest("SHA-256", new Uint8Array(svg)),
      );
      expect(Buffer.from(digest).toString("hex")).toBe(
        "21caaa29fd482f53e19d75dd997fbd67c8d8b1da5ef53d3889f6a0fa797914c5",
      );

      const png = path.join(apps, "mobile/assets/launcher/code-server.png");
      const expected = yield* Effect.promise(() =>
        sharp(svg).resize(256, 256).ensureAlpha().raw().toBuffer(),
      );
      const { data, info } = yield* Effect.promise(() =>
        sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
      );
      expect(info).toMatchObject({ width: 256, height: 256, channels: 4 });
      // SVG rasterizers can round a channel up or down by one.
      expect(
        data.findIndex((value, i) => Math.abs(value - expected[i]!) > 1),
        "First mismatched mobile RGBA byte",
      ).toBe(-1);
    }),
  );

  it.effect("exports the Desktop registries as sorted JSON from outside the repo", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "store-catalog-" });
      const printed = yield* run(dir);
      expect(printed.code, printed.stderr).toBe(0);
      expect(printed.stderr).toBe("");

      const catalog = parseCatalog(printed.stdout);
      expect(catalog.schemaVersion).toBe(1);
      expect(catalog.counts).toMatchObject({
        apps: catalog.apps.length,
        categories: catalog.categories.length,
        mods: catalog.mods.length,
      });
      expect(catalog.mods.filter((mod) => !mod.icon).map((mod) => mod.id)).toEqual([]);
      expect(new Set(catalog.mods.map((mod) => mod.icon)).size).toBe(catalog.mods.length);
      for (const entries of [catalog.apps, catalog.categories, catalog.mods]) {
        const ids = entries.map(({ id }) => id);
        expect(ids).toEqual([...new Set(ids)].sort());
      }

      expect(catalog.apps).toContainEqual(
        expect.objectContaining({
          id: "figcraft",
          storeListed: true,
          categoryId: "creative",
          commercialAlternatives: ["Figma"],
          icon: expect.stringMatching(/\/figcraft\.png$/),
          screenshots: expect.arrayContaining([expect.stringMatching(/\/figcraft-\d\.webp$/)]),
        }),
      );
      const pdfOrder = "agent-native/upstream/mods/figcraft/figcraft-pdf-page-order/assets";
      expect(catalog.mods).toContainEqual(
        expect.objectContaining({
          id: "figcraft-pdf-page-order",
          appId: "figcraft",
          name: "PDF page order",
          icon: `${pdfOrder}/icon.svg`,
          screenshots: [`${pdfOrder}/preview-1.webp`, `${pdfOrder}/preview-2.webp`],
          promo: `${pdfOrder}/preview-1.webp`,
        }),
      );
      expect(catalog.apps).toContainEqual(
        expect.objectContaining({
          id: "zen",
          storeListed: true,
          categoryId: "utilities",
          commercialAlternatives: ["Arc", "Chrome"],
        }),
      );
      expect(catalog.mods).toContainEqual(
        expect.objectContaining({
          id: "photocraft-history",
          appId: "photocraft",
          promo: "agent-native/upstream/mods/photocraft/photocraft-history/assets/preview-1.webp",
        }),
      );
      expect(catalog.mods.map(({ id }) => id)).toContain("photocraft-separate-texture");
      expect(catalog.apps).toContainEqual(
        expect.objectContaining({ id: "audacity", storeListed: true }),
      );
      expect(catalog.mods.filter(({ appId }) => appId === "audacity").map(({ id }) => id)).toEqual([
        "audacity-detect-plosives",
        "audacity-tame-sibilance",
      ]);
      expect(catalog.apps).toContainEqual(
        expect.objectContaining({ id: "musescore", storeListed: true }),
      );
      expect(catalog.mods.filter(({ appId }) => appId === "musescore").map(({ id }) => id)).toEqual(
        ["musescore-check-page-turns", "musescore-find-parallels"],
      );
      expect(catalog.mods).toContainEqual(
        expect.objectContaining({
          id: "zen-agent-split-view",
          appId: "zen",
          featured: {
            image: expect.stringMatching(/\/zen-agent-split-view-1\.webp$/),
            search: "agent split view",
          },
        }),
      );
      expect(catalog.apps).toContainEqual(
        expect.objectContaining({ id: "immich", storeListed: true }),
      );
      expect(catalog.mods).toContainEqual(
        expect.objectContaining({
          id: "figcraft-classic",
          publicSlug: "figcraft-classic-tools",
          directLink: true,
        }),
      );
      for (const id of [
        "codeedit-review-changes",
        "drawio-loose-connectors",
        "drawio-compare-revisions",
        "compositor-compare-edits",
        "helio-arpeggio-patterns",
        "lapce-review-changes",
        "bruno-check-import",
        "bruno-compare-environments",
        "rustyfiles-compare-folders",
      ]) {
        expect(catalog.mods).toContainEqual(
          expect.objectContaining({
            id,
            publicSlug: id,
            directLink: false,
            screenshots: expect.arrayContaining([expect.stringMatching(/\.webp$/)]),
          }),
        );
      }
      expect(catalog.mods.some((mod) => mod.appId === "mixxx")).toBe(false);
      const modIds = catalog.mods.map(({ id }) => id);
      expect(modIds).toEqual(
        expect.arrayContaining([
          "zen-ask-my-tabs",
          "zen-tab-cleanup",
          "zen-website-redesign",
          "zen-snooze-tabs",
          "zen-link-scrolling",
          "zen-smart-history",
          "brave-ask-my-tabs",
          "compositor-compare-edits",
          "rustyfiles-compare-folders",
          "codeedit-review-changes",
          "lapce-review-changes",
          "chrome-devtools-responsive-bar",
          "storybook-viewport-bar",
          "code-server-route-comments",
          "syncthing-test-ignores",
        ]),
      );
      for (const retired of [
        "figcraft-explode-layers",
        "zen-little-browser",
        "zen-command-center",
        "brave-command-center",
        "compositor-follow-system",
        "rustyfiles-adaptive-layout",
        "lapce-focused-defaults",
        "codeedit-focused-defaults",
      ]) {
        expect(modIds).not.toContain(retired);
      }
      expect(catalog.mods).toContainEqual(
        expect.objectContaining({
          id: "mail-priority-inbox",
          appId: "mail-2",
          publicAppSlug: "mail",
        }),
      );
      // Check the agent against the same real CLI output, including mods with duplicate names.
      const offeredApps = new Map(storeSearchCatalog.map((app) => [app.id, app]));
      const listed = catalog.apps.filter((app) => app.storeListed);
      expect(listed.length).toBeGreaterThan(60);
      expect(listed.filter((app) => !offeredApps.has(app.id)).map((app) => app.id)).toEqual([]);

      const parents = new Set(listed.map((app) => app.id));
      const missing = catalog.mods
        .filter((mod) => parents.has(mod.appId))
        .filter(
          (mod) =>
            !offeredApps
              .get(mod.appId)
              ?.mods.some((offered) => normalize(offered.title) === normalize(mod.name)),
        )
        .map((mod) => `${mod.appId}: ${mod.name}`);
      expect(missing).toEqual([]);
    }),
  );
});
