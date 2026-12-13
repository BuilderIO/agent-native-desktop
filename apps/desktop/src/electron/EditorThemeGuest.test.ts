// @effect-diagnostics nodeBuiltinImport:off -- Exercise exactly the code shipped to each isolated editor.
import * as NodeVM from "node:vm";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import { editorThemeScript } from "./EditorThemeGuest.ts";

const origin = "t3code-dev://app";
const channel = "artcraft:appearance";
function entry(id: string) {
  return new URL(`t3code-dev://${id}.artcraft.invalid/?control`);
}
const pin = (id: string) => artcraftCatalog.find((app) => app.id === id)!.web!;

it("limits appearance commands to reviewed, packaged entry points", () => {
  const fig = pin("figcraft");
  for (const url of [
    "https://example.org/?control",
    "t3code-dev://figcraft.artcraft.invalid/",
    "t3code-dev://figcraft.artcraft.invalid/file?control",
  ]) {
    expect(editorThemeScript(new URL(url), fig, origin)).toBe("");
  }
  expect(editorThemeScript(entry("figcraft"), { ...fig, sha256: "a".repeat(64) }, origin)).toBe("");
  expect(editorThemeScript(entry("figcraft"), { ...fig, version: "another" }, origin)).toBe("");
  expect(editorThemeScript(entry("designcraft"), pin("designcraft"), origin)).toBe("");
});

function open(
  id: string,
  api: object,
  storage = new Map<string, string>(),
  dispatchEvent?: (event: Event) => void,
) {
  const parent = {};
  let receive!: (event: object) => void;
  let observe!: (entries: { isIntersecting: boolean }[]) => void;
  const timers = new Map<number, () => void>();
  const win = {
    parent,
    [id]: api,
    dispatchEvent,
    addEventListener(type: string, fn: typeof receive) {
      if (type === "message") receive = fn;
    },
    setTimeout(fn: () => void) {
      timers.set(1, fn);
      return 1;
    },
    clearTimeout(key: number) {
      timers.delete(key);
    },
  };
  const code = editorThemeScript(entry(id), pin(id), origin);
  expect(code).toMatch(/^<script>/);
  NodeVM.runInNewContext(code.slice(8, -9), {
    window: win,
    Event,
    document: { documentElement: {}, getElementById: () => null },
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => storage.set(k, v),
      removeItem: (k: string) => storage.delete(k),
    },
    IntersectionObserver: class {
      constructor(cb: typeof observe) {
        observe = cb;
      }
      observe() {}
    },
  });
  return {
    send: (theme: unknown, overrides = {}) =>
      receive({ source: parent, origin, data: { channel, theme }, ...overrides }),
    visible: (value: boolean) => observe([{ isIntersecting: value }]),
    tick() {
      const run = timers.get(1);
      timers.clear();
      run?.();
    },
    timers,
  };
}
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});
const settled = () => vi.advanceTimersByTimeAsync(0);

it("waits for the actual guest, ignores other senders and catches up once after a hidden tab", async () => {
  const api: { execute?: ReturnType<typeof vi.fn> } = {};
  const f = open("figcraft", api);
  f.visible(true);
  f.send("dark", { source: {} });
  f.send("dark", { origin: "t3code-dev://other" });
  f.send("dark", { data: { channel: "other", theme: "dark" } });
  f.send("system");
  expect(f.timers.size).toBe(0);
  f.send("light");
  await settled();
  expect(f.timers.size).toBe(1);
  api.execute = vi.fn(async () => ({ ok: true }));
  f.tick();
  await settled();
  expect(api.execute).toHaveBeenCalledWith("view.themeLight", {});
  f.visible(false);
  f.send("light");
  f.send("dark");
  await settled();
  expect(api.execute).toHaveBeenCalledTimes(1);
  f.visible(true);
  await settled();
  f.send(null);
  await settled();
  expect(api.execute.mock.calls.map((row) => row[0])).toEqual([
    "view.themeLight",
    "view.themeDark",
    "view.themeSystem",
  ]);
  expect(f.timers.size).toBe(0);
});

it("restores the independent native preference even after a cold restart", async () => {
  const storage = new Map<string, string>();
  let choice = "system";
  const api = {
    uiInspect: async () => ({ ui: { theme: choice } }),
    execute: vi.fn(async (_kind: string, { value }: { value: string }) => {
      choice = value;
    }),
  };
  const first = open("wordcraft", api, storage);
  first.visible(true);
  first.send("dark");
  await settled();
  expect(choice).toBe("dark");
  const next = open("wordcraft", api, storage);
  next.visible(true);
  next.send("light");
  await settled();
  expect(choice).toBe("light");
  next.send(null);
  await settled();
  expect(choice).toBe("system");
  expect(storage.size).toBe(0);
});

it.each(["auto", "light", "dark"])(
  "preserves LightCraft's %s choice through cancellation and restart",
  async (initial) => {
    const storage = new Map<string, string>();
    const cycle = ["auto", "light", "dark"];
    let mode = initial;
    const frame = Promise.withResolvers<void>();
    const api = {
      async command(name: string, params: string) {
        if (name !== "view.appearance") throw new Error("Unknown command");
        const input = JSON.parse(params);
        mode = input.mode ?? cycle[(cycle.indexOf(mode) + 1) % cycle.length]!;
        const reply = JSON.stringify({ mode });
        await frame.promise;
        return reply;
      },
    };
    const first = open("lightcraft", api, storage);
    first.visible(true);
    first.send("dark");
    // The entire cycle must finish in a single engine frame, before any reply.
    expect(mode).toBe(initial);
    first.send(null);
    frame.resolve();
    await settled();
    expect(mode).toBe(initial);
    expect(storage.size).toBe(0);
    first.send("light");
    await settled();
    expect(mode).toBe("light");
    first.send("dark");
    await settled();
    expect(mode).toBe("dark");
    const reopened = open("lightcraft", api, storage);
    reopened.visible(true);
    reopened.send(null);
    await settled();
    expect(mode).toBe(initial);
    expect(storage.size).toBe(0);
  },
);

it("wakes idle PdfCraft to read and restore its preference, including System", async () => {
  let preference = "System";
  let rendered = preference;
  const changes: string[] = [];
  let paint: (() => void) | undefined;
  const api = {
    request(name: string, args: { key?: string; value?: string }) {
      return new Promise((resolve) => {
        paint = () => {
          if (name === "ui.state") resolve({ theme_preference: preference, theme: "Light" });
          if (name === "ui.set" && args.key === "theme" && args.value) {
            changes.push(args.value);
            preference = args.value;
            resolve({ value: preference });
          }
        };
      });
    },
  };
  const f = open("pdfcraft", api, undefined, (event) => {
    if (event.type !== "pageshow") return;
    // The command is processed after PdfCraft has chosen this frame's colors.
    rendered = preference;
    const next = paint;
    paint = undefined;
    next?.();
  });
  f.visible(true);
  f.send("dark");
  await settled();
  expect(rendered).toBe("dark");
  f.visible(false);
  f.send("light");
  await settled();
  expect(changes).toEqual(["dark"]);
  f.visible(true);
  await settled();
  f.send(null);
  await settled();
  expect(changes).toEqual(["dark", "light", "system"]);
  expect(rendered).toBe("system");
  // "Auto" means System in LightCraft, but cannot be restored in PdfCraft.
  preference = "Auto";
  f.send("dark");
  await settled();
  expect(preference).toBe("Auto");
});

it("serializes slow commands and makes the latest choice win", async () => {
  const pending = Promise.withResolvers<void>();
  const execute = vi
    .fn(async (_name: string, _arg: unknown) => {})
    .mockImplementationOnce(() => pending.promise);
  const f = open("gridcraft", {
    uiInspect: async () => ({ ui: { dark: false, systemTheme: true } }),
    execute,
  });
  f.visible(true);
  f.send("dark");
  await settled();
  f.send(null);
  f.send("light");
  expect(execute).toHaveBeenCalledTimes(1);
  pending.resolve();
  await settled();
  expect(execute.mock.calls.map((row) => row[1])).toEqual([{ mode: "dark" }, { mode: "light" }]);
  f.send(null);
  await settled();
  expect(execute).toHaveBeenLastCalledWith("view.theme", { mode: "system" });
});

it("does not overwrite a preference it cannot restore or keep polling a failed engine", async () => {
  const execute = vi.fn();
  const f = open("soundcraft", { uiInspect: async () => ({ ui: { theme: "custom" } }), execute });
  f.visible(true);
  f.send("dark");
  for (let i = 0; i < 20; i++) {
    await settled();
    f.tick();
  }
  expect(execute).not.toHaveBeenCalled();
  expect(f.timers.size).toBe(0);
});
