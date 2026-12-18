import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { Menu, MenuPopup, MenuTrigger } from "../ui/menu";
import { AdvancedMenuItems, registerAdvancedActions } from "./customModAdvanced";
import { isChatShown, setEditor, toggleDrawer, useLibrary } from "./library";

function Panel() {
  const state = useLibrary();
  return <p data-testid="chat">{isChatShown(state) ? "chat shown" : "chat hidden"}</p>;
}

it("keeps Chat beside the Mods drawer at wide and narrow widths", async () => {
  for (const width of [1500, 640]) {
    await page.viewport(width, 800);
    await using screen = await render(<Panel />);
    setEditor("excalidraw", true);
    await expect.element(screen.getByText("chat shown")).toBeVisible();
    toggleDrawer();
    await expect.element(screen.getByText("chat shown")).toBeVisible();
    toggleDrawer();
    await expect.element(screen.getByText("chat shown")).toBeVisible();
    setEditor(null);
  }
});

it("lists Get latest version, Review changes and Restore previous version under Advanced", async () => {
  const run = vi.fn();
  const off = registerAdvancedActions("figcraft", [
    { action: "latest", run },
    { action: "review", run },
    { action: "restore", run },
  ]);
  try {
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <Menu>
          <MenuTrigger>More</MenuTrigger>
          <MenuPopup>
            <AdvancedMenuItems appId="figcraft" />
          </MenuPopup>
        </Menu>
      </GTProvider>,
    );
    await screen.getByText("More").click();
    await screen.getByText("Advanced").click();
    for (const name of ["Get latest version", "Review changes", "Restore previous version"])
      await expect.element(page.getByRole("menuitem", { name })).toBeVisible();
    await page.getByRole("menuitem", { name: "Review changes" }).click();
    expect(run).toHaveBeenCalledOnce();
  } finally {
    off();
  }
});
