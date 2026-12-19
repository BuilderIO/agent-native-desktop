import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { storeSearchCatalog } from "./storeSearch.ts";

// The Desktop Store builds its listings from the web launcher's registries. `store_find_apps`
// answers from its own catalog, so a mod added to the Store but not copied here can be installed
// by hand and found by no model.
interface Exported {
  apps: Array<{ id: string; name: string; storeListed: boolean }>;
  mods: Array<{ id: string; appId: string; name: string }>;
}

const normalize = (title: string) => title.toLowerCase().replace(/[^a-z0-9]/g, "");

const exportStore = Effect.fn("test.storeCatalogDrift.export")(function* () {
  const path = yield* Path.Path;
  const script = path.join(import.meta.dirname, "../../../desktop/scripts/export-store-catalog.ts");
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(
    ChildProcess.make("node", ["--no-warnings", script], { cwd: path.dirname(script) }),
  );
  const [stdout, code] = yield* Effect.all(
    [child.stdout.pipe(Stream.decodeText(), Stream.mkString), child.exitCode],
    { concurrency: "unbounded" },
  );
  expect(code).toBe(0);
  return JSON.parse(stdout) as Exported;
}, Effect.scoped);

it.layer(NodeServices.layer)("store_find_apps catalog", (it) => {
  it.effect("offers every Store app and mod that the Store lists", () =>
    Effect.gen(function* () {
      const store = yield* exportStore();
      const catalog = new Map(storeSearchCatalog.map((app) => [app.id, app]));
      const listed = store.apps.filter((app) => app.storeListed);
      expect(listed.length).toBeGreaterThan(60);
      expect(listed.filter((app) => !catalog.has(app.id)).map((app) => app.id)).toEqual([]);

      const parents = new Set(listed.map((app) => app.id));
      const missing = store.mods
        .filter((mod) => parents.has(mod.appId))
        .filter(
          (mod) =>
            !catalog
              .get(mod.appId)
              ?.mods.some((offered) => normalize(offered.title) === normalize(mod.name)),
        )
        .map((mod) => `${mod.appId}: ${mod.name}`);
      expect(missing).toEqual([]);
    }),
  );
});
