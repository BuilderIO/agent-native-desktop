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
vi.mock("../launcher/library", async (original) => {
  const library = await original<typeof import("../launcher/library")>();
  return {
    ...library,
    useLibrary: () => {
      const session = library.useLibrary();
      return { ...session, library: { ...session.library, installed: { plannotator: {} } } };
    },
  };
});

// Plannotator keeps its mods in the host, outside the Store's reviewed catalog.
it("lists Plannotator's enabled mods under Installed and uninstalls one there", async () => {
  const enabled = new Set(["check-anchors", "check-overlaps"]);
  const changes: string[] = [];
  source.mockImplementation(async (request: Record<string, unknown>) => {
    if (request.action === "reviewedList")
      return { reviewedStatus: { busy: false, canRetry: false, items: [] } };
    if (request.action === "localWebSetMod") {
      changes.push(`${String(request.modId)}=${String(request.enabled)}`);
      if (request.enabled) enabled.add(String(request.modId));
      else enabled.delete(String(request.modId));
    }
    if (request.action === "localWebMods" || request.action === "localWebSetMod")
      return {
        localWebMods: ["check-anchors", "check-overlaps"].map((id) => ({
          id,
          name: id,
          description: "",
          enabled: enabled.has(id),
        })),
      };
    return {};
  });
  await page.viewport(900, 600);
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ModsStore state={{ enabledStarterMods: [], pausedStarterMods: [] }} change={vi.fn()} />
    </GTProvider>,
  );
  await expect.element(screen.getByText("Check anchors", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Check overlaps", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("No mods installed yet.")).not.toBeInTheDocument();
  expect(source).toHaveBeenCalledWith({ action: "localWebMods", id: "plannotator" });

  await screen.getByRole("button", { name: "Manage Check anchors" }).click();
  await page.getByRole("menuitem", { name: "Uninstall mod", exact: true }).click();
  await expect.element(screen.getByText("Check anchors", { exact: true })).not.toBeInTheDocument();
  await expect.element(screen.getByText("Check overlaps", { exact: true })).toBeVisible();
  expect(changes).toEqual(["check-anchors=false"]);
});
