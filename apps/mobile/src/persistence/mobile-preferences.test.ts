import { expect, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import { vi } from "vite-plus/test";

import { MobileDatabase, MobileDatabaseError, type StoredPreferencesJson } from "./mobile-database";
import { MobileSecureStorage } from "./mobile-secure-storage";
import { MobilePreferencesStore, layer } from "./mobile-preferences";

vi.mock("expo-secure-store", () => ({}));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));

it.effect.each(["before", "after"] as const)(
  "keeps drawing stores if SQLite recovers %s the settings write",
  (recovery) => {
    const drawing = {
      macLibrary: { stores: { [JSON.stringify(["studio", "draw"])]: "first" } },
      macAppChoices: {
        draw: {
          environmentId: "studio",
          sessionId: "first",
          name: "Draw",
          mac: "Studio",
          website: false,
        },
      },
    };
    let stored = { payload: JSON.stringify(drawing), updatedAt: 1 };
    const secure = new Map<string, string>();
    let recovering = true;
    const storage = Layer.merge(
      Layer.mock(MobileDatabase, {
        loadPreferencesJson: Effect.suspend(() =>
          recovering
            ? Effect.fail(new MobileDatabaseError({ operation: "load-preferences", cause: "busy" }))
            : Effect.succeedSome(stored),
        ),
        savePreferencesJson: (payload, updatedAt) =>
          Effect.suspend(() => {
            if (recovering && recovery === "after")
              return Effect.fail(
                new MobileDatabaseError({ operation: "save-preferences", cause: "busy" }),
              );
            stored = { payload, updatedAt };
            return Effect.void;
          }),
      }),
      Layer.mock(MobileSecureStorage, {
        getItem: (key) => Effect.sync(() => secure.get(key) ?? null),
        setItem: (key, value) =>
          Effect.sync(() => {
            secure.set(key, value);
          }),
        removeItem: (key) =>
          Effect.sync(() => {
            secure.delete(key);
          }),
      }),
    );
    return Effect.gen(function* () {
      const store = yield* MobilePreferencesStore;
      yield* store.savePatch({ baseFontSize: 19 });
      expect((yield* store.loadWithStatus).complete).toBe(false);
      expect(JSON.parse(stored.payload)).toEqual(drawing);
      recovering = false;
      const expected = { ...drawing, baseFontSize: 19 };
      expect(yield* store.load).toEqual(expected);
      expect(JSON.parse(stored.payload)).toEqual(expected);
      expect(secure.size).toBe(0);
      expect(yield* store.load).toEqual(expected);
    }).pipe(Effect.provide(layer.pipe(Layer.provide(storage))));
  },
);

it.effect("preserves a joint diagnostics opt-out and keeps later changes independent", () => {
  let stored: Option.Option<StoredPreferencesJson> = Option.some({
    payload: '{"crashReportsEnabled":false}',
    updatedAt: 1,
  });
  const storage = Layer.merge(
    Layer.mock(MobileDatabase, {
      loadPreferencesJson: Effect.sync(() => stored),
      savePreferencesJson: (payload, updatedAt) =>
        Effect.sync(() => {
          stored = Option.some({ payload, updatedAt });
        }),
    }),
    Layer.mock(MobileSecureStorage, {
      getItem: () => Effect.succeed(null),
      removeItem: () => Effect.void,
    }),
  );
  return Effect.gen(function* () {
    const store = yield* MobilePreferencesStore;
    expect((yield* store.load).connectionTracesEnabled).toBe(false);
    yield* store.savePatch({ crashReportsEnabled: true });
    expect((yield* store.load).connectionTracesEnabled).toBe(false);
    yield* store.savePatch({ connectionTracesEnabled: true, crashReportsEnabled: false });
    expect((yield* store.load).connectionTracesEnabled).toBe(true);
    stored = Option.none();
    expect((yield* store.load).connectionTracesEnabled).toBeUndefined();
    yield* store.savePatch({ crashReportsEnabled: false });
    expect((yield* store.load).connectionTracesEnabled).toBe(true);
  }).pipe(Effect.provide(layer.pipe(Layer.provide(storage))));
});
