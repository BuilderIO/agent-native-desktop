import {
  DESKTOP_ORIGIN_ALLOWLIST,
  DESKTOP_WORKSPACES,
  resolveWorkspaceApps,
  shellAppKey,
} from "@agent-native/shell";
import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { AppPaneMoreMenu } from "./AppPaneMoreMenu";
import "~/index.css";

const { localAppEditingEnabled } = vi.hoisted(() => ({
  localAppEditingEnabled: vi.fn<() => boolean>(),
}));
vi.mock("~/env", async (load) => ({ ...(await load<typeof import("~/env")>()), isElectron: true }));
vi.mock("~/hooks/useSettings", async (load) => ({
  ...(await load<typeof import("~/hooks/useSettings")>()),
  usePrimarySettings: () => localAppEditingEnabled(),
}));
vi.mock("~/state/environments", async (load) => ({
  ...(await load<typeof import("~/state/environments")>()),
  usePrimaryEnvironmentId: () => EnvironmentId.make("local"),
  useEnvironmentHttpBaseUrl: () => "http://127.0.0.1:1234",
}));

it("places custom versions in the More menu only while local editing is enabled", async () => {
  const entry = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries.find(
    (app) => app.appId === "content",
  )!;
  const menu = () => <AppPaneMoreMenu entry={{ ...entry }} mode="fullPage" triggerClassName="" />;
  localAppEditingEnabled.mockReturnValue(false);
  await using screen = await render(menu());
  await screen.getByRole("button", { name: "More" }).click();
  await expect.element(page.getByRole("menuitem", { name: "Reload Docs" })).toBeVisible();
  await expect
    .element(page.getByRole("menuitem", { name: "Custom versions" }))
    .not.toBeInTheDocument();
  await expect.element(page.getByText("Save unread mail shortcut")).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");

  localAppEditingEnabled.mockReturnValue(true);
  await screen.rerender(menu());
  await expect.element(page.getByText("Custom versions")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "More" }).click();
  await expect.element(page.getByRole("menuitem", { name: "Custom versions" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Custom versions" }).click();
  await expect.element(page.getByRole("menuitemradio", { name: "Production" })).toBeVisible();
});

it("saves, opens and removes Mail's unread shortcut with local source editing off", async () => {
  const entry = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries.find(
    (app) => app.appId === "mail",
  )!;
  localAppEditingEnabled.mockReturnValue(false);
  const scope = "a".repeat(64);
  const executeJavaScript = vi
    .fn()
    .mockResolvedValueOnce({ scope, saved: false })
    .mockResolvedValueOnce({ scope, saved: true })
    .mockResolvedValueOnce({ scope, saved: true })
    .mockResolvedValueOnce({ scope, saved: true })
    .mockResolvedValueOnce({ scope, saved: false });
  await using screen = await render(
    <div data-workspace-app={shellAppKey(entry)}>
      <AppPaneMoreMenu entry={entry} mode="fullPage" />
    </div>,
  );
  const pane = document.querySelector("[data-workspace-app]")!;
  pane.append(
    Object.assign(document.createElement("webview"), {
      getURL: () => entry.url + "/home",
      executeJavaScript,
    }),
  );
  const more = screen.getByRole("button", { name: "More" });
  const item = (name: string) => page.getByRole("menuitem", { name });
  expect(executeJavaScript).not.toHaveBeenCalled();
  await more.click();
  await item("Save unread mail shortcut Preview").click();
  await item("Open unread mail Preview").click();
  await expect.element(item("Open unread mail Preview")).not.toBeInTheDocument();
  await more.click();
  await item("Remove unread mail shortcut").click();
  await expect.element(item("Save unread mail shortcut Preview")).toBeEnabled();
  expect(executeJavaScript).toHaveBeenCalledTimes(5);
  for (const [i, action] of ["read", "save", "open", "read", "remove"].entries()) {
    expect(executeJavaScript.mock.calls[i]?.[0]).toContain(
      JSON.stringify(action) + "," + (action === "read" ? "null" : JSON.stringify(scope)) + "])",
    );
  }
  await userEvent.keyboard("{Escape}");
});
