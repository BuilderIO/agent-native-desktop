import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { AppDetailTabs } from "./AppDetailTabs";
import { LauncherHome } from "./LauncherHome";
import { StoreShare } from "./StoreShare";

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

const share = (mod?: string) => ({
  modTarget: () => null,
  copy: vi.fn(),
  mod,
  clearMod: vi.fn(),
  filter: undefined,
});

function longPage(mod?: string) {
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <StoreShare value={share(mod)}>
        <div data-testid="scroller" style={{ height: 400, overflowY: "auto" }}>
          <AppDetailTabs name="Demo" mods={<p style={{ height: 300 }}>Mod cards</p>}>
            <p style={{ height: 1200 }}>Overview text</p>
          </AppDetailTabs>
        </div>
      </StoreShare>
    </GTProvider>
  );
}

it("shows the Mods under the Overview and moves between them from the sticky toggle", async () => {
  await using screen = await render(longPage());
  const scroller = screen.getByTestId("scroller").element();
  const overview = screen.getByRole("tab", { name: "Overview" });
  const mods = screen.getByRole("tab", { name: "Mods" });
  await expect.element(screen.getByText("Mod cards")).toBeInTheDocument();
  await expect.element(overview).toHaveAttribute("aria-selected", "true");
  await mods.click();
  await expect.element(mods).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => scroller.scrollTop).toBeGreaterThan(1000);
  const bar = mods.element().closest("[class*=sticky]")!.getBoundingClientRect();
  expect(bar.top).toBe(scroller.getBoundingClientRect().top);
  await overview.click();
  await expect.poll(() => scroller.scrollTop).toBe(0);
  await expect.element(overview).toHaveAttribute("aria-selected", "true");
});

it("follows a scroll into the Mods and back", async () => {
  await using screen = await render(longPage());
  const scroller = screen.getByTestId("scroller").element();
  const mods = screen.getByRole("tab", { name: "Mods" });
  scroller.scrollTop = scroller.scrollHeight;
  await expect.element(mods).toHaveAttribute("aria-selected", "true");
  scroller.scrollTop = 100;
  await expect
    .element(screen.getByRole("tab", { name: "Overview" }))
    .toHaveAttribute("aria-selected", "true");
});

it("opens a linked mod already scrolled to the Mods", async () => {
  await using screen = await render(longPage("demo:mod"));
  const scroller = screen.getByTestId("scroller").element();
  await expect
    .element(screen.getByRole("tab", { name: "Mods" }))
    .toHaveAttribute("aria-selected", "true");
  await expect.poll(() => scroller.scrollTop).toBeGreaterThan(1000);
});
