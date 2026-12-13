import { afterEach, expect, it, vi } from "vite-plus/test";

const key = "agent-native:launcher-library:v1";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

function setup() {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
  });
  const ensure = vi.fn(async (id: string) => ({
    url: `t3code://${id}.artcraft.invalid/`,
    version: "1",
    checkedAt: 1000,
  }));
  const remove = vi.fn(async () => {});
  vi.stubGlobal("launcherPackages", { ensure, remove });
  return { ensure, remove, saved: () => JSON.parse(store.get(key) ?? "{}") };
}

it("keeps open documents on one release until close, including manual checks and mod installs", async () => {
  const { ensure, remove, saved } = setup();
  const library = await import("./library");
  const editor = library.editors.find((app) => app.id === "figcraft")!;
  await library.acquire(editor, "open");
  expect(ensure).toHaveBeenCalledExactlyOnceWith("figcraft", "weekly");
  library.preferences(editor.id, { schedule: "daily" });
  library.setEditor(null);
  await library.acquire(editor, "check");
  await library.acquire(editor, "get", "alignment-grid");
  await library.removeEditor(editor);
  expect(library.activeEditor()).toBeNull();
  expect(remove).not.toHaveBeenCalled();
  await library.acquire(editor, "open");
  expect(library.activeEditor()).toBe(editor.id);
  expect(ensure).toHaveBeenCalledTimes(1);
  expect(saved().installed.figcraft.mods).toEqual(["alignment-grid"]);
  library.closeEditor(editor.id);
  await library.acquire(editor, "check");
  expect(ensure).toHaveBeenLastCalledWith("figcraft", "now");
  await library.acquire(editor, "open");
  expect(ensure).toHaveBeenLastCalledWith("figcraft", "daily");
  expect(saved().installed.figcraft.mods).toEqual(["alignment-grid"]);
  library.closeEditor(editor.id);
  await library.removeEditor(editor);
  expect(remove).toHaveBeenCalledExactlyOnceWith("figcraft");
  expect(saved().installed.figcraft).toBeUndefined();
});

it("separates websites, downloads and source links, and does no work on a dormant library", async () => {
  const { ensure, remove, saved } = setup();
  const library = await import("./library");
  expect(new Set(library.editors.map((app) => app.id)).size).toBe(library.editors.length);
  for (const app of library.editors) {
    if (app.web) {
      expect(library.localPackage(app)).toBe(true);
      expect(library.canLaunch(app)).toBe(true);
      continue;
    }
    if (app.id === "t3") continue;
    expect(library.localPackage(app)).toBe(false);
    expect(library.canLaunch(app)).toBe(Boolean(app.url));
    await library.acquire(app, "open");
    expect(library.activeEditor()).toBe(app.url ? app.id : null);
    if (app.url) {
      expect(new URL(app.url).protocol).toBe("https:");
      expect(saved().installed[app.id].version).toBe("web");
      library.closeEditor(app.id);
      await library.removeEditor(app);
    }
  }
  expect(ensure).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
});
