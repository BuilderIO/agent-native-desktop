import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { prefersSeparateWindow } from "./guestWindow";
import { WindowModeMenu } from "./WindowModeMenu";

const mocks = vi.hoisted(() => ({
  subscribe: vi.fn<(listener: (separate: boolean) => void) => () => void>(),
  call: vi.fn(
    async (_request: { action: string; nativeWindowMode?: string }) =>
      ({}) as Record<string, unknown>,
  ),
}));
vi.mock("./library", () => ({ hasMacTools: true }));
vi.mock("./sourceClient", () => ({
  hasT3: true,
  hasT3Shortcut: false,
  subscribeToT3Window: mocks.subscribe,
  source: mocks.call,
}));

const trigger = () => page.getByRole("button", { name: "Window layout" });
const option = (name: string) => page.getByRole("menuitemradio", { name, exact: true });

function setup(appId: string) {
  vi.clearAllMocks();
  mocks.call.mockImplementation(async ({ action, nativeWindowMode }) =>
    action === "nativeWindow" ? { nativeWindowMode: nativeWindowMode ?? "side-by-side" } : {},
  );
  return render(
    <GTProvider translations={{ en: {} }} locale="en">
      <WindowModeMenu appId={appId} />
    </GTProvider>,
  );
}

const menuClosed = () => expect.element(page.getByRole("menu")).not.toBeInTheDocument();

it("offers side by side and open separately for native apps, sharing one mode", async () => {
  await using view = await setup("appflowy");
  await trigger().click();
  await expect.element(page.getByRole("menuitemradio")).toHaveLength(2);
  await expect.element(option("Side by side")).toHaveAttribute("aria-checked", "true");
  await expect.element(page.getByText("Dock in window")).not.toBeInTheDocument();
  await option("Open separately").click();
  await menuClosed();
  expect(mocks.call).toHaveBeenCalledWith(
    expect.objectContaining({ action: "nativeWindow", nativeWindowMode: "off" }),
  );
  await view.rerender(
    <GTProvider translations={{ en: {} }} locale="en">
      <WindowModeMenu appId="dbeaver" />
    </GTProvider>,
  );
  await trigger().click();
  await expect.element(page.getByRole("menuitemradio")).toHaveLength(2);
  await expect.element(option("Open separately")).toHaveAttribute("aria-checked", "true");
  await userEvent.keyboard("{Escape}");
  await menuClosed();
});

it("offers only embedded and separate window for T3", async () => {
  await using _view = await setup("t3");
  await trigger().click();
  await expect.element(page.getByRole("menuitemradio")).toHaveLength(2);
  await expect.element(option("Embedded")).toHaveAttribute("aria-checked", "true");
  await option("Separate window").click();
  expect(mocks.call).toHaveBeenCalledWith({ action: "pop" });
  await menuClosed();
  mocks.subscribe.mock.calls.at(-1)![0](true);
  await trigger().click();
  await expect.element(option("Separate window")).toHaveAttribute("aria-checked", "true");
  option("Embedded").element().focus();
  await userEvent.keyboard("{Enter}");
  await menuClosed();
  expect(mocks.call).toHaveBeenLastCalledWith({ action: "dock" });
});

it("renders nothing for apps without window modes", async () => {
  await using view = await setup("mail");
  expect(view.container.querySelector("button")).toBeNull();
});

it("remembers only successful window choices for VS Code (OSS)", async () => {
  await using _view = await setup("code-server");
  expect(prefersSeparateWindow("code-server")).toBe(false);
  await trigger().click();
  await option("Separate window").click();
  await menuClosed();
  expect(mocks.call).toHaveBeenCalledWith({ action: "pop", id: "code-server" });
  expect(prefersSeparateWindow("code-server")).toBe(true);
  expect(prefersSeparateWindow("t3")).toBe(false);
  mocks.subscribe.mock.calls.at(-1)![0](true);
  await trigger().click();
  await expect.element(option("Separate window")).toHaveAttribute("aria-checked", "true");
  await option("Embedded").click();
  await menuClosed();
  expect(mocks.call).toHaveBeenLastCalledWith({ action: "dock", id: "code-server" });
  expect(prefersSeparateWindow("code-server")).toBe(false);
});
