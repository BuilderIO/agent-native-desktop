import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { renderLocalApp } from "./localAppLauncher.testkit";
import { createNewApp } from "./library";
import type { AppRouter } from "~/router";
import type * as Context from "effect/Context";
import { useRouter } from "@tanstack/react-router";
import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { expect, it, vi } from "vite-plus/test";
import {
  dispatchedCommands,
  emitThreadEvent,
  ENVIRONMENT_ID,
  PROJECT_ID,
  launchFakeThread,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { act } from "../../../test/render";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { page, userEvent } from "vite-plus/test/browser";
import { provideEditableAppProject } from "~/lib/editableAppProject";
import { readProject, readThreadShell, waitForThreadShell } from "~/state/entities";
import { readThreadLayout } from "~/appChatStore";

vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);
vi.mock(import("~/env"), async (original) => ({ ...(await original()), isElectron: true }));
vi.mock("./publicationChat", () => ({
  prepareAppListing: async (id: string) => {
    const { reviewAppListing } = await import("./library");
    reviewAppListing(id, "digest");
  },
}));
const mock = vi.hoisted(() => ({
  saves: 0,
  remove: vi.fn(),
  buildThread: "",
  hasPreview: false,
  github: null as "blocked" | "stopped" | null,
  preview: vi.fn(async () => ({ url: "data:text/html,<h1>Reading list</h1>" })),
}));
vi.mock("./sourceClient", async (original) => ({
  ...(await original<typeof import("./sourceClient")>()),
  hasSource: true,
  hasT3: false,
  source: async ({ action }: { action: string }) => {
    if (action === "create") return { workspace: "/projects/new-app", id: "reading" };
    if (action === "localWorkspace") return { workspace: "/projects/new-app" };
    if (action === "localCheckImport") {
      if (mock.github === "blocked")
        throw new Error("This app revision was blocked and can’t be installed.");
      return {};
    }
    if (action === "localPreview") return mock.preview();
    if (action === "localSave") {
      mock.saves++;
      return { changed: true };
    }
    if (action === "localDraftState") return { buildThread: mock.buildThread };
    if (action === "localRemove") return mock.remove();
    if (action === "localOpenPreview") return { url: "data:text/html,<h1>Daymark preview</h1>" };
    if (action === "localOpen") return { url: "data:text/html,<h1>Saved reading list</h1>" };
    if (action === "localList" && mock.buildThread)
      return {
        apps: [
          {
            id: "reading",
            name: "Daymark",
            draft: true,
            buildThread: mock.buildThread,
            hasPreview: mock.hasPreview,
            githubImport: !!mock.github,
            installChat: !!mock.github,
          },
        ],
      };
    if (action === "localList")
      return {
        apps:
          mock.saves || mock.preview.mock.calls.length
            ? [{ id: "reading", name: "Reading list", canRollback: false, draft: !mock.saves }]
            : [],
      };
    return {};
  },
}));
const draft = DraftId.make("reading-list");
function openDraft(router: AppRouter) {
  return async (workspace: string) => {
    expect(workspace).toBe("/projects/new-app");
    useComposerDraftStore
      .getState()
      .setLogicalProjectDraftThreadId(
        "reading-app",
        scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID),
        draft,
        { envMode: "local" },
      );
    await router.navigate({ to: "/draft/$draftId", params: { draftId: draft } });
    return draft;
  };
}
vi.mock(import("./useSourceChat"), async (original) => ({
  ...(await original()),
  useSourceChat: () => openDraft(useRouter()),
}));

function setup() {
  mock.saves = 0;
  mock.buildThread = "";
  mock.hasPreview = false;
  mock.github = null;
  mock.preview.mockReset();
  mock.remove.mockClear();
  return {
    [Symbol.dispose]() {
      useComposerDraftStore.getState().clearDraftThread(draft);
    },
  };
}

it("starts a new app in chat and fills the composer from a suggestion", async () => {
  using _fixture = setup();
  await using launcher = await renderLocalApp();
  const { app, button, editor } = launcher;
  await button("Create new app").click();
  await expect.element(editor).toBeVisible();
  await expect.element(button("Build a reading list")).toBeVisible();
  const heading = page.getByRole("heading", { name: "What would you like to build?" });
  await expect.element(heading).toBeVisible();
  await expect
    .element(page.getByText("Private on this Mac. Saves to My Apps when you keep it."))
    .toBeVisible();
  expect(app.container.querySelectorAll("h1")).toHaveLength(1);
  const stack = app.container.querySelector("[data-chat-composer-stack]")!.getBoundingClientRect();
  const surface = app.container
    .querySelector("[data-chat-composer-overlay]")!
    .getBoundingClientRect();
  expect(Math.abs(stack.left + stack.width / 2 - surface.left - surface.width / 2)).toBeLessThan(5);
  expect(app.container.querySelector('[data-chat-composer-stack] input[type="search"]')).toBeNull();
  expect(app.container.querySelectorAll("[data-editor-suggestions] button")).toHaveLength(3);
  expect(button("Preview").query()).toBeNull();
  expect(page.getByTestId("launcher-home").query()).toBeNull();
  expect(mock.preview).not.toHaveBeenCalled();
  await page.viewport(840, 800);
  await expect.element(heading).toBeVisible();
  await expect.element(button("Make a habit tracker")).toBeVisible();
  await page.viewport(1280, 832);
  await button("Build a reading list").click();
  await expect.element(editor).toHaveTextContent("Build a reading list");
});

it("opens the first working preview, respects a closed pane and saves the app", async () => {
  using _fixture = setup();
  await using launcher = await renderLocalApp();
  const { preview } = mock;
  const { app, router, button, editor, close, options, item, checkStrip } = launcher;
  await act(() => createNewApp(openDraft(router)));
  const store = useComposerDraftStore.getState();
  const ref = { environmentId: ENVIRONMENT_ID, threadId: store.getDraftSession(draft)!.threadId };
  const finish = (n: number) =>
    launchFakeThread({ ...threadWithHistory(ref.threadId, n), title: "New app" });
  preview.mockRejectedValueOnce(new Error("Missing index"));
  await act(async () => {
    store.markDraftThreadPromoting(draft, ref);
    finish(1);
    await router.navigate({ to: "/$environmentId/$threadId", params: ref });
    store.finalizePromotedDraftThread(draft);
  });
  await vi.waitFor(() => expect(preview).toHaveBeenCalledTimes(1));
  expect(button("Preview").query()).toBeNull();
  const snapshot = Promise.withResolvers<{ url: string }>();
  preview.mockReturnValueOnce(snapshot.promise);
  await act(() => {
    finish(2);
  });
  await vi.waitFor(() => expect(preview).toHaveBeenCalledTimes(2));
  await act(async () => {
    await router.navigate({ to: "/", search: {} });
  });
  await act(async () => {
    snapshot.resolve({ url: "data:text/html,<h1>Reading list</h1>" });
    await snapshot.promise;
  });
  await vi.waitFor(() => expect(close.query()).toBeNull());
  await act(async () => {
    await router.navigate({ to: "/$environmentId/$threadId", params: ref });
  });
  await expect.element(close).toBeVisible();
  await checkStrip();
  const frame = app.container.querySelector("[data-style-tab] iframe");
  expect(frame?.getAttribute("src")).toContain("Reading list");
  await expect.element(button("Keep")).toBeEnabled();
  await expect
    .element(
      page
        .getByRole("navigation", { name: "Open apps" })
        .getByRole("button", { name: "Reading list", exact: true }),
    )
    .toBeVisible();
  await expect.element(button("Discard")).toBeEnabled();
  await expect.element(page.getByText("Draft", { exact: true })).toBeVisible();
  await options.click();
  expect(item("Preview").query()).toBeNull();
  expect(item("Publish app").query()).toBeNull();
  await userEvent.keyboard("{Escape}");
  await close.click();
  await vi.waitFor(() => expect(close.query()).toBeNull());
  await act(() => {
    finish(3);
  });
  await act(async () => {
    await router.navigate({ to: "/", search: {} });
    await router.navigate({ to: "/$environmentId/$threadId", params: ref });
  });
  await expect.element(editor).toBeVisible();
  await vi.waitFor(() => expect(close.query()).toBeNull());
  expect(preview).toHaveBeenCalledTimes(2);
  await button("Open app pane").click();
  await checkStrip();
  expect(app.container.querySelector("[data-style-tab] iframe")).toBe(frame);
  await button("Keep").click();
  await vi.waitFor(() =>
    expect(app.container.querySelector("[data-style-tab] iframe")?.getAttribute("src")).toContain(
      "Saved reading list",
    ),
  );
  await expect.element(page.getByText("Saved to My Apps")).toBeVisible();
  expect(mock.saves).toBe(1);
  expect(button("Keep").query()).toBeNull();
  expect(page.getByText("Enjoying Agent-Native?")).not.toBeInTheDocument();
  const rename = await vi.waitFor(() => {
    const command = dispatchedCommands().find(
      (entry) =>
        entry.type === "thread.metadata.update" && entry.threadId === ref.threadId && entry.title,
    );
    if (command?.type !== "thread.metadata.update" || !command.title)
      throw new Error("Missing title");
    return command.title;
  });
  await act(() => {
    launchFakeThread({ ...threadWithHistory(ref.threadId, 3), title: rename });
  });
  await vi.waitFor(() =>
    expect(
      app.container.querySelector(`[data-sidebar-row="${scopedThreadKey(ref)}"]`)?.textContent,
    ).toContain("Reading list"),
  );
  for (const width of [1280, 840]) {
    await page.viewport(width, 800);
    await checkStrip();
    await options.click();
    await expect.element(item("Publish app")).toBeEnabled();
    await expect.element(item("Hide chat")).toBeEnabled();
    await expect.element(item("Export source folder…")).toBeEnabled();
    await expect.element(item("Rename…")).toBeEnabled();
    expect(item("Preview").query()).toBeNull();
    expect(item("Save changes").query()).toBeNull();
    await userEvent.keyboard("{Escape}");
  }
  await options.click();
  await item("Publish app").click();
  const listing = page.getByRole("region", { name: "Listing" });
  await expect
    .element(listing.getByText(/Only reviewers receive .*public on GitHub/))
    .toBeVisible();
  expect(listing.getByRole("button", { name: "Publish on GitHub" }).query()).toBeNull();
  await button("Close listing").click();
  await checkStrip();

  await button("My Apps").first().click();
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/"));
  expect(readThreadLayout(scopedThreadKey(ref))).toMatchObject({
    active: "editor:local:reading",
    chat: true,
  });
});

it.each(["empty", "plan", "preview", "blocked"])(
  "opens a draft with %s in its own chat without a false failure",
  async (kind) => {
    using _fixture = setup();
    const history = threadWithHistory("daymark-" + kind, kind === "empty" ? 0 : 1);
    const ref = { environmentId: ENVIRONMENT_ID, threadId: history.id };
    mock.buildThread = scopedThreadKey(ref);
    mock.hasPreview = kind === "preview";
    mock.preview.mockRejectedValueOnce(
      new Error(
        kind === "blocked"
          ? "This app revision was blocked and can’t be installed."
          : "Create public/index.html to preview this app.",
      ),
    );
    await using launcher = await renderLocalApp(history);
    using _binding = {
      [Symbol.dispose]: provideEditableAppProject(async () => ({
        project: readProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID))!,
      })),
    };
    await act(() => {
      launchFakeThread(history);
    });
    expect(await waitForThreadShell(ref)).toBe(true);
    await launcher.button("Daymark").click();
    await vi.waitFor(() =>
      expect(launcher.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${history.id}`),
    );
    if (kind === "blocked") {
      await expect.element(page.getByText(/This version was blocked/)).toBeVisible();
      await expect.element(launcher.button("Remove app")).toBeEnabled();
      expect(launcher.app.container.querySelector("[data-style-tab] iframe")).toBeNull();
    } else if (kind === "preview") {
      await vi.waitFor(() =>
        expect(
          launcher.app.container.querySelector("[data-style-tab] iframe")?.getAttribute("src"),
        ).toContain("Daymark preview"),
      );
    } else {
      await expect.element(launcher.editor).toBeVisible();
      if (kind === "plan") await vi.waitFor(() => expect(mock.preview).toHaveBeenCalled());
    }
    expect(launcher.button("Resume").query()).toBeNull();
    expect(page.getByText("Build failed", { exact: true }).query()).toBeNull();
  },
);

it.each(["stopped", "blocked"] as const)(
  "reopens a %s GitHub import before its first preview after restart",
  async (state) => {
    using _fixture = setup();
    const history = threadWithHistory("install-" + state, 1);
    const ref = { environmentId: ENVIRONMENT_ID, threadId: history.id };
    mock.github = state;
    mock.buildThread = scopedThreadKey(ref);
    await using launcher = await renderLocalApp(history);
    using _binding = {
      [Symbol.dispose]: provideEditableAppProject(async () => ({
        project: {
          ...readProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID))!,
          id: ProjectId.make("import-workspace"),
        },
      })),
    };
    const run = { ...history.runs[0]!, status: "interrupted" as const };
    await act(() => {
      launchFakeThread({ ...history, runs: [run] });
    });
    expect(await waitForThreadShell(ref)).toBe(true);
    await launcher.button("Daymark").click();
    if (state === "blocked") {
      await expect.element(page.getByText(/This version was blocked/)).toBeVisible();
      await expect.element(launcher.button("Remove app")).toBeEnabled();
      expect(launcher.button("Resume").query()).toBeNull();
      await launcher.button("Remove app").click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
      await vi.waitFor(() => expect(mock.remove).toHaveBeenCalledOnce());
    } else {
      await expect.element(launcher.button("Resume")).toBeEnabled();
      await expect.element(launcher.button("Delete")).toBeEnabled();
      expect(launcher.router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${history.id}`);
      await launcher.button("Resume").click();
      await vi.waitFor(() =>
        expect(dispatchedCommands()).toContainEqual(
          expect.objectContaining({ threadId: history.id, manualContinuationOfRunId: run.id }),
        ),
      );
    }
    expect(mock.preview).not.toHaveBeenCalled();
  },
);

it("reopens an interrupted build from My Apps and resumes the original run", async () => {
  using _fixture = setup();
  const history = threadWithHistory("daymark", 1);
  const ref = { environmentId: ENVIRONMENT_ID, threadId: history.id };
  mock.buildThread = scopedThreadKey(ref);
  await using launcher = await renderLocalApp(history);
  const { button, router } = launcher;
  using _binding = {
    [Symbol.dispose]: provideEditableAppProject(async () => ({
      project: readProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID))!,
    })),
  };
  const run = { ...history.runs[0]!, status: "interrupted" as const };
  await act(() => {
    launchFakeThread({ ...history, runs: [run] });
  });
  expect(await waitForThreadShell(ref)).toBe(true);
  await button("Daymark").click();
  await expect.element(button("Resume")).toBeEnabled();
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${history.id}`);
  await expect.element(button("Delete")).toBeEnabled();
  expect(mock.preview).not.toHaveBeenCalled();
  await button("Resume").click();
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ threadId: history.id, manualContinuationOfRunId: run.id }),
    ),
  );
  const retry = threadWithHistory("daymark", 2);
  const failed = { ...retry.runs[1]!, status: "failed" as const };
  await act(async () => {
    launchFakeThread({ ...retry, runs: [run, failed] });
    await emitThreadEvent(history.id, { type: "run.created", payload: failed });
  });
  await expect.element(page.getByText("Build failed", { exact: true })).toBeVisible();
  expect(mock.preview).not.toHaveBeenCalled();
  await act(() => {
    useComposerDraftStore.getState().setPrompt(ref, "Keep this idea");
  });
  await button("Resume").click();
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ threadId: history.id, expectedStoppedRunId: failed.id }),
    ),
  );
  expect(useComposerDraftStore.getState().getComposerDraft(ref)?.prompt).toBe("Keep this idea");
  await button("Delete").click();
  const confirmDelete = page.getByRole("alertdialog").getByRole("button", { name: "Delete" });
  await expect.element(confirmDelete).toBeVisible();
  const completed = threadWithHistory("daymark", 3).runs[2]!;
  await act(async () => {
    launchFakeThread({ ...retry, runs: [run, failed, completed] });
    await emitThreadEvent(history.id, { type: "run.created", payload: completed });
  });
  await vi.waitFor(() => expect(readThreadShell(ref)?.latestRun?.runId).toBe(completed.id));
  await confirmDelete.click();
  await expect.element(button("Keep")).toBeEnabled();
  expect(mock.remove).not.toHaveBeenCalled();
});
