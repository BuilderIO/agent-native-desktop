import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { StoreMods } from "./StoreMods";

const { installer, refresh } = vi.hoisted(() => ({ installer: vi.fn(), refresh: vi.fn() }));
vi.mock("../mods/useStarterModInstaller", () => ({ useStarterModInstaller: installer }));
vi.mock("./sourceClient", () => ({
  hasT3: true,
  hasSource: true,
  source: vi.fn(async () => ({})),
}));

it("explains why starter Get is blocked when the workspace session needs a sign-in", async () => {
  installer.mockReturnValue({
    state: { enabledStarterMods: [], pausedStarterMods: [] },
    ready: true,
    resolved: false,
    checking: false,
    saving: false,
    activity: [],
    error: "sign-in-required",
    available: undefined,
    refresh,
    change: vi.fn(),
    queueInstall: vi.fn(),
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <StoreMods query="" onManage={vi.fn()} />
    </GTProvider>,
  );
  await expect.element(screen.getByRole("status")).toBeVisible();
  expect(screen.getByRole("status").element().textContent).toContain(
    "Sign in to the app to manage its mods.",
  );
  await expect.element(screen.getByRole("button", { name: "Get Priority Inbox" })).toBeDisabled();
  await screen.getByRole("button", { name: "Priority Inbox", exact: true }).click();
  const detail = screen.getByRole("article", { name: "Priority Inbox" });
  await expect.element(detail.getByRole("status")).toBeVisible();
  await expect.element(detail.getByRole("button", { name: "Get Priority Inbox" })).toBeDisabled();
  await detail.getByRole("button", { name: "Retry", exact: true }).click();
  expect(refresh).toHaveBeenCalledOnce();
  await detail.getByRole("button", { name: "Back to mods" }).click();
  await screen.getByRole("button", { name: "Retry", exact: true }).click();
  expect(refresh).toHaveBeenCalledTimes(2);
});
