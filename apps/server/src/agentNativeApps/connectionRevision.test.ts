import { describe, expect, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import {
  currentConnectionRevision,
  decodeStoredConnection,
  encodeNewConnection,
  withCurrentConnection,
} from "./connectionRevision.ts";

const notes = { app: "ws-a:notes", mcpUrl: "https://a.invalid/notes/mcp" };
const connection = { mcpUrl: notes.mcpUrl, headers: {} };

function fixture() {
  let sequence = 0;
  const random = SecureRandom.make((size) => new Uint8Array(size).fill(++sequence));
  let saved: string | undefined;
  const load = () =>
    Effect.sync(() => (saved === undefined ? Option.none() : decodeStoredConnection(saved)));
  const replace = encodeNewConnection(connection).pipe(
    Effect.provideService(SecureRandom.SecureRandom, random),
    Effect.map((value) => {
      saved = value;
    }),
  );
  const current = currentConnectionRevision(notes, load);
  const remove = () => {
    saved = undefined;
  };
  return { load, replace, current, remove };
}

describe("workspace app connection revisions", () => {
  it.effect("keeps a revision across fresh decodes and rotates it on identical replacement", () =>
    Effect.gen(function* () {
      const { load, replace, current } = fixture();
      expect(yield* current).toEqual(Option.none());
      yield* replace;
      const first = Option.getOrThrow(yield* current);
      expect(Option.getOrThrow(yield* current)).toEqual(first);
      const read = withCurrentConnection(notes, first, load, (captured) =>
        Effect.succeed(captured.mcpUrl),
      );
      expect(yield* read).toEqual(Option.some(notes.mcpUrl));
      const unexpected = () => Effect.die("unexpected dispatch");
      const sibling = { ...notes, app: "ws-b:notes" };
      const moved = { ...notes, mcpUrl: "https://b.invalid/notes/mcp" };
      for (const target of [sibling, moved]) {
        expect(yield* withCurrentConnection(target, first, load, unexpected)).toEqual(
          Option.none(),
        );
      }
      yield* replace;
      expect(Option.getOrThrow(yield* current).revision).not.toBe(first.revision);
      expect(yield* withCurrentConnection(notes, first, load, unexpected)).toEqual(Option.none());
    }),
  );

  it.effect("reads legacy records internally without using them as proof of continuity", () =>
    Effect.gen(function* () {
      const saved = decodeStoredConnection(JSON.stringify(connection));
      expect(saved).toEqual(Option.some(connection));
      expect(yield* currentConnectionRevision(notes, () => Effect.succeed(saved))).toEqual(
        Option.none(),
      );
      expect(decodeStoredConnection(JSON.stringify({ ...connection, revision: "bad" }))).toEqual(
        Option.none(),
      );
    }),
  );

  it.effect("suppresses stale successes and failures but preserves current errors", () =>
    Effect.gen(function* () {
      const { load, replace, current, remove } = fixture();
      yield* replace;
      const first = Option.getOrThrow(yield* current);
      const failure = withCurrentConnection(notes, first, load, () => Effect.fail("current"));
      expect(yield* Effect.flip(failure)).toBe("current");
      const replaced = withCurrentConnection(notes, first, load, () =>
        replace.pipe(Effect.andThen(Effect.fail("obsolete"))),
      );
      expect(yield* replaced).toEqual(Option.none());
      const second = Option.getOrThrow(yield* current);
      const removed = withCurrentConnection(notes, second, load, () =>
        Effect.sync(() => {
          remove();
          return "obsolete";
        }),
      );
      expect(yield* removed).toEqual(Option.none());
      expect(yield* current).toEqual(Option.none());
    }),
  );
});
