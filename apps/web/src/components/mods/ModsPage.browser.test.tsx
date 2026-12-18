import "~/index.css";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ModsStore } from "./ModsPage";

vi.mock("../onboarding/starterCatalog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../onboarding/starterCatalog")>()),
  STARTER_MODS: (await import("./catalog.test-fixtures")).FIXTURE_MODS,
}));

it("shows onboarding selections in Installed", async () => {
  await using screen = await render(
    <ModsStore
      state={{
        enabledStarterMods: ["docs-editorial-seo"],
        pausedStarterMods: [],
      }}
      change={() => undefined}
    />,
  );

  await expect.element(screen.getByRole("button", { name: "Editorial SEO Suite" })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Manage Editorial SEO Suite" }))
    .toBeEnabled();
  await expect
    .element(screen.getByRole("button", { name: "Pause", exact: true }))
    .not.toBeInTheDocument();
});

it("opens management directly and preserves permissions, pause and resume without switches", async () => {
  const change = vi.fn();
  const view = (paused: boolean) => (
    <ModsStore
      state={{
        enabledStarterMods: paused ? [] : ["docs-editorial-seo"],
        pausedStarterMods: paused ? ["docs-editorial-seo"] : [],
      }}
      change={change}
    />
  );
  await using screen = await render(view(false));
  await expect.element(screen.getByRole("switch")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Discover")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Editorial SEO Suite" }).click();
  await expect.element(screen.getByText("Requested permissions")).toBeVisible();
  await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
  expect(change).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Manage Editorial SEO Suite" }).click();
  await page.getByRole("menuitem", { name: "Pause", exact: true }).click();
  expect(change).toHaveBeenCalledWith("docs-editorial-seo", "paused");
  await screen.rerender(view(true));
  await screen.getByRole("button", { name: "Manage Editorial SEO Suite" }).click();
  await page.getByRole("menuitem", { name: "Resume", exact: true }).click();
  expect(change).toHaveBeenCalledWith("docs-editorial-seo", "installed");
  await screen.getByRole("button", { name: "Back to mods" }).click();
  await screen.getByRole("button", { name: "Manage Editorial SEO Suite" }).click();
  await expect.element(page.getByRole("menuitem", { name: "Uninstall" })).toBeEnabled();
});

it("filters installed mods by app", async () => {
  await using screen = await render(
    <ModsStore
      state={{ enabledStarterMods: ["docs-editorial-seo"], pausedStarterMods: [] }}
      change={() => undefined}
    />,
  );
  const filter = screen.getByRole("combobox", { name: "Filter by app" });
  await expect.element(filter).toHaveTextContent("All apps");
  await filter.click();
  await page.getByRole("option", { name: "Agent-Native Mail", exact: true }).click();
  await expect.element(screen.getByText("No installed mods for this app.")).toBeVisible();
  await filter.click();
  await page.getByRole("option", { name: "Agent-Native Docs", exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Editorial SEO Suite" })).toBeVisible();
});
