import "~/index.css";
import { t3Guest } from "@agent-native/shell/t3Guest";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { LauncherHome } from "./LauncherHome";
import { activeEditor, closeEditor, editors, removeEditor } from "./library";

const { source, ensure, remove } = vi.hoisted(() => {
  const ensure = vi.fn();
  const remove = vi.fn();
  vi.stubGlobal("launcherPackages", { ensure, remove });
  return { source: vi.fn().mockResolvedValue({ apps: [] }), ensure, remove };
});
vi.mock("./sourceClient", () => ({ hasT3: true, hasSource: true, source }));

const confirmRemoval = vi.hoisted(() => vi.fn());
vi.mock("~/confirmDialog", () => ({ requestConfirmDialog: confirmRemoval }));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => vi.fn() }));
// The library captures its runtime during import. Restore the global before any tests.
vi.unstubAllGlobals();

it("retries the same editor after a failed first download without installing extra mods", async () => {
  const app = editors.find((editor) => editor.id === "figcraft")!;
  const pending = Promise.withResolvers<never>();
  ensure.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({
    url: "t3code://figcraft.artcraft.invalid/",
    version: app.web!.version,
    checkedAt: 1000,
  });
  try {
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <LauncherHome entries={[]} initialPage="store" onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
        </TooltipProvider>
      </GTProvider>,
    );
    await screen.getByRole("button", { name: "Get FigCraft" }).first().click();
    await expect.element(screen.getByText("Preparing FigCraft…")).toBeVisible();
    pending.reject(new Error("Editor download interrupted"));
    await expect.element(screen.getByText("Editor download interrupted")).toBeVisible();
    expect(activeEditor()).toBeNull();
    await screen.getByRole("button", { name: "Retry", exact: true }).click();
    await vi.waitFor(() => expect(activeEditor()).toBe(app.id));
    expect(ensure.mock.calls).toEqual([
      [app.id, "weekly"],
      [app.id, "weekly"],
    ]);
    expect(
      JSON.parse(localStorage.getItem("agent-native:launcher-library:v1")!).installed.figcraft.mods,
    ).toEqual([]);
    await expect.element(screen.getByText("Editor download interrupted")).not.toBeInTheDocument();
  } finally {
    closeEditor(app.id);
    await removeEditor(app);
  }
});

it("links the unofficial T3 listing to the guest README and repository", async () => {
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <LauncherHome entries={[]} initialPage="store" onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
      </TooltipProvider>
    </GTProvider>,
  );
  await screen.getByRole("button", { name: /T3 View app/ }).click();
  await expect.element(screen.getByText(/unofficial edition/)).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Project README" }))
    .toHaveAttribute("href", t3Guest.source + "#readme");
  await expect
    .element(screen.getByRole("link", { name: "GitHub repository" }))
    .toHaveAttribute("href", t3Guest.source);
});

it("explains the local Plannotator review and where Send returns feedback", async () => {
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <LauncherHome entries={[]} initialPage="store" onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
      </TooltipProvider>
    </GTProvider>,
  );
  await screen.getByRole("button", { name: /Plannotator Developer tools/ }).click();
  await expect.element(screen.getByRole("heading", { name: "About Plannotator" })).toBeVisible();
  await expect.element(screen.getByText(/one local plan/)).toBeVisible();
  await expect
    .element(screen.getByText(/Send to bring the review notes back to this tab/))
    .toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Project README" }))
    .toHaveAttribute("href", "https://github.com/backnotprop/plannotator#readme");
});

it("labels Excalidraw by its live edition and stays neutral until launch", async () => {
  const app = editors.find((editor) => editor.id === "excalidraw")!;
  ensure.mockClear();
  remove.mockClear();
  source.mockClear();
  try {
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <LauncherHome entries={[]} initialPage="store" onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
        </TooltipProvider>
      </GTProvider>,
    );
    const cards = [...screen.container.querySelectorAll("article [data-art]")];
    expect(cards.map((card) => card.getAttribute("data-art"))).toEqual([
      "excalidraw",
      "t3",
      "photocraft",
      "hyperframes",
      "figcraft",
      "orca",
    ]);
    for (const card of cards) await card.querySelector("img")!.decode();
    await expect.element(screen.getByRole("button", { name: "Get T3" })).toBeVisible();
    await page.getByRole("button", { name: /Orca View app/ }).click();
    await expect
      .element(page.getByRole("link", { name: "Open website" }))
      .toHaveAttribute("href", "https://orca.dev/download");
    await expect.element(page.getByRole("button", { name: "Get Orca" })).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Back" }).click();
    const open = screen.getByRole("button", { name: "Open Excalidraw", exact: true });
    const website = screen.getByRole("button", { name: "Open Excalidraw website" });
    expect(open.element().textContent?.trim()).toBe("Open");
    await expect.element(open).toBeVisible();
    await screen.getByRole("button", { name: /Excalidraw Drawing/ }).click();
    await expect
      .element(page.getByRole("link", { name: "Project website" }))
      .toHaveAttribute("href", "https://excalidraw.com/");
    await expect
      .element(page.getByRole("link", { name: "GitHub repository" }))
      .toHaveAttribute("href", "https://github.com/excalidraw/excalidraw");
    const about = screen.container.querySelector("main section");
    const features = [...about!.querySelectorAll("ul")];
    expect(about?.querySelectorAll("h3")).toHaveLength(3);
    expect(features).toHaveLength(3);
    for (const feature of features) {
      expect(feature.querySelectorAll("li").length).toBeGreaterThanOrEqual(2);
    }
    expect(features[1]?.textContent).toContain("same board in real time");
    expect(about?.nextElementSibling?.querySelectorAll("a")).toHaveLength(2);
    const hosted = screen.getByText("Hosted app", { exact: true });
    await expect.element(hosted).not.toBeInTheDocument();
    await expect.element(open).toBeVisible();
    await expect.element(screen.getByText("Mods", { exact: true })).not.toBeInTheDocument();
    await page.getByRole("button", { name: /Enlarge Excalidraw screenshot 1/ }).click();
    const dialog = page.getByRole("dialog");
    await expect.element(dialog).toBeVisible();
    await userEvent.keyboard("{ArrowRight}");
    await expect
      .element(dialog.getByRole("img"))
      .toHaveAttribute("alt", "Excalidraw screenshot 2 of 2");
    await userEvent.keyboard("{Escape}");
    await expect.element(dialog).not.toBeInTheDocument();
    await open.click();
    await vi.waitFor(() => expect(activeEditor()).toBe(app.id));
    await expect.element(website).toHaveTextContent("Open website");
    await expect.element(hosted).toBeVisible();
    await act(() => closeEditor(app.id));

    // A saved edition can differ from the last version recorded in My Apps.
    source.mockImplementation(async ({ action }) =>
      action === "editorStatus"
        ? {
            editionUrl: "t3code://excalidraw.artcraft.invalid/",
            activeVersion: "0.18.1",
            saved: true,
          }
        : { apps: [] },
    );
    await expect.element(open).toBeVisible();
    await open.click();
    await expect.element(screen.getByText("Local app", { exact: true })).toBeVisible();
    await expect.element(open).toBeVisible();
    await expect.element(website).not.toBeInTheDocument();
    await act(() => closeEditor(app.id));
    await expect.element(hosted).not.toBeInTheDocument();
    await expect.element(open).toBeVisible();
    confirmRemoval.mockResolvedValueOnce(true);
    await screen.getByRole("button", { name: "Remove from My Apps" }).click();
    expect(confirmRemoval).toHaveBeenCalledWith(
      "Remove Excalidraw from My Apps?",
      expect.anything(),
    );
    await expect
      .element(screen.getByRole("button", { name: "Remove from My Apps" }))
      .not.toBeInTheDocument();
    expect(ensure).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(
      source.mock.calls.every(
        ([request]) =>
          request.action === "localList" ||
          request.action === "catalog" ||
          (request.action === "editorStatus" && request.id === "excalidraw"),
      ),
    ).toBe(true);
  } finally {
    closeEditor(app.id);
    await removeEditor(app);
    source.mockResolvedValue({ apps: [] });
  }
});

it.each([
  { id: "hyperframes", button: "Get HyperFrames", version: "0.10.42" },
  { id: "plannotator", button: "Get Plannotator", version: "0.29.29" },
  { id: "drawdb", button: "Open drawDB website", version: "web" },
  { id: "worldmonitor", button: "Open World Monitor website", version: "web" },
])("retries a failed $id launch from the Store", async ({ id, button, version }) => {
  const app = editors.find((editor) => editor.id === id)!;
  let attempts = 0;
  source.mockImplementation(async ({ action, id }) => {
    if (action === "open" && id === app.id) {
      if (++attempts === 1) throw new Error("App unavailable");
      return { version };
    }
    return { apps: [] };
  });
  try {
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <LauncherHome entries={[]} initialPage="store" onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
        </TooltipProvider>
      </GTProvider>,
    );
    await screen.getByRole("button", { name: button, exact: true }).click();
    await expect.element(screen.getByText("App unavailable")).toBeVisible();
    expect(activeEditor()).toBeNull();
    await screen.getByRole("button", { name: "Retry", exact: true }).click();
    await vi.waitFor(() => expect(activeEditor()).toBe(app.id));
    expect(attempts).toBe(2);
  } finally {
    closeEditor(app.id);
    await removeEditor(app);
    source.mockResolvedValue({ apps: [] });
  }
});

it.each(["super-productivity", "pixelorama", "readest", "marimo", "drawdb"])(
  "shows the upstream website and source for %s without offering a package",
  async (id) => {
    const app = editors.find((entry) => entry.id === id)!;
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <LauncherHome entries={[]} initialPage="store" onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
        </TooltipProvider>
      </GTProvider>,
    );
    await screen
      .getByRole("button", { name: new RegExp("^" + app.name + " " + app.category) })
      .first()
      .click();
    await expect.element(screen.getByRole("heading", { name: "About " + app.name })).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Open " + app.name + " website" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "GitHub repository" }))
      .toHaveAttribute("href", app.source);
    await expect.element(screen.getByText("Hosted app", { exact: true })).toBeVisible();
    await expect
      .element(screen.getByText("Editable source", { exact: true }))
      .not.toBeInTheDocument();
  },
);
