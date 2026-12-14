import "~/index.css";
import { page } from "vite-plus/test/browser";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { StoreMods } from "./StoreMods";
import { editors } from "./library";
import { AppPreview, AppTile } from "./StoreArt";

const source = vi.hoisted(() => {
  // PdfCraft requires the Desktop package runtime when the library is imported.
  vi.stubGlobal("launcherPackages", { ensure: vi.fn(), remove: vi.fn() });
  return vi.fn();
});
vi.mock("./sourceClient", () => ({ hasT3: true, hasSource: true, source }));
vi.unstubAllGlobals();

it("keeps refresh available when a search misses a newly reviewed mod", async () => {
  source
    .mockResolvedValueOnce({ mods: [], editorPatches: ["excalidraw", "squoosh", "pdfcraft"] })
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValueOnce({
      mods: [
        { name: "Welcome question", instructions: "Change the welcome heading.", patch: "diff" },
      ],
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
  await screen.rerender(store("compare ocr"));
  await expect
    .element(screen.getByRole("button", { name: "Open PdfCraft for Compare OCR" }))
    .toBeVisible();
  await screen.rerender(store("batch compression"));
  await expect
    .element(screen.getByRole("button", { name: "Open Squoosh for Batch compression" }))
    .toBeVisible();
  await screen.rerender(store("code window"));
  await expect
    .element(screen.getByRole("button", { name: "Open Excalidraw for Code window" }))
    .toBeVisible();
  await expect.element(empty).not.toBeVisible();
  await screen.rerender(store("welcome question"));
  await expect.element(empty).toBeVisible();
  expect(source.mock.calls).toEqual([[{ action: "catalog" }]]);

  const refresh = screen.getByRole("button", { name: "Refresh T3 mods" });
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
  for (const row of screen.container.querySelectorAll("[data-app]")) {
    expect(row.querySelectorAll("section ul")).toHaveLength(3);
    expect(row.querySelectorAll("li").length).toBeGreaterThanOrEqual(6);
    const images = Array.from(row.querySelectorAll("img"));
    expect(images.length).toBeGreaterThanOrEqual(2);
    await Promise.all(images.map((image) => image.decode()));
    expect(images[0]!.currentSrc).toBe(images[1]!.currentSrc);
  }
});

it.each(["Simple Sidebar", "Browser Element Picker"])(
  "keeps unrelated patches called %s in ordinary results",
  async (name) => {
    source.mockResolvedValueOnce({
      mods: [{ name, instructions: "Unrelated edit", patch: "changed source" }],
    });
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

it("adds two T3 mods and an editor without blocking the next card, and reconnects after leaving", async () => {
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
    { appId: "squoosh", id: "squoosh:second", name: "Batch compression" },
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
    const add = screen.getByRole("button", { name: "Add " + item.name });
    await expect.element(add).toBeEnabled();
    await add.click();
  }
  expect([...started]).toEqual(items.map((i) => i.id));
  await expect.element(screen.getByRole("button", { name: "Cancel" }).first()).toBeVisible();
  await screen.rerender(<div />);
  finished = true;
  await screen.rerender(view());
  await expect.element(screen.getByRole("button", { name: "Remove Compact rows" })).toBeVisible();
  const group = screen.getByRole("button", { name: "Undo last change" });
  const single = screen.getByRole("button", { name: "Undo", exact: true });
  await expect.element(group).toBeEnabled();
  await expect.element(group).toHaveAccessibleDescription("Compact rows, Duplicate titles");
  await expect.element(single).toBeEnabled();
  await page.viewport(400, 740);
  await screen.rerender(view("compact"));
  await expect.element(single).not.toBeInTheDocument();
  await expect.element(screen.getByText("Compact rows, Duplicate titles")).toBeVisible();
  await group.click();
  expect(source).toHaveBeenCalledWith({ action: "reviewedUndo", ids: ["t3"] });
  expect([...started]).toEqual(["squoosh:second"]);
  await screen.rerender(view());
  await expect.element(group).not.toBeInTheDocument();
  for (const mod of mods) await screen.getByRole("button", { name: "Add " + mod.name }).click();
  await screen.getByRole("button", { name: "Remove Compact rows" }).click();
  await expect.element(screen.getByRole("button", { name: "Add Compact rows" })).toBeVisible();
  expect([...started]).toEqual(["squoosh:second", items[1]!.id]);
});
