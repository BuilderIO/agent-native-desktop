import { beforeEach, expect, it, vi } from "vite-plus/test";

/**
 * The menu bar item shows the microphone symbol only. The word "Mic" is a fallback for a symbol that
 * failed to load, so the item is never blank - Steve approved the icon-only presentation, and the
 * fallback keeps it honest when the artwork is missing.
 */
const { trayTitles, trays, image } = vi.hoisted(() => {
  const titles: (string | undefined)[] = [];
  const constructed: unknown[] = [];
  const state = { empty: false };
  return { trayTitles: titles, trays: constructed, image: state };
});

vi.mock("electron", () => {
  const imageFor = () => ({
    resize: () => imageFor(),
    setTemplateImage: () => {},
    isEmpty: () => image.empty,
  });
  return {
    nativeImage: { createFromNamedImage: () => imageFor() },
    Tray: class {
      constructor(image: unknown) {
        trays.push(image);
      }
      setTitle(title: string) {
        trayTitles.push(title);
      }
      setToolTip() {}
      setContextMenu() {}
      destroy() {}
    },
    Menu: { buildFromTemplate: () => ({}) },
    app: { getLoginItemSettings: () => ({ openAtLogin: false }), setLoginItemSettings: () => {} },
    dialog: { showMessageBox: async () => ({ response: 1 }) },
  };
});

vi.mock("@agent-native/native/local-host", () => ({
  LocalNativeHost: class {
    private readonly options: {
      onState(
        state: {
          enabled: boolean;
          locked: boolean;
          inputId: number;
          input: string;
          devices: readonly { id: number; name: string; builtIn: boolean }[];
          error: string | null;
        },
        error: string | null,
        name: string | null,
      ): void;
    };
    constructor(options: typeof this.options) {
      this.options = options;
    }
    async start() {
      this.options.onState(
        {
          enabled: true,
          locked: true,
          inputId: 1,
          input: "Built-In Microphone",
          devices: [{ id: 1, name: "Built-In Microphone", builtIn: true }],
          error: null,
        },
        null,
        "qa-local-app",
      );
    }
    async attach() {}
    async revoke() {}
    async close() {}
    async toggle() {}
  },
}));

import { bootLocalNative } from "./LocalNative.ts";

beforeEach(() => {
  trayTitles.length = 0;
  trays.length = 0;
  image.empty = false;
});

it("draws no title when the microphone symbol loads", async () => {
  const native = await bootLocalNative({ stateDir: "/tmp/qa-local-native", resourcesPath: "/tmp" });
  expect(trays).toHaveLength(1);
  expect(trayTitles).toEqual([]);
  await native.close();
});

it("falls back to the word when the microphone symbol fails to load", async () => {
  image.empty = true;
  const native = await bootLocalNative({ stateDir: "/tmp/qa-local-native", resourcesPath: "/tmp" });
  expect(trays).toHaveLength(1);
  expect(trayTitles).toEqual(["Mic"]);
  await native.close();
});
