import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { checkStoreCatalog, validateAssets } from "./export-store-catalog.ts";

interface CatalogSnapshot {
  schemaVersion: number;
  apps: Array<{ id: string; categoryId: string }>;
  categories: Array<{ id: string; appIds: string[] }>;
  mods: Array<{ id: string; appId: string; icon?: string }>;
  counts: { apps: number; categories: number; mods: number };
}

const parseCatalog = (json: string) => JSON.parse(json) as CatalogSnapshot;
const stringify = (value: Parameters<typeof checkStoreCatalog>[2]) =>
  JSON.stringify(value, null, 2) + "\n";

const run = Effect.fn("test.storeCatalog.run")(function* (cwd: string) {
  const path = yield* Path.Path;
  const script = path.join(import.meta.dirname, "export-store-catalog.ts");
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
      const pdfOrder = "agent-native/mods/figcraft/figcraft-pdf-page-order/assets";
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
          promo: "agent-native/mods/photocraft/photocraft-history/assets/promo.png",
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
        "compositor-compare-edits",
        "helio-arpeggio-patterns",
        "lapce-review-changes",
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
    }),
  );

  it.effect("identifies missing apps and categories without changing the snapshot", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "store-catalog-check-" });
      const file = path.join(dir, "catalog.json");
      const expected = {
        apps: [{ id: "zen" }],
        categories: [{ id: "utilities" }],
        mods: [],
      };
      const json = stringify(expected);
      yield* fs.writeFileString(file, json);
      yield* checkStoreCatalog(file, json, expected);

      const stale = stringify({ ...expected, apps: [], categories: [] });
      yield* fs.writeFileString(file, stale);
      const failure = yield* Effect.flip(checkStoreCatalog(file, json, expected));
      expect(failure.message).toContain("Missing apps: zen");
      expect(failure.message).toContain("Missing categories: utilities");
      expect(yield* fs.readFileString(file)).toBe(stale);
    }),
  );

  it.effect("rejects missing or non-file artwork", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "store-assets-" });
      yield* fs.writeFileString(path.join(dir, "icon.svg"), "<svg/>");
      yield* fs.makeDirectory(path.join(dir, "screenshots"));
      const failure = yield* Effect.flip(
        validateAssets(dir, ["icon.svg", "missing.webp", "screenshots"]),
      );
      expect(failure.message).toBe("Broken Store asset paths:\nmissing.webp\nscreenshots");
    }),
  );
});
