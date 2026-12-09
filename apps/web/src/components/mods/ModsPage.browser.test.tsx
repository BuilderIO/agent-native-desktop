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

  await screen.getByRole("button", { name: "Installed", exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Editorial SEO Suite" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Pause", exact: true })).toBeEnabled();
});

it("presents permissions before installing", async () => {
  const calls: string[][] = [];
  await using screen = await render(
    <ModsStore
      state={{ enabledStarterMods: [], pausedStarterMods: [] }}
      change={(id, status) => calls.push([id, status])}
    />,
  );

  await screen.getByRole("button", { name: /Editorial SEO Suite/ }).click();
  const detail = page.getByRole("dialog", { name: "Editorial SEO Suite" });
  await expect.element(detail.getByText("Requested permissions")).toBeVisible();
  expect(calls).toEqual([]);
  await detail.getByRole("button", { name: "Install", exact: true }).click();
  expect(calls).toEqual([["docs-editorial-seo", "installed"]]);
});
