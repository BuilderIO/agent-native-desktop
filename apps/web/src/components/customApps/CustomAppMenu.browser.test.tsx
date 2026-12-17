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

import { act, render } from "../../../test/render";
import { AppPaneMoreMenu } from "../appPane/AppPaneMoreMenu";
import {
  readConfirmDialogState,
  respondToConfirmDialog,
  subscribeConfirmDialogHost,
} from "~/confirmDialog";
import { Menu, MenuPopup, MenuTrigger } from "../ui/menu";
import { TooltipProvider } from "../ui/tooltip";
import "~/index.css";
import { applyThemePalette } from "~/themePalette";
import { CustomAppMenu } from "./CustomAppMenu";
import { ModTransferDialogHost } from "./ModTransfer";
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
  transfer: vi.fn(),
  canTransfer: true,
  github: { signedIn: true, labsAccess: "allowed" } as Record<string, unknown>,
  signIn: vi.fn(),
  authChecks: 0,
}));

// No app is public until its template lands in the public repo, so the public path is tested with a
// stand-in id list.
vi.mock(import("@t3tools/contracts"), async (original) => {
  const contracts = await original();
  const publicIds = ["mail-2", "calendar-2"];
  return {
    ...contracts,
    PUBLIC_CUSTOM_APP_IDS: publicIds,
    customAppUsesLabs: (appId: string, record?: { readonly source?: "labs" | "public" }) =>
      record ? record.source !== "public" : !publicIds.includes(appId),
  };
});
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
    transferCustomAppMod: { permissionAtom: () => Atom.make(mocks.canTransfer) } as never,
  };
});
vi.mock(import("~/state/use-atom-command"), async (original) => {
  const actual = await original();
  const {
    customAppsGithubAuth,
    customAppsGithubSignIn,
    prepareCustomApp,
    saveCustomAppMod,
    revertCustomAppMod,
    transferCustomAppMod,
  } = await import("./customAppsState");
  return {
    ...actual,
    useAtomCommand: ((command: unknown) => async (request: { input: unknown }) => {
      if (command === saveCustomAppMod) return mocks.save(request.input);
      if (command === revertCustomAppMod) return mocks.remove(request);
      if (command === transferCustomAppMod) return mocks.transfer(request);
      if (command === prepareCustomApp) return { _tag: "Success", value: mocks.prepare() };
      if (command === customAppsGithubAuth) {
        mocks.authChecks += 1;
        return { _tag: "Success", value: mocks.github };
      }
      if (command === customAppsGithubSignIn) {
        return { _tag: "Success", value: mocks.signIn() };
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
const entry = (workspaceId: string, appId = "tasks", displayName = "Tasks") =>
  ({
    workspaceId,
    appId,
    catalogId: appId,
    displayName,
  }) as ShellAppEntry;

function setup(apps: Record<string, CustomAppRecord>) {
  mocks.state = { apps };
  mocks.prepare.mockReset().mockReturnValue(prepared);
  mocks.newThread.mockReset();
  mocks.save.mockReset();
  mocks.remove.mockReset().mockResolvedValue({ _tag: "Success", value: { conflicts: [] } });
  mocks.transfer.mockReset();
  mocks.canTransfer = true;
  mocks.github = { signedIn: true, labsAccess: "allowed" };
  mocks.authChecks = 0;
  mocks.signIn
    .mockReset()
    .mockReturnValue({ code: "ABCD-1234", url: "https://github.com/login/device" });
  window.desktopBridge = { getClientPlatform: () => "darwin" } as never;
}

function menuFixture(app: ShellAppEntry) {
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <TooltipProvider>
        <Menu defaultOpen>
          <MenuTrigger>More</MenuTrigger>
          <MenuPopup>
            <CustomAppMenu environmentId={environmentId} entry={app} />
          </MenuPopup>
        </Menu>
        <SaveAsModDialogHost />
        <ModTransferDialogHost />
      </TooltipProvider>
    </GTProvider>
  );
}

async function renderMenu(app: ShellAppEntry) {
  await page.viewport(520, 420);
  const screen = await render(menuFixture(app));
  try {
    await page.getByText("Custom versions").click();
  } catch (error) {
    await screen[Symbol.asyncDispose]();
    throw error;
  }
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
    expect(page.getByRole("menuitem", { name: "Import mod…" }).query()).toBeNull();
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
  await expect.element(page.getByText("Custom versions")).not.toBeInTheDocument();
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
    await page.getByRole("menuitem", { name: "Dark header" }).click();
    await page.getByRole("menuitem", { name: "Remove", exact: true }).click();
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

const commitSha = "c".repeat(40);
const modVersion = "c8cb03688cdf" + "a".repeat(52);
const modContents = JSON.stringify({ fixture: "synthetic mod package" });
const modReview = {
  name: "Dark header",
  patch: [
    "diff --git a/templates/tasks/app/Header.tsx b/templates/tasks/app/Header.tsx",
    "--- a/templates/tasks/app/Header.tsx",
    "+++ b/templates/tasks/app/Header.tsx",
    "@@ -1 +1 @@",
    "-export const Header = () => <h1>Tasks</h1>;",
    "+export const Header = () => <h1>Today's tasks</h1>;",
    "diff --git a/templates/tasks/app/styles.css b/templates/tasks/app/styles.css",
    "--- a/templates/tasks/app/styles.css",
    "+++ b/templates/tasks/app/styles.css",
    "@@ -1 +1 @@",
    "-header { background: white; }",
    "+header { background: midnightblue; }",
    "",
  ].join("\n"),
  files: ["app/Header.tsx", "app/styles.css"],
  version: modVersion,
  privacy: { blocking: [], warnings: [] },
};
const modReviewResponse = { _tag: "Success", value: { _tag: "Review", ...modReview, revision } };
const personalModApp = {
  tasks: {
    ...preparedApp.tasks,
    installedMods: [
      {
        id: "personal/3f2a9c5c-1854-4be6-86f8-73311d677a59",
        commitSha,
        subject: "custom(tasks): Dark header",
        appliedAt: "2026-12-12T00:00:00Z",
      },
      {
        id: "curated-mod",
        commitSha: "d".repeat(40),
        subject: "Curated mod",
        appliedAt: "2026-12-12T00:00:00Z",
      },
    ],
  },
};

async function attachMod(name = "dark-header.anmod.json", contents = modContents) {
  const picker = page.getByLabelText("Choose mod file");
  await expect.element(picker).toBeVisible();
  await userEvent.upload(picker, new File([contents], name));
}

async function openImport() {
  await page.getByRole("menuitem", { name: "Import mod…" }).click();
}

async function captureTransfer(name: string) {
  await Promise.all(
    document.getAnimations().map((animation) => animation.finished.catch(() => {})),
  );
  await page.screenshot({ path: `test-results/${name}.png` });
}

it("describes, previews and asks for consent before creating the package", async () => {
  setup(personalModApp);
  const details = { intent: "Make the header dark", sharedAt: "2026-12-14T10:00:00.000Z" };
  const privacy = {
    blocking: [],
    warnings: [{ kind: "email-address", file: "app/Header.tsx", line: 1 }],
  };
  mocks.transfer
    .mockResolvedValueOnce({
      _tag: "Success",
      value: { _tag: "Preview", ...modReview, details, privacy, revision },
    })
    .mockResolvedValueOnce({
      _tag: "Success",
      value: { _tag: "Exported", ...modReview, details, privacy, contents: modContents },
    });
  await using _screen = await renderMenu(entry(LABS_WORKSPACE_ID));
  await page.viewport(760, 740);
  await expect
    .element(page.getByRole("menuitem", { name: /curated-mod/ }))
    .not.toHaveAttribute("aria-haspopup");
  await page.getByRole("menuitem", { name: "Dark header" }).click();
  await page.getByRole("menuitem", { name: "Share mod…" }).click();
  expect(page.getByRole("textbox").query()).toBeNull();
  const download = page.getByRole("button", { name: "Download mod" });
  await expect.element(download).toBeDisabled();
  expect(mocks.transfer).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: {
      _tag: "Export",
      appId: "tasks",
      commitSha,
      details: { intent: "Dark header" },
    },
  });
  await expect.element(page.getByText("Share from Tasks")).toBeVisible();
  await expect.element(page.getByText("Make the header dark").first()).toBeVisible();
  await expect.element(page.getByText(/Email address · app\/Header.tsx:1/)).toBeVisible();
  await expect
    .element(page.getByRole("note"))
    .toHaveTextContent(
      "This file includes source code and anyone who has it can read it. Share it only with people you trust.",
    );
  const patch = page.getByLabelText("Full patch").element();
  expect(patch.textContent).toBe(modReview.patch);
  expect(patch.querySelector("h1")).toBeNull();
  await captureTransfer("share-mod-preview");
  using createUrl = vi.spyOn(URL, "createObjectURL");
  const downloaded: HTMLAnchorElement[] = [];
  using _download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloaded.push(this);
  });
  await page.getByRole("checkbox").click();
  await expect.element(download).toBeEnabled();
  await download.click();
  expect(mocks.transfer).toHaveBeenLastCalledWith({
    environmentId,
    input: {
      _tag: "Export",
      appId: "tasks",
      commitSha,
      details: { intent: "Dark header" },
      confirm: { revision },
    },
  });
  await vi.waitFor(() => expect(downloaded).toHaveLength(1));
  expect(downloaded[0]?.download).toBe("dark-header-c8cb03688cdf.anmod.json");
  const blob = createUrl.mock.calls[0]?.[0];
  expect(blob).toBeInstanceOf(Blob);
  expect(await (blob as Blob).text()).toBe(modContents);
  URL.revokeObjectURL(downloaded[0]!.href);
});

it("blocks sharing while private data is found and never shows the value", async () => {
  setup(personalModApp);
  mocks.transfer.mockResolvedValueOnce({
    _tag: "Success",
    value: {
      _tag: "Preview",
      ...modReview,
      privacy: {
        blocking: [{ kind: "secret-token", file: "app/Header.tsx", line: 1 }],
        warnings: [],
      },
      revision,
    },
  });
  await using _screen = await renderMenu(entry(LABS_WORKSPACE_ID));
  await page.viewport(760, 740);
  await page.getByRole("menuitem", { name: "Dark header" }).click();
  await page.getByRole("menuitem", { name: "Share mod…" }).click();

  await expect.element(page.getByText(/Secret or access token · app\/Header.tsx:1/)).toBeVisible();
  await expect.element(page.getByRole("checkbox")).toBeDisabled();
  await expect.element(page.getByRole("button", { name: "Download mod" })).toBeDisabled();
  await captureTransfer("share-mod-blocked");
});

it("installs only the exact file and revision that were explicitly approved, once", async () => {
  setup({ ...preparedApp, notes: preparedApp.tasks });
  const installed = Promise.withResolvers<unknown>();
  mocks.transfer.mockResolvedValueOnce(modReviewResponse).mockReturnValueOnce(installed.promise);
  await using screen = await renderMenu(entry(LABS_WORKSPACE_ID));
  await page.viewport(760, 740);
  await openImport();
  await captureTransfer("import-mod-file");
  await attachMod();
  const install = page.getByRole("button", { name: "Install mod" });
  await expect.element(install).toBeEnabled();
  await screen.rerender(menuFixture(entry(LABS_WORKSPACE_ID, "notes", "Notes")));
  await expect.element(page.getByText("Import into Tasks")).toBeVisible();
  await expect.element(page.getByText("c8cb03688cdf")).toBeVisible();
  await expect
    .element(page.getByRole("note").getByText(/Only install mods from people you trust/))
    .toBeVisible();
  await expect
    .element(page.getByRole("list", { name: "Changed files" }).getByText("app/styles.css"))
    .toBeVisible();
  expect(page.getByLabelText("Full patch").element().textContent).toBe(modReview.patch);
  const input = { _tag: "Import", appId: "tasks", contents: modContents };
  expect(mocks.transfer).toHaveBeenCalledExactlyOnceWith({ environmentId, input });
  await captureTransfer("import-mod-review");
  const root = document.documentElement;
  const wasDark = root.classList.contains("dark");
  const theme = root.dataset.themeId ?? "system";
  const surface = page.getByRole("dialog").element();
  const originalColor = getComputedStyle(surface).backgroundColor;
  try {
    applyThemePalette("system", "dark");
    root.classList.add("dark", "no-transitions");
    expect(getComputedStyle(surface).backgroundColor).not.toBe(originalColor);
    await captureTransfer("import-mod-dark");
  } finally {
    applyThemePalette(theme, wasDark ? "dark" : "light");
    root.classList.toggle("dark", wasDark);
    root.classList.remove("no-transitions");
  }
  await page.viewport(390, 520);
  const dialog = page.getByRole("dialog").element();
  expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);
  expect(dialog.getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight);
  page.getByLabelText("Full patch").element().scrollIntoView({ block: "nearest" });
  await captureTransfer("import-mod-narrow");
  const button = install.element() as HTMLButtonElement;
  await act(() => {
    button.click();
    button.click();
  });
  await expect.element(page.getByRole("status")).toHaveTextContent("Installing mod…");
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("dialog")).toBeVisible();
  expect(mocks.transfer.mock.calls).toEqual([
    [{ environmentId, input }],
    [{ environmentId, input: { ...input, confirm: { revision } } }],
  ]);
  await act(() =>
    installed.resolve({ _tag: "Success", value: { _tag: "Installed", record: preparedApp.tasks } }),
  );
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
});

it("rejects other files and discards a pending review after cancellation", async () => {
  setup(preparedApp);
  const pending = Promise.withResolvers<typeof modReviewResponse>();
  mocks.transfer.mockReturnValueOnce(pending.promise);
  await using _screen = await renderMenu(entry(LABS_WORKSPACE_ID));
  await openImport();
  await attachMod("mod.json");
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("Choose an .anmod.json file up to 1 MiB.");
  await attachMod("mod.anmod.json", "a".repeat(1024 * 1024 + 1));
  await expect.element(page.getByRole("alert")).toBeVisible();
  expect(mocks.transfer).not.toHaveBeenCalled();
  await attachMod();
  await expect.element(page.getByRole("status")).toHaveTextContent("Preparing mod review…");
  await page.getByRole("button", { name: "Cancel" }).click();
  await act(() => pending.resolve(modReviewResponse));
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(mocks.transfer).toHaveBeenCalledTimes(1);
});

it("explains an incompatible app version without offering to install or retry the same package", async () => {
  setup(preparedApp);
  const changed = Object.assign(new Error("changed"), { reason: "mod_changed" });
  mocks.transfer.mockResolvedValueOnce({ _tag: "Failure", cause: Cause.fail(changed) });
  await using _screen = await renderMenu(entry(LABS_WORKSPACE_ID));
  await openImport();
  await attachMod();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("This mod needs a different version of the app.");
  await expect.element(page.getByRole("button", { name: "Install mod" })).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Review again" })).not.toBeInTheDocument();
  expect(mocks.transfer).toHaveBeenCalledTimes(1);
});

it("requires a fresh review and confirmation after the target app changes", async () => {
  setup(preparedApp);
  const changed = Object.assign(new Error("changed"), { reason: "mod_changed" });
  const freshRevision = "b".repeat(64);
  mocks.transfer
    .mockResolvedValueOnce(modReviewResponse)
    .mockResolvedValueOnce({ _tag: "Failure", cause: Cause.fail(changed) })
    .mockResolvedValueOnce({
      ...modReviewResponse,
      value: { ...modReviewResponse.value, revision: freshRevision },
    })
    .mockResolvedValueOnce({
      _tag: "Success",
      value: { _tag: "Installed", record: preparedApp.tasks },
    });
  await using _screen = await renderMenu(entry(LABS_WORKSPACE_ID));
  await openImport();
  await attachMod();
  const install = page.getByRole("button", { name: "Install mod" });
  await install.click();
  await expect
    .element(page.getByRole("alert").getByText(/The app changed after this review/))
    .toBeVisible();
  expect(install.query()).toBeNull();
  await page.getByRole("button", { name: "Review again" }).click();
  await expect.element(install).toBeEnabled();
  expect(mocks.transfer).toHaveBeenCalledTimes(3);
  expect(mocks.transfer).toHaveBeenLastCalledWith({
    environmentId,
    input: { _tag: "Import", appId: "tasks", contents: modContents },
  });
  await install.click();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(mocks.transfer).toHaveBeenLastCalledWith({
    environmentId,
    input: {
      _tag: "Import",
      appId: "tasks",
      contents: modContents,
      confirm: { revision: freshRevision },
    },
  });
});

it("disables both transfer actions when the connection lacks permission", async () => {
  setup(personalModApp);
  mocks.canTransfer = false;
  await using _screen = await renderMenu(entry(LABS_WORKSPACE_ID));
  await expect.element(page.getByRole("menuitem", { name: "Import mod…" })).toBeDisabled();
  await page.getByRole("menuitem", { name: "Dark header" }).click();
  await expect.element(page.getByRole("menuitem", { name: "Share mod…" })).toBeDisabled();
  expect(mocks.transfer).not.toHaveBeenCalled();
});

const privateCopy =
  "You don't have access to the private repository for this app, so you can't customize its code or install mods.";

it("asks to sign in to GitHub and hides code editing until then", async () => {
  setup({ tasks: record() });
  mocks.github = { signedIn: false, labsAccess: "denied", host: "github.com" };
  await using _screen = await renderMenu(entry(LABS_WORKSPACE_ID));
  await expect.element(page.getByRole("menuitem", { name: "Sign in with GitHub" })).toBeVisible();
  await expect.element(page.getByText(/Sign in to GitHub to customize/)).toBeVisible();
  expect(page.getByText(privateCopy).query()).toBeNull();
  expect(page.getByRole("menuitem", { name: "Prepare local editing" }).query()).toBeNull();
  expect(page.getByRole("menuitem", { name: "Save as mod" }).query()).toBeNull();
  await page.screenshot({ path: "test-results/private-repo-signed-out.png" });
});

it("explains missing private repository access and offers a retry", async () => {
  setup({ tasks: record() });
  mocks.github = { signedIn: true, labsAccess: "denied", host: "github.com", login: "someone" };
  await using _screen = await renderMenu(entry(LABS_WORKSPACE_ID));
  await expect.element(page.getByText(privateCopy)).toBeVisible();
  await expect.element(page.getByText(/check your GitHub org \/ SSO authorization/)).toBeVisible();
  expect(page.getByRole("menuitem", { name: "Sign in with GitHub" }).query()).toBeNull();
  expect(page.getByRole("menuitem", { name: "Prepare local editing" }).query()).toBeNull();
  expect(page.getByRole("menuitem", { name: "Edit with agent" }).query()).toBeNull();
  expect(page.getByRole("menuitem", { name: "Save as mod" }).query()).toBeNull();
  expect(document.body.textContent).not.toMatch(/labs_access_denied|\u2014/);
  await page.screenshot({ path: "test-results/private-repo-no-access.png" });

  mocks.github = { signedIn: true, labsAccess: "allowed", host: "github.com" };
  await page.getByRole("menuitem", { name: "Check access" }).click();
  await expect.element(page.getByRole("menuitem", { name: "Prepare local editing" })).toBeVisible();
  expect(page.getByText(privateCopy).query()).toBeNull();
});

it("offers local editing for a public app while signed out, with no sign-in prompt or access check", async () => {
  setup({});
  mocks.github = { signedIn: false, labsAccess: "denied" };
  await using _screen = await renderMenu(entry(LABS_WORKSPACE_ID, "mail-2", "Mail"));
  await expect.element(page.getByText("Prepare local editing")).toBeVisible();
  await expect.element(page.getByRole("menuitemradio", { name: "My version" })).toBeVisible();
  expect(page.getByText("Sign in to GitHub", { exact: false }).query()).toBeNull();
  expect(page.getByText("Could not verify app repository access").query()).toBeNull();
  expect(mocks.authChecks).toBe(0);
});

it("keeps asking a signed-out person to sign in for a Labs-only app", async () => {
  setup({});
  mocks.github = { signedIn: false, labsAccess: "denied" };
  await using _screen = await renderMenu(entry(LABS_WORKSPACE_ID, "tasks-2", "Tasks"));
  await vi.waitFor(() => expect(mocks.authChecks).toBeGreaterThan(0));
  expect(page.getByText("Prepare local editing").query()).toBeNull();
});
