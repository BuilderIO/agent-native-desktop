import { workspaceAppName } from "@agent-native/shell/appNames";
import {
  getPinnedAppKeys,
  isPreviewWorkspaceApp,
  setWorkspaceSettingsHandler,
  togglePinnedApp,
  workspaceAppEntries,
} from "@agent-native/shell";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../test/render";
import {
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
} from "../hooks/useSettings";
import { WorkspaceAppsLauncher } from "./WorkspaceAppsLauncher";
import "~/index.css";

it("shows app tiles without an open-in-new-tab arrow on hover and opens the app in place", async () => {
  const entries = workspaceAppEntries();
  const first = entries[0]!;
  const onOpen = vi.fn();
  await using screen = await render(<WorkspaceAppsLauncher entries={entries} onOpen={onOpen} />);
  const tile = screen.getByRole("button", { name: workspaceAppName(first), exact: true });
  await expect.element(tile).toBeVisible();
  await tile.hover();
  const tileElement = tile.element();
  expect(tileElement.querySelector(".lucide-arrow-up-right")).toBeNull();
  await tile.click();
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(first);
});

it("lists a Preview app without a Preview badge", async () => {
  const entries = workspaceAppEntries().filter((entry) => isPreviewWorkspaceApp(entry));
  expect(entries.length).toBeGreaterThan(0);
  await using screen = await render(<WorkspaceAppsLauncher entries={entries} onOpen={() => {}} />);
  await expect
    .element(screen.getByRole("button", { name: workspaceAppName(entries[0]!), exact: true }))
    .toBeVisible();
  expect(screen.container.textContent).not.toContain("Preview");
});

it("keeps Browser out of the Apps launcher", async () => {
  const entries = workspaceAppEntries();
  const browser = { ...entries[0]!, appId: "browser", displayName: "Browser" };
  await using screen = await render(
    <WorkspaceAppsLauncher entries={[browser, ...entries]} onOpen={() => {}} />,
  );
  await expect
    .element(screen.getByRole("button", { name: "Browser", exact: true }))
    .not.toBeInTheDocument();
});

it("shows an app's description under its name and nothing when it has none", async () => {
  const [mail, ...rest] = workspaceAppEntries();
  const { description: _description, ...bare } = rest[0]!;
  await using screen = await render(
    <WorkspaceAppsLauncher entries={[mail!, bare]} onOpen={() => {}} />,
  );
  await expect
    .element(screen.getByRole("button", { name: workspaceAppName(mail!), exact: true }))
    .toHaveAccessibleDescription("Inbox and replies");
  const bareTile = screen.getByRole("button", { name: workspaceAppName(bare), exact: true });
  await expect.element(bareTile).not.toHaveAccessibleDescription();
  expect(bareTile.element().textContent).toBe(workspaceAppName(bare));
});

it("moves a pinned app into Pinned, keeps focus on its pin, and empties a fully pinned workspace", async () => {
  const mail = workspaceAppEntries().find((entry) => entry.appId === "mail")!;
  const before = getPinnedAppKeys();
  await using screen = await render(<WorkspaceAppsLauncher entries={[mail]} onOpen={() => {}} />);
  try {
    const pin = screen.getByRole("button", { name: "Pin Agent-Native Mail" });
    await pin.click();
    const unpin = screen.getByRole("button", { name: "Unpin Agent-Native Mail" });
    await expect.element(unpin).toHaveAttribute("aria-pressed", "true");
    await expect.element(unpin).toHaveFocus();
    expect(
      unpin.element().closest("[data-workspace-group]")?.getAttribute("data-workspace-group"),
    ).toBe("pinned");
    await expect.element(screen.getByText("Every app here is pinned")).toBeVisible();
    await unpin.click();
    await expect
      .element(screen.getByRole("button", { name: "Pin Agent-Native Mail" }))
      .toHaveFocus();
  } finally {
    if (getPinnedAppKeys().length !== before.length) togglePinnedApp(mail);
  }
});

it("collapses large workspace groups and searches every app", async () => {
  const first = workspaceAppEntries()[0]!;
  const entries = Array.from({ length: 12 }, (_, index) => ({
    ...first,
    workspaceId: "ws-large",
    workspaceName: "Large workspace",
    appId: `app-${index}`,
    displayName: `Large App ${index + 1}`,
  }));
  await using screen = await render(<WorkspaceAppsLauncher entries={entries} onOpen={vi.fn()} />);

  const group = screen.container.querySelector('[data-workspace-group="ws-large"]');
  expect(group?.querySelectorAll("[data-app-id]")).toHaveLength(8);
  await screen.getByRole("button", { name: "Show all (12)" }).click();
  expect(group?.querySelectorAll("[data-app-id]")).toHaveLength(12);
  await screen.getByRole("button", { name: "Show less" }).click();

  await screen.getByRole("searchbox", { name: "Search apps" }).fill("Large App 12");
  expect(group?.querySelectorAll("[data-app-id]")).toHaveLength(1);
  await expect.element(screen.getByRole("button", { name: "Large App 12" })).toBeVisible();
});

it("hides workspace manage controls until Connect workspaces is enabled", async () => {
  const entries = workspaceAppEntries();
  const opened = vi.fn();
  setWorkspaceSettingsHandler(opened);
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, workspaceConnectionsEnabled: false });
  try {
    {
      await using screen = await render(
        <WorkspaceAppsLauncher entries={entries} onOpen={vi.fn()} />,
      );
      await expect
        .element(screen.getByRole("button", { name: "Manage Apps", exact: true }))
        .not.toBeInTheDocument();
    }

    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, workspaceConnectionsEnabled: true });
    {
      await using screen = await render(
        <WorkspaceAppsLauncher entries={entries} onOpen={vi.fn()} />,
      );
      await screen.getByRole("button", { name: "Manage Apps", exact: true }).click();
      expect(opened).toHaveBeenCalledTimes(1);
    }
  } finally {
    __resetClientSettingsPersistenceForTests();
    setWorkspaceSettingsHandler(null);
  }
});
