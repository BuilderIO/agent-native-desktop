import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { AlwaysOnError, type AlwaysOnSkillId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { makeHermesHome } from "./hermesHome.ts";

const skill = (name: string, description: string) =>
  `---\nname: ${name}\ndescription: "${description}"\n---\n\nSteps for ${name}.\n`;

/** A Hermes home with memory, one bundled skill and one the Agent learned. */
const withHermesHome = <A, E>(
  run: (
    home: Effect.Success<typeof makeHermesHome>,
    dir: string,
  ) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "hermes-home-" });
    yield* fs.makeDirectory(path.join(dir, "memories"), { recursive: true });
    yield* fs.writeFileString(path.join(dir, "memories", "MEMORY.md"), "Likes a short brief");
    yield* fs.makeDirectory(path.join(dir, "skills", "web", "bundled-one"), { recursive: true });
    yield* fs.makeDirectory(path.join(dir, "skills", "mine"), { recursive: true });
    yield* fs.writeFileString(
      path.join(dir, "skills", "web", "bundled-one", "SKILL.md"),
      skill("bundled-one", "Ships with Hermes"),
    );
    yield* fs.writeFileString(
      path.join(dir, "skills", "mine", "SKILL.md"),
      skill("mine", "Learned from chat"),
    );
    yield* fs.writeFileString(
      path.join(dir, "skills", ".bundled_manifest"),
      "bundled-one:abc123\n",
    );
    const home = yield* makeHermesHome.pipe(
      Effect.provideService(HostProcess.Environment, { HERMES_HOME: dir }),
    );
    return yield* run(home, dir);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

/** The code of the typed error an operation fails with. */
const failedWith = <A>(effect: Effect.Effect<A, AlwaysOnError>) =>
  Effect.map(Effect.flip(effect), (error) => error.code);

it.effect("reads both memory files, and a file Hermes has not written is empty", () =>
  withHermesHome((home) =>
    Effect.gen(function* () {
      const result = yield* home.memoryRead;
      assert.strictEqual(result.state, "available");
      if (result.state !== "available") return;
      const [memory, user] = result.documents;
      assert.strictEqual(memory?.text, "Likes a short brief");
      assert.strictEqual(memory?.charLimit, 2200);
      assert.strictEqual(user?.target, "user");
      assert.strictEqual(user?.text, "");
      assert.strictEqual(user?.charLimit, 1375);
    }),
  ),
);

it.effect("saves a memory edit, then refuses one made from a stale revision", () =>
  withHermesHome((home, dir) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const before = yield* home.memoryRead;
      if (before.state !== "available") return assert.fail("memory unavailable");
      const document = before.documents[0]!;
      const saved = yield* home.memoryEdit({
        target: "memory",
        text: "Likes a short brief\n§\nPrefers mornings",
        revision: document.revision,
      });
      assert.notStrictEqual(saved.revision, document.revision);
      assert.strictEqual(
        yield* fs.readFileString(path.join(dir, "memories", "MEMORY.md")),
        "Likes a short brief\n§\nPrefers mornings",
      );
      const stale = yield* failedWith(
        home.memoryEdit({ target: "memory", text: "overwrite", revision: document.revision }),
      );
      assert.strictEqual(stale, "conflict");
      assert.strictEqual(
        yield* fs.readFileString(path.join(dir, "memories", "MEMORY.md")),
        "Likes a short brief\n§\nPrefers mornings",
      );
    }),
  ),
);

it.effect("refuses memory over the limit instead of truncating it", () =>
  withHermesHome((home) =>
    Effect.gen(function* () {
      const before = yield* home.memoryRead;
      if (before.state !== "available") return assert.fail("memory unavailable");
      const exit = yield* failedWith(
        home.memoryEdit({
          target: "user",
          text: "x".repeat(1376),
          revision: before.documents[1]!.revision,
        }),
      );
      assert.strictEqual(exit, "refused");
    }),
  ),
);

it.effect("reports unreadable memory as unavailable, never as empty", () =>
  withHermesHome((home, dir) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      // A directory where the file should be cannot be read as text.
      yield* fs.remove(path.join(dir, "memories", "MEMORY.md"));
      yield* fs.makeDirectory(path.join(dir, "memories", "MEMORY.md"));
      const result = yield* home.memoryRead;
      assert.strictEqual(result.state, "unavailable");
      assert.strictEqual(result.state === "unavailable" ? result.reason : null, "unreadable");
    }),
  ),
);

it.effect("lists skills with where each came from", () =>
  withHermesHome((home) =>
    Effect.gen(function* () {
      const result = yield* home.skillList;
      assert.strictEqual(result.state, "available");
      if (result.state !== "available") return;
      assert.deepStrictEqual(
        result.skills.map((entry) => [entry.id, entry.name, entry.description, entry.source]),
        [
          ["mine", "mine", "Learned from chat", "learned"],
          ["web/bundled-one", "bundled-one", "Ships with Hermes", "bundled"],
        ],
      );
    }),
  ),
);

it.effect("edits and deletes a learned skill but only reads a bundled one", () =>
  withHermesHome((home, dir) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const mine = "mine" as AlwaysOnSkillId;
      const bundled = "web/bundled-one" as AlwaysOnSkillId;

      const read = yield* home.skillRead({ id: mine });
      const edited = yield* home.skillEdit({
        id: mine,
        text: "# Mine\nNew steps",
        revision: read.revision,
      });
      assert.strictEqual(edited.text, "# Mine\nNew steps");
      const stale = yield* failedWith(
        home.skillEdit({ id: mine, text: "again", revision: read.revision }),
      );
      assert.strictEqual(stale, "conflict");

      const bundledRead = yield* home.skillRead({ id: bundled });
      assert.include(bundledRead.text, "Steps for bundled-one");
      const editBundled = yield* failedWith(
        home.skillEdit({ id: bundled, text: "changed", revision: bundledRead.revision }),
      );
      assert.strictEqual(editBundled, "refused");
      const deleteBundled = yield* failedWith(home.skillDelete({ id: bundled }));
      assert.strictEqual(deleteBundled, "refused");

      yield* home.skillDelete({ id: mine });
      assert.isFalse(yield* fs.exists(path.join(dir, "skills", "mine")));
      assert.isTrue(yield* fs.exists(path.join(dir, "skills", ".archive", "mine", "SKILL.md")));
      const gone = yield* failedWith(home.skillRead({ id: mine }));
      assert.strictEqual(gone, "notFound");
    }),
  ),
);

it.effect("never lets a skill id leave the skills folder", () =>
  withHermesHome((home) =>
    Effect.gen(function* () {
      for (const id of ["../memories", "web/../../memories", "/etc", "a/b/c/d"]) {
        const exit = yield* failedWith(home.skillRead({ id: id as AlwaysOnSkillId }));
        assert.strictEqual(exit, "notFound", id);
      }
    }),
  ),
);

it.effect("says Hermes is absent when there is no Hermes home", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "hermes-none-" });
    const home = yield* makeHermesHome.pipe(
      Effect.provideService(HostProcess.Environment, { HERMES_HOME: path.join(dir, "missing") }),
    );
    const memory = yield* home.memoryRead;
    assert.deepStrictEqual(memory, { state: "unavailable", reason: "notHermes" });
    const skills = yield* home.skillList;
    assert.deepStrictEqual(skills, { state: "unavailable", reason: "notHermes" });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
