import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { AppWindowMenu } from "./AppWindowMenu";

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

let setSeparate: (value: boolean) => void = () => {};

function setup(appId = "t3", desktop = false) {
  vi.clearAllMocks();
  mocks.onWindowChange.mockImplementation((listener) => {
    setSeparate = listener;
    return () => {};
  });
  let added = desktop;
  mocks.call.mockImplementation(async ({ action, enabled }) => {
    if (action === "desktopShortcut") {
      if (enabled !== undefined) added = enabled;
      return { enabled: added };
    }
    return {};
  });
  return render(
    <GTProvider translations={{ en: {} }} locale="en">
      <AppWindowMenu appId={appId} />
    </GTProvider>,
  );
}

it("renders nothing for apps without window controls", async () => {
  await using view = await setup("mail");
  expect(view.container.querySelector("button")).toBeNull();
  expect(mocks.call).not.toHaveBeenCalled();
});

it("opens a separate window and toggles the Desktop shortcut for the active app", async () => {
  await using _view = await setup();
  expect(mocks.call).toHaveBeenCalledWith({ action: "standaloneStatus" });
  await page.getByRole("button", { name: "Open in separate window", exact: true }).click();
  expect(mocks.call).toHaveBeenCalledWith({ action: "pop" });
  await page.getByRole("button", { name: "Window options", exact: true }).click();
  await item("Add to Desktop").click();
  expect(mocks.call).toHaveBeenCalledWith({ action: "desktopShortcut", enabled: true });
  await page.getByRole("button", { name: "Window options", exact: true }).click();
  await item("Remove from Desktop").click();
  expect(mocks.call).toHaveBeenCalledWith({ action: "desktopShortcut", enabled: false });
});

it("starts from the shortcut that already exists and hides the window action once separate", async () => {
  await using _view = await setup("t3", true);
  await act(() => setSeparate(true));
  await page.getByRole("button", { name: "Window options", exact: true }).click();
  await expect.element(item("Remove from Desktop")).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Open in separate window" }))
    .not.toBeInTheDocument();
});

it("reports a refused shortcut without exposing internal setup wording", async () => {
  await using _view = await setup();
  mocks.call.mockImplementation(async ({ action, enabled }) => {
    if (action === "desktopShortcut" && enabled !== undefined)
      throw new Error("Error: The T3 shortcut is only available in the installed Mac app.");
    return {};
  });
  await page.getByRole("button", { name: "Window options", exact: true }).click();
  await item("Add to Desktop").click();
  await vi.waitFor(() => expect(mocks.toast).toHaveBeenCalled());
  expect(mocks.toast.mock.calls[0]?.[0]).toMatchObject({
    type: "error",
    title: "Could not add to Desktop",
    description: undefined,
  });
});

it("offers a direct Mac install and then opens the standalone bundle", async () => {
  await using _view = await setup();
  mocks.call.mockImplementation(async () => ({ enabled: true }));
  await page.getByRole("button", { name: "Install as Mac app" }).click();
  expect(mocks.call).toHaveBeenCalledWith({ action: "standaloneInstall" });
  await page.getByRole("button", { name: "Open Mac app" }).click();
  expect(mocks.call).toHaveBeenCalledWith({ action: "standaloneOpen" });
});
