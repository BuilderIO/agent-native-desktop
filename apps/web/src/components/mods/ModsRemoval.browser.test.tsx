import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { ModsStore } from "./ModsPage";

const { source } = vi.hoisted(() => ({ source: vi.fn() }));
vi.mock("../launcher/sourceClient", () => ({
  hasSource: true,
  hasT3: true,
  source,
  subscribeToT3Update: vi.fn(),
}));

it("keeps Undo for a removed mod without listing unrelated uninstalled mods", async () => {
  const calls: string[] = [];
  let installed = true;
  source.mockImplementation(async ({ action, ids }) => {
    if (action !== "reviewedList") calls.push([action, ...ids].join("/"));
    if (action === "reviewedRemove") installed = false;
    if (action === "reviewedUndo") installed = true;
    const code = {
      id: "excalidraw:code",
      name: "Code window",
      appId: "excalidraw",
      installed,
      canUndo: !installed,
      phase: installed ? "installed" : "idle",
    };
    return {
      reviewedStatus: {
        busy: false,
        canRetry: false,
        items: [
          code,
          {
            ...code,
            installed: false,
            canUndo: false,
            id: "squoosh:test",
            appId: "squoosh",
            name: "Unrelated",
            phase: "idle",
          },
        ],
      },
    };
  });
  await page.viewport(900, 600);
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ModsStore state={{ enabledStarterMods: [], pausedStarterMods: [] }} change={vi.fn()} />
    </GTProvider>,
  );
  const remove = screen.getByRole("button", { name: "Manage Code window" });
  await expect.element(remove).toBeEnabled();
  await screen.getByRole("combobox", { name: "Filter by app" }).click();
  await expect.element(page.getByRole("option", { name: "Squoosh" })).not.toBeInTheDocument();
  await page.getByRole("option", { name: "Excalidraw", exact: true }).click();
  await remove.click();
  await page.getByRole("menuitem", { name: "Uninstall mod", exact: true }).click();
  await remove.click();
  const undo = page.getByRole("menuitem", { name: "Undo last change", exact: true });
  await expect.element(undo).toBeEnabled();
  await expect
    .element(page.getByRole("menuitem", { name: "Uninstall mod", exact: true }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByText("Not installed", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Unrelated")).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Get Code window" }))
    .not.toBeInTheDocument();
  await undo.click();
  await expect.element(remove).toBeEnabled();
  expect(calls).toEqual(["reviewedRemove/excalidraw:code", "reviewedUndo/excalidraw"]);
});
