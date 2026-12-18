import { workspaceAppName } from "@agent-native/shell/appNames";
import {
  LABS_WORKSPACE_ID,
  WorkspaceAppRail,
  appPinKey,
  connectWorkspace,
  connectedWorkspaceId,
  getConnectedWorkspaces,
  getPinnedAppKeys,
  hideWorkspaceApp,
  openWorkspaceApp,
  removeConnectedWorkspace,
  setPinnedApps,
  workspaceAppLinkEntries,
  setWorkspaceSettingsHandler,
  useWorkspaceAppEntries,
  useWorkspaceSettingsTarget,
  workspaceAppEntries,
  type ConnectedWorkspace,
  type ShellAppEntry,
} from "@agent-native/shell";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts";
import { GTProvider } from "gt-react";
import { useState, type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render, stubGlobal } from "../../test/render";
import {
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
} from "../hooks/useSettings";
import { refreshTheme, setAppearanceMode } from "../hooks/useTheme";
import { THEME_APPEARANCE_MODE_STORAGE_KEY } from "../themePalette";
import { ConnectWorkspaceDialog } from "./ConnectWorkspaceDialog";
import { DesktopRailAppPicker } from "./DesktopAppRail";
import { TooltipProvider } from "./ui/tooltip";
import { WorkspacesSettings } from "./settings/WorkspacesSettings";
import { ToastProvider, toastManager } from "./ui/toast";
import { setWorkspaceInstalled } from "./launcher/library";
import { WorkspaceSidebarApps } from "./WorkspaceSidebarApps";

import "~/index.css";

const recipesWorkspace = (origin: string): ConnectedWorkspace => ({
  origin,
  workspaceId: connectedWorkspaceId(origin),
  displayName: "Recipes Co",
  apps: ["recipes-2", "pantry-2"].map((appId) => ({
    appId,
    displayName: appId === "recipes-2" ? "Recipes" : "Pantry",
    catalogId: appId,
    origin,
    startPath: `/${appId}`,
    capabilities: ["preview"],
    source: "workspace-app",
  })),
});

function SidebarFixture({
  onOpen = () => undefined,
}: {
  readonly onOpen?: (entry: ShellAppEntry) => void;
}) {
  const entries = useWorkspaceAppEntries();
  return <WorkspaceSidebarApps entries={entries} onOpen={onOpen} />;
}

const withCopy = (node: ReactNode) => (
  <GTProvider locale="en" translations={{ en: {} }}>
    <ToastProvider>{node}</ToastProvider>
  </GTProvider>
);

it("moves a pinned app out of its workspace into Pinned and back when unpinned", async () => {
  const origin = "https://sidebar-pins.example";
  const workspace = recipesWorkspace(origin);
  using _bridge = stubGlobal("desktopBridge", { hostedWorkspaces: { sync: async () => {} } });
  connectWorkspace(workspace);
  setPinnedApps([]);
  try {
    await using screen = await render(withCopy(<SidebarFixture />));
    const group = () =>
      screen.container.querySelector(`[data-workspace-group="${workspace.workspaceId}"]`)!;
    const pinned = () => screen.container.querySelector('[data-workspace-group="pinned"]');
    expect(pinned()).toBeNull();
    expect(group().querySelectorAll('[data-slot="app-row"]')).toHaveLength(2);

    await page.getByRole("button", { name: "Pin Recipes", exact: true }).click();
    await vi.waitFor(() =>
      expect(pinned()?.querySelector('[data-app-id="recipes-2"]')).not.toBeNull(),
    );
    expect(group().querySelector('[data-app-id="recipes-2"]')).toBeNull();
    expect(group().querySelector('[data-app-id="pantry-2"]')).not.toBeNull();
    const recipes = workspaceAppEntries().find((entry) => entry.appId === "recipes-2")!;
    expect(getPinnedAppKeys()).toEqual([appPinKey(recipes)]);

    await page.getByRole("button", { name: "Pin Pantry", exact: true }).click();
    await vi.waitFor(() => expect(group()).toBeNull());
    await expect.element(page.getByRole("group", { name: "Pinned", exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Unpin Recipes", exact: true }).click();
    await vi.waitFor(() =>
      expect(
        [...group().querySelectorAll("[data-app-id]")].map((row) =>
          row.getAttribute("data-app-id"),
        ),
      ).toEqual(["recipes-2"]),
    );
  } finally {
    removeConnectedWorkspace(origin);
    setPinnedApps([]);
  }
});

it("keeps pinned apps above the footer and lists them first in the picker", async () => {
  const origin = "https://rail-picker.example";
  const workspace = recipesWorkspace(origin);
  using _bridge = stubGlobal("desktopBridge", { hostedWorkspaces: { sync: async () => {} } });
  connectWorkspace(workspace);
  const entries = workspaceAppEntries();
  const recipes = entries.find((entry) => entry.appId === "recipes-2")!;
  const pantry = entries.find((entry) => entry.appId === "pantry-2")!;
  setPinnedApps([pantry, recipes]);
  try {
    await using _screen = await render(
      withCopy(
        <TooltipProvider>
          <WorkspaceAppRail
            onOpen={() => {}}
            onSettings={() => {}}
            renderTooltip={(_label, control) => control}
            renderAppPicker={(apps, onSelect) => (
              <DesktopRailAppPicker entries={[...apps, pantry]} onSelect={onSelect} />
            )}
          />
        </TooltipProvider>,
      ),
    );
    const bounds = (name: string, role: "button" | "combobox" = "button") =>
      page.getByRole(role, { name, exact: true }).element().getBoundingClientRect();
    const launcher = bounds("Apps", "combobox");
    const settings = bounds("Settings");
    expect(bounds("Pantry").top).toBeGreaterThan(bounds("Chats").bottom);
    expect(bounds("Recipes").top).toBeGreaterThan(bounds("Pantry").bottom);
    expect(launcher.top).toBeGreaterThan(bounds("Recipes").bottom);
    expect(settings.top).toBeGreaterThan(launcher.bottom);
    expect(settings.top - launcher.bottom).toBeLessThanOrEqual(12);

    await page.getByRole("combobox", { name: "Apps", exact: true }).click();
    await expect.element(page.getByRole("option", { name: /Pantry/ })).toBeVisible();
    const options = await page.getByRole("option").all();
    const remaining = entries.filter((entry) => entry !== pantry && entry !== recipes);
    expect(options.map((option) => option.element().textContent)).toEqual(
      [pantry, recipes, ...remaining].map(
        (entry) =>
          workspaceAppName(entry) +
          (entry.workspaceId === LABS_WORKSPACE_ID ? "Apps" : entry.workspaceName),
      ),
    );
  } finally {
    removeConnectedWorkspace(origin);
    setPinnedApps([]);
  }
});

it("keeps the unpinned rail dark when switching between Design and Team Chat", async () => {
  const root = document.documentElement;
  const previousAppearance = localStorage.getItem(THEME_APPEARANCE_MODE_STORAGE_KEY);
  using _bridge = stubGlobal("desktopBridge", undefined);
  using _fetch = stubGlobal("fetch", async () => new Response(null, { status: 404 }));
  setPinnedApps([]);
  try {
    await using screen = await render(
      withCopy(
        <TooltipProvider>
          <div data-rail-surface-probe="" style={{ backgroundColor: "var(--background)" }} />
          <WorkspaceAppRail
            onOpen={(entry, mode) => void openWorkspaceApp(entry, mode, { persist: false })}
            renderTooltip={(_label, control) => control}
            renderAppPicker={(entries, onSelect) => (
              <DesktopRailAppPicker entries={entries} onSelect={onSelect} />
            )}
          />
        </TooltipProvider>,
      ),
    );
    const rail = screen.getByRole("navigation", { name: "Apps", exact: true });
    const probe = screen.container.querySelector("[data-rail-surface-probe]")!;
    const railBackground = () => getComputedStyle(rail.element()).backgroundColor;

    setAppearanceMode("light");
    expect(getComputedStyle(root).colorScheme).toBe("light");
    const lightSurface = getComputedStyle(probe).backgroundColor;
    setAppearanceMode("dark");
    await vi.waitFor(() => {
      expect(getComputedStyle(root).colorScheme).toBe("dark");
      expect(getComputedStyle(probe).backgroundColor).not.toBe(lightSurface);
    });
    const darkSurface = getComputedStyle(probe).backgroundColor;

    const selectApp = async (name: "Agent-Native Design" | "Agent-Native Team Chat") => {
      await rail.getByRole("combobox", { name: "Apps", exact: true }).click();
      await page.getByRole("option", { name, exact: false }).click();
      const activeApp = rail.getByRole("button", { name, exact: true });
      await expect.element(activeApp).toHaveAttribute("aria-current", "page");
      expect(rail.element().querySelectorAll("button[data-app-id]")).toHaveLength(1);
    };

    await selectApp("Agent-Native Design");
    await vi.waitFor(() => expect(railBackground()).toBe(darkSurface));
    const designBackground = railBackground();

    await selectApp("Agent-Native Team Chat");
    await vi.waitFor(() => expect(railBackground()).toBe(darkSurface));
    const teamChatBackground = railBackground();
    expect(designBackground).toBe(teamChatBackground);

    await selectApp("Agent-Native Design");
    await vi.waitFor(() => expect(railBackground()).toBe(teamChatBackground));
  } finally {
    hideWorkspaceApp();
    if (previousAppearance === null) {
      localStorage.removeItem(THEME_APPEARANCE_MODE_STORAGE_KEY);
    } else {
      localStorage.setItem(THEME_APPEARANCE_MODE_STORAGE_KEY, previousAppearance);
    }
    refreshTheme();
  }
});

it("shows Adding apps as Coming soon with the Design shortcut and hides workspace management by default", async () => {
  const origin = "https://sidebar-default-gate.example";
  const workspace = recipesWorkspace(origin);
  using _bridge = stubGlobal("desktopBridge", { hostedWorkspaces: { sync: async () => {} } });
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, workspaceConnectionsEnabled: false });
  connectWorkspace(workspace);
  const onOpen = vi.fn();
  const design = workspaceAppEntries().find((app) => app.catalogId === "design")!;
  setWorkspaceInstalled(design, true);
  try {
    await using _screen = await render(withCopy(<SidebarFixture onOpen={onOpen} />));
    await expect
      .element(page.getByRole("button", { name: "Manage Recipes Co", exact: true }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Manage Apps", exact: true }))
      .not.toBeInTheDocument();

    await page.getByRole("button", { name: "Add apps", exact: true }).click();
    await expect.element(page.getByText("Adding apps", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Coming soon", { exact: true })).toBeVisible();
    await expect
      .element(page.getByRole("menuitem", { name: /Connect a workspace/ }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByRole("menuitem", { name: /Add local workspace/ }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByRole("menuitem", { name: /Manage workspaces/ }))
      .not.toBeInTheDocument();

    await page.getByRole("menuitem", { name: /Create new app/ }).click();
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ catalogId: "design" }));
  } finally {
    setWorkspaceInstalled(design, false);
    __resetClientSettingsPersistenceForTests();
    removeConnectedWorkspace(origin);
  }
});

it("restores workspace add and manage menu entries when Connect workspaces is enabled", async () => {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, workspaceConnectionsEnabled: true });
  try {
    await using _screen = await render(withCopy(<SidebarFixture />));
    await page.getByRole("button", { name: "Connect a workspace", exact: true }).click();
    await expect.element(page.getByRole("menuitem", { name: /Connect a workspace/ })).toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: /Add local workspace/ })).toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: /Create new app/ })).toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: /Manage workspaces/ })).toBeVisible();
  } finally {
    __resetClientSettingsPersistenceForTests();
  }
});

it("opens Settings › Connections at the workspace from its gear when Connect workspaces is enabled", async () => {
  const origin = "https://sidebar-gear.example";
  const workspace = recipesWorkspace(origin);
  using _bridge = stubGlobal("desktopBridge", { hostedWorkspaces: { sync: async () => {} } });
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, workspaceConnectionsEnabled: true });
  connectWorkspace(workspace);
  const opened = vi.fn();
  setWorkspaceSettingsHandler(opened);
  const seen = vi.fn();
  function Target() {
    seen(useWorkspaceSettingsTarget());
    return null;
  }
  try {
    await using _screen = await render(
      withCopy(
        <>
          <SidebarFixture />
          <Target />
        </>,
      ),
    );
    await page.getByRole("button", { name: "Manage Recipes Co", exact: true }).click();
    expect(opened).toHaveBeenCalledTimes(1);
    expect(seen).toHaveBeenLastCalledWith(workspace.workspaceId);
  } finally {
    __resetClientSettingsPersistenceForTests();
    setWorkspaceSettingsHandler(null);
    removeConnectedWorkspace(origin);
  }
});

it("keeps the workspace URL and lets a failed host connection retry", async () => {
  const origin = "https://catalog-dialog.example";
  let hostAvailable = false;
  using _bridge = stubGlobal("desktopBridge", {
    hostedWorkspaces: {
      probe: async () => ({
        name: "Example workspace",
        url: `${origin}/dispatch/_agent-native/a2a`,
        capabilities: { connect: {} },
      }),
      sync: async () => {
        if (!hostAvailable) throw new Error("host unavailable");
      },
    },
  });
  const addToast = vi.spyOn(toastManager, "add");
  function Harness() {
    const [open, setOpen] = useState(true);
    return <ConnectWorkspaceDialog open={open} onOpenChange={setOpen} />;
  }
  try {
    await using _screen = await render(withCopy(<Harness />));
    const input = page.getByRole("textbox", { name: "Workspace URL" });
    await expect.element(input).toHaveFocus();
    await input.fill("catalog-dialog.example/some/path");
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Could not connect this workspace. Try again.");
    expect(getConnectedWorkspaces().some((workspace) => workspace.origin === origin)).toBe(false);
    await expect.element(input).toHaveValue("catalog-dialog.example/some/path");
    hostAvailable = true;
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(
      getConnectedWorkspaces().find((workspace) => workspace.origin === origin)?.displayName,
    ).toBe("Example workspace");
    expect(addToast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Connected Example workspace" }),
    );
  } finally {
    addToast.mockRestore();
    removeConnectedWorkspace(origin);
  }
});

it("shows an unreachable address in the prototype's words", async () => {
  using _bridge = stubGlobal("desktopBridge", {
    hostedWorkspaces: {
      probe: async () => {
        throw new Error("offline");
      },
      sync: async () => {},
    },
  });
  await using _screen = await render(
    withCopy(<ConnectWorkspaceDialog open onOpenChange={() => undefined} />),
  );
  await page.getByRole("textbox", { name: "Workspace URL" }).fill("nowhere.example");
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("Could not reach this workspace. Check the URL and try again.");
});

it("disconnects a workspace from Settings and Undo restores it with its pins", async () => {
  const first = recipesWorkspace("https://settings-first.example");
  const second = { ...recipesWorkspace("https://settings-second.example"), displayName: "Second" };
  const sync = vi.fn(async (_workspaces: readonly ConnectedWorkspace[]) => {});
  using _bridge = stubGlobal("desktopBridge", { hostedWorkspaces: { sync } });
  connectWorkspace(first);
  connectWorkspace(second);
  const recipes = workspaceAppLinkEntries().find(
    (entry) => entry.workspaceId === first.workspaceId && entry.appId === "recipes-2",
  )!;
  setPinnedApps([recipes]);
  const addToast = vi.spyOn(toastManager, "add");
  try {
    await using screen = await render(withCopy(<WorkspacesSettings />));
    const row = screen.container.querySelector(`[data-workspace-id="${first.workspaceId}"]`)!;
    expect(row.textContent).toContain("settings-first.example");
    expect(row.textContent).toContain("2 apps");
    await page.elementLocator(row).getByRole("button", { name: "Disconnect" }).click();
    await vi.waitFor(() =>
      expect(getConnectedWorkspaces().some((workspace) => workspace.origin === first.origin)).toBe(
        false,
      ),
    );
    expect(getPinnedAppKeys()).toEqual([]);
    const undo = addToast.mock.calls
      .map(([toast]) => toast)
      .find((toast) => toast.title === "Disconnected Recipes Co");
    expect(undo?.timeout).toBe(4000);
    (undo!.actionProps as { onClick: () => void }).onClick();
    await vi.waitFor(() =>
      expect(getConnectedWorkspaces().map((workspace) => workspace.origin)).toEqual([
        first.origin,
        second.origin,
      ]),
    );
    expect(getPinnedAppKeys()).toEqual([appPinKey(recipes)]);
    // The host is told about the restore, not left on the disconnected list.
    await vi.waitFor(() =>
      expect(sync).toHaveBeenLastCalledWith(
        expect.arrayContaining([expect.objectContaining({ origin: first.origin })]),
      ),
    );
  } finally {
    addToast.mockRestore();
    removeConnectedWorkspace(first.origin);
    removeConnectedWorkspace(second.origin);
    setPinnedApps([]);
  }
});
