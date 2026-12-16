import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { LauncherHome } from "./LauncherHome";

vi.mock("./sourceClient", () => ({
  subscribeToT3Update: vi.fn(),
  hasT3: true,
  hasSource: true,
  source: vi.fn().mockResolvedValue({ apps: [] }),
}));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => vi.fn() }));

it.each(["DBeaver", "PostHog"])("shows only Overview and Mods on %s", async (name) => {
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <LauncherHome initialPage="store" entries={[]} onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
      </TooltipProvider>
    </GTProvider>,
  );
  await screen.getByRole("searchbox", { name: "Search" }).fill(name);
  await screen
    .getByRole("button", { name: new RegExp("^" + name) })
    .first()
    .click();
  await expect.element(screen.getByRole("tab", { name: "Overview" })).toBeVisible();
  await expect.element(screen.getByRole("tab", { name: "Mods" })).toBeVisible();
  await expect.element(screen.getByRole("tab", { name: "Agents" })).not.toBeInTheDocument();
  expect(screen.container.querySelectorAll('[role="tab"]')).toHaveLength(2);
  expect(screen.container.querySelector('[role="tab"] svg')).toBeNull();
  expect(screen.container.textContent).not.toMatch(/ask an agent about it/);
});
