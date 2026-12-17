import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import { vi } from "vite-plus/test";

import { MobileDatabase, type StoredPreferencesJson } from "../../persistence/mobile-database";
import { MobileSecureStorage } from "../../persistence/mobile-secure-storage";
import { MobilePreferencesStore, layer } from "../../persistence/mobile-preferences";
import { editorUrl, updateEditor } from "./launcherEditors";

vi.mock("expo-secure-store", () => ({}));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));

describe("mobile editor launcher", () => {
  it("only offers touch editors, even when a package host is configured", async () => {
    vi.stubEnv("EXPO_PUBLIC_LAUNCHER_WEB_BASE", "https://{id}.apps.test/{version}/index.html");
    vi.resetModules();
    try {
      const { editors } = await import("./launcherEditors");
      expect(editors.map(({ id, url }) => [id, url])).toEqual([
        ["excalidraw", "https://excalidraw.com/"],
        ["jspaint", "https://jspaint.app/"],
      ]);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it("lists catalog apps without a mobile launch URL as desktop only", async () => {
    const { desktopOnlyApps, editors } = await import("./launcherEditors");
    const ids = desktopOnlyApps.map(({ id }) => id);
    expect(ids).toContain("figcraft");
    expect(ids).toContain("solidcraft");
    for (const { id } of editors) expect(ids).not.toContain(id);
    for (const app of desktopOnlyApps) expect(app.source).toMatch(/^https:\/\//);
  });

  it("lists newly enabled desktop apps including local web apps, native apps and Univer", async () => {
    const { desktopOnlyApps } = await import("./launcherEditors");
    const ids = desktopOnlyApps.map(({ id }) => id);
    for (const id of [
      "zed",
      "ghostty",
      "univer",
      "code-server",
      "memos",
      "syncthing",
      "openclaw",
      "open-webui",
      "comfyui",
    ]) {
      expect(ids, id).toContain(id);
    }
  });

  it("only resolves packages on separate versioned HTTPS hosts", () => {
    const fig = {
      id: "figcraft",
      url: "",
      web: { version: "1.2.3", url: "https://releases.test/app.zip", sha256: "" },
    };
    const base = "https://{id}.apps.test/{version}/index.html";
    expect(editorUrl(fig, base)).toBe("https://figcraft.apps.test/1.2.3/index.html");
    expect(editorUrl({ id: "other", url: "" }, base)).toBe("");
    for (const template of [
      undefined,
      "https://apps.test/{id}/{version}",
      "http://{id}.apps.test/{version}",
      "https://{id}.agent-native.com/{version}",
      "https://{id}.apps.test/",
    ]) {
      expect(editorUrl(fig, template)).toBe("");
    }
    for (const url of [
      "invalid",
      "http://apps.test",
      "https://labs.agent-native.com/mail",
      "https://user@apps.test/",
    ]) {
      expect(editorUrl({ ...fig, url }, base)).toBe("");
    }
  });

  it.effect(
    "persists Get, guides, reopening, disabling and removal without losing another app",
    () => {
      let stored: Option.Option<StoredPreferencesJson> = Option.none();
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
        const prefs = yield* MobilePreferencesStore;
        const change = (id: string, mode: "standard" | "guides" | null) =>
          prefs.update((previous) => ({
            launcherApps: updateEditor(previous.launcherApps, id, mode),
          }));
        yield* prefs.savePatch({ enabledRecipes: ["receipt"] });
        yield* change("excalidraw", "standard");
        yield* change("solidcraft", "guides");
        yield* change("excalidraw", "guides");
        expect((yield* prefs.load).launcherApps).toEqual({
          excalidraw: "guides",
          solidcraft: "guides",
        });
        yield* change("excalidraw", "standard");
        expect((yield* prefs.load).launcherApps?.excalidraw).toBe("standard");
        yield* change("excalidraw", null);
        expect(yield* prefs.load).toMatchObject({
          launcherApps: { solidcraft: "guides" },
          enabledRecipes: ["receipt"],
        });
        stored = Option.some({
          payload: '{"launcherApps":{"solidcraft":"unexpected"}}',
          updatedAt: 0,
        });
        expect((yield* prefs.load).launcherApps).toBeUndefined();
      }).pipe(Effect.provide(layer.pipe(Layer.provide(storage))));
    },
  );
});
