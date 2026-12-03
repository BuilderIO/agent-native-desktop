import "~/index.css";

import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ModsStore } from "./ModsPage";

it("shows onboarding selections in Installed and opens the org sharing dialog", async () => {
  await using screen = await render(
    <ModsStore
      state={{ enabledStarterMods: ["mail-priority-inbox"], pausedStarterMods: [] }}
      save={() => undefined}
    />,
  );

  await screen.getByRole("button", { name: "Installed", exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Priority Inbox" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Pause", exact: true })).toBeEnabled();

  await screen.getByRole("button", { name: "Share your mod" }).click();
  const dialog = page.getByRole("dialog", { name: "Coming soon: org sharing" });
  await expect.element(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
});

it("filters Discover listings and presents permissions before installing", async () => {
  const calls: string[][] = [];
  await using screen = await render(
    <ModsStore
      state={{ enabledStarterMods: [], pausedStarterMods: [] }}
      save={(state) => calls.push([...state.enabledStarterMods])}
    />,
  );

  await screen.getByRole("button", { name: "Brain", exact: true }).click();
  await expect.element(screen.getByText("Priority Inbox", { exact: true })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: /Clips in Brain/ }).click();
  const detail = page.getByRole("dialog", { name: "Clips in Brain" });
  await expect.element(detail.getByText("Requested permissions")).toBeVisible();
  expect(calls).toEqual([]);
  await detail.getByRole("button", { name: "Install", exact: true }).click();
  expect(calls).toEqual([["brain-clips"]]);
});
