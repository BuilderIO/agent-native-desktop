import "~/index.css";
import { sourcePackages } from "@agent-native/shell/sourcePackages";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { acquire, closeEditor, editors, liveTab, tabGeneration } from "./library";
import { StoreMods } from "./StoreMods";
import type { ModBatch } from "./reviewedGetQueue";

const host = vi.hoisted(() => ({ source: vi.fn(), batch: undefined as ModBatch | undefined }));
vi.mock("./sourceClient", () => ({ hasSource: true, hasT3: true, source: host.source }));
vi.mock("./reviewedGetQueue", async (load) => ({
  ...(await load<typeof import("./reviewedGetQueue")>()),
  getModBatch: (id: string) => (id === host.batch?.appId ? host.batch : undefined),
}));

it("confirms only the selected mod in a filtered batch and keeps the open drawing loaded", async () => {
  const app = editors.find((editor) => editor.id === "excalidraw")!;
  const items = (["excalidraw-code", "excalidraw-dark", "excalidraw-slides"] as const).map(
    (key) => ({
      id: app.id + ":" + sourcePackages[key].patchId,
      appId: app.id,
      name: sourcePackages[key].manifest.title,
      description: sourcePackages[key].manifest.summary,
    }),
  );
  host.batch = {
    appId: app.id,
    items: items.map(({ id, name }) => ({ id, name, state: "installed" })),
  };
  let removed: string | undefined;
  host.source.mockImplementation(async ({ action, ids }) => {
    if (action === "catalog") return { base: "0".repeat(40), mods: [], editorPatches: [app.id] };
    if (!action.startsWith("reviewed")) return {};
    if (action === "reviewedRemove") removed = ids[0];
    return {
      reviewedStatus: {
        busy: false,
        canRetry: false,
        items: items.map((item) => ({
          ...item,
          installed: item.id !== removed,
          canUndo: !removed || item.id === removed,
          phase: item.id === removed ? "idle" : "installed",
        })),
      },
    };
  });
  await acquire(app, "open");
  try {
    const opened = tabGeneration(app.id);
    expect(liveTab(app.id)).toBeDefined();
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <ConfirmDialogHost />
        <StoreMods query="present frames" onManage={vi.fn()} />
      </GTProvider>,
    );
    await screen.getByRole("button", { name: "Show mods" }).click();
    const batch = screen.getByRole("list", { name: "Mods in this batch" });
    const undo = screen.getByRole("button", { name: "Undo last change" });
    await expect.element(undo).toHaveTextContent("Undo 3 mods");
    const manage = batch.getByRole("button", { name: "Manage Fixed Dark Mode" });
    const ask = async () => {
      (manage.element() as HTMLElement).focus();
      await userEvent.keyboard("{Enter}");
      await page.getByRole("menuitem", { name: "Uninstall mod", exact: true }).click();
    };
    const dialog = page.getByRole("alertdialog", { name: "Uninstall Fixed Dark Mode?" });
    await ask();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(removed).toBeUndefined();
    expect(batch.getByRole("button", { name: /^Manage / }).elements()).toHaveLength(3);
    await ask();
    await dialog.getByRole("button", { name: "Uninstall mod" }).click();
    await expect.element(screen.getByText("2 installed")).toBeVisible();
    await expect.element(manage).not.toBeInTheDocument();
    await expect.element(undo).not.toBeInTheDocument();
    for (const name of ["Code window", "Present frames"]) {
      await expect.element(batch.getByRole("button", { name: "Manage " + name })).toBeEnabled();
    }
    expect(
      host.source.mock.calls.filter(([request]) => request.action === "reviewedRemove"),
    ).toEqual([[{ action: "reviewedRemove", ids: [items[1]!.id] }]]);
    expect(tabGeneration(app.id)).toBe(opened);
    expect(liveTab(app.id)?.pendingMods).toEqual(new Set([items[1]!.id]));
  } finally {
    closeEditor(app.id);
  }
});
