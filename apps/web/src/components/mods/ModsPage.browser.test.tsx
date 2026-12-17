import "~/index.css";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { createMemoryStorage } from "~/lib/storage";
import { act, render, stubGlobal } from "../../../test/render";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { ModsStore } from "./ModsPage";

// The waitlist tests supply their own offline transport, independent of local provider discovery.
vi.mock("../launcher/useAdaptationHost", () => ({
  useAdaptationHost: () => ({ local: { ready: false } }),
}));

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
      onBack={vi.fn()}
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
  await expect.element(page.getByRole("menuitem", { name: "Uninstall" })).toBeEnabled();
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
    await page.getByRole("menuitem", { name: "Uninstall", exact: true }).click();
  };
  const dialog = page.getByRole("alertdialog", { name: "Uninstall Editorial SEO Suite?" });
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
  await dialog.getByRole("button", { name: "Uninstall", exact: true }).click();
  expect(change).toHaveBeenCalledExactlyOnceWith("docs-editorial-seo", "available");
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
  const pending = Promise.withResolvers<Response>();
  fetchSpy.mockReturnValueOnce(pending.promise);
  const join = dialog.getByRole("button", { name: "Join waitlist" });
  await join.click();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Share your mod" }).click();
  await input.fill("another@example.test");
  await act(async () => pending.resolve(new Response()));
  await expect.element(input).toHaveValue("another@example.test");
  await join.click();
  await expect.element(dialog.getByRole("status")).toHaveTextContent("You're on the list");
  expect(fetchSpy).toHaveBeenCalledWith(
    "/api/mod-sharing-waitlist",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ email: "another@example.test" }),
    }),
  );
});

it("closes the waitlist on account change and retries only the current offline signup", async () => {
  using _storage = stubGlobal("localStorage", createMemoryStorage());
  const key = "t3:mod-sharing-waitlist:pending";
  localStorage.setItem(key, JSON.stringify(["unrelated@example.test"]));
  using request = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValue(new Response());
  const view = (email: string) => (
    <ModsStore
      state={{ enabledStarterMods: [], pausedStarterMods: [] }}
      change={vi.fn()}
      signedInEmail={email}
    />
  );
  await using screen = await render(view("first@example.test"));
  const open = screen.getByRole("button", { name: "Share your mod" });
  await open.click();
  const dialog = page.getByRole("dialog");
  const input = dialog.getByRole("textbox", { name: "Email address" });
  await input.fill("draft@example.test");
  await screen.rerender(view("second@example.test"));
  await expect.element(dialog).not.toBeInTheDocument();
  await open.click();
  await expect.element(input).toHaveValue("second@example.test");
  await dialog.getByRole("button", { name: "Join waitlist" }).click();
  await expect.element(dialog.getByText(/Saved on this device/)).toBeVisible();
  await expect.element(input).toHaveValue("second@example.test");
  expect(localStorage.getItem(key)).toBe(
    JSON.stringify(["unrelated@example.test", "second@example.test"]),
  );
  await dialog.getByRole("button", { name: "Retry" }).click();
  await expect.element(dialog.getByRole("status")).toHaveTextContent("You're on the list");
  expect(request.mock.calls.map(([, init]) => init?.body)).toEqual(
    Array(2).fill(JSON.stringify({ email: "second@example.test" })),
  );
  expect(localStorage.getItem(key)).toBe(JSON.stringify(["unrelated@example.test"]));
});
