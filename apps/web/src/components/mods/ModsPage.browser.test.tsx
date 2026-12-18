import "~/index.css";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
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

it("replaces the installed list with details, preserves pause and resume and restores focus", async () => {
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
  await expect.element(screen.getByText("Compatible app versions")).toBeVisible();
  await expect.element(screen.getByText("Requested permissions")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("heading", { name: "Installed" })).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("combobox", { name: "Filter by app" }))
    .not.toBeInTheDocument();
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
  await expect.element(screen.getByRole("heading", { name: "Installed" })).toBeVisible();
  await expect.element(screen.getByRole("combobox", { name: "Filter by app" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Editorial SEO Suite" })).toHaveFocus();
  await screen.getByRole("button", { name: "Manage Editorial SEO Suite" }).click();
  await expect.element(page.getByRole("menuitem", { name: "Uninstall mod" })).toBeEnabled();
});

it("offers only installed and paused apps and resets an emptied filter", async () => {
  const view = (pausedStarterMods: string[]) => (
    <ModsStore
      state={{ enabledStarterMods: ["docs-editorial-seo"], pausedStarterMods }}
      change={() => undefined}
    />
  );
  await using screen = await render(view(["mail-triage-lanes"]));
  const filter = screen.getByRole("combobox", { name: "Filter by app" });
  await expect.element(filter).toHaveTextContent("All apps");
  await filter.click();
  const mail = page.getByRole("option", { name: "Agent-Native Mail", exact: true });
  await mail.click();
  await expect.element(screen.getByRole("button", { name: "3-Lane Triage Board" })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Editorial SEO Suite" }))
    .not.toBeInTheDocument();
  await screen.rerender(view([]));
  await expect.element(filter).toHaveTextContent("All apps");
  await filter.click();
  await expect.element(mail).not.toBeInTheDocument();
  await page.getByRole("option", { name: "Agent-Native Docs", exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Editorial SEO Suite" })).toBeVisible();
});

it("explains uninstall and requires an explicit Uninstall click", async () => {
  const change = vi.fn();
  await using screen = await render(
    <>
      <ConfirmDialogHost />
      <ModsStore
        state={{ enabledStarterMods: ["docs-editorial-seo"], pausedStarterMods: [] }}
        change={change}
      />
    </>,
  );
  const ask = async () => {
    await screen.getByRole("button", { name: "Manage Editorial SEO Suite" }).click();
    await page.getByRole("menuitem", { name: "Uninstall mod", exact: true }).click();
  };
  const dialog = page.getByRole("alertdialog", {
    name: "Uninstall Editorial SEO Suite from Agent-Native Docs?",
  });
  await ask();
  await expect
    .element(
      dialog.getByText("This removes the mod from your workspace and stops it from running."),
    )
    .toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(change).not.toHaveBeenCalled();
  await ask();
  await dialog.getByRole("button", { name: "Uninstall mod", exact: true }).click();
  expect(change).toHaveBeenCalledExactlyOnceWith("docs-editorial-seo", "available");
});

it("shows unified starter batch outcomes while keeping paused items outside the installed count", async () => {
  await using screen = await render(
    <ModsStore
      state={{
        enabledStarterMods: ["docs-editorial-seo"],
        pausedStarterMods: ["mail-triage-lanes"],
      }}
      activity={[
        { id: "docs-editorial-seo", status: "installed", phase: "done" },
        { id: "mail-triage-lanes", status: "installed", phase: "done" },
        { id: "content-undo-one-change", status: "installed", phase: "failed" },
      ]}
      change={() => undefined}
    />,
  );
  await expect.element(screen.getByText("1 installed · 1 needs attention")).toBeVisible();
  await screen.getByRole("button", { name: "Show mods" }).click();
  const batch = screen.getByRole("list", { name: "Mods in this batch" });
  await expect.element(batch.getByText("Paused")).toBeVisible();
  await expect
    .element(batch.getByRole("button", { name: "Manage Editorial SEO Suite" }))
    .toBeEnabled();
  await expect
    .element(batch.getByRole("button", { name: "Manage 3-Lane Triage Board" }))
    .toBeEnabled();
  expect(batch.getByRole("button", { name: /^Manage / }).elements()).toHaveLength(2);
  const mod = batch.getByRole("button", { name: "Editorial SEO Suite" });
  await mod.click();
  await expect.element(screen.getByText("Compatible app versions")).toBeVisible();
  await screen.getByRole("button", { name: "Back to mods" }).click();
  await expect.element(mod).toHaveFocus();
});

it("keeps a queued starter mod cancellable without offering a Manage menu", async () => {
  const cancelQueued = vi.fn();
  await using screen = await render(
    <ModsStore
      state={{ enabledStarterMods: ["docs-editorial-seo"], pausedStarterMods: [] }}
      activity={[
        { id: "docs-editorial-seo", status: "installed", phase: "done" },
        { id: "mail-triage-lanes", status: "installed", phase: "queued" },
      ]}
      cancelQueued={cancelQueued}
      change={vi.fn()}
    />,
  );
  await screen.getByRole("button", { name: "Show mods" }).click();
  const batch = screen.getByRole("list", { name: "Mods in this batch" });
  await expect
    .element(batch.getByRole("button", { name: "Manage 3-Lane Triage Board" }))
    .not.toBeInTheDocument();
  await batch.getByRole("button", { name: "Cancel 3-Lane Triage Board" }).click();
  expect(cancelQueued).toHaveBeenCalledExactlyOnceWith("mail-triage-lanes");
});
