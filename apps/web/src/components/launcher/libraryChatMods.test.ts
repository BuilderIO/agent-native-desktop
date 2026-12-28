import { afterEach, expect, it, vi } from "vite-plus/test";

vi.mock("~/shortcuts/dispatcher", () => ({ dispatchMenuAction: vi.fn() }));
vi.mock("react", async (load) => ({
  ...(await load<typeof import("react")>()),
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function open() {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
  });
  vi.stubGlobal("launcherPackages", { ensure: vi.fn(), remove: vi.fn() });
  const library = await import("./library");
  library.setEditor("figcraft", true);
  library.toggleEditorChat();
  library.toggleDrawer();
  const state = () => {
    const { panel, modsBesideChat } = library.useLibrary();
    return { panel, chat: library.isChatShown({ panel, modsBesideChat }), beside: modsBesideChat };
  };
  expect(state()).toEqual({ panel: "mods", chat: false, beside: false });
  return { library, state };
}

it("opens the chat beside the Mods drawer instead of replacing it, and closing it leaves the drawer", async () => {
  const { library, state } = await open();
  library.toggleEditorChat();
  expect(state()).toEqual({ panel: "mods", chat: true, beside: true });
  library.toggleEditorChat();
  expect(state()).toEqual({ panel: "mods", chat: false, beside: false });
});

it("keeps the Mods drawer open when the chat is revealed", async () => {
  const { library, state } = await open();
  library.revealEditorChat();
  expect(state()).toEqual({ panel: "mods", chat: true, beside: true });
});

it("still opens and closes the chat on its own when no drawer is open", async () => {
  const { library, state } = await open();
  library.toggleDrawer();
  expect(state().panel).toBeNull();
  library.toggleEditorChat();
  expect(state()).toEqual({ panel: "chat", chat: true, beside: false });
  library.toggleEditorChat();
  expect(state().panel).toBeNull();
});

it.each(["listing", "drawer"])(
  "dismisses the listing when closing chat from the %s",
  async (view) => {
    const { library, state } = await open();
    library.setEditor("figcraft", true);
    library.showModListing("workspace", "proposal", "figcraft");
    expect(library.editorPaneHidden()).toBe(true);
    if (view === "drawer") library.toggleDrawer();
    library.toggleEditorChat();
    expect(state().chat).toBe(false);
    if (view === "drawer") library.toggleDrawer();
    expect(library.editorPaneHidden()).toBe(false);
    library.revealEditorChat();
    expect(state().chat).toBe(true);
    expect(library.editorPaneHidden()).toBe(false);
  },
);
