import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { T3MacAppMenu } from "./T3MacAppMenu";
import { WindowModeMenu } from "./WindowModeMenu";

const mocks = vi.hoisted(() => ({
  call: vi.fn(
    async (_request: { action: string; enabled?: boolean }) => ({}) as Record<string, unknown>,
  ),
}));
vi.mock("./sourceClient", () => ({
  hasT3: true,
  hasT3Shortcut: true,
  subscribeToT3Window: () => () => {},
  source: mocks.call,
}));

function setup(status: { installed: boolean; onDesktop: boolean; updatePending?: boolean }) {
  vi.clearAllMocks();
  mocks.call.mockImplementation(async ({ action }) =>
    action === "standaloneStatus"
      ? { enabled: status.installed, updatePending: status.updatePending === true }
      : action === "desktopShortcut"
        ? { enabled: status.onDesktop }
        : {},
  );
  return render(
    <GTProvider translations={{ en: {} }} locale="en">
      <WindowModeMenu appId="t3" />
      <T3MacAppMenu />
    </GTProvider>,
  );
}

const item = (name: string) => page.getByRole("menuitem", { name, exact: true });

it("keeps the Mac app ... menu beside the Window layout menu and offers Install", async () => {
  await using _view = await setup({ installed: false, onDesktop: false });
  await expect.element(page.getByRole("button", { name: "Window layout" })).toBeVisible();
  await page.getByRole("button", { name: "Mac app options" }).click();
  await expect.element(item("Install as Mac app")).toBeVisible();
  await expect.element(item("Update Mac app")).not.toBeInTheDocument();
  await item("Install as Mac app").click();
  await vi.waitFor(() => expect(mocks.call).toHaveBeenCalledWith({ action: "standaloneInstall" }));
});

it("offers Open Mac app and Remove from Desktop once installed and current", async () => {
  await using _view = await setup({ installed: true, onDesktop: true });
  await page.getByRole("button", { name: "Mac app options" }).click();
  await expect.element(item("Open Mac app")).toBeVisible();
  await expect.element(item("Update Mac app")).not.toBeInTheDocument();
  await item("Open Mac app").click();
  await vi.waitFor(() => expect(mocks.call).toHaveBeenCalledWith({ action: "standaloneOpen" }));
});

it("offers Update Mac app once the installed app is behind", async () => {
  await using _view = await setup({ installed: true, onDesktop: true, updatePending: true });
  await page.getByRole("button", { name: "Mac app options" }).click();
  await expect.element(item("Update Mac app")).toBeVisible();
  await expect.element(item("Open Mac app")).not.toBeInTheDocument();
  await expect.element(item("Remove from Desktop")).toBeVisible();
  await expect.element(item("Install as Mac app")).not.toBeInTheDocument();
});
