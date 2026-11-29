import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { makeHermesToolsets } from "./hermes.ts";

// A stand-in for `hermes config get|set`: the saved value lives in saved.txt, and the marker
// files `broken-get` and `broken-set` make that command fail the way a different Hermes might.
const fakeHermes = (dir: string) => `#!${process.execPath}
const fs = require("node:fs");
const at = (name) => ${JSON.stringify(dir)} + "/" + name;
const [, , command, action, key, value] = process.argv;
if (command !== "config") process.exit(2);
if (action === "get") {
  if (fs.existsSync(at("broken-get"))) { console.error("boom"); process.exit(7); }
  if (!fs.existsSync(at("saved.txt"))) { console.log("Config key not set: " + key); process.exit(1); }
  console.log(fs.readFileSync(at("saved.txt"), "utf8"));
  process.exit(0);
}
if (action === "set") {
  if (fs.existsSync(at("broken-set"))) { console.error("read-only config"); process.exit(1); }
  fs.writeFileSync(at("saved.txt"), "- " + value);
  process.exit(0);
}
process.exit(2);
`;

const withFakeHermes = <A, E>(
  files: Readonly<Record<string, string>>,
  run: (hermes: string, saved: string) => Effect.Effect<A, E, FileSystem.FileSystem>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "hermes-toolsets-" });
    const hermes = path.join(dir, "hermes");
    yield* fs.writeFileString(hermes, fakeHermes(dir), { mode: 0o755 });
    for (const [name, text] of Object.entries(files)) {
      yield* fs.writeFileString(path.join(dir, name), text);
    }
    return yield* run(hermes, path.join(dir, "saved.txt"));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

const applyToolsets = (hermes: string) =>
  Effect.gen(function* () {
    const apply = yield* makeHermesToolsets;
    return yield* apply(hermes);
  }).pipe(Effect.provide(NodeServices.layer));

it.effect("gives editor mode the assistant toolsets when none were chosen", () =>
  withFakeHermes({}, (hermes, saved) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      assert.deepStrictEqual(yield* applyToolsets(hermes), { state: "applied" });
      assert.include(yield* fs.readFileString(saved), "web, memory, skills");
    }),
  ),
);

it.effect("keeps toolsets the person already saved", () =>
  withFakeHermes({ "saved.txt": "- web\n- file\n" }, (hermes, saved) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      assert.deepStrictEqual(yield* applyToolsets(hermes), { state: "kept" });
      assert.strictEqual(yield* fs.readFileString(saved), "- web\n- file\n");
    }),
  ),
);

it.effect("reports a config read it cannot trust instead of writing over it", () =>
  withFakeHermes({ "broken-get": "" }, (hermes, saved) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const outcome = yield* applyToolsets(hermes);
      assert.strictEqual(outcome.state, "unchecked");
      assert.include(outcome.state === "unchecked" ? outcome.detail : "", "boom");
      assert.isFalse(yield* fs.exists(saved));
    }),
  ),
);

it.effect("reports a config write that failed", () =>
  withFakeHermes({ "broken-set": "" }, (hermes) =>
    Effect.gen(function* () {
      const outcome = yield* applyToolsets(hermes);
      assert.strictEqual(outcome.state, "unchecked");
      assert.include(outcome.state === "unchecked" ? outcome.detail : "", "read-only config");
    }),
  ),
);
