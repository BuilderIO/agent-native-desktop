import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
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

function preferencesLayer(payload: string, secureValue: string | null = null) {
  let stored: Option.Option<StoredPreferencesJson> = Option.some({ payload, updatedAt: 1 });
  const storage = Layer.merge(
    Layer.mock(MobileDatabase, {
      loadPreferencesJson: Effect.sync(() => stored),
      savePreferencesJson: (payload, updatedAt) =>
        Effect.sync(() => {
          stored = Option.some({ payload, updatedAt });
        }),
    }),
    Layer.mock(MobileSecureStorage, {
      getItem: () => Effect.succeed(secureValue),
      removeItem: () => Effect.void,
    }),
  );
  return {
    layer: layer.pipe(Layer.provide(storage)),
    clear: () => {
      stored = Option.none();
    },
  };
}

it.effect(
  "keeps drawing stores and valid choices when other library entries cannot be decoded",
  () => {
    const stores = { [JSON.stringify(["studio", "draw"])]: "first" };
    const draw = {
      environmentId: "studio",
      sessionId: "first",
      name: "Draw",
      mac: "Studio",
      website: false,
    };
    const prefs = preferencesLayer(
      JSON.stringify({
        macLibrary: { macs: "unsupported", hidden: ["other"], stores: { ...stores, empty: "" } },
        macAppChoices: { draw, broken: {} },
      }),
    );
    return Effect.gen(function* () {
      const store = yield* MobilePreferencesStore;
      expect((yield* store.loadWithStatus).complete).toBe(true);
      yield* store.savePatch({ baseFontSize: 19 });
      expect(yield* store.update((current) => current, { verify: true })).toEqual({
        macLibrary: { hidden: ["other"], stores },
        macAppChoices: { draw },
        baseFontSize: 19,
      });
    }).pipe(Effect.provide(prefs.layer));
  },
);

it.effect("starts fresh after malformed JSON and accepts settings and verified app writes", () => {
  const prefs = preferencesLayer("{", "{");
  return Effect.gen(function* () {
    const store = yield* MobilePreferencesStore;
    expect(yield* store.loadWithStatus).toEqual({ preferences: {}, complete: true });
    yield* store.savePatch({ baseFontSize: 19 });
    const macLibrary = { stores: { [JSON.stringify(["studio", "draw"])]: "first" } };
    yield* store.update(() => ({ macLibrary }), { verify: true });
    expect(yield* store.load).toEqual({ baseFontSize: 19, macLibrary });
  }).pipe(Effect.provide(prefs.layer));
});

it.effect("preserves a joint diagnostics opt-out and keeps later changes independent", () => {
  const prefs = preferencesLayer('{"crashReportsEnabled":false}');
  return Effect.gen(function* () {
    const store = yield* MobilePreferencesStore;
    expect((yield* store.load).connectionTracesEnabled).toBe(false);
    yield* store.savePatch({ crashReportsEnabled: true });
    expect((yield* store.load).connectionTracesEnabled).toBe(false);
    yield* store.savePatch({ connectionTracesEnabled: true, crashReportsEnabled: false });
    expect((yield* store.load).connectionTracesEnabled).toBe(true);
    prefs.clear();
    const verified = yield* store.update((current) => current, { verify: true });
    expect(verified.connectionTracesEnabled).toBeUndefined();
    expect((yield* store.load).connectionTracesEnabled).toBeUndefined();
    yield* store.savePatch({ crashReportsEnabled: false });
    expect((yield* store.load).connectionTracesEnabled).toBe(true);
  }).pipe(Effect.provide(prefs.layer));
});
