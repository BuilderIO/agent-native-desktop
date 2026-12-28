import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { NativeSeparateWindow, SeparateWindowCard } from "./SeparateWindowCard";
import { editors, setAppPaneHidden, t3App, useLibrary } from "./library";
import { restoreWindowWidth } from "./windowWidth";

const mocks = vi.hoisted(() => ({
  call: vi.fn(
    async (_request: { action: string; windowWidth?: number }) => ({}) as Record<string, unknown>,
  ),
  toggleChat: vi.fn(),
}));
vi.mock("./sourceClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./sourceClient")>()),
  source: mocks.call,
}));
vi.mock("./useEditorChat", () => ({ useEditorChat: () => mocks.toggleChat }));

function PaneState() {
  return <output data-testid="pane">{useLibrary().appPaneHidden ? "hidden" : "shown"}</output>;
}

function setup(props: { onOpenHere?: () => void } = {}) {
  vi.clearAllMocks();
  setAppPaneHidden(false);
  mocks.call.mockImplementation(async ({ action }) =>
    action === "windowWidth" ? { windowWidth: 1400 } : {},
  );
  return render(
    <GTProvider translations={{ en: {} }} locale="en">
      <div style={{ width: 500 }}>
        <PaneState />
        <SeparateWindowCard
          app={t3App}
          onBringToFront={() => mocks.call({ action: "pop" })}
          {...props}
        />
      </div>
    </GTProvider>,
  );
}

it("says where the app is and that chat still works", async () => {
  await using _view = await setup();
  await expect.element(page.getByText("T3 Code is open in a separate window")).toBeVisible();
  await expect.element(page.getByText("You can still chat with it here.")).toBeVisible();
  await page.getByRole("button", { name: "App options" }).click();
  await expect.element(page.getByRole("menuitem", { name: "Bring to front" })).toBeVisible();
  await expect.element(page.getByRole("menuitem", { name: "Open here" })).not.toBeInTheDocument();
});

it("shrinks to chat: opens chat, hides the pane, narrows the window, then restores it", async () => {
  await using _view = await setup();
  await page.getByRole("button", { name: "Shrink to chat" }).click();
  await vi.waitFor(() =>
    expect(mocks.call).toHaveBeenCalledWith({
      action: "windowWidth",
      windowWidth: expect.any(Number),
    }),
  );
  const width = mocks.call.mock.calls.find(([r]) => r.action === "windowWidth")![0].windowWidth!;
  expect(width).toBeGreaterThanOrEqual(640);
  expect(mocks.toggleChat).toHaveBeenCalledOnce();
  await expect.element(page.getByTestId("pane")).toHaveTextContent("hidden");
  await restoreWindowWidth();
  expect(mocks.call).toHaveBeenLastCalledWith({ action: "windowWidth", windowWidth: 1400 });
});

it("brings the window to the front and offers Open here when the app can embed", async () => {
  const onOpenHere = vi.fn();
  await using _view = await setup({ onOpenHere });
  await page.getByRole("button", { name: "App options" }).click();
  await page.getByRole("menuitem", { name: "Bring to front" }).click();
  expect(mocks.call).toHaveBeenCalledWith({ action: "pop" });
  await page.getByRole("button", { name: "App options" }).click();
  await page.getByRole("menuitem", { name: "Open here" }).click();
  expect(onOpenHere).toHaveBeenCalledOnce();
});

it("brings the selected native app forward without opening T3", async () => {
  vi.clearAllMocks();
  mocks.call.mockImplementation(async () => ({
    nativeWindowMode: "off",
    appflowy: { running: true },
    dbeaver: { running: true },
  }));
  const card = (id: string) => (
    <GTProvider translations={{ en: {} }} locale="en">
      <NativeSeparateWindow app={editors.find((app) => app.id === id)!} />
    </GTProvider>
  );
  await using view = await render(card("appflowy"));
  for (const [id, action] of [
    ["appflowy", "appflowyLaunch"],
    ["dbeaver", "dbeaverLaunch"],
  ] as const) {
    await view.rerender(card(id));
    await expect.element(page.getByText(/is open in a separate window/)).not.toBeInTheDocument();
    await page.getByRole("button", { name: "App options" }).click();
    await page.getByRole("menuitem", { name: "Bring to front" }).click();
    expect(mocks.call).toHaveBeenLastCalledWith({ action });
  }
  expect(mocks.call).not.toHaveBeenCalledWith(expect.objectContaining({ action: "open" }));
});

it("makes Reload the primary action once changes are ready, and keeps Auto-reload in the menu", async () => {
  vi.clearAllMocks();
  let auto = false;
  mocks.call.mockImplementation(
    async ({ action, enabled }: { action: string; enabled?: boolean }) => {
      if (action === "nativeReloadAuto") auto = enabled === true;
      return {
        nativeReload: { running: true, changesPending: true, autoReload: auto, changeToken: "b" },
      };
    },
  );
  const app = editors.find((entry) => entry.id === "dbeaver")!;
  await using _view = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <SeparateWindowCard app={app} onBringToFront={async () => {}} />
    </GTProvider>,
  );
  await expect.element(page.getByRole("button", { name: "Reload DBeaver" })).toBeVisible();
  expect(mocks.call.mock.calls.some(([r]) => r.action === "nativeReload")).toBe(false);
  await page.getByRole("button", { name: "App options" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Auto-reload" }).click();
  expect(mocks.call).toHaveBeenCalledWith({
    action: "nativeReloadAuto",
    id: "dbeaver",
    enabled: true,
  });
});
