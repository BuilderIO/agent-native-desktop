import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { WindowModeMenu } from "./WindowModeMenu";

const mocks = vi.hoisted(() => ({
  call: vi.fn(
    async (_request: { action: string; nativeWindowMode?: string }) =>
      ({}) as Record<string, unknown>,
  ),
}));
vi.mock("./sourceClient", () => ({
  hasT3: true,
  hasT3Shortcut: false,
  subscribeToT3Window: () => () => {},
  source: mocks.call,
}));

const trigger = () => page.getByRole("button", { name: "Window layout" });
const option = (name: string) => page.getByRole("menuitemradio", { name, exact: true });

function setup(appId: string) {
  vi.clearAllMocks();
  mocks.call.mockImplementation(async ({ action, nativeWindowMode }) =>
    action === "nativeWindow" ? { nativeWindowMode: nativeWindowMode ?? "docked" } : {},
  );
  return render(
    <GTProvider translations={{ en: {} }} locale="en">
      <WindowModeMenu appId={appId} />
    </GTProvider>,
  );
}

const menuClosed = () => expect.element(page.getByRole("menu")).not.toBeInTheDocument();

it("offers dock, side by side and separate window for native apps, sharing one mode", async () => {
  await using view = await setup("appflowy");
  await trigger().click();
  await expect.element(page.getByRole("menuitemradio")).toHaveLength(3);
  await expect.element(option("Dock in window")).toHaveAttribute("aria-checked", "true");
  await option("Side by side").click();
  await menuClosed();
  expect(mocks.call).toHaveBeenCalledWith(
    expect.objectContaining({ action: "nativeWindow", nativeWindowMode: "side-by-side" }),
  );
  await trigger().click();
  await expect.element(option("Side by side")).toHaveAttribute("aria-checked", "true");
  await option("Separate window").click();
  await menuClosed();
  expect(mocks.call).toHaveBeenCalledWith(
    expect.objectContaining({ action: "nativeWindow", nativeWindowMode: "off" }),
  );
  for (const appId of ["dbeaver", "agent-native-git"]) {
    await view.rerender(
      <GTProvider translations={{ en: {} }} locale="en">
        <WindowModeMenu appId={appId} />
      </GTProvider>,
    );
    await trigger().click();
    await expect.element(page.getByRole("menuitemradio")).toHaveLength(3);
    await expect.element(option("Separate window")).toHaveAttribute("aria-checked", "true");
    await userEvent.keyboard("{Escape}");
    await menuClosed();
  }
});

it("offers only embedded and separate window for T3", async () => {
  await using _view = await setup("t3");
  await trigger().click();
  await expect.element(page.getByRole("menuitemradio")).toHaveLength(2);
  await expect.element(option("Embedded")).toHaveAttribute("aria-checked", "true");
  await option("Separate window").click();
  expect(mocks.call).toHaveBeenCalledWith({ action: "pop" });
});

it("renders nothing for apps without window modes", async () => {
  await using view = await setup("mail");
  expect(view.container.querySelector("button")).toBeNull();
});
