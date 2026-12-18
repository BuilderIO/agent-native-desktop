import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../test/render";
import { openCommandPalette } from "../commandPaletteBus";
import { CommandPalette } from "./CommandPalette";
import { acquire, editors } from "./launcher/library";

vi.mock("./launcher/library", async (original) => ({
  ...(await original<typeof import("./launcher/library")>()),
  acquire: vi.fn(),
}));
vi.mock("./launcher/useStorePreview", async (original) => ({
  ...(await original<typeof import("./launcher/useStorePreview")>()),
  useInstalledApps: () => ({
    installedApps: editors.filter((app) => ["excalidraw", "figcraft"].includes(app.id)),
    loaded: true,
  }),
}));

it("selects installed Excalidraw immediately and opens it once from the launcher", async () => {
  using _runtime = vi
    .spyOn(window.localStorage, "getItem")
    .mockImplementation((key) => (key === "agent-native:launcher-preview" ? "1" : null));
  await using _screen = await render(<CommandPalette>{null}</CommandPalette>, { router: "/" });
  openCommandPalette({});
  const input = page.getByRole("combobox");
  await expect.element(input).toHaveFocus();
  await userEvent.keyboard("a");
  const options = page.getByRole("option");
  await expect.element(options.first()).toHaveAttribute("data-active");
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(options.nth(1)).toHaveAttribute("data-active");
  await input.fill("excali");
  await expect
    .poll(() => document.querySelector('[role="option"][data-active]')?.textContent)
    .toMatch(/Excalidraw.*Open/);
  await expect.element(options.first()).toHaveAttribute("data-active");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(acquire).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: "excalidraw" }),
      "open",
    ),
  );
});
