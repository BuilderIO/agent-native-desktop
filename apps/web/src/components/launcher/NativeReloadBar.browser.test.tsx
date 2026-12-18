import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { act, fakeTimers, render } from "../../../test/render";
import { NativeReloadBar } from "./NativeReloadBar";

const mocks = vi.hoisted(() => ({
  call: vi.fn(
    async (_request: { action: string; id?: string; enabled?: boolean }) => ({}) as never,
  ),
}));
vi.mock("./sourceClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./sourceClient")>()),
  source: mocks.call,
}));

type Reply = {
  running: boolean;
  changesPending: boolean;
  autoReload: boolean;
  changeToken: string | null;
  reload?: "reloaded" | "opened" | "blocked";
};
const behind: Reply = { running: true, changesPending: true, autoReload: false, changeToken: "b" };

function host(initial: Reply, onReload?: (state: Reply) => Reply) {
  let state = initial;
  mocks.call.mockReset();
  mocks.call.mockImplementation(async ({ action, enabled }) => {
    if (action === "nativeReloadAuto") state = { ...state, autoReload: enabled === true };
    if (action === "nativeReload" && onReload) state = onReload(state);
    return { nativeReload: state } as never;
  });
}

const bar = () => (
  <GTProvider translations={{ en: {} }} locale="en">
    <NativeReloadBar appId="zed" appName="Zed" />
  </GTProvider>
);

it("offers nothing while the app is closed", async () => {
  host({ running: false, changesPending: false, autoReload: false, changeToken: null });
  await using screen = await render(bar());
  await vi.waitFor(() => expect(mocks.call).toHaveBeenCalled());
  expect(screen.getByRole("button", { name: /Reload/ }).query()).toBeNull();
});

it("says changes are ready, and reloads only when asked", async () => {
  host(behind, (state) => ({
    ...state,
    changesPending: false,
    changeToken: null,
    reload: "reloaded",
  }));
  await using screen = await render(bar());
  await expect.element(screen.getByText("Changes ready")).toBeInTheDocument();
  expect(screen.getByRole("switch", { name: "Auto-reload" }).element()).not.toBeChecked();
  expect(mocks.call.mock.calls.some(([r]) => r.action === "nativeReload")).toBe(false);
  await screen.getByRole("button", { name: "Reload Zed" }).click();
  await vi.waitFor(() => expect(screen.getByText("Changes ready").query()).toBeNull());
  expect(mocks.call.mock.calls.filter(([r]) => r.action === "nativeReload")).toHaveLength(1);
});

it("keeps the auto-reload choice in the host", async () => {
  host(behind);
  await using screen = await render(bar());
  await screen.getByRole("switch", { name: "Auto-reload" }).click();
  expect(mocks.call).toHaveBeenCalledWith({ action: "nativeReloadAuto", id: "zed", enabled: true });
  await expect.element(screen.getByRole("switch", { name: "Auto-reload" })).toBeChecked();
});

it("reloads by itself once, then leaves a declined reload for the user", async () => {
  using _clock = fakeTimers();
  host({ ...behind, autoReload: true }, (state) => ({ ...state, reload: "blocked" }));
  await using screen = await render(bar());
  await expect
    .element(screen.getByText("Still open with the old version. Save your work, then reload."))
    .toBeVisible();
  await act(() => vi.advanceTimersByTimeAsync(7000));
  expect(
    mocks.call.mock.calls.filter(([r]) => r.action === "nativeReloadStatus").length,
  ).toBeGreaterThan(2);
  expect(mocks.call.mock.calls.filter(([r]) => r.action === "nativeReload")).toHaveLength(1);
});
