import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render } from "../../test/render";
import { openCommandPalette } from "../commandPaletteBus";
import { registerMenuAction } from "../shortcuts/dispatcher";
import { makeThreadFixture } from "../test-fixtures";
import type { Project, Thread } from "../types";
import { useUiStateStore } from "../uiStateStore";
import { CommandPalette } from "./CommandPaletteHost";
import Sidebar from "./Sidebar";
import { SidebarProvider } from "./ui/sidebar";

const fixtures = vi.hoisted(() => ({
  projects: [] as ReadonlyArray<Project>,
  threads: [] as ReadonlyArray<Thread>,
}));
vi.mock(import("../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: () => fixtures.projects,
  useQuietThreadShells: () => fixtures.threads,
  useVisibleThreadShells: () => fixtures.threads,
}));
vi.mock(import("../state/environments"), async (original) => ({
  ...(await original()),
  useConnectedEnvironmentIds: () => [EnvironmentId.make("local")],
  usePrimaryEnvironmentId: () => EnvironmentId.make("local"),
}));

it("keeps project chats in the Agent-Native shell and sends compose and palette actions to New Chat", async () => {
  const environmentId = EnvironmentId.make("local");
  fixtures.projects = ["Atlas", "Beacon"].map((title) => ({
    environmentId,
    id: ProjectId.make(title),
    title,
    workspaceRoot: "/work/" + title,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  }));
  fixtures.threads = fixtures.projects.map(({ id, title }) =>
    makeThreadFixture({
      environmentId,
      projectId: id,
      id: ThreadId.make(id),
      title: title + " checklist",
    }),
  );
  using cleanup = new DisposableStack();
  const before = useUiStateStore.getState().sidebarProjectScopeKeys;
  cleanup.defer(() => useUiStateStore.getState().setSidebarProjectScopeKeys(before));
  const remembered = ["local:/work/Atlas"];
  useUiStateStore.getState().setSidebarProjectScopeKeys(remembered);
  const newChat = vi.fn();
  cleanup.defer(registerMenuAction("chat.new", newChat));
  await using screen = await render(
    <CommandPalette>
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>
    </CommandPalette>,
  );

  await expect.element(screen.getByText("Atlas checklist").first()).toBeInTheDocument();
  await expect.element(screen.getByText("Beacon checklist").first()).toBeInTheDocument();
  await expect.element(screen.getByRole("combobox", { name: /^Projects/ })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "New chat", exact: true }).click();
  expect(newChat).toHaveBeenCalledTimes(1);

  await act(() => openCommandPalette({ open: "add-project" }));
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await act(() => openCommandPalette({ query: "New chat" }));
  await page.getByRole("option", { name: /^New chat/ }).click();
  expect(newChat).toHaveBeenCalledTimes(2);
  expect(useUiStateStore.getState().sidebarProjectScopeKeys).toEqual(remembered);
});
