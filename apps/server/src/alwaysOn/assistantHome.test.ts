import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { AlwaysOnError, type AlwaysOnSkillId } from "@t3tools/contracts/alwaysOn";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { assistantMemoryContext, makeAssistantHome } from "./assistantHome.ts";

const skill = (name: string, description: string) =>
  `---\nname: ${name}\ndescription: "${description}"\n---\n\nSteps for ${name}.\n`;

/** An Assistant home with memory, one bundled skill and one the Agent learned. */
const withAssistantHome = <A, E>(
  run: (
    home: Effect.Success<ReturnType<typeof makeAssistantHome>>,
    dir: string,
  ) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "assistant-home-" });
    yield* fs.makeDirectory(path.join(dir, "memories", "assistant"), { recursive: true });
    yield* fs.writeFileString(
      path.join(dir, "memories", "assistant", "MEMORY.md"),
      "Likes a short brief",
    );
    yield* fs.makeDirectory(path.join(dir, "skills", "web", "bundled-one"), { recursive: true });
    yield* fs.makeDirectory(path.join(dir, "skills", "mine"), { recursive: true });
    yield* fs.writeFileString(
      path.join(dir, "skills", "web", "bundled-one", "SKILL.md"),
      skill("bundled-one", "Ships with the app"),
    );
    yield* fs.writeFileString(
      path.join(dir, "skills", "mine", "SKILL.md"),
      skill("mine", "Learned from chat"),
    );
    yield* fs.writeFileString(
      path.join(dir, "skills", ".bundled_manifest"),
      "bundled-one:abc123\n",
    );
    const home = yield* makeAssistantHome(dir);
    return yield* run(home, dir);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

/** The code of the typed error an operation fails with. */
const failedWith = <A>(effect: Effect.Effect<A, AlwaysOnError>) =>
  Effect.map(Effect.flip(effect), (error) => error.code);

it.effect("reads both memory files, and a file the Assistant has not saved is empty", () =>
  withAssistantHome((home) =>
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
  withAssistantHome((home, dir) =>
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
      const nextTurn = yield* home.memoryRead;
      assert.strictEqual(nextTurn.state, "available");
      if (nextTurn.state === "available") {
        const injected = assistantMemoryContext(nextTurn.documents);
        assert.include(injected, "Likes a short brief");
        assert.include(injected, "Prefers mornings");
      }
      assert.strictEqual(
        yield* fs.readFileString(path.join(dir, "memories", "assistant", "MEMORY.md")),
        "Likes a short brief\n§\nPrefers mornings",
      );
      const stale = yield* failedWith(
        home.memoryEdit({ target: "memory", text: "overwrite", revision: document.revision }),
      );
      assert.strictEqual(stale, "conflict");
      assert.strictEqual(
        yield* fs.readFileString(path.join(dir, "memories", "assistant", "MEMORY.md")),
        "Likes a short brief\n§\nPrefers mornings",
      );

      const edits = yield* Effect.forEach(
        ["Morning", "Afternoon"],
        (text) =>
          home
            .memoryEdit({ target: "memory", text, revision: saved.revision })
            .pipe(
              Effect.as("saved"),
              Effect.catchTags({ AlwaysOnError: (error) => Effect.succeed(error.code) }),
            ),
        { concurrency: 2 },
      );
      assert.sameMembers(edits, ["saved", "conflict"]);
    }),
  ),
);

it.effect("keeps memory files isolated by Assistant", () =>
  withAssistantHome((home) =>
    Effect.gen(function* () {
      const defaultMemory = yield* home.memoryRead;
      if (defaultMemory.state !== "available") return assert.fail("memory unavailable");
      const memory = defaultMemory.documents[0]!;
      yield* home.memoryEdit({
        target: "memory",
        text: "Prefers morning updates",
        revision: memory.revision,
      });
      const other = yield* home.memoryReadFor("bot-secondary");
      assert.strictEqual(other.state, "available");
      if (other.state === "available") assert.strictEqual(other.documents[0]?.text, "");
    }),
  ),
);

it.effect("refuses memory over the limit instead of truncating it", () =>
  withAssistantHome((home) =>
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

      const memory = before.documents[0]!;
      const full = yield* home.memoryEdit({
        target: "memory",
        revision: memory.revision,
        text: "x".repeat(memory.charLimit),
      });
      yield* home.rememberDismissal("assistant", {
        kind: "note",
        title: "Check in",
        summary: "",
        urgency: "normal",
      });
      const after = yield* home.memoryRead;
      if (after.state !== "available") return assert.fail("memory unavailable");
      assert.deepStrictEqual(after.documents[0], full);
    }),
  ),
);

it.effect("reports unreadable memory as unavailable, never as empty", () =>
  withAssistantHome((home, dir) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      // A directory where the file should be cannot be read as text.
      yield* fs.remove(path.join(dir, "memories", "assistant", "MEMORY.md"));
      yield* fs.makeDirectory(path.join(dir, "memories", "assistant", "MEMORY.md"));
      const result = yield* home.memoryRead;
      assert.strictEqual(result.state, "unavailable");
      assert.strictEqual(result.state === "unavailable" ? result.reason : null, "unreadable");
    }),
  ),
);

it.effect("lists skills with where each came from", () =>
  withAssistantHome((home) =>
    Effect.gen(function* () {
      const result = yield* home.skillList;
      assert.strictEqual(result.state, "available");
      if (result.state !== "available") return;
      assert.deepStrictEqual(
        result.skills.map((entry) => [entry.id, entry.name, entry.description, entry.source]),
        [
          ["mine", "mine", "Learned from chat", "learned"],
          ["web/bundled-one", "bundled-one", "Ships with the app", "bundled"],
        ],
      );
    }),
  ),
);

it.effect("edits and deletes a learned skill but only reads a bundled one", () =>
  withAssistantHome((home, dir) =>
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
  withAssistantHome((home) =>
    Effect.gen(function* () {
      for (const id of ["../memories", "web/../../memories", "/etc", "a/b/c/d"]) {
        const exit = yield* failedWith(home.skillRead({ id: id as AlwaysOnSkillId }));
        assert.strictEqual(exit, "notFound", id);
      }
    }),
  ),
);

it.effect("starts with empty, available memory when the app data directory has no files", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "assistant-empty-" });
    const home = yield* makeAssistantHome(dir);
    const memory = yield* home.memoryRead;
    assert.strictEqual(memory.state, "available");
    if (memory.state === "available")
      assert.isTrue(memory.documents.every((document) => document.text === ""));
    const skills = yield* home.skillList;
    assert.deepStrictEqual(skills, { state: "available", skills: [] });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
