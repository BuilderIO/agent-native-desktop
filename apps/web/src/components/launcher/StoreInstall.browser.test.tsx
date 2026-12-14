import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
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

it("leads with T3 and opens Excalidraw as a website without claiming a download or mods", async () => {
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
    await expect.element(screen.getByRole("heading", { name: "Editable source" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Get T3" })).toBeVisible();
    const t3 = screen.getByRole("button", { name: /^T3 Mods/ }).element();
    const fig = screen.getByRole("button", { name: /FigCraft View app/ }).element();
    expect(t3.compareDocumentPosition(fig) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const website = screen.getByRole("button", { name: "Open Excalidraw website" });
    await expect.element(website).toHaveTextContent("Open website");
    await screen.getByRole("button", { name: /Excalidraw Drawing/ }).click();
    await expect.element(screen.getByText("Hosted app", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Mods", { exact: true })).not.toBeInTheDocument();
    await website.click();
    await vi.waitFor(() => expect(activeEditor()).toBe(app.id));
    await expect.element(website).toHaveTextContent("Open website");
    await act(() => closeEditor(app.id));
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
          (request.action === "editorStatus" && request.id === "excalidraw"),
      ),
    ).toBe(true);
  } finally {
    closeEditor(app.id);
    await removeEditor(app);
  }
});

it.each([
  { id: "hyperframes", button: "Get HyperFrames", version: "0.10.42" },
  { id: "plannotator", button: "Get Plannotator", version: "0.29.29" },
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
