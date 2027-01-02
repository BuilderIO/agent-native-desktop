import "../../../test/storeAgent";
import { ModsStore } from "../mods/ModsPage";
import "~/index.css";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import compactionIcon from "../../../../../agent-native/upstream/mods/t3/thread-compaction/assets/icon.png?url";
import compactionPreview from "../../../../../agent-native/upstream/mods/t3/thread-compaction/assets/preview-1.webp?url";
import threadCompactionPatch from "../../../../../agent-native/upstream/mods/t3/thread-compaction/changes.patch?raw";
import threadNotificationsPatch from "../../../../../agent-native/upstream/mods/t3/thread-notifications/changes.patch?raw";
import { sourcePackages } from "@agent-native/shell/sourcePackages";
import { editorSourceById } from "@agent-native/shell/editorSources";
import { act, render } from "../../../test/render";
import { LauncherPaletteCatalog, useLauncherSearch } from "../CommandPaletteLauncher";
import { TooltipProvider } from "../ui/tooltip";
import { LauncherHome } from "./LauncherHome";
import { modJobStore } from "./modJobs";
import { BuiltInMods, featuredT3Mods, StoreMods } from "./StoreMods";
import { modArtwork, orderedT3Mods, reviewedT3Id } from "./T3ModCard";
import type { ReviewedMod } from "./useReviewedMods";
import {
  acquire,
  closeEditor,
  editors,
  isAppInstalled,
  removeEditor,
  requestStoreDetail,
  setEditor,
  setTabEdition,
  rememberNativeInstall,
  t3App,
} from "./library";
import { AppPreview, AppTile } from "./StoreArt";

const source = vi.hoisted(() => {
  // PdfCraft requires the Desktop package runtime when the library is imported.
  vi.stubGlobal("launcherPackages", { ensure: vi.fn(), remove: vi.fn() });
  return vi.fn();
});
// These fixtures exercise the queue on a ready app. AppGet covers acquisition.
vi.mock("./library", async (original) => ({
  ...(await original<typeof import("./library")>()),
  acquireForMod: async () => true,
}));
vi.mock("./sourceClient", () => ({
  hasT3: true,
  hasSource: true,
  source,
  subscribeToT3Update: vi.fn(),
}));
vi.unstubAllGlobals();

const removeFromMenu = () =>
  page.getByRole("menuitem", { name: "Uninstall mod", exact: true }).click();

it("fills Discover from eligible revisions and retains only the current visit’s live controls", () => {
  const ranked = Array.from({ length: 9 }, (_, index) => ({
    kind: index === 5 ? ("j3-code" as const) : ("simple-sidebar" as const),
    rank: 0,
    mod: {
      version: 1 as const,
      app: "t3",
      base: "0".repeat(40),
      patch: String(index),
      name: "Sidebar " + index,
      instructions: "Compact rows",
    },
  }));
  const items = ranked.map(({ mod }, index): ReviewedMod => ({
    id: reviewedT3Id(mod),
    appId: mod.app,
    name: mod.name,
    description: mod.instructions,
    installed: index === 1,
    submitting: index === 2,
    reopenRequired: index === 3,
    canUndo: false,
    phase: index === 4 ? "building" : "idle",
  }));
  const picks = (started: string[]) =>
    featuredT3Mods(ranked, ["0"], items, started).map(({ mod }) => mod.patch);
  expect(picks([])).toEqual(["5", "6", "7", "8"]);
  expect(picks([items[4]!.id])).toEqual(["4", "5", "6", "7", "8"]);
  expect(featuredT3Mods(ranked, ["0"], items.slice(0, 5), [])).toEqual([]);
});

it("keeps local mentions available when the reviewed catalog fails and no patches match", async () => {
  source.mockReset().mockImplementation(async ({ action }) => {
    if (action === "catalog") return { base: "0".repeat(40), mods: [], editorPatches: [] };
    throw new Error("Offline");
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <StoreMods query="agent mentions for photocraft" onManage={vi.fn()} />
    </GTProvider>,
  );
  const get = screen.getByRole("button", {
    name: "Get Agent mentions for PhotoCraft",
    exact: true,
  });
  await expect.element(get).toBeEnabled();
  await expect.element(screen.getByText("No results found.")).not.toBeVisible();
  await expect.element(screen.getByText("Agent mentions for FigCraft")).not.toBeInTheDocument();
});

it("opens a filtered-out mod from one batch and undoes only the app’s last change", async () => {
  const items = (
    [
      ["excalidraw-code", "Code window"],
      ["excalidraw-paste-table", "Paste table"],
      ["excalidraw-slides", "Present frames"],
    ] as const
  ).map(([key, name]) => ({
    id: "excalidraw:" + sourcePackages[key].patchId,
    appId: "excalidraw",
    name,
    description: "Drawing tools",
  }));
  let installed = true;
  source.mockReset().mockImplementation(async ({ action }) => {
    if (action === "catalog")
      return { base: "0".repeat(40), mods: [], editorPatches: ["excalidraw"] };
    if (action === "reviewedUndo") installed = false;
    return {
      reviewedStatus: {
        busy: false,
        canRetry: false,
        items: items.map((item, index) => ({
          ...item,
          canUndo: installed && index !== 1,
          installed: installed && index !== 1,
          reopenRequired: installed && index !== 1,
          phase: installed ? (index === 1 ? "failed" : "installed") : "idle",
        })),
      },
    };
  });
  const view = (query: string) => (
    <GTProvider translations={{ en: {} }} locale="en">
      <div className="h-96 overflow-y-auto">
        <div className="h-32" />
        <StoreMods query={query} onManage={vi.fn()} />
        <div className="h-96" />
      </div>
    </GTProvider>
  );
  await using screen = await render(view("excalidraw"));
  const toggle = screen.getByRole("button", { name: "Show mods" });
  await expect.element(toggle).toBeVisible();
  await screen.rerender(view("present frames"));
  await toggle.hover();
  expect(getComputedStyle(toggle.element()).cursor).toBe("pointer");
  expect(getComputedStyle(toggle.element()).textDecorationLine).toBe("none");
  await toggle.click();
  const batch = screen.getByRole("list", { name: "Mods in this batch" });
  const code = batch.getByRole("button", { name: "Code window" });
  const title = code.getByText("Code window");
  await title.hover();
  expect(getComputedStyle(code.element()).cursor).toBe("pointer");
  expect(getComputedStyle(title.element()).textDecorationLine).toBe("none");
  const scroller = screen.container.firstElementChild!;
  scroller.scrollTop = 100;
  (code.element() as HTMLElement).focus({ preventScroll: true });
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByRole("heading", { name: "Code window" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Manage Code window" })).toBeVisible();
  await screen.getByRole("button", { name: "Back to mods" }).click();
  await expect.element(code).toHaveFocus();
  expect(scroller.scrollTop).toBe(100);
  await expect
    .element(screen.getByRole("article", { name: "Code window" }))
    .not.toBeInTheDocument();
  await expect.element(batch.getByRole("button", { name: "Manage Code window" })).toBeEnabled();
  const undo = screen.getByRole("button", { name: "Undo last change" });
  await expect.element(undo).toHaveTextContent("Undo 2 mods");
  await expect.element(undo).toHaveAccessibleDescription("Code window, Present frames");
  await undo.click();
  expect(source.mock.calls.filter(([request]) => request.action === "reviewedUndo")).toEqual([
    [{ action: "reviewedUndo", ids: ["excalidraw"] }],
  ]);
  await expect.element(undo).not.toBeInTheDocument();
});

it("finds a mod from a natural request in the existing Store without starting a Get", async () => {
  source.mockReset().mockImplementation(async ({ action }) => {
    if (action === "catalog")
      return { base: "0".repeat(40), mods: [], editorPatches: ["excalidraw"] };
    if (action === "reviewedList")
      return {
        reviewedStatus: {
          items: [
            {
              id: "excalidraw:" + sourcePackages["excalidraw-paste-table"].patchId,
              appId: "excalidraw",
              name: "Paste table",
              description:
                "Turn copied spreadsheet cells into an editable whiteboard table in one paste.",
              installed: false,
              submitting: false,
              reopenRequired: false,
              canUndo: false,
              phase: "idle",
            },
          ],
          busy: false,
          canRetry: false,
        },
      };
    throw new Error("Unexpected catalog request");
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <StoreMods query="turn copied spreadsheet cells into a table" onManage={vi.fn()} />
    </GTProvider>,
  );
  const excalidrawPasteTable = screen
    .getByRole("article", { name: "Paste table" })
    .filter({ hasText: "for Excalidraw" });
  await expect
    .element(excalidrawPasteTable.getByText("Paste table", { exact: true }))
    .toBeVisible();
  await expect
    .element(
      excalidrawPasteTable.getByText(
        "Turn copied spreadsheet cells into an editable whiteboard table in one paste.",
        { exact: false },
      ),
    )
    .toBeVisible();
  expect(
    source.mock.calls.every(([r]) => r.action === "catalog" || r.action === "reviewedList"),
  ).toBe(true);
});

it("hides an installed retired mod from global Store search and discovery", async () => {
  source.mockReset().mockImplementation(async ({ action }) => {
    if (action === "catalog")
      return { base: "0".repeat(40), mods: [], editorPatches: ["excalidraw"] };
    if (action === "reviewedList")
      return {
        reviewedStatus: {
          items: [
            {
              id: "excalidraw:b41138a4398e7904fe046198081206ef8bf283778857c623873f660c69b6bc05",
              appId: "excalidraw",
              name: "Fixed Dark Mode",
              description: "No longer offered in the Store. You can keep using it or remove it.",
              installed: true,
              retired: true,
              submitting: false,
              reopenRequired: false,
              canUndo: false,
              phase: "installed",
            },
            {
              id: "excalidraw:" + sourcePackages["excalidraw-paste-table"].patchId,
              appId: "excalidraw",
              name: "Paste table",
              description:
                "Turn copied spreadsheet cells into an editable whiteboard table in one paste.",
              installed: false,
              submitting: false,
              reopenRequired: false,
              canUndo: false,
              phase: "idle",
            },
          ],
          busy: false,
          canRetry: false,
        },
      };
    throw new Error("Unexpected catalog request");
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <StoreMods query="Fixed Dark Mode" onManage={vi.fn()} />
    </GTProvider>,
  );
  await vi.waitFor(() =>
    expect(source.mock.calls.some(([r]) => r.action === "reviewedList")).toBe(true),
  );
  await expect.element(screen.getByText("Fixed Dark Mode")).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Manage Fixed Dark Mode" }))
    .not.toBeInTheDocument();
});

it("keeps refresh available when a search misses a newly reviewed mod", async () => {
  const sync = vi
    .fn()
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValueOnce({
      mods: [
        { name: "Welcome question", instructions: "Change the welcome heading.", patch: "diff" },
      ],
    });
  source.mockReset().mockImplementation(async ({ action }) => {
    if (action === "catalog")
      return { mods: [], editorPatches: ["excalidraw", "squoosh", "pdfcraft"] };
    if (action === "reviewedList")
      return { reviewedStatus: { items: [], busy: false, canRetry: false } };
    if (action === "sync") return sync();
    throw new Error("Unexpected catalog request");
  });
  const store = (query: string) => (
    <GTProvider translations={{ en: {} }} locale="en">
      <StoreMods query={query} onManage={vi.fn()} />
    </GTProvider>
  );
  await using screen = await render(store("alignment grid"));
  await expect.element(screen.getByText("Canvas tools")).not.toBeInTheDocument();
  const empty = screen.getByText("No results found.");
  await expect.element(empty).toBeVisible();
  await screen.rerender(store("compare scanned text"));
  await expect
    .element(screen.getByRole("button", { name: "Open PdfCraft for Compare scanned text" }))
    .toBeVisible();
  await screen.rerender(store("compress multiple images"));
  await expect
    .element(screen.getByRole("button", { name: "Open Squoosh for Compress multiple images" }))
    .toBeVisible();
  await screen.rerender(store("code window"));
  await expect
    .element(screen.getByRole("button", { name: "Open Excalidraw for Code window" }))
    .toBeVisible();
  await expect.element(empty).not.toBeVisible();
  await screen.rerender(store("welcome question"));
  await expect.element(empty).toBeVisible();
  expect(source.mock.calls.filter(([call]) => call.action !== "reviewedList")).toEqual([
    [{ action: "catalog" }],
  ]);

  const refresh = screen.getByRole("button", { name: "Refresh T3 Code mods" });
  await refresh.click();
  await expect.element(screen.getByText(/Could not refresh team mods/)).toBeVisible();
  await expect.element(empty).not.toBeInTheDocument();
  await refresh.click();
  await expect.element(screen.getByRole("button", { name: "Get Welcome question" })).toBeVisible();
  await expect.element(screen.getByRole("status")).not.toBeInTheDocument();
  expect(source).toHaveBeenLastCalledWith({ action: "sync" });
});

it("loads the same artwork on Store cards and tabs and decodes the hosted previews", async () => {
  await using screen = await render(
    <>
      {editors.map((app) => (
        <section data-app={app.id} key={app.id}>
          <AppTile app={app} />
          <AppTile app={app} small />
          <AppPreview app={app} />
        </section>
      ))}
    </>,
  );
  await Promise.all(
    Array.from(screen.container.querySelectorAll("[data-app]"), async (row) => {
      expect(row.querySelectorAll("section ul")).toHaveLength(1);
      expect(row.querySelectorAll("li").length).toBeGreaterThanOrEqual(4);
      const images = Array.from(row.querySelectorAll("img"));
      expect(images.length).toBeGreaterThanOrEqual(2);
      if (row.getAttribute("data-app") === "rscode") {
        expect(images.length).toBeGreaterThanOrEqual(4);
        for (const image of images)
          expect(image.src).not.toMatch(/^https?:\/\/www\.agent-native\.com/);
      }
      await Promise.all(images.map((image) => image.decode()));
      expect(images[0]!.currentSrc).toBe(images[1]!.currentSrc);
    }),
  );
});

it.each(["Simple Sidebar", "Browser Element Picker"])(
  "keeps unrelated patches called %s in ordinary results",
  async (name) => {
    source.mockReset().mockImplementation(async ({ action }) =>
      action === "catalog"
        ? {
            mods: [{ name, instructions: "Unrelated edit", patch: "changed source" }],
          }
        : { reviewedStatus: { items: [], busy: false, canRetry: false } },
    );
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <StoreMods query={name.toLowerCase()} onManage={vi.fn()} />
      </GTProvider>,
    );
    await expect.element(screen.getByRole("button", { name: `Get ${name}` })).toBeVisible();
    await expect.element(screen.getByText("Unrelated edit")).toBeVisible();
    await expect.element(screen.getByText("Featured")).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: `View ${name}` }))
      .not.toBeInTheDocument();
  },
);

function managementView() {
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <ModsStore state={{ enabledStarterMods: [], pausedStarterMods: [] }} change={vi.fn()} />
    </GTProvider>
  );
}

it("adds two T3 Code mods and an editor without blocking the next card, and reconnects after leaving", async () => {
  await page.viewport(1050, 700);
  const base = "0".repeat(40);
  const mods = ["Compact rows", "Duplicate titles"].map((name) => ({
    name,
    base,
    patch: name,
    instructions: "Make the Redwood workspace sidebar easier to scan.",
  }));
  const items = [
    ...mods.map((mod) => ({
      appId: "t3",
      id: "t3:" + bytesToHex(sha256(new TextEncoder().encode(base + mod.patch))),
      name: mod.name,
    })),
    { appId: "squoosh", id: "squoosh:second", name: "Compress multiple images" },
  ];
  const started = new Set<string>();
  let finished = false;
  source.mockImplementation(async ({ action, ids }: { action: string; ids: string[] }) => {
    if (action === "catalog") return { base, mods, editorPatches: ["squoosh"] };
    if (action === "reviewedInstall") started.add(ids[0]!);
    if (action === "reviewedRemove") started.delete(ids[0]!);
    if (action === "reviewedUndo") {
      for (const item of items) if (item.appId === ids[0]) started.delete(item.id);
    }
    return {
      reviewedStatus: {
        busy: started.size > 0 && !finished,
        canRetry: false,
        items: items.map((i) => ({
          ...i,
          description: "Compress the Redwood photos together.",
          installed: finished && started.has(i.id),
          canUndo: finished && started.has(i.id),
          phase: started.has(i.id) ? (finished ? "installed" : "building") : "idle",
        })),
      },
    };
  });
  const view = (query = "redwood") => (
    <GTProvider translations={{ en: {} }} locale="en">
      <div className="bg-background text-foreground p-8">
        <StoreMods query={query} onManage={vi.fn()} />
      </div>
    </GTProvider>
  );
  await using screen = await render(view());
  for (const item of items) {
    const add = screen.getByRole("button", { name: "Get " + item.name });
    await expect.element(add).toBeEnabled();
    expect(screen.getByText("Installs T3 Code").query()).toBeNull();
    await add.click();
  }
  await vi.waitFor(() => expect([...started]).toEqual([items[0]!.id, items[2]!.id]));
  await expect
    .element(screen.getByRole("progressbar", { name: "Queued Duplicate titles" }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Cancel Duplicate titles", exact: true }))
    .toBeVisible();
  await screen.rerender(<div />);
  finished = true;
  await screen.rerender(view());
  await vi.waitFor(() => expect([...started]).toEqual([items[0]!.id, items[2]!.id, items[1]!.id]));
  await expect.element(screen.getByRole("button", { name: "Manage Compact rows" })).toBeVisible();
  const group = screen.getByRole("button", { name: "Undo last change" });
  await expect.element(group).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Manage Compress multiple images" }).click();
  await expect
    .element(page.getByRole("menuitem", { name: "Undo last change", exact: true }))
    .toBeEnabled();
  await userEvent.keyboard("{Escape}");
  await page.viewport(400, 740);
  await screen.rerender(view("compact"));
  await expect
    .element(screen.getByRole("button", { name: "Manage Compress multiple images" }))
    .not.toBeInTheDocument();
  await expect.element(group).not.toBeInTheDocument();
  await expect.element(screen.getByText("Compact rows, Duplicate titles")).not.toBeInTheDocument();
  await screen.rerender(managementView());
  await expect.element(group).toBeEnabled();
  await expect.element(group).toHaveAccessibleDescription("Compact rows, Duplicate titles");
  await group.click();
  expect(source).toHaveBeenCalledWith({ action: "reviewedUndo", ids: ["t3"] });
  expect([...started]).toEqual(["squoosh:second"]);
  await screen.rerender(view());
  await expect.element(group).not.toBeInTheDocument();
  for (const mod of mods) await screen.getByRole("button", { name: "Get " + mod.name }).click();
  await screen.getByRole("button", { name: "Manage Compact rows" }).click();
  await removeFromMenu();
  await expect.element(screen.getByRole("button", { name: "Get Compact rows" })).toBeVisible();
  expect([...started]).toEqual(["squoosh:second", items[1]!.id]);

  const late = Promise.withResolvers<never>();
  source.mockReturnValueOnce(late.promise);
  await screen.getByRole("button", { name: "Get Compact rows" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Get Compact rows" }))
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("progressbar", { name: "Preparing… Compact rows" }))
    .toBeVisible();
  const job = modJobStore
    .list()
    .find((job) => job.status === "running" && job.items.some((item) => item.id === items[0]!.id))!;
  started.add(items[0]!.id);
  await act(() => {
    window.dispatchEvent(new Event("launcher-source-updated"));
  });
  await expect.element(screen.getByRole("button", { name: "Manage Compact rows" })).toBeEnabled();
  await act(async () => late.reject(new Error("Delayed response")));
  expect(modJobStore.get(job.id)?.status).toBe("succeeded");
});

function mockLocalCatalog() {
  // A returning Store can read live progress before the catalog resolves.
  source.mockReset().mockImplementation(async ({ action }: { action: string }) =>
    action === "reviewedList"
      ? { reviewedStatus: { items: [], busy: false, canRetry: false } }
      : {
          mods: [{ name: "Welcome question", instructions: "Change the heading.", patch: "diff" }],
          editorPatches: ["squoosh", "pdfcraft"],
        },
  );
}

it.each([
  { cold: true, label: "explains first-time source setup on the Store card" },
  { cold: false, label: "adds nothing when the source is already prepared" },
])("$label", async ({ cold }) => {
  const id = "excalidraw:" + editorSourceById("excalidraw")!.reviewedPatchSha256;
  source.mockReset().mockImplementation(async ({ action }: { action: string }) =>
    action === "reviewedList"
      ? {
          reviewedStatus: {
            items: [
              {
                id,
                appId: "excalidraw",
                name: "Code window",
                description: "Format snippets",
                installed: false,
                phase: "building",
                operation: "install",
                canUndo: false,
                ...(cold && { setupGB: 6 }),
              },
            ],
            busy: true,
            canRetry: false,
          },
        }
      : { mods: [], editorPatches: ["excalidraw"] },
  );
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <StoreMods query="code window" onManage={vi.fn()} />
    </GTProvider>,
  );
  const note = screen.getByText("Building the app.");
  await expect.element(screen.getByRole("progressbar")).toBeVisible();
  if (cold) await expect.element(note).toBeVisible();
  else await expect.element(note).not.toBeInTheDocument();
});

it("narrows the Store to one source app from the app dropdown without syncing", async () => {
  mockLocalCatalog();
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <StoreMods query="" onManage={vi.fn()} />
    </GTProvider>,
  );
  const filter = page.getByRole("combobox", { name: "Filter by app" });
  await expect.element(screen.getByRole("button", { name: "Get Welcome question" })).toBeVisible();
  await filter.click();
  await expect.element(page.getByRole("option", { name: "T3 Code", exact: true })).toBeVisible();
  await userEvent.keyboard("SqU");
  await expect
    .element(page.getByRole("option", { name: "T3 Code", exact: true }))
    .not.toBeInTheDocument();
  await userEvent.keyboard("{Enter}");
  await expect.element(filter).toHaveTextContent("Squoosh");
  await expect
    .element(screen.getByRole("button", { name: "Open Squoosh for Compress multiple images" }))
    .toBeVisible();
  await expect.element(screen.getByText("Welcome question")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Compare scanned text")).not.toBeInTheDocument();
  await filter.click();
  await page.getByRole("option", { name: "All apps", exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Get Welcome question" })).toBeVisible();
  expect(
    source.mock.calls.every(
      ([call]) => call.action === "catalog" || call.action === "reviewedList",
    ),
  ).toBe(true);
});

it("places installed apps before other downloads without starting setup", async () => {
  // Other browser suites can leave T3 in the persisted library.
  await removeEditor(t3App);
  const app = editors.find((item) => item.id === "squoosh")!;
  rememberNativeInstall(app.id, "1");
  try {
    mockLocalCatalog();
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <StoreMods query="" onManage={vi.fn()} />
      </GTProvider>,
    );
    const mine = screen.getByRole("heading", { name: "For your apps" });
    const more = screen.getByRole("heading", { name: "Discover more mods" });
    await expect.element(mine).toBeVisible();
    await expect.element(more).toBeVisible();
    expect(mine.element().closest("section")?.textContent).toContain("Compress multiple images");
    expect(more.element().closest("section")?.textContent).toContain("Compare scanned text");
    expect(more.element().closest("section")?.textContent).toContain("Welcome question");
    expect(
      source.mock.calls.every(
        ([call]) => call.action === "catalog" || call.action === "reviewedList",
      ),
    ).toBe(true);
  } finally {
    await removeEditor(app);
  }
});

it("shows removal and keeps the reopen instruction on a stale T3 tab until undo or close", async () => {
  await page.viewport(960, 510);
  const base = "1".repeat(40);
  const mod = { base, name: "Inbox", instructions: "See pending requests.", patch: "inbox" };
  const id = "t3:" + bytesToHex(sha256(new TextEncoder().encode(base + mod.patch)));
  let operation: "remove" | "undo" | undefined;
  let installed = true;
  source.mockImplementation(async ({ action }: { action: string }) => {
    if (action === "catalog") return { base, mods: [mod] };
    if (action === "open") return { version: "0.1.16" };
    if (action === "reviewedRemove") operation = "remove";
    if (action === "reviewedUndo") operation = "undo";
    return {
      reviewedStatus: {
        busy: !!operation,
        canRetry: false,
        items: [
          {
            id,
            appId: "t3",
            name: mod.name,
            description: mod.instructions,
            installed,
            canUndo: !installed,
            operation,
            phase: operation ? "building" : installed ? "installed" : "idle",
          },
        ],
      },
    };
  });
  const view = (
    <GTProvider translations={{ en: {} }} locale="en">
      <div className="bg-background text-foreground p-8">
        <StoreMods query="pending requests" onManage={vi.fn()} />
      </div>
    </GTProvider>
  );
  await acquire(t3App, "open");
  try {
    await using screen = await render(view);
    const remove = screen.getByRole("button", { name: "Manage Inbox" });
    const notice = screen.getByText("Changes saved. Reopen T3 Code to apply them.");
    const finish = async () => {
      installed = operation === "undo";
      operation = undefined;
      await act(() => {
        window.dispatchEvent(new Event("launcher-mods-changed"));
      });
    };
    const undoFromManagement = async () => {
      await screen.rerender(managementView());
      await screen.getByRole("button", { name: "Manage Inbox" }).click();
      await page.getByRole("menuitem", { name: "Undo last change", exact: true }).click();
      await expect
        .element(screen.getByRole("progressbar", { name: "Undoing… Inbox" }))
        .toBeVisible();
    };
    await expect.element(remove).toBeEnabled();
    await expect.element(notice).not.toBeInTheDocument();
    await remove.click();
    await removeFromMenu();
    await expect
      .element(screen.getByRole("progressbar", { name: "Removing… Inbox" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("progressbar", { name: "Installing… Inbox" }))
      .not.toBeInTheDocument();
    await finish();
    await expect.element(notice).toBeVisible();
    await screen.rerender(<div />);
    setEditor(null);
    setEditor(t3App.id);
    await screen.rerender(view);
    await expect.element(notice).toBeVisible();
    await undoFromManagement();
    await finish();
    await screen.rerender(view);
    await expect.element(remove).toBeEnabled();
    await expect.element(notice).not.toBeInTheDocument();
    await remove.click();
    await removeFromMenu();
    await expect
      .element(screen.getByRole("progressbar", { name: "Removing… Inbox" }))
      .toBeVisible();
    await finish();
    await expect.element(notice).toBeVisible();
    await act(() => closeEditor(t3App.id));
    await act(() => acquire(t3App, "open"));
    await expect.element(notice).not.toBeInTheDocument();
    // Undo now changes the reopened client, unlike Undo on the original tab.
    await undoFromManagement();
    await finish();
    await screen.rerender(view);
    await expect.element(notice).toBeVisible();
  } finally {
    closeEditor(t3App.id);
  }
});

it("only flags an open editor whose build changed and clears the warning when it loads that edition", async () => {
  const app = editors.find((editor) => editor.id === "squoosh")!;
  const item = {
    appId: app.id,
    id: "squoosh:batch",
    name: "Compress multiple images",
    description: "Batch",
  };
  let installed = false;
  source.mockImplementation(async ({ action }: { action: string }) => {
    if (action === "catalog") return { base: "2".repeat(40), mods: [], editorPatches: [app.id] };
    if (!action.startsWith("reviewed")) return {};
    if (action === "reviewedInstall") installed = true;
    return {
      reviewedStatus: {
        busy: false,
        canRetry: false,
        items: [
          {
            ...item,
            installed,
            canUndo: installed,
            phase: installed ? "installed" : "idle",
          },
        ],
      },
    };
  });
  await acquire(t3App, "open");
  await acquire(app, "open");
  try {
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <StoreMods query="" onManage={vi.fn()} />
      </GTProvider>,
    );
    const notice = screen.getByText(/Updates applied\. Reopen Squoosh to use them\./);
    await screen.getByRole("button", { name: "Get Compress multiple images" }).click();
    await expect.element(notice).toBeVisible();
    const remove = screen.getByRole("button", { name: "Manage Compress multiple images" });
    expect(notice.element().getBoundingClientRect().top).toBeGreaterThanOrEqual(
      remove.element().getBoundingClientRect().bottom,
    );
    await expect.element(screen.getByText(/close and reopen T3/)).not.toBeInTheDocument();
    await act(() => setTabEdition(app.id, "t3code://squoosh.artcraft.invalid/"));
    await expect.element(notice).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Manage Compress multiple images" }))
      .toBeVisible();
  } finally {
    closeEditor(t3App.id);
    closeEditor(app.id);
  }
});

it("recovers reviewed mod polling after a transient reviewedList error during an active build", async () => {
  const base = "3".repeat(40);
  const mod = {
    base,
    name: "Inbox",
    instructions: "Track waiting approvals.",
    patch: "inbox-poll",
  };
  const id = "t3:" + bytesToHex(sha256(new TextEncoder().encode(base + mod.patch)));
  let phase: "idle" | "building" | "installed" = "idle";
  let failedOnce = false;

  source.mockImplementation(async ({ action }: { action: string }) => {
    if (action === "catalog") return { base, mods: [mod] };
    if (action === "reviewedInstall") {
      phase = "building";
    } else if (action === "reviewedList" && phase === "building") {
      if (!failedOnce) {
        failedOnce = true;
        throw new Error("Transient IPC error");
      }
      phase = "installed";
    }
    return {
      reviewedStatus: {
        busy: phase === "building",
        canRetry: false,
        items: [
          {
            id,
            appId: "t3",
            name: mod.name,
            description: mod.instructions,
            installed: phase === "installed",
            canUndo: phase === "installed",
            operation: phase === "building" ? "install" : undefined,
            phase,
          },
        ],
      },
    };
  });

  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <StoreMods query="waiting approvals" onManage={vi.fn()} />
    </GTProvider>,
  );

  await screen.getByRole("button", { name: "Get Inbox" }).click();
  await expect
    .element(screen.getByRole("progressbar", { name: "Installing… Inbox" }))
    .toBeVisible();
  await vi.waitFor(
    async () => {
      await expect.element(screen.getByRole("button", { name: "Manage Inbox" })).toBeVisible();
    },
    { timeout: 3000, interval: 100 },
  );
});

it("manages installed local mods alongside workspace selections without installing anything", async () => {
  let installed = true;
  let offline = false;
  source.mockReset().mockImplementation(async ({ action, ids }) => {
    if (offline && action === "reviewedList") throw new Error("Unavailable");
    if (action === "reviewedRemove" && ids[0] === "excalidraw:code") installed = false;
    return {
      reviewedStatus: {
        busy: false,
        canRetry: false,
        items: [
          {
            id: "excalidraw:code",
            appId: "excalidraw",
            name: "Code window",
            description: "Draw code",
            installed,
            canUndo: installed,
            phase: installed ? "installed" : "idle",
          },
          {
            id: "squoosh:second",
            appId: "squoosh",
            name: "Compress multiple images",
            description: "Compress",
            installed: false,
            canUndo: false,
            phase: "idle",
          },
        ],
      },
    };
  });
  const change = vi.fn();
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ModsStore
        state={{ enabledStarterMods: ["mail-priority-inbox"], pausedStarterMods: [] }}
        readOnly
        change={change}
      />
    </GTProvider>,
  );
  // Background retries must see the same outage until the user clicks Retry.
  async function retry() {
    const button = screen.getByRole("button", { name: "Retry" });
    button.element().addEventListener(
      "click",
      () => {
        offline = false;
      },
      { once: true },
    );
    await button.click();
  }
  const remove = screen.getByRole("button", { name: "Manage Code window" });
  await expect.element(screen.getByRole("button", { name: "Priority Inbox" })).toBeVisible();
  await expect.element(remove).toBeEnabled();
  offline = true;
  window.dispatchEvent(new Event("launcher-source-updated"));
  await expect.element(screen.getByRole("alert")).toBeVisible();
  await expect.element(remove).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Priority Inbox" })).toBeVisible();
  await retry();
  await expect.element(remove).toBeEnabled();
  await expect.element(screen.getByText("Compress multiple images")).not.toBeInTheDocument();
  const filter = screen.getByRole("combobox", { name: "Filter by app" });
  await filter.click();
  await page.getByRole("option", { name: "Excalidraw", exact: true }).click();
  await expect.element(screen.getByText("Priority Inbox")).not.toBeInTheDocument();
  offline = true;
  window.dispatchEvent(new Event("launcher-source-updated"));
  await expect.element(screen.getByRole("alert")).toBeVisible();
  await expect.element(filter).toHaveTextContent("Excalidraw");
  await expect.element(screen.getByText("Code window")).toBeVisible();
  await expect.element(remove).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Undo" })).not.toBeInTheDocument();
  await retry();
  await expect.element(filter).toHaveTextContent("Excalidraw");
  await remove.click();
  await removeFromMenu();
  await expect.element(remove).not.toBeInTheDocument();
  expect(source).toHaveBeenCalledWith({ action: "reviewedRemove", ids: ["excalidraw:code"] });
  expect(change).not.toHaveBeenCalled();
  expect(source.mock.calls.some(([req]) => req.action === "reviewedInstall")).toBe(false);
  await expect.element(filter).toHaveTextContent("All apps");
});

it.each(["opendesign-check-tap-targets", "presenton-flag-overflow"] as const)(
  "opens the matching host listing and artwork for %s",
  async (key) => {
    const { app, title } = sourcePackages[key].manifest;
    const items = [sourcePackages[key], sourcePackages["deckcraft-flag-overflow"]].map(
      ({ manifest, patchId }) => ({
        id: manifest.app + ":" + patchId,
        appId: manifest.app,
        name: manifest.title,
        description: manifest.description,
        phase: "idle",
        installed: false,
        canUndo: false,
      }),
    );
    source.mockReset().mockImplementation(async ({ action }) => {
      if (action === "catalog")
        return { base: "0".repeat(40), mods: [], editorPatches: [app, "deckcraft"] };
      return { reviewedStatus: { items, busy: false, canRetry: false } };
    });
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <div className="group/store-mods bg-background text-foreground" style={{ width: 320 }}>
          <BuiltInMods store catalogId={app} query={title} onManage={vi.fn()} />
        </div>
      </GTProvider>,
    );
    const card = screen.getByRole("article", { name: title });
    await card.getByRole("button", { name: title, exact: true }).click();
    await expect.element(card.getByRole("heading", { name: title })).toBeVisible();
    const listing = card.element();
    expect(listing.scrollWidth).toBeLessThanOrEqual(listing.clientWidth);
    const images = Array.from(listing.querySelectorAll("img"));
    await Promise.all(images.map((image) => image.decode()));
    expect(images.some((image) => image.naturalWidth >= 640)).toBe(true);
  },
);

it.each([
  ["AppFlowy", "Agent mentions", "appflowyStatus", "appflowy"],
  ["DBeaver", "Compare results", "dbeaverStatus", "dbeaver"],
])("finds %s mods by host name and reuses the native card", async (app, name, status, id) => {
  source.mockReset().mockImplementation(async ({ action }) => {
    if (action === status) return { [id]: { supported: true, installed: false } };
    if (action === "catalog") return { base: "0".repeat(40), mods: [], editorPatches: [] };
    return { items: [] };
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <StoreMods query={app} onManage={vi.fn()} />
    </GTProvider>,
  );
  await expect
    .element(screen.getByRole("button", { name: "Get " + name, exact: true }))
    .toBeEnabled();
  expect(source.mock.calls.filter(([req]) => req.action === status)).toHaveLength(0);
  expect(
    source.mock.calls.some(
      ([req]) => req.action === "dbeaverInstall" || req.action === "appflowyInstall",
    ),
  ).toBe(false);
});

it("finds Thread Compaction Mode for T3 Code in Apps & Mods and Command Palette even when T3 Code is not installed", async () => {
  const compactionManifest = sourcePackages["thread-compaction"].manifest;
  const notificationsManifest = sourcePackages["thread-notifications"].manifest;
  const compactionMod = {
    version: 1 as const,
    app: "t3" as const,
    base: compactionManifest.base,
    name: compactionManifest.title,
    instructions: compactionManifest.metadata.intent,
    patch: threadCompactionPatch,
  };
  const notificationsMod = {
    version: 1 as const,
    app: "t3" as const,
    base: notificationsManifest.base,
    name: notificationsManifest.title,
    instructions: notificationsManifest.metadata.intent,
    patch: threadNotificationsPatch,
  };
  const compactionId = reviewedT3Id(compactionMod);
  const notificationsId = reviewedT3Id(notificationsMod);
  expect(compactionId).toBe("t3:" + sourcePackages["thread-compaction"].patchId);
  expect(modArtwork(compactionMod)).toBe("thread-compaction");
  expect(modArtwork(notificationsMod)).toBe("thread-notifications");
  expect(orderedT3Mods([compactionMod, notificationsMod]).map((entry) => entry.kind)).toEqual([
    "thread-compaction",
    "thread-notifications",
  ]);

  let installed = false;
  const installedCalls: string[][] = [];
  source.mockReset().mockImplementation(async (request: { action: string; ids?: string[] }) => {
    if (request.action === "catalog") {
      return {
        base: compactionMod.base,
        mods: [compactionMod, notificationsMod],
        installedPatches: installed ? [compactionMod.patch] : [],
        editorPatches: [],
      };
    }
    if (request.action === "reviewedInstall") {
      installedCalls.push(request.ids ?? []);
      if (request.ids?.includes(compactionId)) installed = true;
    }
    if (request.action === "reviewedList" || request.action === "reviewedInstall") {
      return {
        reviewedStatus: {
          busy: false,
          canRetry: false,
          items: [
            {
              id: compactionId,
              appId: "t3",
              name: compactionMod.name,
              description: compactionMod.instructions,
              installed,
              canUndo: installed,
              phase: installed ? "installed" : "idle",
            },
            {
              id: notificationsId,
              appId: "t3",
              name: notificationsMod.name,
              description: notificationsMod.instructions,
              installed: false,
              canUndo: false,
              phase: "idle",
            },
          ],
        },
      };
    }
    return { apps: [], listings: [], publicMods: [], revoked: [] };
  });

  await removeEditor(t3App);
  expect(isAppInstalled("t3")).toBe(false);

  function PaletteHarness() {
    const search = useLauncherSearch();
    return (
      <>
        {search("thread compaction").flatMap((group) =>
          group.items.flatMap((item) =>
            item.kind === "action"
              ? [
                  <button
                    key={`${group.value}:${item.value}`}
                    type="button"
                    data-palette-group={group.value}
                    onClick={() => void item.run()}
                  >
                    <span>{item.title}</span>
                    {item.titleTrailingContent}
                  </button>,
                ]
              : [],
          ),
        )}
      </>
    );
  }

  try {
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <LauncherPaletteCatalog>
            <PaletteHarness />
          </LauncherPaletteCatalog>
          <LauncherHome entries={[]} initialPage="store" onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
        </TooltipProvider>
      </GTProvider>,
    );

    const paletteRow = screen.getByRole("button", {
      name: /Thread Compaction Mode.*T3 Code.*Get/,
    });
    await expect.element(paletteRow).toBeVisible();
    await expect.element(paletteRow).toHaveAttribute("data-palette-group", "store-mods");

    const searchInput = screen.getByRole("searchbox", { name: "Search" });
    await searchInput.fill("thread compaction");
    const compactionCard = screen.getByRole("article", { name: "Thread Compaction Mode" });
    await expect
      .element(
        compactionCard.getByRole("button", { name: "Get Thread Compaction Mode", exact: true }),
      )
      .toBeEnabled();
    await expect.element(compactionCard.getByText("for T3 Code")).toBeVisible();
    expect(
      Array.from(compactionCard.element().querySelectorAll("img")).some(
        (img) => img.getAttribute("src") === compactionIcon,
      ),
    ).toBe(true);

    await screen.getByRole("tab", { name: "Mods", exact: true }).click();
    const modsCompactionCard = screen.getByRole("article", { name: "Thread Compaction Mode" });
    await expect
      .element(
        modsCompactionCard.getByRole("button", { name: "Get Thread Compaction Mode", exact: true }),
      )
      .toBeEnabled();
    expect(
      Array.from(modsCompactionCard.element().querySelectorAll("img")).some(
        (img) => img.getAttribute("src") === compactionIcon,
      ),
    ).toBe(true);
    await modsCompactionCard.getByText("Thread Compaction Mode", { exact: true }).click();
    await expect
      .element(screen.getByRole("heading", { name: "Thread Compaction Mode" }))
      .toBeVisible();
    await vi.waitFor(() =>
      expect(
        [...document.images].some((img) => img.getAttribute("src") === compactionPreview),
      ).toBe(true),
    );
    await screen.getByRole("button", { name: "Back to mods" }).click();
    await searchInput.fill("thread notifications");
    await expect
      .element(screen.getByRole("button", { name: "Get Thread Notifications", exact: true }))
      .toBeEnabled();

    await paletteRow.click();
    await vi.waitFor(() => expect(installedCalls).toEqual([[compactionId]]));
  } finally {
    requestStoreDetail(null);
    await removeEditor(t3App);
  }
});
