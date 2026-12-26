import {
  DESKTOP_ORIGIN_ALLOWLIST,
  DESKTOP_WORKSPACES,
  resolveWorkspaceApps,
} from "@agent-native/shell";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { AppPaneMoreMenu } from "./AppPaneMoreMenu";
import "~/index.css";

const { source } = vi.hoisted(() => ({ source: vi.fn() }));
vi.mock("~/env", async (load) => ({ ...(await load<typeof import("~/env")>()), isElectron: true }));
vi.mock("~/hooks/useSettings", async (load) => ({
  ...(await load<typeof import("~/hooks/useSettings")>()),
  usePrimarySettings: () => false,
}));
vi.mock("~/state/environments", async (load) => ({
  ...(await load<typeof import("~/state/environments")>()),
  usePrimaryEnvironmentId: () => EnvironmentId.make("local"),
  useEnvironmentHttpBaseUrl: () => "http://127.0.0.1:1234",
}));
vi.mock("../launcher/sourceClient", async (load) => {
  const actual = await load<typeof import("../launcher/sourceClient")>();
  return {
    ...actual,
    source,
    hasT3Shortcut: true,
  };
});

const entries = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries;
const app = (appId: string) => entries.find((entry) => entry.appId === appId)!;

it("installs and removes any app as a Mac app from the More menu", async () => {
  const mail = app("mail");
  const macApp = { name: mail.displayName, url: mail.url };
  source.mockReset();
  source
    .mockResolvedValueOnce({ macApp: { supported: true, installed: false } })
    .mockResolvedValueOnce({ macApp: { supported: true, installed: true } })
    .mockResolvedValueOnce({ macApp: { supported: true, installed: true } })
    .mockResolvedValueOnce({ macApp: { supported: true, installed: false } });
  await using screen = await render(<AppPaneMoreMenu entry={mail} mode="fullPage" />);
  await screen.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Add Mac shortcut" }).click();
  await userEvent.keyboard("{Escape}");
  await screen.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Remove Mac shortcut" }).click();
  expect(source.mock.calls.map(([request]) => request)).toEqual([
    { action: "macAppStatus", macApp },
    {
      action: "macAppInstall",
      macApp: { ...macApp, icon: expect.stringMatching(/^data:image\/(svg\+xml|png);base64,/) },
    },
    { action: "macAppStatus", macApp },
    { action: "macAppRemove", macApp },
  ]);
});

it("skips apps that already are Mac apps", async () => {
  source.mockReset();
  source.mockResolvedValue({});
  for (const appId of ["appflowy", "t3"]) {
    await using screen = await render(
      <AppPaneMoreMenu entry={{ ...app("mail"), appId }} mode="fullPage" />,
    );
    await screen.getByRole("button", { name: "More" }).click();
    await expect.element(page.getByRole("menuitem", { name: /^Reload/ })).toBeVisible();
    await expect
      .element(page.getByRole("menuitem", { name: "Add Mac shortcut" }))
      .not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
  }
  expect(source).not.toHaveBeenCalled();
});
