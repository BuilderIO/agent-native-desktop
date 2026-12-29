import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { projectUserMessageForProvider } from "@t3tools/shared/composerContextReferences";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";
import { rememberCheckoutIsRepo } from "./ChatView.logic";
import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { LauncherSideChatContext } from "~/lib/appLauncher";
import { showThreadTab } from "~/launcherThreadTabs";
import { getRouter } from "~/router";
import { readThreadShell } from "~/state/entities";
import {
  ENVIRONMENT_ID,
  dispatchedCommands,
  installFakeEnvironment,
  launchFakeThread,
  threadWithHistory,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";
import { setEditor, useLibrary } from "./launcher/library";
import { launcherAppStateForSend } from "./launcher/liveAppState";
import { prepareAttachedSource } from "./launcher/prepareAttachedSource";
import { preparedSourceWorkspace } from "./launcher/sourceTurn";
import type { ReactNode } from "react";

const fixture = vi.hoisted(() => ({
  source: vi.fn(),
  live: null as { ref: ScopedThreadRef; runId: RunId } | null,
}));

vi.mock("./launcher/sourceClient", async (original) => ({
  ...(await original<typeof import("./launcher/sourceClient")>()),
  source: fixture.source,
  hasSource: true,
}));

vi.mock("./launcher/liveAppState", { spy: true });
vi.mock("~/state/entities", { spy: true });

// Render the real chat and composer in a synthetic editor pane. No guest or provider launches.
vi.mock("./launcher/LauncherSurface", () => ({
  LauncherSurface({ children }: { children: ReactNode }) {
    const { active, sideChat } = useLibrary();
    return (
      <LauncherSideChatContext value={!!active && sideChat}>
        {sideChat && (
          <div data-testid="editor-document" data-app={active}>
            Test document
          </div>
        )}
        {children}
      </LauncherSideChatContext>
    );
  },
}));

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{
      readonly ConnectionDriver: import("effect/Context").Key<
        unknown,
        import("../../test/fakeEnvironment").FakeDriver
      >;
    }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const photoPrompt =
  "Can you put a subtle accent border around the Layer comments input in PhotoCraft?";
const workspace = "/managed/photocraft";

type ChatFolder = "project" | "unknown" | boolean;

async function renderChat(app: "photocraft" | "excalidraw", folder: ChatFolder = "project") {
  await using resources = new AsyncDisposableStack();
  const worktreePath = folder === "project" ? null : `/workspace/render/photo-${folder}`;
  if (worktreePath && typeof folder === "boolean")
    rememberCheckoutIsRepo(ENVIRONMENT_ID, worktreePath, folder);
  const thread = {
    ...threadWithHistory(`${app}-appearance-${folder}`, 1),
    runtimeMode: "auto" as const,
    worktreePath,
  };
  const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  resources.use(
    installFakeEnvironment([thread], {
      acceptCommands: true,
      useScratchProject: folder !== "project",
    }),
  );
  const entities = await vi.importActual<typeof import("~/state/entities")>("~/state/entities");
  vi.mocked(readThreadShell).mockImplementation((target) => {
    const shell = entities.readThreadShell(target);
    const live = fixture.live;
    return shell?.runtime && live?.ref.threadId === target.threadId
      ? { ...shell, runtime: { ...shell.runtime, activeRunId: live.runId } }
      : shell;
  });
  resources.defer(() => {
    vi.mocked(readThreadShell).mockRestore();
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const drafts = useComposerDraftStore.getState();
  drafts.setRuntimeMode(ref, "auto");
  fixture.source.mockReset().mockImplementation(async (input: { action: string }) => {
    if (input.action === "editorPrepare") return { workspace };
    if (input.action === "sourceDraft") return { draftDigest: "", proposalStamp: "edition" };
    if (input.action === "installedApps") return { recorded: true };
    if (input.action === "dbeaverStatus") {
      return {
        dbeaver: {
          supported: false,
          installed: false,
          source: null,
          appPath: null,
          version: null,
          verified: false,
          teamId: null,
          assistantEnabled: false,
          assistantId: "dbeaver",
          running: false,
          bridge: null,
        },
      };
    }
    throw new Error("Unexpected native request " + input.action);
  });
  resources.defer(() => {
    fixture.live = null;
    setEditor(null);
    drafts.setPrompt(ref, "");
    drafts.setRuntimeMode(ref, null);
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  resources.use(await render(<AppRoot router={router} />, { router: false }));
  const composer = page.getByTestId("composer-editor");
  await expect.element(composer).toBeVisible();
  await act(() => {
    showThreadTab(scopedThreadKey(ref), `editor:${app}`, true);
    setEditor(app, true);
  });
  await expect.element(page.getByTestId("editor-document")).toHaveAttribute("data-app", app);
  if (!readThreadShell(ref))
    await act(() => {
      launchFakeThread(thread);
    });
  await vi.waitFor(() => expect(readThreadShell(ref)?.runtimeMode).toBe("auto"));
  expect(readThreadShell(ref)?.worktreePath).toBe(worktreePath);
  const activeResources = resources.move();
  return {
    ref,
    router,
    dispatches: () => dispatchedCommands().filter((command) => command.type === "message.dispatch"),
    async send(prompt: string) {
      await composer.click();
      await cdp().send("Input.insertText", { text: prompt });
      await page.getByRole("button", { name: "Submit message", exact: true }).click();
    },
    [Symbol.asyncDispose]: () => activeResources.disposeAsync(),
  };
}

it("keeps edits made while the app state for a send is pending", async () => {
  await using chat = await renderChat("photocraft");
  const state = Promise.withResolvers<null>();
  vi.mocked(launcherAppStateForSend).mockReturnValueOnce(state.promise);
  await chat.send("Describe this image");
  const composer = page.getByTestId("composer-editor");
  await composer.click();
  await userEvent.keyboard("{End}");
  await cdp().send("Input.insertText", { text: " in detail" });
  await expect.element(composer).toHaveTextContent("Describe this image in detail");
  state.resolve(null);
  const changed = page.getByText(
    "Draft changed while preparing this message. Review it and send again.",
  );
  await vi.waitFor(() =>
    expect(chat.dispatches().length > 0 || changed.query() !== null).toBe(true),
  );
  expect(chat.dispatches()).toEqual([]);
  await expect.element(composer).toHaveTextContent("Describe this image in detail");
  await page.getByRole("button", { name: "Submit message", exact: true }).click();
  await vi.waitFor(() => expect(chat.dispatches()).toHaveLength(1));
  expect(chat.dispatches()[0]?.text).toContain("Describe this image in detail");
  expect(chat.dispatches()[0]?.context?.records.some((record) => record.kind === "app-view")).toBe(
    true,
  );
});

it("submits only once when Enter repeats while reading app state", async () => {
  await using chat = await renderChat("photocraft");
  const state = Promise.withResolvers<null>();
  vi.mocked(launcherAppStateForSend).mockReturnValueOnce(state.promise);
  await chat.send("Describe this image");
  await page.getByTestId("composer-editor").click();
  await userEvent.keyboard("{Enter}");
  const busy = page.getByText("Still sending your previous message.");
  await vi.waitFor(() => expect(chat.dispatches().length > 0 || busy.query() !== null).toBe(true));
  const early = chat.dispatches();
  state.resolve(null);
  expect(early).toEqual([]);
  await vi.waitFor(() => expect(chat.dispatches()).toHaveLength(1));
  expect(chat.dispatches()[0]?.text).toContain("Describe this image");
});

it.each([false, true, "unknown", "project"] as const)(
  "keeps PhotoCraft attached on follow-ups with Git status %s",
  checkFollowUps,
);

async function checkFollowUps(folder: ChatFolder) {
  await using chat = await renderChat("photocraft", folder);
  const visibleDocument = page.getByTestId("editor-document").element();
  const initialRoute = chat.router.state.location.href;
  const fallbackTurns: string[] = [];
  for (const [index, prompt] of [
    photoPrompt,
    "A bit thicker, please",
    "Make it 2px instead",
  ].entries()) {
    await chat.send(prompt);
    await vi.waitFor(() => expect(chat.dispatches()).toHaveLength(index + 1));
    const sent = chat.dispatches().at(-1)!;
    expect(sent.threadId).toBe(chat.ref.threadId);
    expect(readThreadShell(chat.ref)?.runtimeMode).toBe("auto");
    expect(sent.text).toContain(prompt);
    const view = sent.context?.records.find((record) => record.kind === "app-view");
    const payload = view && "payload" in view ? view.payload : undefined;
    expect(payload).toMatchObject({ appId: "photocraft" });
    if (
      payload &&
      typeof payload === "object" &&
      "sourceEditor" in payload &&
      payload.sourceEditor === "attached"
    ) {
      fallbackTurns.push(prompt);
      expect(projectUserMessageForProvider({ text: sent.text, context: sent.context })).toContain(
        "agent_native_prepare_source",
      );
      const runId = RunId.make(`photo-run-${index}`);
      fixture.live = { ref: chat.ref, runId };
      const shell = readThreadShell(chat.ref)!;
      expect(
        await prepareAttachedSource(
          chat.ref,
          {
            operation: "prepareSource",
            appId: "photocraft",
            projectId: shell.projectId,
            runId,
            messageId: MessageId.make(sent.messageId),
          },
          () => chat.router.state.location.href === initialRoute,
        ),
      ).toEqual({ workspace });
      fixture.live = null;
    } else {
      expect(payload).toMatchObject({ sourceEditor: "prepared" });
    }
    expect(preparedSourceWorkspace(sent.messageId, "photocraft")).toBe(workspace);
    expect(chat.router.state.location.href).toBe(initialRoute);
    expect(page.getByTestId("editor-document").element()).toBe(visibleDocument);
  }
  expect(
    fixture.source.mock.calls.filter(([input]) => input.action === "editorPrepare"),
  ).toHaveLength(1);
  expect(fallbackTurns).toEqual(["A bit thicker, please", "Make it 2px instead"]);
  for (const [index, artwork] of [
    "Draw a mockup of the Layer comments input in PhotoCraft with a subtle accent border.",
    "Make a box with a subtle accent border and paste it into Layer comments in PhotoCraft.",
  ].entries()) {
    await chat.send(artwork);
    await vi.waitFor(() => expect(chat.dispatches()).toHaveLength(index + 4));
    const sent = chat.dispatches().at(-1)!;
    expect(sent.text).toContain(artwork);
    expect(sent.threadId).toBe(chat.ref.threadId);
    expect(projectUserMessageForProvider({ text: sent.text, context: sent.context })).toContain(
      "For questions, data and artwork use the app tools without preparing source.",
    );
  }
  expect(
    fixture.source.mock.calls.filter(([input]) => input.action === "editorPrepare"),
  ).toHaveLength(1);
  expect(page.getByTestId("editor-document").element()).toBe(visibleDocument);
  expect(
    dispatchedCommands().filter(
      (command) => command.type === "thread.create" || command.type === "thread.runtime-mode.set",
    ),
  ).toEqual([]);
}

it("keeps an explicitly PhotoCraft-targeted appearance request out of an Excalidraw chat", async () => {
  await using chat = await renderChat("excalidraw");
  await chat.send(photoPrompt);
  const clarification = page.getByText(
    "Open the app you want to change and send this from its chat.",
  );
  await vi.waitFor(() =>
    expect(chat.dispatches().length > 0 || clarification.query() !== null).toBe(true),
  );
  expect(chat.dispatches()).toEqual([]);
  await expect.element(clarification).toBeVisible();
  expect(
    fixture.source.mock.calls.filter(
      ([input]) => input.action !== "dbeaverStatus" && input.action !== "installedApps",
    ),
  ).toEqual([]);
  await expect
    .element(page.getByTestId("editor-document"))
    .toHaveAttribute("data-app", "excalidraw");
});
