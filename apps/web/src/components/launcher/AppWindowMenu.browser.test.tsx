import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { act, render, stubGlobal } from "../../../test/render";
import { AppWindowMenu } from "./AppWindowMenu";
import { useLocalTab } from "./useLocalTab";

const mocks = vi.hoisted(() => ({
  onWindowChange: vi.fn<(listener: (separate: boolean) => void) => () => void>(),
  toast: vi.fn(),
  call: vi.fn(
    async (_request: { action: string; enabled?: boolean }) => ({}) as Record<string, unknown>,
  ),
}));
vi.mock("./sourceClient", () => ({
  hasT3: true,
  hasT3Shortcut: true,
  subscribeToT3Window: mocks.onWindowChange,
  source: mocks.call,
}));
vi.mock("../ui/toast", () => ({ toastManager: { add: mocks.toast } }));

const item = (name: string) => page.getByRole("menuitem", { name, exact: true });
const trigger = () => page.getByRole("button", { name: "Window options" });

function NativeSlot() {
  const ref = useLocalTab(true, () => {}, null);
  return <div ref={ref} className="h-80 w-full" />;
}

function setup({ appId = "t3", desktop = false, native = false, frame = false } = {}) {
  vi.clearAllMocks();
  mocks.onWindowChange.mockReturnValue(() => {});
  let installed = false;
  mocks.call.mockImplementation(async ({ action, enabled }) => {
    if (action === "desktopShortcut") {
      if (enabled === false) desktop = false;
      return { enabled: desktop };
    }
    if (action === "standaloneInstall") installed = true;
    return { enabled: installed };
  });
  return render(
    <GTProvider translations={{ en: {} }} locale="en">
      <AppWindowMenu appId={appId} />
      {native ? (
        <NativeSlot />
      ) : frame ? (
        <iframe
          sandbox="allow-same-origin"
          title="Offline app"
          srcDoc="<button>Retry</button>"
          className="block w-full h-80"
        />
      ) : null}
    </GTProvider>,
  );
}

it("renders nothing for apps without window controls", async () => {
  await using view = await setup({ appId: "mail" });
  expect(view.container.querySelector("button")).toBeNull();
  expect(mocks.call).not.toHaveBeenCalled();
});

it("keeps the native guest attached while Electron owns the popup", async () => {
  const menu = Promise.withResolvers<null>();
  const showContextMenu = vi.fn(() => menu.promise);
  using _bridge = stubGlobal("desktopBridge", { showContextMenu });
  await using screen = await setup({ native: true });
  const button = screen.getByRole("button", { name: "Window options" });
  await expect.element(button).toBeVisible();
  expect(mocks.call).toHaveBeenCalledWith(
    expect.objectContaining({ action: "bounds", rect: expect.any(Object) }),
  );
  await button.click();
  await vi.waitFor(() => expect(showContextMenu).toHaveBeenCalledOnce());
  await expect.element(button).toHaveAttribute("aria-expanded", "true");
  await act(() => menu.resolve(null));
  await expect.element(button).toHaveAttribute("aria-expanded", "false");
  expect(mocks.call).not.toHaveBeenCalledWith(
    expect.objectContaining({ action: "bounds", rect: null }),
  );
  expect(mocks.call).not.toHaveBeenCalledWith(
    expect.objectContaining({ action: expect.stringMatching(/^(open|close|pop)$/) }),
  );
});

it("keeps an offline frame in place across Escape, click outside, and menu selection", async () => {
  await page.viewport(390, 510);
  await using screen = await setup({ frame: true });
  const frame = screen.container.querySelector("iframe")!;
  await vi.waitFor(() => expect(frame.contentDocument?.body.textContent).toBe("Retry"));
  const original = frame.contentDocument;
  expect(screen.container.querySelectorAll("button")).toHaveLength(1);
  trigger().element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(item("Install as Mac app")).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(trigger()).toHaveFocus();
  await trigger().click();
  await expect.element(item("Open in new window")).toBeVisible();
  await userEvent.click(document.body, { position: { x: 350, y: 10 } });
  await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
  await trigger().click();
  await item("Open in new window").click();
  expect(mocks.call).toHaveBeenCalledWith({ action: "pop" });
  expect(frame.contentDocument).toBe(original);
  expect(frame.isConnected).toBe(true);
});

it("keeps the window action available if Mac app status is unavailable", async () => {
  await using _view = await setup();
  mocks.call.mockRejectedValueOnce(new Error("Not available"));
  await trigger().click();
  await expect.element(page.getByRole("menuitem")).toHaveLength(1);
  await item("Open in new window").click();
  expect(mocks.call).toHaveBeenCalledWith({ action: "pop" });
});

it("offers removal only for an existing shortcut, including when separate", async () => {
  await using _view = await setup({ desktop: true });
  await act(() => mocks.onWindowChange.mock.calls[0]![0](true));
  await trigger().click();
  await expect.element(item("Open in new window")).not.toBeInTheDocument();
  await item("Remove from Desktop").click();
  expect(mocks.call).toHaveBeenCalledWith({ action: "desktopShortcut", enabled: false });
  await trigger().click();
  await expect.element(item("Install as Mac app")).toBeVisible();
  await expect.element(page.getByRole("menuitem")).toHaveLength(1);
  await userEvent.keyboard("{Escape}");
});

it("reports a refused removal without exposing internal setup wording", async () => {
  await using _view = await setup({ desktop: true });
  await trigger().click();
  await expect.element(item("Remove from Desktop")).toBeVisible();
  mocks.call.mockRejectedValueOnce(
    new Error("The T3 shortcut is only available in the installed Mac app."),
  );
  await item("Remove from Desktop").click();
  await vi.waitFor(() => expect(mocks.toast).toHaveBeenCalled());
  expect(mocks.toast.mock.calls[0]?.[0]).toMatchObject({
    type: "error",
    title: "Could not remove from Desktop",
    description: undefined,
  });
});

it("installs from the menu, then opens the standalone bundle on the next visit", async () => {
  await using _view = await setup();
  await trigger().click();
  await expect.element(page.getByRole("menuitem")).toHaveLength(2);
  await item("Install as Mac app").click();
  expect(mocks.call).toHaveBeenCalledWith({ action: "standaloneInstall" });
  await trigger().click();
  await item("Open Mac app").click();
  expect(mocks.call).toHaveBeenCalledWith({ action: "standaloneOpen" });
});
