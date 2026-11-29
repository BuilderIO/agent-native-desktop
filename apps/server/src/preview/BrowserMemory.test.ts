import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as BrowserMemory from "./BrowserMemory.ts";

const layerWith = (aiBrowserMemoryEnabled: boolean) =>
  BrowserMemory.layer.pipe(
    Layer.provide(ServerSettings.layerTest({ aiBrowserMemoryEnabled })),
    Layer.provideMerge(SqlitePersistence.layerMemory),
  );

it.effect("keeps nothing while memory is off, and says it kept nothing", () =>
  Effect.gen(function* () {
    const memory = yield* BrowserMemory.BrowserMemory;
    const result = yield* memory.record({ url: "https://example.com/a", title: "A" });
    assert.deepStrictEqual(result, { stored: false });
    const listed = yield* memory.list({});
    assert.strictEqual(listed.enabled, false);
    assert.strictEqual(listed.total, 0);
  }).pipe(Effect.provide(layerWith(false))),
);

it.effect("keeps a title and address without the query, and counts repeat visits", () =>
  Effect.gen(function* () {
    const memory = yield* BrowserMemory.BrowserMemory;
    yield* memory.record({ url: "https://www.example.com/docs?token=abc#top", title: "Docs" });
    yield* memory.record({ url: "https://www.example.com/docs?token=def", title: "" });
    const { entries, enabled } = yield* memory.list({});
    assert.strictEqual(enabled, true);
    assert.strictEqual(entries.length, 1);
    assert.strictEqual(entries[0]?.url, "https://www.example.com/docs");
    assert.strictEqual(entries[0]?.title, "Docs");
    assert.strictEqual(entries[0]?.visitCount, 2);
  }).pipe(Effect.provide(layerWith(true))),
);

it.effect("keeps nothing for pages on this machine or that are not websites", () =>
  Effect.gen(function* () {
    const memory = yield* BrowserMemory.BrowserMemory;
    for (const url of ["http://localhost:3000/", "http://192.168.1.2/", "about:blank"]) {
      assert.deepStrictEqual(yield* memory.record({ url, title: "x" }), { stored: false });
    }
    assert.strictEqual((yield* memory.list({})).total, 0);
  }).pipe(Effect.provide(layerWith(true))),
);

it.effect("finds pages by every word, newest first, and forgets one or all", () =>
  Effect.gen(function* () {
    const memory = yield* BrowserMemory.BrowserMemory;
    yield* memory.record({ url: "https://news.example.com/pasta", title: "Best pasta recipes" });
    yield* memory.record({ url: "https://news.example.com/bread", title: "Sourdough bread" });
    yield* memory.record({ url: "https://other.example.org/pasta", title: "Pasta 100% good" });
    const found = yield* memory.list({ query: "pasta recipes" });
    assert.deepStrictEqual(
      found.entries.map((entry) => entry.title),
      ["Best pasta recipes"],
    );
    // A percent sign in a query is text, not a wildcard.
    assert.strictEqual((yield* memory.list({ query: "100%" })).entries.length, 1);
    assert.strictEqual((yield* memory.list({ query: "%" })).entries.length, 1);
    const [first] = (yield* memory.list({})).entries;
    assert.deepStrictEqual(yield* memory.remove(first!.id), { removed: 1 });
    assert.strictEqual((yield* memory.list({})).total, 2);
    assert.deepStrictEqual(yield* memory.clear, { removed: 2 });
    assert.strictEqual((yield* memory.list({})).total, 0);
  }).pipe(Effect.provide(layerWith(true))),
);

it.effect("still lists what was kept after memory is turned off", () =>
  Effect.gen(function* () {
    const memory = yield* BrowserMemory.BrowserMemory;
    yield* memory.record({ url: "https://example.com/a", title: "A" });
    const settings = yield* ServerSettings.ServerSettingsService;
    yield* settings.updateSettings({ aiBrowserMemoryEnabled: false });
    const listed = yield* memory.list({});
    assert.strictEqual(listed.enabled, false);
    assert.strictEqual(listed.entries.length, 1);
    assert.deepStrictEqual(yield* memory.record({ url: "https://example.com/b", title: "B" }), {
      stored: false,
    });
  }).pipe(
    Effect.provide(
      BrowserMemory.layer.pipe(
        Layer.provideMerge(ServerSettings.layerTest({ aiBrowserMemoryEnabled: true })),
        Layer.provideMerge(SqlitePersistence.layerMemory),
      ),
    ),
  ),
);
