import {
  DESKTOP_ORIGIN_ALLOWLIST,
  DESKTOP_WORKSPACES,
  resolveWorkspaceApps,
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
  await userEvent.keyboard("{Escape}");

  localAppEditingEnabled.mockReturnValue(true);
  await screen.rerender(menu());
  await expect.element(page.getByText("Custom versions")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "More" }).click();
  await expect.element(page.getByRole("menuitem", { name: "Custom versions" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Custom versions" }).click();
  await expect.element(page.getByRole("menuitemradio", { name: "Production" })).toBeVisible();
});
