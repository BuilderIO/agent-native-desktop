import "~/index.css";

import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ModsStore } from "./ModsPage";

it("submits an email to the Mod sharing waitlist", async () => {
  using fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
  await using screen = await render(
    <ModsStore
      state={{ enabledStarterMods: ["mail-priority-inbox"], pausedStarterMods: [] }}
      save={() => undefined}
      signedInEmail="signed-in@example.com"
    />,
  );

  await screen.getByRole("button", { name: "Installed", exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Priority Inbox" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Pause", exact: true })).toBeEnabled();

  await screen.getByRole("button", { name: "Share your mod" }).click();
  const dialog = page.getByRole("dialog", { name: "Mod sharing coming soon" });
  await expect.element(dialog).toBeVisible();
  const input = dialog.getByRole("textbox", { name: "Email address" });
  await expect.element(input).toHaveValue("signed-in@example.com");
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

it("enables cross-app recipes and sends a customization prompt to Advisor", async () => {
  const calls: string[][] = [];
  const prompts: string[] = [];
  await using screen = await render(
    <ModsStore
      state={{ enabledStarterMods: [], pausedStarterMods: [] }}
      save={(state) => calls.push([...state.enabledStarterMods])}
      askAdvisor={(prompt) => prompts.push(prompt)}
    />,
  );

  await screen.getByRole("button", { name: "Recipes", exact: true }).click();
  await expect.element(screen.getByText("Meeting notes to To-Dos", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Morning Rollup", { exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "Enable", exact: true }).first().click();
  expect(calls).toEqual([["recipe-meeting-notes-to-todos"]]);
  await screen.getByRole("button", { name: "Ask Advisor", exact: true }).first().click();
  expect(prompts).toEqual([
    "Help me customize the Meeting notes to To-Dos recipe. After a meeting in Granola or the built-in meeting recorder, suggest prioritized To-Dos in Advisor. Only add them to Tasks after I click Yes, then open Tasks on the right.",
  ]);
});
