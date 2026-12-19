import {
  appPinKey,
  connectWorkspace,
  connectedWorkspaceId,
  getConnectedWorkspaces,
  getPinnedAppKeys,
  removeConnectedWorkspace,
  setPinnedApps,
  workspaceAppLinkEntries,
  type ConnectedWorkspace,
} from "@agent-native/shell";
import { GTProvider } from "gt-react";
import { useState, type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render, stubGlobal } from "../../test/render";
import { ConnectWorkspaceDialog } from "./ConnectWorkspaceDialog";
import { WorkspacesSettings } from "./settings/WorkspacesSettings";
import { ToastProvider, toastManager } from "./ui/toast";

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

const withCopy = (node: ReactNode) => (
  <GTProvider locale="en" translations={{ en: {} }}>
    <ToastProvider>{node}</ToastProvider>
  </GTProvider>
);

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
