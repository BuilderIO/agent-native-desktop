import { LABS_WORKSPACE_ID, type ShellAppEntry } from "@agent-native/shell";
import {
  EnvironmentId,
  ProjectId,
  type CustomAppRecord,
  type ScopedProjectRef,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { Menu, MenuPopup, MenuTrigger } from "../ui/menu";
import { TooltipProvider } from "../ui/tooltip";
import "~/index.css";
import { CustomAppMenu } from "./CustomAppMenu";
import { editWithAgentDraft } from "./customApp.logic";

const environmentId = EnvironmentId.make("local-env");
const projectRef = { environmentId, projectId: ProjectId.make("tasks-fork") } as ScopedProjectRef;
const prepared = {
  path: "/Users/test/.agent-native/apps/tasks",
  appPath: "/Users/test/.agent-native/apps/tasks/apps/tasks",
  branch: "custom/tasks",
};

const mocks = vi.hoisted(() => ({
  state: { apps: {} } as { apps: Record<string, unknown> },
  prepare: vi.fn(),
  newThread: vi.fn(),
}));

vi.mock(import("~/env"), async (original) => ({ ...(await original()), isElectron: true }));
vi.mock(import("~/hooks/useSettings"), async (original) => ({
  ...(await original()),
  usePrimarySettings: ((select: (settings: { localAppEditingEnabled: boolean }) => unknown) =>
    select({ localAppEditingEnabled: true })) as never,
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: () => environmentId,
  useEnvironmentHttpBaseUrl: () => "http://127.0.0.1:3773",
}));
vi.mock(import("~/hooks/useHandleNewThread"), async (original) => ({
  ...(await original()),
  useNewThreadHandler: (() => mocks.newThread) as never,
}));
vi.mock(import("~/hooks/useOpenLocalWorkspace"), () => ({
  useOpenLocalWorkspace: (() => ({
    ready: true,
    open: async (_request: unknown, startThread: (ref: ScopedProjectRef) => unknown) => {
      await startThread(projectRef);
      return { ok: true };
    },
  })) as never,
}));
vi.mock(import("./customAppsState"), async (original) => {
  const actual = await original();
  const allowed = Atom.make(true);
  const command = <T,>(command: T) =>
    Object.assign(command as object, { permissionAtom: () => allowed });
  return {
    ...actual,
    customAppsState: (() => Atom.make(AsyncResult.success(mocks.state))) as never,
    prepareCustomApp: command({}) as never,
    customAppsGithubAuth: command({}) as never,
    customAppsGithubSignIn: command({}) as never,
    selectCustomApp: command({}) as never,
    resyncCustomApp: command({}) as never,
    revertCustomApp: command({}) as never,
    revertCustomAppMod: command({}) as never,
    stopCustomApp: command({}) as never,
  };
});
vi.mock(import("~/state/use-atom-command"), async (original) => {
  const actual = await original();
  const { customAppsGithubAuth, prepareCustomApp } = await import("./customAppsState");
  return {
    ...actual,
    useAtomCommand: ((command: unknown) => async () => {
      if (command === prepareCustomApp) return { _tag: "Success", value: mocks.prepare() };
      if (command === customAppsGithubAuth) {
        return { _tag: "Success", value: { signedIn: true, labsAccess: "allowed" } };
      }
      return { _tag: "Success", value: {} };
    }) as never,
  };
});

const record = (localPreview?: CustomAppRecord["localPreview"]): CustomAppRecord => ({
  branch: "custom/tasks",
  url: "",
  mode: "custom",
  build: { sha: "abc", state: "success", updatedAt: "2026-12-12T00:00:00Z" },
  ...(localPreview ? { localPreview } : {}),
});
const entry = (workspaceId: string) =>
  ({
    workspaceId,
    appId: "tasks",
    catalogId: "tasks",
    displayName: "Tasks",
  }) as ShellAppEntry;

function setup(apps: Record<string, CustomAppRecord>) {
  mocks.state = { apps };
  mocks.prepare.mockReset().mockReturnValue(prepared);
  mocks.newThread.mockReset();
  window.desktopBridge = { getClientPlatform: () => "darwin" } as never;
}

async function renderMenu(app: ShellAppEntry) {
  await page.viewport(520, 420);
  const screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <TooltipProvider>
        <Menu defaultOpen>
          <MenuTrigger>More</MenuTrigger>
          <MenuPopup>
            <CustomAppMenu environmentId={environmentId} entry={app} />
          </MenuPopup>
        </Menu>
      </TooltipProvider>
    </GTProvider>,
    { router: false },
  );
  await page.getByText("Custom versions").click();
  return screen;
}

it("offers Edit with agent for a prepared Labs app and drafts without sending", async () => {
  setup({ tasks: record({ url: "http://127.0.0.1:4321/tasks" }) });
  await using _screen = await renderMenu(entry(LABS_WORKSPACE_ID));
  const item = page.getByRole("menuitem", { name: "Edit with agent" });
  await expect.element(item).toBeVisible();
  await page.screenshot({ path: "test-results/edit-with-agent-prepared.png" });

  await item.click();
  await vi.waitFor(() => expect(mocks.newThread).toHaveBeenCalledTimes(1));
  expect(mocks.newThread).toHaveBeenCalledWith(
    projectRef,
    editWithAgentDraft("Tasks", prepared.appPath),
  );
  expect(mocks.newThread.mock.calls[0]?.[1]).not.toHaveProperty("originApp");
});

it("hides Edit with agent until the app is prepared and for non-Labs apps", async () => {
  setup({ tasks: record() });
  {
    await using _screen = await renderMenu(entry(LABS_WORKSPACE_ID));
    await expect.element(page.getByText("Prepare local editing")).toBeVisible();
    await page.screenshot({ path: "test-results/edit-with-agent-unprepared.png" });
    expect(page.getByRole("menuitem", { name: "Edit with agent" }).query()).toBeNull();
  }
  setup({ tasks: record({ url: "http://127.0.0.1:4321/tasks" }) });
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <CustomAppMenu environmentId={environmentId} entry={entry("other-workspace")} />
    </GTProvider>,
    { router: false },
  );
  expect(screen.container.textContent).toBe("");
});
