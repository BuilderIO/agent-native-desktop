import "~/index.css";
import { LABS_ORIGIN } from "@agent-native/shell";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { StoreMods } from "./StoreMods";

const { read, apply, onGuest } = vi.hoisted(() => ({
  read: vi.fn(),
  apply: vi.fn(),
  onGuest: vi.fn(),
}));
vi.mock("@agent-native/shell", async (original) => ({
  ...(await original<typeof import("@agent-native/shell")>()),
  onWorkspaceAppGuestReady: onGuest,
  readWorkspaceStarterSetups: read,
  applyWorkspaceStarterSetups: apply,
}));
vi.mock("../../env", async (original) => ({
  ...(await original<typeof import("../../env")>()),
  isElectron: true,
}));
vi.mock("../../state/session", async (original) => ({
  ...(await original<typeof import("../../state/session")>()),
  useEnvironmentScope: () => true,
}));
vi.mock("../../state/environments", async (original) => ({
  ...(await original<typeof import("../../state/environments")>()),
  usePrimaryEnvironmentId: () => "focus-test",
}));
vi.mock("../../hooks/useSettings", async (original) => ({
  ...(await original<typeof import("../../hooks/useSettings")>()),
  usePrimarySettings: () => [],
}));
vi.mock("./sourceClient", () => ({
  subscribeToT3Update: vi.fn(),
  hasT3: false,
  hasSource: false,
  source: vi.fn(),
}));

it("keeps catalog rows steady and disabled during focus checks, dropping them on sign-out", async () => {
  const ready = {
    status: "ready",
    overrides: { "calendar-focus-blocks": true },
    available: ["calendar-focus-blocks", "calendar-meeting-briefs", "slack-new-replies"],
  };
  onGuest.mockReturnValue(() => {});
  const held = Promise.withResolvers<typeof ready>();
  const previousSession = Promise.withResolvers<typeof ready>();
  const stale = Promise.withResolvers<typeof ready>();
  read
    .mockResolvedValueOnce(ready)
    .mockReturnValueOnce(held.promise)
    .mockReturnValueOnce(stale.promise)
    .mockReturnValueOnce(previousSession.promise)
    .mockResolvedValueOnce({ status: "sign-in-required" });
  await page.viewport(1000, 700);
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <StoreMods query="" onManage={vi.fn()} />
    </GTProvider>,
  );
  const pause = screen.getByRole("button", { name: "Pause Focus Blocks" });
  await expect.element(pause).toBeEnabled();
  const row = screen.getByRole("button", { name: "Priority Feed", exact: true });
  const top = row.element().getBoundingClientRect().top;
  const focus = () =>
    act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
  await focus();
  await focus();
  expect(read).toHaveBeenCalledTimes(2);
  expect(row.element().getBoundingClientRect().top).toBe(top);
  await expect.element(pause).toBeDisabled();
  await act(async () => held.resolve(ready));
  await expect.element(pause).toBeEnabled();
  expect(row.element().getBoundingClientRect().top).toBe(top);
  await focus();
  const guestReady = () =>
    act(async () => {
      onGuest.mock.calls.at(-1)![0]({ url: LABS_ORIGIN + "/dispatch" });
    });
  await guestReady();
  await expect.element(pause).not.toBeInTheDocument();
  await guestReady();
  await act(async () => previousSession.resolve(ready));
  await act(async () => stale.resolve(ready));
  await expect.element(screen.getByText("Focus Blocks")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Get Priority Feed" })).toBeDisabled();
  expect(read).toHaveBeenCalledTimes(5);
  expect(apply).not.toHaveBeenCalled();
});
