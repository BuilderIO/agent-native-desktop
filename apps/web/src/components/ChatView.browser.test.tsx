import { acceptAttachmentUploads } from "../../test/attachmentUploads";
import { workspaceAppChatTarget } from "@agent-native/shell";
import { createMemoryHistory } from "@tanstack/react-router";
import {
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import {
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationDispatchCommandError,
  ProviderInstanceId,
  ThreadId,
  WS_METHODS,
  type OrchestrationV2ThreadLaunchInput,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.
import ChatView from "~/components/ChatView";
import { DraftId, readComposerDraftPrompt, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import stylesheet from "~/index.css?inline";
import { usePromptStashStore } from "~/promptStashStore";
import { useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import { waitForProject } from "~/state/entities";
import { buildAskAboutPullRequestHandoff } from "~/components/pullRequest/pullRequestDetail.logic";
import { rememberCheckoutIsRepo } from "~/components/ChatView.logic";
import { draftFanoutSelectionsAtom } from "~/components/chat/chatViewSend";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { writeHandoffToComposer } from "~/components/pullRequest/usePullRequestActions";
import { chooseAudioDestination } from "~/speech/voiceConsent";
import { openThreadPopout, threadPopoutWindow, useThreadPopoutStore } from "~/threadPopoutStore";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  dispatchedCommands,
  emitThreadEvent,
  installFakeEnvironment,
  rejectPendingCommand,
  setFakeCapabilities,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { act, render, stubGlobal } from "../../test/render";

const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  ),
  (char) => char.charCodeAt(0),
);

// One input event, where typing a key at a time takes seconds on a loaded CI runner.
const insertText = (text: string) => cdp().send("Input.insertText", { text });

/** Holds every call to `method` until `release`, then ends it with `end`, until disposed. */
class LaunchRefused extends Schema.TaggedError<LaunchRefused>()("LaunchRefused", {}) {}

function holdRpc<Input>(method: string, end: Effect.Effect<never, Error>) {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const calls: Input[] = [];
  const answer = answerRpc(method, (input: Input) => {
    calls.push(input);
    return Effect.promise(() => held).pipe(Effect.andThen(end));
  });
  return { calls, release, [Symbol.dispose]: () => answer[Symbol.dispose]() };
}

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// Null runs the real compression; a test sets it to hold an image in preparation.
const compression = vi.hoisted(() => ({ gate: null as Promise<void> | null }));
vi.mock(import("~/lib/imageCompression"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    prepareImageForAttachment: async (...args) => {
      await compression.gate;
      return actual.prepareImageForAttachment(...args);
    },
  };
});

// While active, the composer is dictating and `finish` delivers the transcript to a queued send.
const dictation = vi.hoisted(() => ({
  active: false,
  finish: null as ((text: string) => void) | null,
}));
vi.mock(import("~/speech/useEnvironmentSpeechInput"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useEnvironmentSpeechInput: (input) => {
      const speech = actual.useEnvironmentSpeechInput(input);
      if (!dictation.active) return speech;
      return {
        ...speech,
        blocksSubmission: true,
        submitAfterDictation: (submit) => {
          dictation.finish = submit;
        },
      };
    },
  };
});

it("a new draft does not load its reserved thread before the server lists it", async () => {
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.head.append(style);
  using _style = { [Symbol.dispose]: () => style.remove() };
  using _environment = installFakeEnvironment([]);
  using fetchSpy = vi.spyOn(globalThis, "fetch");
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-27443");
  const threadId = ThreadId.make("thread-27443");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, { threadId });

  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  const composerOverlay = document.querySelector<HTMLElement>("[data-chat-composer-overlay]");
  expect(composerOverlay).not.toBeNull();
  expect(getComputedStyle(composerOverlay!).overflowY).toBe("auto");
  expect(composerOverlay!.className).toContain("items-start");
  const composerRect = page.getByTestId("composer-editor").element().getBoundingClientRect();
  expect(composerRect.top).toBeGreaterThanOrEqual(composerOverlay!.getBoundingClientRect().top);
  const tallAppsContent = document.createElement("div");
  tallAppsContent.style.height = "1200px";
  composerOverlay!.firstElementChild!.append(tallAppsContent);
  expect(composerOverlay!.scrollHeight).toBeGreaterThan(composerOverlay!.clientHeight);
  composerOverlay!.scrollTop = 100;
  expect(composerOverlay!.scrollTop).toBeGreaterThan(0);
  await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));

  const threadRequests = fetchSpy.mock.calls
    .map(([input]) => String(input instanceof Request ? input.url : input))
    .filter((url) => url.includes(`/api/orchestration/threads/${threadId}/`));
  // A 404 here marks the thread deleted, and the view never loads it once the send creates it.
  expect(threadRequests).toEqual([]);
});

const workspaceGate = vi.hoisted(() => ({ pending: null as Promise<void> | null }));
vi.mock(import("~/lib/draftWorkspaceDefaults"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    readPendingWorkspaceDefault: (id) =>
      workspaceGate.pending ?? actual.readPendingWorkspaceDefault(id),
  };
});

it("an app waiting for workspace setup does not send a later edit", async () => {
  using _environment = installFakeEnvironment([]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-app-wait");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("app-wait"),
    });
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
  let launches = 0;
  using _launch = answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, () => {
    launches++;
    return Effect.fail(
      new OrchestrationDispatchCommandError({
        message: "synthetic",
        bootstrapThreadDisposition: "deleted",
      }),
    );
  });
  const gate = Promise.withResolvers<void>();
  workspaceGate.pending = gate.promise;
  using _reset = {
    [Symbol.dispose]: () => {
      workspaceGate.pending = null;
      gate.resolve();
    },
  };
  const request = workspaceAppChatTarget(ENVIRONMENT_ID)!.deliver({
    prompt: "Draw a circle",
    submit: true,
    reveal: true,
  });
  await expect.element(editor).toHaveTextContent("Draw a circle");
  await userEvent.click(editor);
  await insertText(" later edit");
  await expect.element(editor).toHaveTextContent("Draw a circle later edit");
  gate.resolve();
  expect(await request).toBe(false);
  expect(launches).toBe(0);
  await expect.element(editor).toHaveTextContent("Draw a circle later edit");
});

it.each(["text", "image"] as const)(
  "workspace app requests preserve an unsent %s draft",
  async (kind) => {
    const thread = threadWithHistory("occupied-" + kind, 1);
    using _environment = installFakeEnvironment([thread], { acceptCommands: true });
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false });
    using _uploads = acceptAttachmentUploads();
    await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
    const editor = page.getByTestId("composer-editor");
    await userEvent.click(editor);
    if (kind === "text") {
      await insertText("unfinished note");
      await expect.element(editor).toHaveTextContent("unfinished note");
    } else {
      const picker = document.querySelector<HTMLInputElement>(
        'form[data-chat-composer-form] input[type="file"]',
      )!;
      const files = new DataTransfer();
      files.items.add(new File([PNG], "unsent.png", { type: "image/png" }));
      picker.files = files.files;
      picker.dispatchEvent(new Event("change", { bubbles: true }));
      await expect.element(page.getByRole("img", { name: "unsent.png" })).toBeVisible();
    }
    const target = workspaceAppChatTarget(ENVIRONMENT_ID)!;
    const deliver = (submit: boolean) =>
      target.deliver({ prompt: "Draw a circle", submit, reveal: true });
    const sent = () =>
      dispatchedCommands().filter((command) => command.type === "message.dispatch");
    expect(await deliver(true)).toBe(false);
    await expect.element(page.getByText("Send or stash your draft, then try again.")).toBeVisible();
    expect(await deliver(false)).toBe(false);
    expect(sent()).toHaveLength(0);
    if (kind === "text") await expect.element(editor).toHaveTextContent("unfinished note");
    else await expect.element(page.getByRole("img", { name: "unsent.png" })).toBeVisible();
    await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
    if (kind === "image") {
      // The thumbnail appears before compression finishes. Stash needs the prepared image.
      const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
      await vi.waitFor(() => {
        expect(useComposerDraftStore.getState().getComposerDraft(ref)?.images).toMatchObject([
          { name: "unsent.png" },
        ]);
      });
    }
    await userEvent.click(editor);
    await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");
    await vi.waitFor(() => {
      const saved = usePromptStashStore.getState().entries[0];
      if (kind === "text") expect(saved?.prompt).toBe("unfinished note");
      else expect(saved?.attachments).toMatchObject([{ name: "unsent.png" }]);
    });
    const saved = usePromptStashStore.getState().entries[0]!;
    expect(await deliver(true)).toBe(true);
    expect(sent()).toMatchObject([{ threadId: thread.id, attachments: [] }]);
    expect(usePromptStashStore.getState().takeEntry(saved.id).entry).toEqual(saved);
  },
);

it("a first New worktree send reaches launch while Git status is pending", async () => {
  using _environment = installFakeEnvironment([]);
  using _layoutCommands = answerRpc(WS_METHODS.workspaceLayoutCommands, () =>
    Effect.succeed({ commands: [] }),
  );
  using launch = holdRpc<OrchestrationV2ThreadLaunchInput>(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    Effect.fail(new LaunchRefused()),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-git-status-pending");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-git-status-pending"),
      envMode: "worktree",
      workspaceExplicit: true,
    });
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
  await userEvent.click(editor);
  await insertText("Start without waiting for status");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launch.calls).toHaveLength(1));
  expect(launch.calls[0]?.workspaceStrategy).toEqual({ type: "worktree" });
  const projectCheck = page.getByText("Check project and base branch", { exact: true }).first();
  await expect.element(projectCheck).toBeVisible();
  const setup = page.getByRole("region", { name: "Worktree setup" });
  await expect.element(setup.getByText("Check out files")).toBeVisible();
  await expect.element(setup.getByText("Start agent")).toBeVisible();
  await userEvent.click(setup.getByRole("button", { name: "Details" }));
  await expect.element(setup.getByText("Project", { exact: true })).toBeVisible();
  launch.release();
  await expect.element(projectCheck).not.toBeInTheDocument();
  await expect.element(editor).toHaveTextContent("Start without waiting for status");
});

/** Opens a New worktree draft that has no base branch yet, with its launch and lookups held. */
async function openWorktreeDraft(slug: string) {
  await page.viewport(1280, 800);
  const disposables = new AsyncDisposableStack();
  disposables.use(installFakeEnvironment([]));
  const lookups = Promise.withResolvers<void>();
  // Resolves at the first lookup a send makes, while it still waits to start.
  const sending = Promise.withResolvers<void>();
  const checkingLayout = Promise.withResolvers<void>();
  disposables.defer(() => lookups.resolve());
  disposables.use(
    answerRpc(WS_METHODS.workspaceLayoutCommands, () => {
      sending.resolve();
      checkingLayout.resolve();
      return Effect.promise(() => lookups.promise).pipe(Effect.as({ commands: [] }));
    }),
  );
  disposables.use(
    answerRpc(WS_METHODS.vcsListRefs, () => {
      sending.resolve();
      return Effect.promise(() => lookups.promise).pipe(
        Effect.as({
          refs: [
            { name: "feature-x", current: true, isDefault: false, worktreePath: null },
            { name: "main", current: false, isDefault: true, worktreePath: null },
          ],
          isRepo: true,
          hasPrimaryRemote: true,
          nextCursor: null,
          totalCount: 2,
        }),
      );
    }),
  );
  const launch = disposables.use(
    holdRpc<OrchestrationV2ThreadLaunchInput>(
      ORCHESTRATION_V2_WS_METHODS.launchThread,
      Effect.fail(new LaunchRefused()),
    ),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make(`draft-${slug}`);
  const threadId = ThreadId.make(`thread-${slug}`);
  disposables.defer(() => useComposerDraftStore.getState().clearDraftThread(draftId));
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId,
      envMode: "worktree",
      workspaceExplicit: true,
    });
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  disposables.use(await render(<AppRoot router={router} />, { router: false }));
  // A launch cut off by the end of the test waits for a reconnect and fails much later. Its draft
  // then returns to the sidebar in another test, where the rows it moves ignore clicks for a moment.
  disposables.defer(async () => {
    lookups.resolve();
    launch.release();
    await vi.waitFor(() => {
      expect(useComposerDraftStore.getState().getDraftSession(draftId)?.promotedTo).toBeFalsy();
      // The message returns only once every launch of its send has failed.
      if (launch.calls.length > 0) expect(readComposerDraftPrompt(draftId)).not.toBe("");
    });
  });
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
  await userEvent.click(editor);
  return {
    draftId,
    threadId,
    router,
    editor,
    launch,
    sending: sending.promise,
    checkingLayout: checkingLayout.promise,
    finishLookups: () => lookups.resolve(),
    [Symbol.asyncDispose]: () => disposables.disposeAsync(),
  };
}

it("a New worktree send leaves the default branch to the server and shows the branch controls if it is refused", async () => {
  // The repository is known here, as after its status has loaded.
  rememberCheckoutIsRepo(ENVIRONMENT_ID, "/workspace/render", true);
  await using draft = await openWorktreeDraft("worktree-default-base");
  await insertText("Start from the default branch");
  draft.finishLookups();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(draft.launch.calls).toHaveLength(1));
  expect(draft.launch.calls[0]?.workspaceStrategy).toEqual({ type: "worktree" });
  draft.launch.release();
  await expect.element(draft.editor).toHaveTextContent("Start from the default branch");
  await expect.element(page.getByRole("combobox", { name: /^Branch:/ })).toBeVisible();
});

it("a branch picked after a New worktree send starts still wins over the default", async () => {
  await using draft = await openWorktreeDraft("worktree-late-pick");
  await insertText("Start from my branch");
  await userEvent.keyboard("{Enter}");
  await draft.sending;
  useComposerDraftStore.getState().setDraftThreadContext(draft.draftId, { branch: "release" });
  draft.finishLookups();
  await vi.waitFor(() => expect(draft.launch.calls).toHaveLength(1));
  expect(draft.launch.calls[0]?.workspaceStrategy).toEqual({
    type: "worktree",
    baseRef: "release",
  });
});

it("Start from origin turned on after a New worktree send starts still counts", async () => {
  await using draft = await openWorktreeDraft("worktree-late-origin");
  const store = useComposerDraftStore.getState();
  await act(() => store.setDraftThreadContext(draft.draftId, { branch: "release" }));
  await insertText("Start from the remote branch");
  await userEvent.keyboard("{Enter}");
  await draft.sending;
  store.setDraftThreadContext(draft.draftId, { startFromOrigin: true });
  draft.finishLookups();
  await vi.waitFor(() => expect(draft.launch.calls).toHaveLength(1));
  expect(draft.launch.calls[0]?.workspaceStrategy).toEqual({
    type: "worktree",
    baseRef: "release",
    startFromOrigin: true,
  });
});

it.each(["branch picked", "current checkout chosen"] as const)(
  "a New worktree send follows its draft while a picture is prepared (%s)",
  async (change) => {
    await using draft = await openWorktreeDraft(`worktree-picture-${change.replaceAll(" ", "-")}`);
    draft.finishLookups();
    using _uploads = acceptAttachmentUploads();
    await insertText("Look at this picture");
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    draft.editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
    // The server confirms the upload only after the message already shows as sent.
    const confirming = Promise.withResolvers<void>();
    const confirmed = Promise.withResolvers<void>();
    using _confirm = answerRpc(WS_METHODS.assetsCreateUrl, () => {
      confirming.resolve();
      return Effect.promise(() => confirmed.promise).pipe(
        Effect.as({ relativeUrl: "/upload-1", expiresAt: 0 }),
      );
    });
    await userEvent.keyboard("{Enter}");
    await confirming.promise;
    await vi.waitFor(() => expect(readComposerDraftPrompt(draft.draftId)).toBe(""));
    useComposerDraftStore
      .getState()
      .setDraftThreadContext(
        draft.draftId,
        change === "branch picked" ? { branch: "release" } : { envMode: "local" },
      );
    confirmed.resolve();
    if (change === "branch picked") {
      await vi.waitFor(() => expect(draft.launch.calls).toHaveLength(1));
      expect(draft.launch.calls[0]?.workspaceStrategy).toEqual({
        type: "worktree",
        baseRef: "release",
      });
      return;
    }
    await expect
      .element(
        page.getByText("Draft changed while preparing this message. Review it and send again."),
      )
      .toBeVisible();
    expect(readComposerDraftPrompt(draft.draftId)).toContain("Look at this picture");
    expect(draft.launch.calls).toHaveLength(0);
  },
);

it.each(["current", "older"] as const)(
  "a branch cleared after a New worktree send starts is not used (%s server)",
  async (server) => {
    await using draft = await openWorktreeDraft(`worktree-late-clear-${server}`);
    if (server === "older")
      await act(() => setFakeCapabilities({ worktreeLaunchDefaultBaseRef: false }));
    const store = useComposerDraftStore.getState();
    await act(() => store.setDraftThreadContext(draft.draftId, { branch: "release" }));
    await insertText("Not from that branch");
    await userEvent.keyboard("{Enter}");
    await draft.sending;
    store.setDraftThreadContext(draft.draftId, { branch: null });
    draft.finishLookups();
    if (server === "current") {
      await vi.waitFor(() => expect(draft.launch.calls).toHaveLength(1));
      expect(draft.launch.calls[0]?.workspaceStrategy).toEqual({ type: "worktree" });
      return;
    }
    await expect
      .element(
        page.getByText("Draft changed while preparing this message. Review it and send again."),
      )
      .toBeVisible();
    expect(draft.launch.calls).toHaveLength(0);
    expect(readComposerDraftPrompt(draft.draftId)).toBe("Not from that branch");
  },
);

it("multiple models start without a picked branch and follow a late Start from origin", async () => {
  rememberCheckoutIsRepo(ENVIRONMENT_ID, "/workspace/render", true);
  await using draft = await openWorktreeDraft("worktree-multiple-models");
  await act(() => {
    setFakeCapabilities({ requiredWorktreeBootstrap: true });
    appAtomRegistry.set(
      draftFanoutSelectionsAtom(scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, draft.threadId))),
      ["gpt-6.3-astra", "gpt-6.2-sol"].map((model) => ({
        instanceId: ProviderInstanceId.make("codex"),
        model,
      })),
    );
  });
  await insertText("Compare these models");
  await userEvent.keyboard("{Enter}");
  await draft.checkingLayout;
  useComposerDraftStore.getState().setDraftThreadContext(draft.draftId, { startFromOrigin: true });
  draft.finishLookups();
  await vi.waitFor(() => expect(draft.launch.calls).toHaveLength(2));
  for (const call of draft.launch.calls)
    expect(call.workspaceStrategy).toEqual({ type: "worktree", startFromOrigin: true });
});

it.each(["message cleared", "current checkout chosen"] as const)(
  "a New worktree send stops when its draft changes before it starts (%s)",
  async (change) => {
    await using draft = await openWorktreeDraft(`worktree-${change.replaceAll(" ", "-")}`);
    await insertText("Do not start this");
    await userEvent.keyboard("{Enter}");
    await draft.sending;
    const store = useComposerDraftStore.getState();
    if (change === "message cleared") store.clearComposerContent(draft.draftId);
    else store.setDraftThreadContext(draft.draftId, { envMode: "local" });
    draft.finishLookups();
    await expect
      .element(
        page.getByText("Draft changed while preparing this message. Review it and send again."),
      )
      .toBeVisible();
    expect(draft.launch.calls).toHaveLength(0);
    expect(readComposerDraftPrompt(draft.draftId)).toBe(
      change === "message cleared" ? "" : "Do not start this",
    );
  },
);

it("a dictated New worktree message starts its own thread after the person leaves the chat", async () => {
  dictation.active = true;
  using _dictation = {
    [Symbol.dispose]: () => Object.assign(dictation, { active: false, finish: null }),
  };
  const otherDraftId = DraftId.make("draft-opened-meanwhile");
  using _otherDraft = {
    [Symbol.dispose]: () => useComposerDraftStore.getState().clearDraftThread(otherDraftId),
  };
  await using draft = await openWorktreeDraft("worktree-dictated");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(dictation.finish).not.toBeNull());
  const store = useComposerDraftStore.getState();
  store.setLogicalProjectDraftThreadId(
    "opened-meanwhile",
    scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID),
    otherDraftId,
    { threadId: ThreadId.make("thread-opened-meanwhile") },
  );
  // The composer on screen then has another model, which says nothing about the message left behind.
  store.setModelSelection(otherDraftId, {
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-6.3-astra",
  });
  await act(() =>
    draft.router.navigate({ to: "/draft/$draftId", params: { draftId: otherDraftId } }),
  );
  await expect
    .element(page.getByRole("button", { name: "GPT-6.3 Astra", exact: true }))
    .toBeVisible();
  store.setPrompt(draft.draftId, "Dictated words");
  dictation.finish!("Dictated words");
  draft.finishLookups();
  await vi.waitFor(() => expect(draft.launch.calls).toHaveLength(1));
  expect(draft.launch.calls[0]).toMatchObject({
    threadId: draft.threadId,
    workspaceStrategy: { type: "worktree" },
    initialMessage: { text: "Dictated words" },
  });
  expect(readComposerDraftPrompt(otherDraftId)).toBe("");
  await expect.element(page.getByText(/Draft changed while preparing/)).not.toBeInTheDocument();
});

it("an older server that needs a base branch keeps a New worktree message and shows the branch controls", async () => {
  rememberCheckoutIsRepo(ENVIRONMENT_ID, "/workspace/render", true);
  await using draft = await openWorktreeDraft("worktree-older-server");
  await act(() => setFakeCapabilities({ worktreeLaunchDefaultBaseRef: false }));
  await insertText("Start on an older server");
  await userEvent.keyboard("{Enter}");
  await expect
    .element(page.getByText("Select a base branch before sending in New worktree mode."))
    .toBeVisible();
  expect(draft.launch.calls).toHaveLength(0);
  await expect.element(page.getByRole("combobox", { name: /^Branch:/ })).toBeVisible();
  await expect.element(draft.editor).toHaveTextContent("Start on an older server");
});

it.each(["image only", "text with an image"] as const)(
  "a failed first send (%s) keeps the new draft and lets the user copy any failed message text",
  async (kind) => {
    using _environment = installFakeEnvironment([]);
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const slug = kind.replaceAll(" ", "-");
    const draftId = DraftId.make(`draft-${slug}-refused`);
    useComposerDraftStore
      .getState()
      .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
        threadId: ThreadId.make(`thread-${slug}-refused`),
      });
    // A refusal fails at once; an interrupted launch would wait for a reconnect and be resent.
    using launch = holdRpc(
      ORCHESTRATION_V2_WS_METHODS.launchThread,
      Effect.fail(
        new OrchestrationDispatchCommandError({
          message: "Launch refused",
          bootstrapThreadDisposition: "deleted",
        }),
      ),
    );
    const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
    await router.load();
    await using _app = await render(<AppRoot router={router} />, {
      // AppRoot brings its own router.
      router: false,
    });
    using _uploads = acceptAttachmentUploads();
    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toBeVisible();
    // The send needs the project, which arrives with the shell snapshot.
    await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));

    // Each case starts blank, so the pasted image sits beside the text rather than inline.
    expect(editor.element().textContent).toBe("");
    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
    if (kind === "text with an image") await insertText("Describe this");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(launch.calls).toHaveLength(1));
    await userEvent.keyboard("next draft");
    await expect.element(editor).toHaveTextContent("next draft");
    launch.release();

    await expect.element(page.getByText("Message not sent")).toBeVisible();
    await expect.element(editor).toHaveTextContent("next draft");
    if (kind === "image only") {
      // With no text there is nothing to copy.
      expect(page.getByText("Copy message", { exact: true }).query()).toBeNull();
      return;
    }

    const copied = new DataTransfer();
    using _copyText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockImplementation(async (text) => {
        copied.setData("text/plain", text);
      });
    using _copy = vi.spyOn(navigator.clipboard, "write").mockImplementation(async (items) => {
      for (const item of items) {
        for (const type of item.types) {
          const blob = await item.getType(type);
          if (type.startsWith("image/")) copied.items.add(new File([blob], "shot.png", { type }));
          else copied.setData(type, await blob.text());
        }
      }
    });
    await page.getByRole("button", { name: "Copy message", exact: true }).click();
    await vi.waitFor(() => expect(copied.getData("text/plain")).toContain("Describe this"));
    await editor.click();
    await act(() =>
      editor
        .element()
        .dispatchEvent(
          new ClipboardEvent("paste", { clipboardData: copied, bubbles: true, cancelable: true }),
        ),
    );
    expect(editor.element().textContent).toContain("Describe this");
    await vi.waitFor(() =>
      expect(page.getByRole("img", { name: "shot.png" }).elements()).toHaveLength(1),
    );
  },
);

it.each(["new", "existing"] as const)(
  "Enter while an image compresses shows a cancellable banner, cancels on edit or Esc, and still sends after leaving a %s thread",
  async (kind) => {
    const thread = threadWithHistory(`upload-wait-${kind}`, 1);
    const other = threadWithHistory(`upload-wait-other-${kind}`, 1);
    using _environment = installFakeEnvironment(kind === "existing" ? [thread, other] : [other], {
      acceptCommands: true,
    });
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const draftId = DraftId.make(`draft-upload-wait-${kind}`);
    if (kind === "new") {
      useComposerDraftStore
        .getState()
        .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
          threadId: thread.id,
        });
    }
    using launch = holdRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, Effect.interrupt);
    const router = getRouter(
      createMemoryHistory({
        initialEntries: [kind === "new" ? `/draft/${draftId}` : `/${ENVIRONMENT_ID}/${thread.id}`],
      }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, {
      // AppRoot brings its own router.
      router: false,
    });
    const compressed = Promise.withResolvers<void>();
    compression.gate = compressed.promise;
    using _compression = { [Symbol.dispose]: () => (compression.gate = null) };
    using _uploads = acceptAttachmentUploads();
    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toBeVisible();
    await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));

    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );

    // Enter arms the send and shows the banner plus a disabled spinner button.
    await userEvent.keyboard("check image{Enter}");
    await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
    const waitingButton = page.getByRole("button", { name: "Sending when ready", exact: true });
    await expect.element(waitingButton).toBeDisabled();
    await expect.element(waitingButton).toHaveAttribute("aria-busy", "true");

    // Typing disarms the queued send and keeps the edit.
    await userEvent.keyboard(" now");
    await expect.element(page.getByText("Sending once image is ready")).not.toBeInTheDocument();
    await expect.element(editor).toHaveTextContent("check image now");

    // Enter arms again; Esc cancels cleanly.
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByText("Sending once image is ready")).not.toBeInTheDocument();

    // Enter arms again; leaving the thread still sends once the image is ready.
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
    await router.navigate({ to: `/${ENVIRONMENT_ID}/${other.id}` });
    await expect.element(page.getByText(`Answer 0 for upload-wait-other-${kind}.`)).toBeVisible();

    compressed.resolve();
    await vi.waitFor(() => {
      if (kind === "new") {
        expect(launch.calls).toHaveLength(1);
      } else {
        expect(dispatchedCommands()).toContainEqual(
          expect.objectContaining({
            type: "message.dispatch",
            threadId: thread.id,
            attachments: [expect.objectContaining({ type: "image", id: "upload-1" })],
          }),
        );
      }
    });
    launch.release();
  },
);

it("a file picked after the phone composer collapses still attaches", async () => {
  const thread = threadWithHistory("thread-40993", 1);
  using _environment = installFakeEnvironment([thread]);
  await page.viewport(390, 844);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  using _uploads = acceptAttachmentUploads();
  const editor = page.getByTestId("composer-editor");
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await userEvent.click(editor);
  await expect.element(page.getByRole("button", { name: "Attach files" })).toBeVisible();
  const input = document.querySelector<HTMLInputElement>(
    'form[data-chat-composer-form] input[type="file"]',
  );
  expect(input).not.toBeNull();

  // Opening the native picker blurs the editor, which collapses the phone composer.
  (editor.element() as HTMLElement).blur();
  await expect.element(page.getByRole("button", { name: "Attach files" })).not.toBeInTheDocument();
  const files = new DataTransfer();
  files.items.add(new File([PNG], "picked.png", { type: "image/png" }));
  input!.files = files.files;
  input!.dispatchEvent(new Event("change", { bubbles: true }));

  await expect.element(page.getByRole("img", { name: "picked.png" })).toBeVisible();
});

it.each(["picker", "stash"])("delivers both same-name files from the %s", async (route) => {
  const thread = threadWithHistory("same-name-" + route, 1);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  using uploads = acceptAttachmentUploads();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
  await userEvent.click(editor);
  const pick = (text: string) => {
    const input = document.querySelector<HTMLInputElement>(
      'form[data-chat-composer-form] input[type="file"]',
    )!;
    const transfer = new DataTransfer();
    transfer.items.add(new File([text], "report.csv", { type: "text/csv" }));
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const first = "qty\n101\n";
  const second = "qty\n202\n";
  const files = () =>
    useComposerDraftStore.getState().getComposerDraft(scopeThreadRef(ENVIRONMENT_ID, thread.id))
      ?.files;
  pick(first);
  await vi.waitFor(() => expect(files()?.[0]?.uploadedAttachmentId).toBe("upload-1"));
  if (route === "stash") {
    await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");
    await expect.element(page.getByRole("button", { name: /^Stashed prompts/ })).toBeVisible();
  }
  pick(second);
  if (route === "stash") {
    await vi.waitFor(() => expect(files()?.[0]?.uploadedAttachmentId).toBe("upload-2"));
    await userEvent.click(page.getByRole("button", { name: /^Stashed prompts/ }));
    await userEvent.click(page.getByRole("button", { name: /^Restore stashed prompt/ }));
    await vi.waitFor(() => expect(usePromptStashStore.getState().entries).toEqual([]));
  }
  editor.element().focus();
  await userEvent.keyboard("{End}Compare{Enter}");
  const sent = () => dispatchedCommands().find((cmd) => cmd.type === "message.dispatch");
  await vi.waitFor(() => expect(sent()).toBeDefined());
  const attachments = sent()?.attachments ?? [];
  expect(sent()?.context?.records).toEqual(
    attachments.map(({ id }) => expect.objectContaining({ kind: "file", attachmentId: id })),
  );
  const delivered = await Promise.all(
    attachments.map((file) => uploads.bytes.get(file.id)?.text()),
  );
  expect(delivered).toEqual(route === "stash" ? [second, first] : [first, second]);
});

it("a stashed prompt ending in a file chip restores with the chip", async () => {
  using _environment = installFakeEnvironment([]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-28338");
  const drafts = useComposerDraftStore.getState();
  drafts.setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
    threadId: ThreadId.make("thread-28338"),
  });
  drafts.setPrompt(draftId, "Check [package.json](package.json) ");
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const chip = page.getByRole("button", { name: "Preview package.json" });
  await expect.element(chip).toBeVisible();
  // The stash shortcut is a no-op until the shell snapshot lists the project.
  await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");
  await expect.element(chip).not.toBeInTheDocument();
  await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");

  await vi.waitFor(() => expect(editor.element().textContent).toContain("Check"));
  expect(editor.element().textContent).not.toContain("[package.json](package.json)");
  await expect.element(chip).toBeVisible();
});

// regression: #52584 "Ask a question" left the caret before the pull request chip, so `/` opened no menu
it("a draft opened with a pull request chip starts with the caret after the chip", async () => {
  using _environment = installFakeEnvironment([]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));

  // Mirrors "Ask a question": open a new draft, then write the handoff once navigation resolves.
  const draftId = DraftId.make("draft-52584");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-52584"),
    });
  await act(async () => {
    await router.navigate({ to: "/draft/$draftId", params: { draftId } });
    writeHandoffToComposer(
      draftId,
      buildAskAboutPullRequestHandoff({
        number: 7,
        title: "Change README",
        url: "https://github.com/acme/widgets/pull/7",
        headBranch: "feature",
        baseBranch: "main",
        state: "open",
        isDraft: false,
      }),
    );
  });
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor.getByRole("button", { name: /#7/ })).toBeVisible();
  await expect.element(editor).toHaveFocus();

  await insertText("/");
  // Typed text belongs after the chip; before it, `/` touches the chip's link and reads as a path.
  await vi.waitFor(() => expect(editor.element().textContent?.trimEnd().endsWith("/")).toBe(true));
});

it("a rejected send leaves the timeline when a new draft was typed meanwhile", async () => {
  const thread = threadWithHistory("rejected-send", 1);
  const other = threadWithHistory("other", 1);
  using _environment = installFakeEnvironment([thread, other], {
    acceptCommands: true,
    holdCommand: (command) => command.type === "message.dispatch",
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("Failed prompt{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands().map((command) => command.type)).toContain("message.dispatch"),
  );
  await expect.element(page.getByText("Failed prompt")).toBeVisible();
  await userEvent.keyboard("Next draft");

  await rejectPendingCommand("Attachment 'sample.png' cannot be sent.");

  await expect.element(page.getByText("Attachment 'sample.png' cannot be sent.")).toBeVisible();
  await expect.element(page.getByText("Failed prompt")).not.toBeInTheDocument();
  expect(editor.element().textContent).toContain("Next draft");
  const notifications = page.getByRole("region", { name: "Notifications" });
  const copy = notifications.getByRole("button", { name: "Copy message", exact: true });
  using write = vi
    .spyOn(navigator.clipboard, "writeText")
    .mockRejectedValueOnce(new DOMException("Denied", "NotAllowedError"))
    .mockResolvedValue(undefined);
  await copy.click();
  await expect.element(notifications.getByText("Could not copy the request")).toBeVisible();
  await act(() =>
    router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ENVIRONMENT_ID, threadId: other.id },
    }),
  );
  await expect.element(page.getByText("Answer 0 for other.")).toBeVisible();
  await expect.element(copy).not.toBeInTheDocument();
  await act(() =>
    router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ENVIRONMENT_ID, threadId: thread.id },
    }),
  );
  await expect.element(editor).toHaveTextContent("Next draft");
  await notifications.getByRole("button", { name: "Show details" }).click();
  await expect.element(notifications.getByText("Failed prompt")).toBeVisible();
  await copy.click();
  expect(write.mock.calls).toEqual([["Failed prompt"], ["Failed prompt"]]);
  await expect.element(editor).toHaveTextContent("Next draft");
  expect(
    dispatchedCommands().filter((command) => command.type === "message.dispatch"),
  ).toHaveLength(1);
});

it.each(["interrupted", "completed"] as const)(
  "resumes a held follow-up with one command (previous run %s)",
  async (status) => {
    const history = threadWithHistory("resume-held", 2);
    const source = { ...history.runs[0]!, status };
    const held = {
      ...history.runs[1]!,
      status: "queued" as const,
      queueHeld: true,
      startedAt: null,
      completedAt: null,
    };
    const thread = { ...history, runs: [source, held], items: history.items.slice(0, 3) };
    using _environment = installFakeEnvironment([thread], { acceptCommands: true });
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false });
    const resume = page.getByRole("button", { name: "Resume thread" });
    await resume.click();
    const commands = () =>
      dispatchedCommands().filter(
        (c) => c.type === "message.dispatch" || c.type === "queue.resume",
      );
    await vi.waitFor(() => expect(commands().length).toBeGreaterThan(0));
    await expect.element(resume).toBeEnabled();
    expect(commands()).toMatchObject([
      status === "interrupted"
        ? { type: "message.dispatch", threadId: thread.id, manualContinuationOfRunId: source.id }
        : { type: "queue.resume", threadId: thread.id },
    ]);
  },
);

it("stops a running turn without submitting or clearing the follow-up", async () => {
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.head.append(style);
  using _style = { [Symbol.dispose]: () => style.remove() };
  await page.viewport(1280, 800);
  const history = threadWithHistory("stop-draft", 1);
  const source = { ...history.runs[0]!, status: "running" as const, completedAt: null };
  const thread = { ...history, runs: [source], items: history.items.slice(0, 1) };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  // Without thread.stop support the client looks up the active run before interrupting it.
  using _projection = answerRpc(ORCHESTRATION_V2_WS_METHODS.getThreadProjection, () =>
    Effect.succeed({ runs: thread.runs }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const editor = page.getByTestId("composer-editor");
  const stop = page.getByRole("button", { name: "Stop generation" });
  await expect.element(stop).toBeEnabled();
  await editor.click();
  await insertText("Keep this follow-up");
  await expect.element(page.getByRole("button", { name: /^(Steer|Queue) message$/ })).toBeEnabled();
  expect(stop.query()).not.toBeNull();
  await stop.click();
  const commands = () =>
    dispatchedCommands().filter(
      (c) =>
        c.type === "thread.stop" ||
        c.type === "run.interrupt" ||
        c.type === "message.dispatch" ||
        c.type === "queue.resume",
    );
  await vi.waitFor(() => expect(commands()).toHaveLength(1));
  await emitThreadEvent(thread.id, {
    type: "run.updated",
    payload: { ...history.runs[0]!, status: "interrupted" },
  });
  await expect.element(page.getByRole("button", { name: "Resume thread" })).toBeVisible();
  await expect.element(editor).toHaveTextContent("Keep this follow-up");
  const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  expect(useComposerDraftStore.getState().getComposerDraft(ref)?.prompt).toBe(
    "Keep this follow-up",
  );
  expect(commands()).toMatchObject([{ type: "thread.stop", threadId: thread.id }]);
});

it("resumes once beside a restored draft without sending either thread's draft", async () => {
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.head.append(style);
  using _style = { [Symbol.dispose]: () => style.remove() };
  await page.viewport(1280, 800);
  const history = threadWithHistory("resume-draft", 1);
  const source = { ...history.runs[0]!, status: "interrupted" as const };
  const thread = { ...history, runs: [source] };
  const other = threadWithHistory("other-draft", 1);
  using _environment = installFakeEnvironment([thread, other], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const here = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const there = scopeThreadRef(ENVIRONMENT_ID, other.id);
  const drafts = useComposerDraftStore.getState();
  drafts.setPrompt(here, "Keep this draft for later");
  drafts.setPrompt(there, "Other unsent draft");
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const editor = page.getByTestId("composer-editor");
  const submit = page.getByRole("button", { name: "Submit message", exact: true });
  const resume = page.getByRole("button", { name: "Resume thread" });
  const commands = () =>
    dispatchedCommands().filter((c) => c.type === "message.dispatch" || c.type === "queue.resume");
  await expect.element(editor).toHaveTextContent("Keep this draft for later");
  await expect.element(page.getByText("Answer 0 for resume-draft.")).toBeVisible();
  await expect.element(submit).toBeEnabled();
  await expect.element(resume).toBeVisible();
  expect(commands()).toEqual([]);
  await resume.click();
  await vi.waitFor(() => expect(commands()).toHaveLength(1));
  await expect.element(submit).toBeEnabled();
  expect(commands()).toMatchObject([
    {
      type: "message.dispatch",
      threadId: thread.id,
      manualContinuationOfRunId: source.id,
      text: "Continue where you left off.",
      attachments: [],
    },
  ]);
  await expect.element(editor).toHaveTextContent("Keep this draft for later");
  expect(useComposerDraftStore.getState().getComposerDraft(here)?.prompt).toBe(
    "Keep this draft for later",
  );
  expect(useComposerDraftStore.getState().getComposerDraft(there)?.prompt).toBe(
    "Other unsent draft",
  );
  await submit.click();
  await vi.waitFor(() => expect(commands()).toHaveLength(2));
  expect(commands()[1]).toMatchObject({
    type: "message.dispatch",
    threadId: thread.id,
    text: "Keep this draft for later",
  });
  expect(commands()[1]).not.toHaveProperty("manualContinuationOfRunId");
});

it("retries an exhausted provider connection from the error banner", async () => {
  const history = threadWithHistory("connection-recovery", 1);
  const source = { ...history.runs[0]!, status: "failed" as const };
  const answer = history.items[1]!;
  if (answer.type !== "assistant_message") throw new Error("Expected an assistant turn item");
  const error = {
    ...answer,
    type: "error" as const,
    status: "failed" as const,
    title: "Provider error",
    nodeId: source.rootNodeId,
    failure: {
      class: "transport_error" as const,
      message: "Connection error.",
      code: null,
      retryable: false,
    },
    retry: { attempt: 3, maxAttempts: 3, retryDelayMs: null },
  };
  const thread = { ...history, runs: [source], items: [history.items[0]!, error] };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: "message.dispatch", manualContinuationOfRunId: source.id }),
    ),
  );
});

it("Enter on an empty prompt resumes an interrupted thread", async () => {
  const history = threadWithHistory("interrupted", 1);
  const interruptedRun = { ...history.runs[0]!, status: "interrupted" as const };
  const thread = { ...history, runs: [interruptedRun] };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByRole("button", { name: "Resume thread" })).toBeVisible();

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Enter}");

  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ manualContinuationOfRunId: interruptedRun.id }),
    ),
  );
});

it("Escape in the empty composer shows Stop as Stopping, like a click", async () => {
  const history = threadWithHistory("stopping", 1);
  const runningRun = { ...history.runs[0]!, status: "running" as const, completedAt: null };
  const thread = { ...history, runs: [runningRun] };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByRole("button", { name: "Stop generation" })).toBeVisible();

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{Escape}");

  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: expect.stringMatching(/^(thread\.stop|run\.interrupt)$/) }),
    ),
  );
  // The accepted interrupt's events never arrive, so the run stays active, as it does while
  // the provider is still stopping.
  await expect
    .element(page.getByRole("button", { name: "Stopping" }), { timeout: 2_000 })
    .toBeDisabled();
});

it("/side sends the draft's attachments and context, and keeps them when it does not start", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("side-attachments", 1);
  let holdFork = false;
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    holdCommand: (command) => holdFork && command.type === "thread.fork",
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  using _uploads = acceptAttachmentUploads();
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  const image = page.getByRole("img", { name: "shot.png" });
  const sendImageToSideChat = async () => {
    await userEvent.click(editor);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    await expect.element(image).toBeVisible();
    await insertText("/side what is this?");
    await userEvent.keyboard("{Enter}");
    await expect.element(image).not.toBeInTheDocument();
  };
  // The tab opens once the start finished; until then `/side` refuses another side chat.
  const sideChatTabs = page.getByRole("button", { name: "Side chat", exact: true });
  const sentMessage = async (fields: Record<string, unknown>, openTabs: number) => {
    await vi.waitFor(() =>
      expect(dispatchedCommands()).toContainEqual(
        expect.objectContaining({ type: "message.dispatch", ...fields }),
      ),
    );
    await expect.element(sideChatTabs).toHaveLength(openTabs);
  };

  await sendImageToSideChat();
  await sentMessage(
    {
      text: "what is this?",
      attachments: [expect.objectContaining({ type: "image", id: "upload-1" })],
      context: {
        version: 1,
        records: [expect.objectContaining({ kind: "image", attachmentId: "upload-1" })],
      },
    },
    1,
  );

  // A reply alone is enough to send.
  await page.getByRole("button", { name: "Reply to this response" }).first().click();
  await userEvent.click(editor);
  await insertText("/side ");
  await userEvent.keyboard("{Enter}");
  await sentMessage(
    {
      context: expect.objectContaining({
        records: [expect.objectContaining({ kind: "response" })],
      }),
    },
    2,
  );

  // A failed start puts the message back after the draft typed meanwhile.
  holdFork = true;
  await sendImageToSideChat();
  await insertText("next draft");
  await vi.waitFor(() =>
    expect(dispatchedCommands().filter((command) => command.type === "thread.fork")).toHaveLength(
      3,
    ),
  );
  await rejectPendingCommand("Side chats are paused.");
  await expect.element(image).toBeVisible();
  await vi.waitFor(() =>
    expect((editor.element() as HTMLElement).innerText.split("\n").filter(Boolean)).toEqual([
      "next draft",
      "/side what is this?",
    ]),
  );
});
it("keeps the app and drafts when switching, closing and reopening chat tabs", async () => {
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.head.append(style);
  using _style = { [Symbol.dispose]: () => style.remove() };
  await page.viewport(1280, 800);
  const thread = threadWithHistory("editor-pane-chat", 1);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const app = {
    id: "test-sketch",
    name: "Sketch fixture",
    category: "Drawing",
    summary: "",
    source: "",
    url: "about:blank",
  };
  const { acquire, setEditor, closeEditor, setAppPaneHidden } = await import("./launcher/library");
  try {
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false });
    await expect.element(page.getByTestId("composer-editor")).toBeVisible();
    await act(async () => {
      await acquire(app, "open");
      setEditor(app.id, true);
    });
    const close = page.getByRole("button", { name: "Hide app pane", exact: true });
    const open = page.getByRole("button", { name: "Open app pane", exact: true });
    const compose = () => document.querySelector<HTMLButtonElement>("[data-new-chat-beside-app]")!;
    const tabs = page.getByRole("navigation", { name: "Chats", exact: true });
    const editor = page.getByTestId("composer-editor");
    const original = router.state.location.pathname;
    await editor.click();
    await insertText("Remember the sketch");
    const header = compose().closest("header")!;
    const plainHeader = getComputedStyle(header).backgroundColor;
    await close.click();
    await expect.element(open).toBeVisible();
    for (const width of [1460, 760, 390]) {
      await page.viewport(width, 760);
      const title = page.getByRole("heading", { level: 2 }).first().element();
      const actions = open.element().closest("[data-panel-layout-controls]")!;
      expect(title.getBoundingClientRect().right).toBeLessThanOrEqual(
        actions.getBoundingClientRect().left,
      );
      expect([...actions.querySelectorAll("button")].map((button) => button.ariaLabel)).toEqual([
        "New chat",
        "Open app pane",
      ]);
      for (const control of [compose(), open.element()]) {
        const b = control.getBoundingClientRect();
        expect(
          control.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)),
        ).toBe(true);
      }
    }
    await page.viewport(1280, 800);
    await userEvent.click(compose());
    await expect.element(tabs).toBeVisible();
    await expect.element(open).toBeVisible();
    await expect.element(editor).not.toHaveTextContent("Remember the sketch");
    await editor.click();
    await insertText("Second draft");
    await expect.element(editor).toHaveTextContent("Second draft");
    await tabs.getByRole("button").first().click();
    await vi.waitFor(() => expect(router.state.location.pathname).toBe(original));
    await expect.element(editor).toHaveTextContent("Remember the sketch");
    await tabs.getByRole("button", { name: "New chat", exact: true }).last().click();
    await expect.element(editor).toHaveTextContent("Second draft");
    await open.click();
    await expect.element(close).toBeVisible();
    expect(getComputedStyle(compose().closest("header")!).backgroundColor).toBe(plainHeader);
    await page.viewport(920, 740);
    const strip = tabs.element();
    expect(strip.scrollWidth).toBeLessThanOrEqual(strip.clientWidth);
    const label = strip.querySelector('[aria-current="page"] span')!;
    expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);
    await page.viewport(1280, 800);
    await tabs.getByRole("button", { name: "Close New chat" }).last().click();
    await vi.waitFor(() => expect(router.state.location.pathname).toBe(original));
    await expect.element(close).toBeVisible();
    await expect.element(editor).toHaveTextContent("Remember the sketch");
    await userEvent.click(compose());
    await expect.element(tabs).toBeVisible();
    await tabs.getByRole("button", { name: "Close New chat" }).last().click();
    await expect.element(tabs).not.toBeInTheDocument();
    await expect.element(close).toBeVisible();
    await expect.element(editor).toHaveTextContent("Remember the sketch");
  } finally {
    setAppPaneHidden(false);
    closeEditor(app.id);
  }
});

it("keeps empty chat tabs routable through the app picker and restores a hidden workspace app", async () => {
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.head.append(style);
  using _style = { [Symbol.dispose]: () => style.remove() };
  await page.viewport(1360, 850);
  using _environment = installFakeEnvironment([]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const { setPickerOpen, setWorkspaceInstalled } = await import("./launcher/library");
  const { hideWorkspaceApp, workspaceAppEntries } = await import("@agent-native/shell");
  using cleanup = new DisposableStack();
  cleanup.defer(() => {
    setPickerOpen(false);
    hideWorkspaceApp();
  });
  const draftId = DraftId.make("empty-launcher");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("empty-launcher"),
    });
  const original = `/draft/${draftId}`;
  const router = getRouter(createMemoryHistory({ initialEntries: [original] }));
  await router.load();
  // AppRoot supplies the router.
  await using screen = await render(<AppRoot router={router} />, { router: false });
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  const open = page.getByRole("button", { name: "Open app pane", exact: true });
  const close = page.getByRole("button", { name: "Hide app pane", exact: true });
  const picker = page.getByTestId("app-pane-picker");
  const tabs = page.getByRole("navigation", { name: "Chats", exact: true });
  const compose = () =>
    screen.container.querySelector<HTMLButtonElement>("[data-new-chat-beside-app]")!;
  await expect.element(open).toBeVisible();
  expect(screen.container.querySelector("[data-chat-header] h2")).toBeNull();
  await userEvent.click(compose());
  await expect.element(tabs).toBeVisible();
  await expect.element(open).toBeVisible();
  await open.click();
  await expect.element(picker).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Mods", exact: true }))
    .not.toBeInTheDocument();
  expect(picker.element().querySelector("[data-tool-id]")).toBeNull();
  await expect
    .element(page.getByRole("button", { name: "Close chat sidebar" }))
    .not.toBeInTheDocument();
  await tabs.getByRole("button", { name: "Close New chat" }).last().click();
  await vi.waitFor(() => expect(router.state.location.pathname).toBe(original));
  await expect.element(picker).toBeVisible();
  await close.click();
  await expect.element(open).toBeVisible();
  await open.click();
  await expect.element(picker).toBeVisible();
  const docsTile = picker.getByRole("button", { name: /Docs$/ });
  await expect.element(docsTile).not.toBeInTheDocument();
  const entry = workspaceAppEntries().find((app) => app.catalogId === "content-2")!;
  cleanup.defer(() => setWorkspaceInstalled(entry, false));
  await act(() => setWorkspaceInstalled(entry, true));
  await docsTile.click();
  await expect.element(picker).not.toBeInTheDocument();
  const docs = page.getByRole("navigation", { name: "Open apps" }).getByText(/Docs$/).first();
  await expect.element(docs).toBeVisible();
  await close.click();
  await expect.element(open).toBeVisible();
  await open.click();
  await expect.element(docs).toBeVisible();
  await userEvent.click(compose());
  await expect.element(tabs).toBeVisible();
  const selectedChat = tabs
    .element()
    .querySelector('[data-chat-sidebar-tab][aria-current="page"]')!;
  const selectedApp = screen.container.querySelector(
    '[data-launcher-tab-target][aria-current="page"]',
  )!;
  expect(selectedChat.getBoundingClientRect().height).toBe(
    selectedApp.getBoundingClientRect().height,
  );
  expect(getComputedStyle(selectedChat).fontSize).toBe(getComputedStyle(selectedApp).fontSize);
  expect(getComputedStyle(selectedChat.parentElement!).backgroundColor).toBe(
    getComputedStyle(selectedApp.parentElement!).backgroundColor,
  );
  await tabs.getByRole("button", { name: "Close New chat" }).last().click();
  await expect.element(tabs).not.toBeInTheDocument();
  await expect.element(docs).toBeVisible();
  expect(router.state.location.pathname).toBe(original);
});

it("a sent message keeps its prompt in the saved draft until its file finishes uploading", async () => {
  const thread = threadWithHistory("thread-56383", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  using _mint = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
    Effect.succeed({ attachmentId: "upload-1", relativeUrl: "/upload", expiresAt: 0 }),
  );
  // The upload never finishes, as on a slow link when the page reloads.
  using _send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(() => {});
  const editor = page.getByTestId("composer-editor");
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await userEvent.click(editor);
  const input = document.querySelector<HTMLInputElement>(
    'form[data-chat-composer-form] input[type="file"]',
  );
  const files = new DataTransfer();
  files.items.add(new File(["step 1 took 9s\n"], "build.log", { type: "text/plain" }));
  input!.files = files.files;
  input!.dispatchEvent(new Event("change", { bubbles: true }));
  await expect.element(page.getByText("build.log").first()).toBeVisible();

  await userEvent.click(editor);
  await insertText("Summarise the slowest steps");
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("Sending…").first()).toBeVisible();

  expect(dispatchedCommands().map((sent) => sent.type)).not.toContain("message.dispatch");
  // The composer is empty again; a reload must still bring back the unsent prompt.
  expect(readComposerDraftPrompt(threadRef)).toBe("");
  window.dispatchEvent(new Event("beforeunload"));
  await useComposerDraftStore.persist.rehydrate();
  expect(readComposerDraftPrompt(threadRef)).toContain("Summarise the slowest steps");
});

it("/side in a thread pop-out starts nothing and keeps the draft", async () => {
  const thread = threadWithHistory("side-popout", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const prompt = "/side what is this?";
  useComposerDraftStore.getState().setPrompt(threadRef, prompt);

  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  const popout = threadPopoutWindow(threadRef)!.document;
  const send = await vi.waitFor(() => {
    const button = popout.querySelector<HTMLButtonElement>('button[type="submit"]');
    expect(button?.disabled).toBe(false);
    return button!;
  });
  send.click();

  // The text once went to the thread as an ordinary message.
  await vi.waitFor(() =>
    expect(`${document.body.textContent}${popout.body.textContent}`).toContain(
      "Side chat not started",
    ),
  );
  expect(dispatchedCommands().map((sent) => sent.type)).not.toContain("message.dispatch");
  expect(readComposerDraftPrompt(threadRef)).toBe(prompt);
});

it("returns focus to the pop-out composer when one of its menus closes", async () => {
  const thread = threadWithHistory("menu-focus-popout", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  const popoutWindow = threadPopoutWindow(threadRef)!;
  const popout = popoutWindow.document;
  const trigger = await vi.waitFor(() => {
    const button = popout.querySelector<HTMLButtonElement>(
      'button[data-chat-provider-model-picker="true"]',
    );
    expect(button).not.toBeNull();
    return button!;
  });
  // The main window keeps focus on its own field while the user works in the pop-out.
  const mainInput = document.body.appendChild(document.createElement("input"));
  using _mainInput = { [Symbol.dispose]: () => mainInput.remove() };
  mainInput.focus();

  await act(async () => {
    trigger.focus();
    trigger.click();
  });
  await vi.waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("true"));
  const PopoutKeyboardEvent = (popoutWindow as typeof window).KeyboardEvent;
  await act(async () => {
    popout.activeElement?.dispatchEvent(
      new PopoutKeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });

  await vi.waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("false"));
  await vi.waitFor(() =>
    expect(popout.activeElement?.getAttribute("contenteditable")).toBe("true"),
  );
});

it("copies the Markdown selected in a thread pop-out", async () => {
  const thread = threadWithHistory("copy-popout", 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const answer = `Answer 0 for ${thread.id}.`;
  await expect.element(page.getByText(answer)).toBeVisible();

  expect(await openThreadPopout(threadRef, () => import("./threadPopoutChat"))).toBe(true);
  const popout = threadPopoutWindow(threadRef)!.document;
  const paragraph = await vi.waitFor(() => {
    const match = [...popout.querySelectorAll("p")].find((p) => p.textContent === answer);
    expect(match).toBeDefined();
    return match!;
  });
  const range = popout.createRange();
  range.selectNodeContents(paragraph);
  const selection = popout.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const clipboardData = new DataTransfer();
  paragraph.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, clipboardData }));

  // The handler once read the main window's selection and left the copy to the browser.
  expect(clipboardData.getData("text/plain")).toBe(answer);
});

it("shows and accepts a suggested prompt on touch-only iPad and collapsed phone composers", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  const thread = threadWithHistory("thread-touch-suggestion", 1);
  const runId = thread.runs[0]!.id;
  using _environment = installFakeEnvironment([thread], {
    settings: { promptSuggestionsEnabled: true },
  });
  using _suggestion = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribePromptSuggestion, () =>
    Stream.make({ runId, text: "Check the touch composer tests" }).pipe(
      Stream.concat(Stream.never),
    ),
  );
  const realMatchMedia = window.matchMedia.bind(window);
  using _touchOnly = vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    if (query === "(any-pointer: fine)" || query === "(pointer: coarse)") {
      return {
        matches: query === "(pointer: coarse)",
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      } as MediaQueryList;
    }
    return realMatchMedia(query);
  });
  await page.viewport(390, 844);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  // Collapsed phone composer surfaces the suggestion before expanding.
  await expect
    .element(page.getByRole("button", { name: "Expand composer" }))
    .toHaveTextContent("Check the touch composer tests");
  await page.getByRole("button", { name: "Expand composer" }).click();
  await page.getByRole("button", { name: "Use suggested prompt" }).click();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveTextContent("Check the touch composer tests");
  await userEvent.click(editor);
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{Backspace}");
  await vi.waitFor(() => expect(editor.element().textContent).toBe(""));

  // At iPad width with no fine pointer, the expanded composer shows and accepts the suggestion.
  await page.viewport(820, 1180);
  await expect.element(page.getByText(/Check the touch composer tests/)).toBeVisible();
  await page.getByRole("button", { name: "Use suggested prompt" }).click();
  await expect.element(editor).toHaveTextContent("Check the touch composer tests");
});

it("pastes oversized local files as path chips in full access and keeps the limit error otherwise", async () => {
  const thread = threadWithHistory("oversized-local-paste", 1);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  await userEvent.click(editor);
  await insertText("extract this OLD please");
  await userEvent.keyboard(
    "{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{Shift>}{ArrowLeft}{ArrowLeft}{ArrowLeft}{/Shift}",
  );

  const archive = new File(["x"], "Fight Night Round 3 (USA).7z", {
    type: "application/x-7z-compressed",
  });
  Object.defineProperty(archive, "size", { value: 51 * 1024 * 1024 });
  const dispatchFilePaste = (files: File[]) => {
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        types: ["Files", "text/plain"],
        files,
        items: files.map((file) => ({
          kind: "file",
          type: file.type,
          getAsFile: () => file,
          webkitGetAsEntry: () => ({ isDirectory: false }),
        })),
        getData: (format: string) =>
          format === "text/plain" ? files.map((file) => file.name).join("\n") : "",
      },
    });
    editor.element().dispatchEvent(event);
  };

  {
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getPathForFile: (file: File) => `/tmp/${file.name}`,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([archive]);
    });
  }

  await expect
    .element(page.getByRole("button", { name: "Preview /tmp/Fight Night Round 3 (USA).7z" }))
    .toBeVisible();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "message.dispatch",
        text: "extract this [Fight Night Round 3 (USA).7z](/tmp/Fight%20Night%20Round%203%20%28USA%29.7z) please",
      }),
    ),
  );

  // Mixed ordinary-file + oversized local paste mid-prompt keeps both chips together at the caret.
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  await userEvent.click(editor);
  await insertText("check this please");
  await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}");
  const note = new File(["hello"], "note.txt", { type: "text/plain" });
  {
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getPathForFile: (file: File) => `/tmp/${file.name}`,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([note, archive]);
    });
  }
  await vi.waitFor(() =>
    expect(readComposerDraftPrompt(threadRef)).toMatch(
      /^check this \[note\.txt\]\(t3-context:\/\/v1\/file\/[^)]+\) \[Fight Night Round 3 \(USA\)\.7z\]\(\/tmp\/Fight%20Night%20Round%203%20%28USA%29\.7z\) please$/,
    ),
  );
  await act(() => {
    useComposerDraftStore.getState().clearComposerContent(threadRef);
  });

  // On a WSL local backend, Windows paths convert before insertion.
  {
    const toLocalBackendPath = vi.fn(async (_backendId: string, windowsPath: string) =>
      windowsPath.replace(/^C:\\Users\\test\\/, "/mnt/c/Users/test/").replaceAll("\\", "/"),
    );
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [{ id: "primary", runningDistro: "Ubuntu" }],
      getPathForFile: (file: File) => `C:\\Users\\test\\${file.name}`,
      toLocalBackendPath,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([archive]);
    });
    expect(toLocalBackendPath).toHaveBeenCalledWith(
      "primary",
      "C:\\Users\\test\\Fight Night Round 3 (USA).7z",
    );
    await expect
      .element(
        page.getByRole("button", {
          name: "Preview /mnt/c/Users/test/Fight Night Round 3 (USA).7z",
        }),
      )
      .toBeVisible();
  }

  // Outside full access, the same local file still hits the attachment size limit error.
  await act(() => {
    useComposerDraftStore.getState().clearComposerContent(threadRef);
    useComposerDraftStore.getState().setRuntimeMode(threadRef, "approval-required");
  });
  {
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentEnabled: () => true,
      getLocalEnvironmentBootstraps: () => [],
      getPathForFile: (file: File) => `/tmp/${file.name}`,
      getWindowZoomFactor: () => 1,
    });
    await act(() => {
      dispatchFilePaste([archive]);
    });
  }
  await expect.element(page.getByText(/exceeds the .* attachment limit\./)).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Preview /tmp/Fight Night Round 3 (USA).7z" }))
    .not.toBeInTheDocument();
});

it("opening the right panel keeps the chat on screen", async () => {
  const thread = threadWithHistory("thread-panel", 1);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();

  act(() => useRightPanelStore.getState().open(scopeThreadRef(ENVIRONMENT_ID, thread.id), "diff"));

  // The chat once rendered forever here, and the app's error screen replaced both.
  await vi.waitFor(() =>
    expect(document.querySelector("[data-active-tab='true']")).toHaveTextContent("Diff"),
  );
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
});

it("leaves a deleted thread's link when the environment has no other threads", async () => {
  const deleted = { ...threadWithHistory("thread-deleted", 1), deleted: true as const };
  using _environment = installFakeEnvironment([deleted]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const deletedPath = `/${ENVIRONMENT_ID}/${deleted.id}`;
  const router = getRouter(createMemoryHistory({ initialEntries: [deletedPath] }));
  await router.load();
  const leftDeletedThread = new Promise<string>((resolve) => {
    const unsubscribe = router.history.subscribe(() => {
      if (router.history.location.pathname === deletedPath) return;
      unsubscribe();
      resolve(router.history.location.pathname);
    });
  });
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  expect(await leftDeletedThread).toBe("/");
});

it("a delegated thread names its source by the environment's current name in both places", async () => {
  // The source was renamed after it delegated, and this client is connected to it.
  const delegated = {
    ...threadWithHistory("thread-delegated", 1),
    linkOrigin: { sessionId: "session-source", label: "T3 Code · old-name", access: "full-access" },
    delegatedFrom: {
      environmentId: ENVIRONMENT_ID,
      threadId: ThreadId.make("parent"),
      title: "Parent",
    },
  } as const;
  using _environment = installFakeEnvironment([delegated]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${delegated.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  await expect.element(page.getByText("Subagent of")).toBeVisible();
  await expect
    .element(page.getByText(/^From /), { timeout: 5_000 })
    .toHaveTextContent("From Render scenarios");
});

// regression: #57058 clicking the open thread's sidebar row again left focus on the row
it("clicking the open thread's sidebar row again keeps the composer ready to type", async () => {
  await page.viewport(1400, 900);
  const alpha = threadWithHistory("refocus-alpha", 1);
  const beta = threadWithHistory("refocus-beta", 1);
  using _environment = installFakeEnvironment([alpha, beta]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${alpha.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const betaKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, beta.id));
  const betaRow = page.elementLocator(
    await vi.waitFor(() => {
      const row = document.querySelector<HTMLElement>(
        `[role="button"][data-sidebar-row="${betaKey}"]`,
      );
      expect(row).not.toBeNull();
      return row!;
    }),
  );
  await expect.element(betaRow).toBeVisible();

  await userEvent.click(betaRow);
  await vi.waitFor(() => expect(router.state.location.pathname).toContain(beta.id));
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveFocus();

  await userEvent.click(betaRow);
  await expect.element(editor).toHaveFocus();
});

it("F2 right after clicking the open thread's sidebar row still starts its rename", async () => {
  await page.viewport(1400, 900);
  const alpha = threadWithHistory("rename-alpha", 1);
  const beta = threadWithHistory("rename-beta", 1);
  using _environment = installFakeEnvironment([alpha, beta]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${beta.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const betaKey = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, beta.id));
  const betaRow = page.elementLocator(
    await vi.waitFor(() => {
      const row = document.querySelector<HTMLElement>(
        `[role="button"][data-sidebar-row="${betaKey}"]`,
      );
      expect(row).not.toBeNull();
      return row!;
    }),
  );
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toHaveFocus();

  await userEvent.click(betaRow);
  await expect.element(editor).toHaveFocus();
  const focusedKeys: string[] = [];
  const recordKey = (event: Event) => {
    if (event instanceof KeyboardEvent) focusedKeys.push(event.key);
  };
  editor.element().addEventListener("keydown", recordKey);
  await userEvent.keyboard("{F2}");
  editor.element().removeEventListener("keydown", recordKey);
  await vi.waitFor(() =>
    expect(document.querySelector(`[data-sidebar-row="${betaKey}"] input`)).toHaveFocus(),
  );
  // The focused surface (a terminal, when one has focus) must not also receive the F2.
  expect(focusedKeys).toEqual([]);
});

/** One microphone and one voice server; the transcript arrives when the test says so. */
function fakeDictation() {
  const transcript = Promise.withResolvers<string>();
  const resources = new DisposableStack();
  const audio = new AudioContext();
  resources.defer(() => void audio.close());
  resources
    .use(vi.spyOn(navigator.mediaDevices, "getUserMedia"))
    .mockImplementation(async () => audio.createMediaStreamDestination().stream);
  const { fetch } = globalThis;
  resources.use(
    stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/api/voice/status"))
        return Response.json({
          supported: true,
          state: "ready",
          modelId: "model",
          model: "Model",
          size: 1,
          supportsStreaming: false,
          supportsTranslation: false,
          acceleration: "auto",
          modelUnloadTimeout: "never",
          gpuDevices: [],
        });
      if (url.includes("/api/voice/transcribe"))
        return Response.json({ text: await transcript.promise });
      return fetch(input, init);
    }),
  );
  chooseAudioDestination({ kind: "environment", environmentId: ENVIRONMENT_ID });
  resources.defer(() => chooseAudioDestination(null));
  return { transcript, [Symbol.dispose]: () => resources.dispose() };
}

/** Shows the thread a second time, in the app's pop-out host, while the main window keeps it open. */
function openSecondView(threadId: ThreadId) {
  const root = document.createElement("div");
  root.dataset.testid = "second-view";
  const chat = root.appendChild(document.createElement("div"));
  const popups = root.appendChild(document.createElement("div"));
  document.body.append(root);
  const show = (visible: boolean) =>
    useThreadPopoutStore.setState({
      popouts: visible
        ? [
            {
              // Not the thread's own key, which would make the main window give the thread up.
              key: "second-view",
              name: "second-view",
              threadRef: scopeThreadRef(ENVIRONMENT_ID, threadId),
              window,
              chat,
              popups,
              ChatView,
              stopMirroringStyles() {},
            },
          ]
        : [],
    });
  show(true);
  return {
    close: () => show(false),
    [Symbol.dispose]: () => {
      show(false);
      root.remove();
    },
  };
}

it.each([
  { from: "the only view", typed: "typed" },
  { from: "the recording view", typed: "typed" },
  { from: "another open view", typed: "typed" },
  { from: "another open view", typed: "" },
  { from: "a view that then closes", typed: "typed" },
  { from: "a view that then closes", typed: "" },
])("a send from $from during dictation has '$typed' and the transcript once", async (sent) => {
  await page.viewport(1600, 900);
  const { from, typed } = sent;
  const thread = threadWithHistory(`dictation-${from}-${typed}`.replaceAll(" ", "-"), 1);
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    voiceTranscription: true,
  });
  using dictation = fakeDictation();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const recorder = page.getByRole("main").first();
  const editor = recorder.getByTestId("composer-editor");
  await userEvent.click(editor);
  if (typed) await insertText(typed);
  await expect.element(editor).toHaveTextContent(typed);

  using second = from === "the only view" ? null : openSecondView(thread.id);
  const other = page.getByTestId("second-view");
  if (second) await expect.element(other.getByTestId("composer-editor")).toHaveTextContent(typed);

  await userEvent.click(recorder.getByRole("button", { name: "Start voice input" }));
  await expect.element(recorder.getByRole("button", { name: "Stop voice input" })).toBeVisible();
  const sender = from.startsWith("the ") ? recorder : other;
  await userEvent.click(sender.getByRole("button", { name: "Submit message" }));
  await expect.element(sender.getByRole("button", { name: "Transcribing…" }).first()).toBeVisible();
  if (from === "a view that then closes") second?.close();

  const messages = () =>
    dispatchedCommands().flatMap((command) =>
      command.type === "message.dispatch" ? [command.text] : [],
    );
  expect(messages()).toEqual([]);
  dictation.transcript.resolve("dictated");
  const text = `${typed} dictated`.trim();
  await vi.waitFor(() => expect(messages()).toEqual([text]));
  expect(readComposerDraftPrompt(scopeThreadRef(ENVIRONMENT_ID, thread.id)) ?? "").toBe("");

  // The recording view must not keep the sent words: Enter in its empty editor sends nothing.
  await expect.element(editor).not.toHaveTextContent("dictated");
  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await insertText("next");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(messages()).toEqual([text, "next"]));
});

it.each([
  { leaves: "the only view", typed: "", edits: false },
  { leaves: "the only view", typed: "typed", edits: false },
  { leaves: "one of two views", typed: "", edits: false },
  { leaves: "one of two views", typed: "typed", edits: false },
  { leaves: "one of two views", typed: "", edits: true },
  { leaves: "one of two views", typed: "typed", edits: true },
])(
  "a dictated send after '$typed' waits for its image once $leaves leaves (edited: $edits)",
  async (sent) => {
    await page.viewport(1600, 900);
    const alone = sent.leaves === "the only view";
    const text = [sent.typed, "dictated"].filter(Boolean).join(" ");
    const id = `dictation-image-${alone}-${sent.typed}-${sent.edits}`;
    const thread = threadWithHistory(id, 1);
    const elsewhere = threadWithHistory(`elsewhere-${id}`, 1);
    using _environment = installFakeEnvironment([thread, elsewhere], {
      acceptCommands: true,
      voiceTranscription: true,
    });
    using dictation = fakeDictation();
    using _uploads = acceptAttachmentUploads();
    const compressed = Promise.withResolvers<void>();
    compression.gate = compressed.promise;
    using _compression = { [Symbol.dispose]: () => (compression.gate = null) };
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false });
    const main = page.getByRole("main").first();
    await expect.element(main.getByTestId("composer-editor")).toBeVisible();
    using second = alone ? null : openSecondView(thread.id);
    const sender = second ? page.getByTestId("second-view") : main;
    const editor = sender.getByTestId("composer-editor");
    await userEvent.click(editor);
    if (sent.typed) await insertText(sent.typed);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    await userEvent.click(sender.getByRole("button", { name: "Start voice input" }));
    await expect.element(sender.getByRole("button", { name: "Stop voice input" })).toBeVisible();
    await userEvent.click(sender.getByRole("button", { name: "Submit message" }));
    await expect
      .element(sender.getByRole("button", { name: "Transcribing…" }).first())
      .toBeVisible();
    if (second) second.close();
    else await router.navigate({ to: `/${ENVIRONMENT_ID}/${elsewhere.id}` });

    const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
    const messages = () =>
      dispatchedCommands().filter((command) => command.type === "message.dispatch");
    dictation.transcript.resolve("dictated");
    await vi.waitFor(() => expect(readComposerDraftPrompt(threadRef)).toBe(text));
    expect(messages()).toEqual([]);
    if (sent.edits) {
      // The remaining view shows the waiting send, and editing the draft cancels it there.
      await expect.element(page.getByText("Sending once image is ready")).toBeVisible();
      await userEvent.click(main.getByTestId("composer-editor"));
      await insertText("not yet ");
      await expect.element(page.getByText("Sending once image is ready")).not.toBeInTheDocument();
    }
    const edited = readComposerDraftPrompt(threadRef);
    compressed.resolve();

    const draftImages = () =>
      useComposerDraftStore.getState().getComposerDraft(threadRef)?.images.length ?? 0;
    if (sent.edits) {
      await vi.waitFor(() => expect(draftImages()).toBe(1));
      // The view that closed adds only its image; the text stays as the open view left it.
      expect(edited).toContain("not yet ");
      expect(edited).toContain(text);
      expect(readComposerDraftPrompt(threadRef)).toBe(edited);
      await expect.element(main.getByTestId("composer-editor")).toHaveTextContent(edited!.trim());
      expect(messages()).toEqual([]);
      return;
    }
    await vi.waitFor(() =>
      expect(messages()).toEqual([
        expect.objectContaining({
          threadId: thread.id,
          text,
          attachments: [expect.objectContaining({ type: "image", id: "upload-1" })],
        }),
      ]),
    );
    expect(readComposerDraftPrompt(threadRef) ?? "").toBe("");
    expect(draftImages()).toBe(0);
    if (!second) return;
    // The view that stayed open must not send the same message again.
    await userEvent.click(main.getByTestId("composer-editor"));
    await userEvent.keyboard("{Enter}");
    await insertText("next");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() =>
      expect(messages()).toEqual([
        expect.objectContaining({ text }),
        expect.objectContaining({ text: "next" }),
      ]),
    );
  },
);
