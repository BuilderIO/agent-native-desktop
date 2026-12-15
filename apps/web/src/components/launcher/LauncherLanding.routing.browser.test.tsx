import { createMemoryHistory } from "@tanstack/react-router";
import { useComposerDraftStore } from "~/composerDraftStore";
import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { ORCHESTRATION_V2_WS_METHODS, type ThreadId } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { enableLauncherPreview } from "~/lib/appLauncher";
import { useLauncherThreads } from "~/launcherThreadTabs";
import {
  currentWorkspaceAppMode,
  applyDispatchCatalog,
  DESKTOP_WORKSPACES,
  workspaceAppEntries,
  hideWorkspaceApp,
  shellAppKey,
} from "@agent-native/shell";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily; importing it keeps its first transform out of the timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { waitForProject } from "~/state/entities";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  dispatchedCommands,
  answerRpc,
  installFakeEnvironment,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";

// Exercise the production launcher, routing and composer with a fake socket and controlled scratch creation.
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

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

vi.mock(import("~/env"), async (original) => ({ ...(await original()), isElectron: true }));

// Leave guest loading out of this no-provider routing test.
vi.mock(import("@agent-native/shell"), async (original) => ({
  ...(await original()),
  WorkspaceAppHost: () => null,
}));

const catalog = {
  builder: true,
  apps: DESKTOP_WORKSPACES[0]!.apps.map((app) => ({
    path: app.startPath,
    name: app.displayName,
  })),
};

const openScratchProject = async () => ({ environmentId: ENVIRONMENT_ID, id: PROJECT_ID });
vi.mock("~/hooks/useScratchProject", () => ({
  useScratchProject: () => ({
    scratchEnvironmentId: () => ENVIRONMENT_ID,
    scratchWorkspaceRootFor: () => null,
    openScratchProject,
  }),
}));

async function renderLauncher() {
  await using stack = new AsyncDisposableStack();
  stack.use(installFakeEnvironment([], { providers: [], acceptCommands: true }));
  const launch = vi.fn(() => Effect.never);
  stack.use(answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, launch));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  enableLauncherPreview();
  const store = useComposerDraftStore.getState();
  const created = () => dispatchedCommands().filter((command) => command.type === "thread.create");
  const ref = (threadId: ThreadId) => ({ environmentId: ENVIRONMENT_ID, threadId });
  stack.defer(() => {
    for (const command of created()) store.clearDraftThread(ref(command.threadId));
    hideWorkspaceApp();
    applyDispatchCatalog(null);
    localStorage.removeItem("agent-native:launcher-preview");
    useLauncherThreads.setState(new Map(), true);
  });
  applyDispatchCatalog(catalog);
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  await page.viewport(1240, 800);
  // AppRoot drives the in-memory router for the whole scenario.
  const app = stack.use(await render(<AppRoot router={router} />, { router: false }));
  await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
  const editor = page.getByTestId("composer-editor");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const path = (id: ThreadId) => "/" + ENVIRONMENT_ID + "/" + id;
  const draft = (id: ThreadId) => store.getComposerDraft(ref(id))?.prompt ?? "";
  function expectThread(id: ThreadId) {
    expect(router.state.location.pathname).toBe(path(id));
  }
  async function typePrompt(id: ThreadId, text: string) {
    await userEvent.click(editor);
    await userEvent.keyboard(text);
    await vi.waitFor(() => expect(draft(id)).toBe(text));
  }
  async function showChat() {
    await vi.waitFor(() => expect(router.state.status).toBe("idle"));
    if (currentWorkspaceAppMode() !== "panel") {
      await page
        .getByRole("navigation", { name: "Open apps", exact: true })
        .getByRole("button", { name: /^Chat(?: about .+)?$/ })
        .click();
    }
    await expect.element(editor).toBeVisible();
  }
  async function openFromHome(name: string, chat = true) {
    if (router.state.location.pathname !== "/") await button("My Apps").first().click();
    await vi.waitFor(() => expect(router.state.location.pathname).toBe("/"));
    await page
      .getByRole("region", { name: "Apps", exact: true })
      .getByRole("button", { name, exact: true })
      .click();
    await vi.waitFor(() =>
      expect(router.state.location.pathname).toContain("/" + ENVIRONMENT_ID + "/"),
    );
    if (chat) await showChat();
    else await vi.waitFor(() => expect(router.state.status).toBe("idle"));
  }
  async function openMailThreeTimes() {
    for (let i = 0; i < 3; i++) {
      await openFromHome("Mail", false);
      const mail = created().filter((command) => command.title === "Mail");
      expect(mail).toHaveLength(1);
      const id = mail[0]!.threadId;
      expectThread(id);
      await vi.waitFor(() => {
        const rows = Array.from(app.container.querySelectorAll("[data-thread-item]")).filter(
          (row) => row.textContent?.includes("Mail"),
        );
        expect(rows.map((row) => row.getAttribute("data-thread-item"))).toEqual([
          scopedThreadKey(ref(id)),
        ]);
      });
    }
  }
  async function shareDocsTab(clips: ThreadId) {
    await button("New tab").click();
    const picker = page.getByTestId("app-pane-picker");
    await expect.element(picker).toBeVisible();
    const docs = picker.getByRole("button", { name: "Docs", exact: true });
    if (!docs.query()) await picker.getByRole("button", { name: /Show all/ }).click();
    await docs.click();
    await expect.element(picker).not.toBeInTheDocument();
    await showChat();
    const entry = workspaceAppEntries().find((app) => app.displayName === "Docs")!;
    await vi.waitFor(() =>
      expect(useLauncherThreads.getState().get(scopedThreadKey(ref(clips)))?.active).toBe(
        "workspace:" + shellAppKey(entry),
      ),
    );
    expectThread(clips);
    await expect.element(editor).toHaveTextContent("amber");
  }

  async function selectRecent(id: ThreadId, text: string) {
    const key = scopedThreadKey(ref(id));
    const row = app.container.querySelector<HTMLElement>('[data-sidebar-row="' + key + '"]')!;
    await page.elementLocator(row).click();
    await vi.waitFor(() => expect(router.state.location.pathname).toBe(path(id)));
    await showChat();
    await expect.element(editor).toHaveTextContent(text);
    expect(draft(id)).toBe(text);
  }

  async function restoreDrafts() {
    // Simulate a fresh window with only the persisted composer state.
    await button("My Apps").first().click();
    await vi.waitFor(() => expect(router.state.location.pathname).toBe("/"));
    await act(async () => {
      window.dispatchEvent(new Event("beforeunload"));
      useLauncherThreads.setState(new Map(), true);
      using _noWrite = vi
        .spyOn(useComposerDraftStore.persist.getOptions().storage!, "setItem")
        .mockImplementation(() => {});
      useComposerDraftStore.setState({ draftsByThreadKey: {} });
      expect(created().every(({ threadId }) => draft(threadId) === "")).toBe(true);
      await useComposerDraftStore.persist.rehydrate();
    });
  }
  function expectNoSends() {
    expect(dispatchedCommands().some((command) => command.type === "message.dispatch")).toBe(false);
    expect(launch).not.toHaveBeenCalled();
  }
  const resources = stack.move();
  return {
    created,
    draft,
    editor,
    expectThread,
    typePrompt,
    openMailThreeTimes,
    shareDocsTab,
    showChat,
    openFromHome,
    selectRecent,
    restoreDrafts,
    expectNoSends,
    [Symbol.asyncDispose]: () => resources.disposeAsync(),
  };
}

it("reuses one Mail Recent on three opens before typing and again with independent drafts", async () => {
  await using launcher = await renderLauncher();
  const { created, draft, editor, showChat, openMailThreeTimes, openFromHome, typePrompt } =
    launcher;
  // Repeated launches before anyone has typed must share a single Recent.
  await openMailThreeTimes();
  const mail = created()[0]!.threadId;
  await showChat();
  await typePrompt(mail, "teal");

  await openFromHome("Calendar");
  const calendar = created()[1]!.threadId;
  await typePrompt(calendar, "blue");
  await launcher.restoreDrafts();
  await openMailThreeTimes();
  await showChat();
  await expect.element(editor).toHaveTextContent("teal");
  expect([draft(mail), draft(calendar)]).toEqual(["teal", "blue"]);
  expect(created()).toHaveLength(2);
  launcher.expectNoSends();
});

it("shares New tab in Clips but reopens the independent Docs conversation from My Apps", async () => {
  await using launcher = await renderLauncher();
  const {
    created,
    draft,
    editor,
    openFromHome,
    selectRecent,
    shareDocsTab,
    typePrompt,
    expectThread,
  } = launcher;
  await openFromHome("Clips");
  expect(created()).toHaveLength(1);
  const clips = created()[0]!.threadId;
  await typePrompt(clips, "amber");
  await shareDocsTab(clips);
  expect(created()).toHaveLength(1);

  await openFromHome("Docs");
  expect(created()).toHaveLength(2);
  const docs = created()[1]!.threadId;
  expect(docs).not.toBe(clips);
  expectThread(docs);
  expect(draft(docs)).toBe("");
  await expect.element(editor).not.toHaveTextContent("amber");
  await typePrompt(docs, "violet");

  await selectRecent(clips, "amber");
  await shareDocsTab(clips);
  await openFromHome("Docs");
  expectThread(docs);
  await expect.element(editor).toHaveTextContent("violet");
  await selectRecent(clips, "amber");
  await selectRecent(docs, "violet");

  await launcher.restoreDrafts();
  await selectRecent(docs, "violet");
  await selectRecent(clips, "amber");
  await openFromHome("Docs");
  expectThread(docs);
  await expect.element(editor).toHaveTextContent("violet");

  expect([draft(clips), draft(docs)]).toEqual(["amber", "violet"]);
  expect(created()).toHaveLength(2);
  launcher.expectNoSends();
});
