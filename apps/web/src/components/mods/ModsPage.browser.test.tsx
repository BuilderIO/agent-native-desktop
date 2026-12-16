import "~/index.css";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { createMemoryStorage } from "~/lib/storage";
import { act, render, stubGlobal } from "../../../test/render";
import { ModsStore } from "./ModsPage";
import { changeModStatus, type ModState } from "./modState";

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
