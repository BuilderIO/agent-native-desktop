import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { AgentMentionsMod, matchesAgentMentions } from "./AgentMentionsMod";
import { acquire, toggleMod } from "./library";

const state = vi.hoisted(() => ({ installed: {} as Record<string, { mods: string[] }> }));
vi.mock("./library", async (original) => ({
  ...(await original<typeof import("./library")>()),
  useLibrary: () => ({ library: state, busy: null, getting: [] }),
  toggleMod: vi.fn(),
  acquire: vi.fn(),
}));

it.each(["FigCraft", "PhotoCraft"])("offers a removable mention mod for %s", async (app) => {
  const id = app.toLowerCase();
  const name = "Agent mentions for " + app;
  expect(matchesAgentMentions(id, "MENTIONS")).toBe(true);
  expect(matchesAgentMentions(id, "History wipe")).toBe(false);
  expect(matchesAgentMentions("pdfcraft", "")).toBe(false);
  vi.clearAllMocks();
  state.installed = { [id]: { mods: [] } };
  const view = () => (
    <GTProvider translations={{ en: {} }} locale="en">
      <AgentMentionsMod appId={id} />
    </GTProvider>
  );
  await using screen = await render(view());
  const button = (label: string) => screen.getByRole("button", { name: label, exact: true });
  await button(name).click();
  await expect.element(screen.getByRole("group", { name: "Screenshots" })).toBeVisible();
  expect(toggleMod).not.toHaveBeenCalled();
  await button("Get " + name).click();
  expect(toggleMod).toHaveBeenCalledExactlyOnceWith(id, "agent-mentions", true);
  expect(acquire).not.toHaveBeenCalled();
  state.installed = { [id]: { mods: ["agent-mentions"] } };
  await screen.rerender(view());
  await button("Manage " + name).click();
  await page.getByRole("menuitem", { name: "Uninstall mod", exact: true }).click();
  expect(toggleMod).toHaveBeenLastCalledWith(id, "agent-mentions", false);
  const setup = Promise.withResolvers<void>();
  vi.mocked(acquire).mockReturnValueOnce(setup.promise);
  state.installed = {};
  await screen.rerender(view());
  await button("Get " + name).click();
  await expect
    .element(screen.getByRole("progressbar", { name: "Installing… " + name }))
    .toBeVisible();
  await expect.element(button("Get " + name)).not.toBeInTheDocument();
  await act(async () => {
    setup.resolve();
    await setup.promise;
  });
  await expect.element(button("Get " + name)).toBeEnabled();
  expect(acquire).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ id }),
    "get",
    "agent-mentions",
  );
});
