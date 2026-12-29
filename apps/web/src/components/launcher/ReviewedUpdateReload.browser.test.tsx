import { updateAgent } from "../../../test/modUpdateAgent";
import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { act, fakeTimers, render } from "../../../test/render";
import { ExcalidrawEditions } from "./ExcalidrawEditions";
import { useLocalModRefresh } from "./localModRefresh";
import { ReviewedActivation } from "./ReviewedActivation";
import { useLibrary } from "./library";
import { useReviewedMods, type ReviewedMod } from "./useReviewedMods";

const origin = location.protocol + "//excalidraw.artcraft.invalid";
const url = origin + "/";

const host = vi.hoisted(() => ({
  server: [] as unknown[],
  list: vi.fn(),
  tab: {} as Record<string, unknown>,
  listeners: new Set<() => void>(),
  set(patch: Record<string, unknown>) {
    host.tab = { ...host.tab, ...patch };
    for (const listener of host.listeners) listener();
  },
  settle: vi.fn(),
  edition: vi.fn(),
}));

// The tab store keeps the rules this flow needs: a change is noted by id, and a reload clears only what it loaded.
vi.mock("./library", async () => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    host.listeners.add(listener);
    return () => void host.listeners.delete(listener);
  };
  return {
    useLibrary: () => ({
      tabs: [useSyncExternalStore(subscribe, () => host.tab)],
    }),
    editionTabs: () => [host.tab],
    t3App: { id: "t3" },
    didReloadT3: vi.fn(),
    isLocalBuildId: () => false,
    pendingAppSetup: () => undefined,
    activeEditor: () => null,
    editors: [{ id: "excalidraw" }],
    acquireForMod: async () => true,
    consumePrerequisiteError: () => undefined,
    syncInstalledSourceApp: async () => {},
    noteModChanges: (changes: readonly { appId: string; id: string; update?: boolean }[]) => {
      const pendingMods = new Set(host.tab.pendingMods as Set<string>);
      for (const { id, update } of changes)
        if (update || !pendingMods.delete(id)) pendingMods.add(id);
      host.set({ pendingMods });
    },
    settleTabMods: (id: string, loaded: ReadonlySet<string>) => {
      host.settle(id, loaded);
      host.set({
        pendingMods: new Set(
          [...(host.tab.pendingMods as Set<string>)].filter((mod) => !loaded.has(mod)),
        ),
      });
    },
    setTabEdition: (
      id: string,
      next: string,
      version: string,
      painted: boolean,
      loaded?: ReadonlySet<string>,
    ) => {
      host.edition(id, next, version, painted, loaded);
      host.set({
        pendingMods: new Set(
          [...(host.tab.pendingMods as Set<string>)].filter((mod) => !loaded?.has(mod)),
        ),
      });
    },
  };
});
vi.mock("./reopenEditor", () => ({ reopenEditor: vi.fn() }));
vi.mock("./sourceClient", () => ({
  hasSource: true,
  source: async ({ action, ids }: { action: string; ids?: string[] }) => {
    if (action === "editorStatus")
      return { editionUrl: url, saved: true, activeVersion: "2", version: "2" };
    if (action === "reviewedUpdate")
      host.server = host.server.map((row) => {
        const item = row as ReviewedMod;
        return ids?.includes(item.id)
          ? {
              ...item,
              updateAvailable: false,
              attempt: {
                id: "saved-" + item.id,
                requestedId: item.id,
                operation: "update",
                phase: "committed",
              },
            }
          : row;
      });
    return {
      reviewedStatus: { items: structuredClone(host.server), busy: false, canRetry: false },
    };
  },
}));
vi.mock("../../lib/analytics", () => ({
  trackDesktopEvent: vi.fn(),
  classifyErrorCategory: vi.fn(),
}));
vi.mock("./useAdaptationHost", () => ({ useAdaptationHost: () => ({ local: { ready: false } }) }));
vi.mock("./modAppChat", () => ({ currentModAppChat: () => null, openModChat: vi.fn() }));
vi.mock("./SourceModIdeas", () => ({ editorPatchIdea: vi.fn() }));
vi.mock("./modJobGateway", () => ({ modJobGateway: {}, resumeModJobs: vi.fn() }));
vi.mock("./modJobChat", () => ({ attachModJobChat: vi.fn() }));
vi.mock("./drawingPreview", async (original) => ({
  ...(await original<typeof import("./drawingPreview")>()),
  drawingIsEmpty: async () => true,
}));
vi.mock("./FigcraftTabs", () => ({
  EditorFrame: ({ url: src }: { url: string }) => (
    <iframe sandbox="allow-same-origin" title="Excalidraw" src={src} srcDoc="<main>local</main>" />
  ),
}));

function OpenExcalidraw({ id }: { id: string }) {
  const mods = useReviewedMods(true);
  const [tab] = useLibrary().tabs;
  const pending = tab!.pendingMods as ReadonlySet<string>;
  const item = mods.items.find((row) => row.id === id);
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <button type="button" onClick={() => void mods.update(id)}>
        {item?.updateAvailable ? "Update available" : "Up to date"}
      </button>
      {pending.size > 0 && <ReviewedActivation appId="excalidraw" pending={pending} notice />}
      <ExcalidrawEditions url={tab!.url} edition={0} visible pending={pending} />
    </GTProvider>
  );
}

async function updateWhileOpen(id: string) {
  host.edition.mockReset();
  host.settle.mockReset();
  useLocalModRefresh.setState(null, true);
  host.server = [
    {
      id,
      appId: "excalidraw",
      name: "Code window",
      description: "",
      phase: "installed",
      installed: true,
      updateAvailable: true,
      canUndo: false,
    },
  ];
  host.tab = { app: { id: "excalidraw", name: "Excalidraw" }, url, pendingMods: new Set() };
  const screen = await render(<OpenExcalidraw id={id} />);
  await expect.element(screen.getByRole("button", { name: "Update available" })).toBeVisible();
  const frame = screen.container.querySelector("iframe")!;
  await vi.waitFor(() => expect(frame.contentDocument?.body.textContent).toBe("local"));
  return { screen, frame, [Symbol.asyncDispose]: () => screen[Symbol.asyncDispose]() };
}

it("reloads a clean open Excalidraw onto the saved edition after an in-session Update", async () => {
  using agent = updateAgent("excalidraw", "excalidraw:clean");
  await using session = await updateWhileOpen("excalidraw:clean");
  const { screen, frame } = session;
  const guest = frame.contentWindow!;
  using post = vi.spyOn(guest, "postMessage").mockImplementation((message) => {
    if ((message as { channel?: string }).channel !== "excalidraw:reload-saved") return;
    queueMicrotask(() => frame.dispatchEvent(new Event("load")));
  });
  await act(() => screen.container.querySelector("button")!.click());
  await expect.element(screen.getByRole("button", { name: "Up to date" })).toBeVisible();
  await vi.waitFor(() => expect(agent.receipts).toEqual(["ok"]));
  await vi.waitFor(() =>
    expect(post).toHaveBeenCalledWith({ channel: "excalidraw:reload-saved" }, origin),
  );
  // The iframe loads before the board answers the probe in a separate message task.
  // A chat waiting on this change must not try to capture the old document.
  expect(host.tab.pendingMods).toEqual(new Set(["excalidraw:clean"]));
  await act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        origin,
        source: guest,
        data: { channel: "excalidraw:preview-ready" },
      }),
    );
  });
  await vi.waitFor(() =>
    expect(host.edition).toHaveBeenCalledExactlyOnceWith(
      "excalidraw",
      url,
      "2",
      true,
      new Set(["excalidraw:clean"]),
    ),
  );
  expect(host.tab.pendingMods).toEqual(new Set());
  expect(screen.container.textContent).not.toMatch(/reopen/i);
});

it("keeps an unsaved Excalidraw drawing and offers Reopen after an in-session Update", async () => {
  using agent = updateAgent("excalidraw", "excalidraw:dirty");
  await using session = await updateWhileOpen("excalidraw:dirty");
  const { screen, frame } = session;
  const guest = frame.contentWindow!;
  frame.contentDocument!.body.dataset.unsaved = "kept";
  using _clock = fakeTimers();
  // An unsaved guest declines the reload, so it never loads or reports ready.
  using post = vi.spyOn(guest, "postMessage").mockImplementation(() => {});
  const loaded = vi.fn();
  frame.addEventListener("load", loaded);
  await act(() => screen.container.querySelector("button")!.click());
  await expect.element(screen.getByRole("button", { name: "Up to date" })).toBeVisible();
  await vi.waitFor(() => expect(agent.receipts).toEqual(["ok"]));
  await vi.waitFor(() =>
    expect(post).toHaveBeenCalledWith({ channel: "excalidraw:reload-saved" }, origin),
  );
  expect(screen.container.textContent).not.toMatch(/reopen/i);
  await act(() => {
    vi.advanceTimersByTime(8000);
  });
  await expect
    .element(screen.getByText("Updates applied. Reopen Excalidraw to use them."))
    .toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Reopen" })).toBeVisible();
  expect(loaded).not.toHaveBeenCalled();
  expect(host.edition).not.toHaveBeenCalled();
  expect(host.tab.pendingMods).toEqual(new Set(["excalidraw:dirty"]));
  expect(screen.container.querySelector("iframe")).toBe(frame);
  expect(frame.contentDocument?.body.dataset.unsaved).toBe("kept");
});
