import { expect, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import { vi } from "vite-plus/test";

import { MobileDatabase, type StoredPreferencesJson } from "./mobile-database";
import { MobileSecureStorage } from "./mobile-secure-storage";
import { MobilePreferencesStore, layer } from "./mobile-preferences";

vi.mock("expo-secure-store", () => ({}));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));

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
