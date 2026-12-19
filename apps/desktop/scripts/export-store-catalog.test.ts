import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { checkStoreCatalog, validateAssets } from "./export-store-catalog.ts";

const stringify = (value: Parameters<typeof checkStoreCatalog>[2]) =>
  JSON.stringify(value, null, 2) + "\n";

it.layer(NodeServices.layer)("Desktop Store catalog", (it) => {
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
