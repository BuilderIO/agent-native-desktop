import { Cause } from "effect";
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
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { AppPaneMoreMenu } from "../appPane/AppPaneMoreMenu";
import {
  readConfirmDialogState,
  respondToConfirmDialog,
  subscribeConfirmDialogHost,
} from "~/confirmDialog";
import { Menu, MenuPopup, MenuTrigger } from "../ui/menu";
import { TooltipProvider } from "../ui/tooltip";
import "~/index.css";
import { CustomAppMenu } from "./CustomAppMenu";
import { SaveAsModDialogHost } from "./SaveAsModItem";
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
  save: vi.fn(),
  remove: vi.fn(),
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
    saveCustomAppMod: command({}) as never,
  };
});
vi.mock(import("~/state/use-atom-command"), async (original) => {
  const actual = await original();
  const { customAppsGithubAuth, prepareCustomApp, saveCustomAppMod, revertCustomAppMod } =
    await import("./customAppsState");
  return {
    ...actual,
    useAtomCommand: ((command: unknown) => async (request: { input: unknown }) => {
      if (command === saveCustomAppMod) return mocks.save(request.input);
      if (command === revertCustomAppMod) return mocks.remove(request);
      if (command === prepareCustomApp) return { _tag: "Success", value: mocks.prepare() };
      if (command === customAppsGithubAuth) {
        return { _tag: "Success", value: { signedIn: true, labsAccess: "allowed" } };
      }
      return { _tag: "Success", value: {} };
    }) as never,
  };
});

const revision = "a".repeat(64);
const review = {
  _tag: "Success",
  value: { _tag: "Review", revision, files: ["src/Header.tsx", "src/styles.css"] },
};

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
  mocks.save.mockReset();
  mocks.remove.mockReset().mockResolvedValue({ _tag: "Success", value: { conflicts: [] } });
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
        <SaveAsModDialogHost />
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

const preparedApp = { tasks: record({ url: "http://127.0.0.1:4321/tasks" }) };

it("reviews every file, then saves only after a name is confirmed", async () => {
  setup(preparedApp);
  mocks.save.mockResolvedValueOnce(review).mockResolvedValueOnce({
    _tag: "Success",
    value: { _tag: "Saved", record: record({ url: "http://127.0.0.1:4321/tasks" }) },
  });
  await page.viewport(640, 820);
  await using _screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <TooltipProvider>
        <AppPaneMoreMenu entry={entry(LABS_WORKSPACE_ID)} mode="panel" triggerClassName="" />
        <SaveAsModDialogHost />
      </TooltipProvider>
    </GTProvider>,
    { router: false },
  );
  await page.getByRole("button", { name: "More" }).click();
  await page.getByText("Custom versions").click();
  await page.getByRole("menuitem", { name: "Save as mod" }).click();
  await expect.element(page.getByText("src/Header.tsx")).toBeVisible();
  await expect.element(page.getByText("src/styles.css")).toBeVisible();
  await expect.element(page.getByText(/on this computer only/)).toBeVisible();
  expect(mocks.save).toHaveBeenCalledTimes(1);
  expect(mocks.save).toHaveBeenLastCalledWith({ appId: "tasks" });
  const save = page.getByRole("button", { name: "Save", exact: true });
  await expect.element(save).toBeDisabled();
  await page.getByLabelText("Mod name").fill("  Dark header  ");
  await expect.element(save).toBeEnabled();
  await Promise.all(
    document.getAnimations().map((animation) => animation.finished.catch(() => {})),
  );
  expect(page.getByText("Custom versions").query()).toBeNull();
  await page.screenshot({ path: "test-results/save-as-mod-review.png" });
  await save.click();
  await vi.waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2));
  expect(mocks.save).toHaveBeenLastCalledWith({
    appId: "tasks",
    confirm: { revision, summary: "Dark header" },
  });
  await vi.waitFor(() => expect(page.getByRole("dialog").query()).toBeNull());
});

it("does not double submit while a save is in flight", async () => {
  setup(preparedApp);
  let finish: (value: unknown) => void = () => {};
  mocks.save
    .mockResolvedValueOnce(review)
    .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  await using _screen = await renderMenu(entry(LABS_WORKSPACE_ID));
  await page.getByRole("menuitem", { name: "Save as mod" }).click();
  await page.getByLabelText("Mod name").fill("Dark header");
  const save = page.getByRole("button", { name: "Save", exact: true });
  const button = save.element() as HTMLButtonElement;
  await save.click();
  await expect.element(button).toBeDisabled();
  await userEvent.keyboard("{Escape}");
  expect(button.isConnected).toBe(true);
  expect(page.getByRole("button", { name: "Close" }).query()).toBeNull();
  expect(button.form).not.toBeNull();
  button.form?.requestSubmit();
  expect(mocks.save).toHaveBeenCalledTimes(2);
  finish({ _tag: "Failure", cause: Cause.fail(new Error("Could not commit changes")) });
  await expect.element(page.getByRole("alert")).toHaveTextContent("Could not commit changes");
  await expect.element(save).toBeEnabled();
});

it("ignores a review that finishes after the dialog is closed", async () => {
  setup(preparedApp);
  const pending = Promise.withResolvers<typeof review>();
  mocks.save.mockReturnValueOnce(pending.promise);
  await using _screen = await renderMenu(entry(LABS_WORKSPACE_ID));
  await page.getByRole("menuitem", { name: "Save as mod" }).click();
  await expect.element(page.getByText("Checking your changes…")).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).last().click();
  await vi.waitFor(() => expect(page.getByRole("dialog").query()).toBeNull());
  pending.resolve(review);
  await pending.promise;
  expect(page.getByRole("dialog").query()).toBeNull();
  expect(mocks.save).toHaveBeenCalledTimes(1);
});

it("asks for a fresh review when the app changed after reviewing", async () => {
  setup(preparedApp);
  const stale = Object.assign(new Error("changed"), { reason: "mod_changed" });
  mocks.save
    .mockResolvedValueOnce(review)
    .mockResolvedValueOnce({ _tag: "Failure", cause: Cause.fail(stale) });
  await using _screen = await renderMenu(entry(LABS_WORKSPACE_ID));
  await page.getByRole("menuitem", { name: "Save as mod" }).click();
  await page.getByLabelText("Mod name").fill("Dark header");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.element(page.getByText(/changed after this review/)).toBeVisible();
  await page.viewport(640, 820);
  await Promise.all(
    document.getAnimations().map((animation) => animation.finished.catch(() => {})),
  );
  await page.screenshot({ path: "test-results/save-as-mod-stale.png" });
  expect(page.getByRole("button", { name: "Save", exact: true }).query()).toBeNull();
  await page.viewport(390, 520);
  const dialog = page.getByRole("dialog").element();
  const rect = dialog.getBoundingClientRect();
  expect(rect.left).toBeGreaterThanOrEqual(0);
  expect(rect.right).toBeLessThanOrEqual(window.innerWidth);
  expect(rect.bottom).toBeLessThanOrEqual(window.innerHeight);
  expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);
  await page.screenshot({ path: "test-results/save-as-mod-narrow.png" });
  mocks.save.mockResolvedValueOnce(review);
  await page.getByRole("button", { name: "Review again" }).click();
  await vi.waitFor(() => expect(mocks.save).toHaveBeenLastCalledWith({ appId: "tasks" }));
});

it("cancels without saving and offers nothing for an unprepared app or empty review", async () => {
  setup(preparedApp);
  mocks.save.mockResolvedValueOnce(review);
  {
    await using _screen = await renderMenu(entry(LABS_WORKSPACE_ID));
    await page.getByRole("menuitem", { name: "Save as mod" }).click();
    await page.getByLabelText("Mod name").fill("Dark header");
    await page.getByRole("button", { name: "Cancel" }).click();
    await vi.waitFor(() => expect(page.getByRole("dialog").query()).toBeNull());
    expect(mocks.save).toHaveBeenCalledTimes(1);
  }
  setup(preparedApp);
  mocks.save.mockResolvedValueOnce({
    _tag: "Success",
    value: { _tag: "Review", revision, files: [] },
  });
  {
    await using _screen = await renderMenu(entry(LABS_WORKSPACE_ID));
    await page.getByRole("menuitem", { name: "Save as mod" }).click();
    await expect.element(page.getByText(/no changes in your running app/)).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  }
  setup({ tasks: record() });
  await using _screen = await renderMenu(entry(LABS_WORKSPACE_ID));
  expect(page.getByRole("menuitem", { name: "Save as mod" }).query()).toBeNull();
});

it("shows a saved personal mod by its name and removes it by commit", async () => {
  setup({
    tasks: {
      ...record({ url: "http://127.0.0.1:4321/tasks" }),
      installedMods: [
        {
          id: "personal/3f2a9c",
          commitSha: "c".repeat(40),
          subject: "custom(tasks): Dark header",
          appliedAt: "2026-12-12T00:00:00Z",
        },
      ],
    },
  });
  await using _screen = await renderMenu(entry(LABS_WORKSPACE_ID));
  await expect.element(page.getByText("Dark header")).toBeVisible();
  expect(page.getByText("personal/3f2a9c").query()).toBeNull();
  const release = subscribeConfirmDialogHost(() => {});
  try {
    await page.getByRole("menuitem", { name: /Dark header/ }).click();
    await vi.waitFor(() =>
      expect(readConfirmDialogState()).toMatchObject({
        status: "confirming",
        message: "Remove plugin Dark header from Tasks?",
        variant: "destructive",
      }),
    );
    expect(mocks.remove).not.toHaveBeenCalled();
    respondToConfirmDialog(true);
    await vi.waitFor(() => expect(mocks.remove).toHaveBeenCalledTimes(1));
    expect(mocks.remove).toHaveBeenCalledWith({
      environmentId,
      input: { appId: "tasks", commitSha: "c".repeat(40) },
    });
  } finally {
    release();
  }
});
