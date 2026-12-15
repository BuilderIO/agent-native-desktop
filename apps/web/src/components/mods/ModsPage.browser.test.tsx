import "~/index.css";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ModsStore } from "./ModsPage";
import { changeModStatus, type ModState } from "./modState";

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

it("turns a Discover card on and off without opening its details", async () => {
  function Store() {
    const [state, setState] = useState<ModState>({
      enabledStarterMods: [],
      pausedStarterMods: [],
    });
    return (
      <ModsStore
        state={state}
        change={(id, status) => setState((current) => changeModStatus(current, id, status))}
      />
    );
  }

  await using screen = await render(<Store />);
  const toggle = screen.getByRole("switch", { name: "Editorial SEO Suite" });
  await expect.element(toggle).not.toBeChecked();
  await toggle.click();
  await expect.element(toggle).toBeChecked();
  await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
  await toggle.click();
  await expect.element(toggle).not.toBeChecked();
});

it("filters Discover and Installed by the same app", async () => {
  await using screen = await render(
    <ModsStore
      state={{ enabledStarterMods: ["docs-editorial-seo"], pausedStarterMods: [] }}
      change={() => undefined}
    />,
  );
  const filter = screen.getByRole("combobox", { name: "Filter by app" });
  await expect.element(filter).toHaveTextContent("All apps");
  await filter.click();
  await page.getByRole("option", { name: "Mail", exact: true }).click();
  await expect.element(screen.getByRole("switch", { name: "3-Lane Triage Board" })).toBeVisible();
  await expect
    .element(screen.getByRole("switch", { name: "Editorial SEO Suite" }))
    .not.toBeInTheDocument();

  await screen.getByRole("button", { name: "Installed", exact: true }).click();
  await expect.element(screen.getByText("No installed mods for this app.")).toBeVisible();
  await filter.click();
  await page.getByRole("option", { name: "Docs", exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Editorial SEO Suite" })).toBeVisible();
});

it("submits an email to the Mod sharing waitlist", async () => {
  using fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
  await using screen = await render(
    <ModsStore
      state={{ enabledStarterMods: [], pausedStarterMods: [] }}
      change={() => undefined}
      signedInEmail="signed-in@example.com"
    />,
  );

  await screen.getByRole("button", { name: "Share your mod" }).click();
  const dialog = page.getByRole("dialog", { name: "Mod sharing coming soon" });
  await expect.element(dialog).toBeVisible();
  const input = dialog.getByRole("textbox", { name: "Email address" });
  await expect.element(input).toHaveValue("signed-in@example.com");
  const body = dialog.element().getBoundingClientRect();
  const field = input.element().getBoundingClientRect();
  expect(field.left - body.left).toBeGreaterThanOrEqual(16);
  expect(body.right - field.right).toBeGreaterThanOrEqual(16);
  await dialog.getByRole("button", { name: "Join waitlist" }).click();
  await expect.element(dialog.getByRole("status")).toHaveTextContent("You're on the list");
  expect(fetchSpy).toHaveBeenCalledWith(
    "/api/mod-sharing-waitlist",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ email: "signed-in@example.com" }),
    }),
  );
});
