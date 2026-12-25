import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  MessageId,
  ORCHESTRATION_V2_WS_METHODS,
  ProviderInstanceId,
  RunId,
  ThreadId,
  WS_METHODS,
  type ModelSelection,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
// The route loads ChatView lazily; importing it keeps its first transform out of the timeout.
import "~/components/ChatView";
import { setExploringWithoutAI } from "~/lib/appLauncher";
import { closeConnectAi, readConnectAi, requestConnectAi } from "~/lib/connectAi";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { waitForProject } from "~/state/entities";
import {
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  assistantItem,
  dispatchedCommands,
  emitThreadEvent,
  installFakeEnvironment,
  isThreadSubscribed,
  launchFakeThread,
  runningRun,
  setFakeProviders,
  threadWithHistory,
  userItem,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

function isolateDrafts(): Disposable {
  const drafts = useComposerDraftStore.getState();
  return {
    [Symbol.dispose]() {
      useComposerDraftStore.setState(drafts, true);
      // Cancel the deferred write from restoring the store and remove only this file's drafts.
      useComposerDraftStore.persist.clearStorage();
    },
  };
}

const checkedAt = "2026-12-15T12:00:00.000Z";
const piSnapshot = (instanceId: string, overrides: object) => ({
  instanceId,
  driver: "pi",
  enabled: true,
  installed: true,
  version: "0.84.3",
  checkedAt,
  models: [],
  ...overrides,
});
// Stock Pi with no sign-in of its own: every turn sent to it fails.
const signedOutPi = piSnapshot("pi", {
  status: "warning",
  auth: { status: "unauthenticated", type: "pi" },
  message: "Pi has no usable models.",
  models: [{ slug: "default", name: "Default", isCustom: false, capabilities: null }],
});
// Builder.io just after sign-in: the instance exists and its first check is still running.
const checkingBuilder = piSnapshot("builder", {
  status: "warning",
  auth: { status: "unknown" },
});
const instances = {
  muse: { driver: "muse", enabled: true },
  pi: { driver: "pi", enabled: true },
  builder: { driver: "pi", enabled: true, displayName: "Builder.io" },
} as never;

async function openDraft(
  name: string,
  providers: ReadonlyArray<unknown>,
  selection?: { readonly modelSelection: ModelSelection; readonly explicit: boolean },
) {
  const environment = installFakeEnvironment([], { providers });
  setFakeProviders(providers, instances);
  const launched: Array<{ readonly modelSelection: ModelSelection; readonly text: string }> = [];
  const launches = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    (input: {
      readonly modelSelection: ModelSelection;
      readonly initialMessage?: { readonly text: string };
    }) => {
      launched.push({
        modelSelection: input.modelSelection,
        text: input.initialMessage?.text ?? "",
      });
      return Effect.never;
    },
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make(`connect-ai-${name}`);
  const drafts = useComposerDraftStore.getState();
  drafts.setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
    threadId: ThreadId.make(`connect-ai-thread-${name}`),
  });
  if (selection) {
    drafts.setModelSelection(
      draftId,
      selection.modelSelection,
      selection.explicit ? { explicit: true } : {},
    );
  }
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  const app = await render(<AppRoot router={router} />, { router: false });
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  // The send needs the project, which arrives with the shell snapshot.
  await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
  return {
    router,
    editor,
    launched,
    [Symbol.asyncDispose]: async () => {
      closeConnectAi();
      await app[Symbol.asyncDispose]();
      launches[Symbol.dispose]();
      environment[Symbol.dispose]();
    },
  };
}

const pickerLabel = () =>
  document.querySelector("[data-chat-provider-model-picker-label]")?.textContent ?? null;

const SEEDED_PI = {
  modelSelection: { instanceId: ProviderInstanceId.make("pi"), model: "default" },
  explicit: false,
};

it.each([
  {
    name: "Builder.io still checking",
    connected: checkingBuilder,
    label: "default",
    sent: { instanceId: "builder", model: "default" },
  },
  {
    name: "ChatGPT ready",
    connected: CODEX_PROVIDER,
    label: "6.2 Sol",
    sent: { instanceId: "codex", model: "gpt-6.2-sol" },
  },
])(
  "a message sent right after $name connects goes there, not to a signed-out seeded Pi",
  async ({ name, connected, label, sent }) => {
    using _drafts = isolateDrafts();
    await using chat = await openDraft(name.replaceAll(" ", "-"), [signedOutPi], SEEDED_PI);
    await vi.waitFor(() => expect(pickerLabel()).toBe("Default"));
    await expect.element(page.getByText("Pi has no usable models.")).toBeVisible();

    setFakeProviders([signedOutPi, connected], instances);
    await vi.waitFor(() => expect(pickerLabel()).toBe(label));
    await expect.element(page.getByText("Pi has no usable models.")).not.toBeInTheDocument();
    await userEvent.click(chat.editor);
    await userEvent.keyboard("Hello there{Enter}");

    await vi.waitFor(() => expect(chat.launched).toHaveLength(1));
    expect(chat.launched[0]).toMatchObject({ text: "Hello there", modelSelection: sent });
  },
);

it("an explicit pick stays when another AI connects", async () => {
  using _drafts = isolateDrafts();
  await using chat = await openDraft("explicit-pi", [signedOutPi], {
    ...SEEDED_PI,
    explicit: true,
  });
  setFakeProviders([signedOutPi, checkingBuilder, CODEX_PROVIDER], instances);
  await userEvent.click(chat.editor);
  await userEvent.keyboard("Use Pi{Enter}");

  await vi.waitFor(() => expect(chat.launched).toHaveLength(1));
  expect(chat.launched[0]?.modelSelection).toEqual({ instanceId: "pi", model: "default" });
});

it("shows Connect AI instead of an unavailable default after Continue without AI", async () => {
  using _drafts = isolateDrafts();
  setExploringWithoutAI(true);
  try {
    await using _chat = await openDraft("without-ai", [signedOutPi], SEEDED_PI);
    await expect.element(page.getByRole("button", { name: "Connect AI" })).toBeVisible();
    expect(pickerLabel()).toBeNull();
  } finally {
    setExploringWithoutAI(false);
  }
});

async function openAppChat(providers: ReadonlyArray<unknown>) {
  await page.viewport(1280, 800);
  const thread = { ...threadWithHistory("app-chat", 0), originApp: "svgedit" };
  const environment = installFakeEnvironment([thread], { providers, acceptCommands: true });
  setFakeProviders(providers, instances);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  const app = await render(<AppRoot router={router} />, { router: false });
  const editor = page.getByTestId("composer-editor");
  return {
    editor,
    thread,
    async [Symbol.asyncDispose]() {
      closeConnectAi();
      await app[Symbol.asyncDispose]();
      environment[Symbol.dispose]();
    },
  };
}

it.each([
  ["checking", { ...checkingBuilder, awaitingFirstCheck: true }],
  ["temporarily unavailable", { ...CODEX_PROVIDER, status: "error", models: [] }],
] as const)("keeps Send disabled while an installed AI is %s", async (_, provider) => {
  using _drafts = isolateDrafts();
  await using chat = await openAppChat([provider]);
  await chat.editor.click();
  await userEvent.keyboard("Keep this edit{Enter}");
  expect(readConnectAi()).toBeNull();
  await expect.element(chat.editor).toHaveTextContent("Keep this edit");
  await expect
    .element(page.getByRole("button", { name: "Connect AI to send a message" }))
    .toBeDisabled();
  expect(dispatchedCommands().some((command) => command.type === "message.dispatch")).toBe(false);
});

const muse = { ...checkingBuilder, instanceId: "muse", driver: "muse" };

const readyMuse = {
  ...muse,
  status: "ready",
  models: [{ slug: "muse-test", name: "Muse", isCustom: false, capabilities: null }],
};

it.each([
  [readyMuse, false, 0],
  [readyMuse, true, 0],
  [readyMuse, true, 15_001],
  [CODEX_PROVIDER, true, 0],
  [CODEX_PROVIDER, true, 15_001],
] as const)(
  "sends once with %s while checking=%s after %i ms",
  async (provider, awaitingFirstCheck, delay) => {
    using _drafts = isolateDrafts();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      await using chat = await openAppChat([{ ...provider, awaitingFirstCheck }]);
      await vi.advanceTimersByTimeAsync(delay);
      vi.useRealTimers();
      await chat.editor.click();
      await userEvent.keyboard("Send once{Enter}");
      await vi.waitFor(() =>
        expect(
          dispatchedCommands().filter((command) => command.type === "message.dispatch"),
        ).toMatchObject([
          { text: "Send once", modelSelection: { instanceId: provider.instanceId } },
        ]),
      );
      expect(readConnectAi()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  },
);

it("offers setup if the first provider check never finishes", async () => {
  using _drafts = isolateDrafts();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  try {
    await using chat = await openAppChat([{ ...muse, awaitingFirstCheck: true }]);
    await chat.editor.click();
    await userEvent.keyboard("Keep this edit{Enter}");
    expect(readConnectAi()).toBeNull();
    await vi.advanceTimersByTimeAsync(15_001);
    vi.useRealTimers();
    await expect.element(page.getByRole("button", { name: "Submit message" })).toBeEnabled();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("dialog", { name: "Connect AI" })).toBeVisible();
    await expect.element(chat.editor).toHaveTextContent("Keep this edit");
  } finally {
    vi.useRealTimers();
  }
});

it("offers setup when Muse finishes checking without usable models", async () => {
  using _drafts = isolateDrafts();
  await using chat = await openAppChat([{ ...muse, awaitingFirstCheck: true }]);
  await chat.editor.click();
  await userEvent.keyboard("Keep this edit{Enter}");
  expect(readConnectAi()).toBeNull();
  setFakeProviders([muse], instances);
  await expect.element(page.getByRole("button", { name: "Submit message" })).toBeEnabled();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("dialog", { name: "Connect AI" })).toBeVisible();
});

it("keeps an app chat draft on dismissal and sends once on a new attempt", async () => {
  using _drafts = isolateDrafts();
  await using chat = await openAppChat([]);
  const { editor, thread } = chat;
  const dialog = page.getByRole("dialog", { name: "Connect AI" });
  const sent = () => dispatchedCommands().filter((command) => command.type === "message.dispatch");
  await editor.click();
  await userEvent.keyboard("Keep this edit{Enter}");
  await expect.element(dialog).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  setFakeProviders([CLAUDE_PROVIDER], instances);
  await vi.waitFor(() => expect(pickerLabel()).toContain("Opus"));
  await expect.element(editor).toHaveTextContent("Keep this edit");
  expect(sent()).toHaveLength(0);

  setFakeProviders([], instances);
  await expect.element(page.getByRole("button", { name: "Connect AI" })).toBeVisible();

  await page.getByRole("button", { name: "Submit message", exact: true }).click();
  await expect.element(dialog).toBeVisible();
  setFakeProviders([CLAUDE_PROVIDER], instances);
  await dialog.getByRole("button", { name: /Claude.*Connected.*Continue/ }).click();
  await vi.waitFor(() => expect(sent()).toHaveLength(1));
  expect(sent()).toMatchObject([{ threadId: thread.id, text: "Keep this edit" }]);
});

it("Connect AI opens the shared modal, keeps the unsent message, and sends it once to the AI connected there", async () => {
  using _drafts = isolateDrafts();
  await using chat = await openDraft("round-trip", []);
  await userEvent.click(chat.editor);
  await userEvent.keyboard("Keep me");
  await page.getByRole("button", { name: "Connect AI" }).click();

  const dialog = page.getByRole("dialog", { name: "Connect AI" });
  await expect.element(dialog.getByText("ChatGPT", { exact: true })).toBeVisible();
  await expect.element(dialog.getByText("Claude", { exact: true })).toBeVisible();
  await expect.element(dialog.getByRole("button", { name: /Builder/ })).not.toBeInTheDocument();
  expect(chat.router.state.location.pathname).toBe("/draft/connect-ai-round-trip");
  setFakeProviders([CODEX_PROVIDER, CLAUDE_PROVIDER], instances);
  await dialog.getByRole("button", { name: /Claude.*Connected.*Continue/ }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(chat.editor).toHaveTextContent("Keep me");
  await vi.waitFor(() => expect(pickerLabel()).toContain("Opus"));
  await userEvent.click(chat.editor);
  await userEvent.keyboard("{End}{Enter}");

  await vi.waitFor(() => expect(chat.launched).toHaveLength(1));
  expect(chat.launched[0]).toMatchObject({
    text: "Keep me",
    modelSelection: { instanceId: "claudeAgent", model: "claude-opus-5-5" },
  });
});

it.each([
  { name: "not installed", status: { installed: false, auth: { status: "unknown" } } },
  { name: "signed out", status: { auth: { status: "unauthenticated" } } },
])(
  "a message to a picked AI that is $name waits for setup, then sends once",
  async ({ name, status }) => {
    using _drafts = isolateDrafts();
    const unready = {
      ...CODEX_PROVIDER,
      ...status,
      status: "error",
      setup: { canAuthenticate: true, canInstall: true },
    };
    await using chat = await openDraft(`setup-first-${name.replaceAll(" ", "-")}`, [unready], {
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.2-sol" },
      explicit: true,
    });
    const card = page.getByRole("button", { name: "Set up Codex", exact: true });
    const dialog = page.getByRole("dialog", { name: "Connect AI" });
    await expect.element(card).toBeVisible();
    await userEvent.click(chat.editor);
    await userEvent.keyboard("Keep me{Enter}");
    await expect.element(dialog).toBeVisible();

    // Closing setup drops the send, so connecting later leaves the message for the person.
    await userEvent.keyboard("{Escape}");
    await expect.element(dialog).not.toBeInTheDocument();
    setFakeProviders([CODEX_PROVIDER], instances);
    await expect.element(card).not.toBeInTheDocument();
    await expect.element(chat.editor).toHaveTextContent("Keep me");
    expect(chat.launched).toHaveLength(0);

    setFakeProviders([unready, CLAUDE_PROVIDER], instances);
    await expect.element(card).toBeVisible();
    await userEvent.click(chat.editor);
    await userEvent.keyboard("{End}{Enter}");
    await dialog.getByRole("button", { name: /Claude.*Connected.*Continue/ }).click();
    await vi.waitFor(() => expect(chat.launched).toHaveLength(1));
    expect(chat.launched[0]).toMatchObject({
      text: "Keep me",
      modelSelection: { instanceId: "claudeAgent", model: "claude-opus-5-5" },
    });
    setFakeProviders([CODEX_PROVIDER, CLAUDE_PROVIDER], instances);
    await expect.element(dialog).not.toBeInTheDocument();
    expect(chat.launched).toHaveLength(1);
  },
);

it("a background action opens the same modal with its context and resumes once AI is connected", async () => {
  using _drafts = isolateDrafts();
  await using _chat = await openDraft("background", []);
  const resume = vi.fn();
  requestConnectAi({ context: "Connect AI to finish installing Inbox", onConnected: resume });

  const dialog = page.getByRole("dialog", { name: "Connect AI" });
  await expect.element(dialog.getByText("Connect AI to finish installing Inbox")).toBeVisible();
  await expect.element(dialog.getByText("ChatGPT", { exact: true })).toBeVisible();
  await expect.element(dialog.getByText("Claude", { exact: true })).toBeVisible();
  expect(resume).not.toHaveBeenCalled();
  setFakeProviders([CODEX_PROVIDER], instances);
  await dialog.getByRole("button", { name: /ChatGPT.*Connected.*Continue/ }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(resume).toHaveBeenCalledExactlyOnceWith("chatgpt", {
    instanceId: "codex",
    model: "gpt-6.2-sol",
  });
});

it("renders the first assistant answer exactly once after ChatGPT connects with stubbed auth", async () => {
  using _drafts = isolateDrafts();
  const providers = [signedOutPi];
  using _environment = installFakeEnvironment([], { providers });
  setFakeProviders(providers, instances);
  const runId = RunId.make("first-answer-run-1");
  const launched: Array<{
    readonly threadId: ThreadId;
    readonly modelSelection: ModelSelection;
    readonly text: string;
  }> = [];
  using _launches = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    (input: {
      readonly threadId: ThreadId;
      readonly modelSelection: ModelSelection;
      readonly initialMessage?: { readonly messageId: MessageId; readonly text: string };
    }) => {
      const text = input.initialMessage?.text ?? "";
      const userMessageId = input.initialMessage?.messageId ?? MessageId.make("first-user-1");
      launched.push({ threadId: input.threadId, modelSelection: input.modelSelection, text });
      return Effect.succeed(
        launchFakeThread({
          id: input.threadId,
          title: text,
          modelSelection: input.modelSelection,
          runs: [
            {
              ...runningRun(input.threadId, runId, 1, userMessageId),
              providerInstanceId: input.modelSelection.instanceId,
              modelSelection: input.modelSelection,
            },
          ],
          items: [userItem(input.threadId, runId, userMessageId, 0, text)],
        }),
      );
    },
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("connect-ai-first-answer");
  const threadId = ThreadId.make("connect-ai-thread-first-answer");
  const drafts = useComposerDraftStore.getState();
  drafts.setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
    threadId,
  });
  drafts.setModelSelection(draftId, SEEDED_PI.modelSelection, {});
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });

  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));

  setFakeProviders([signedOutPi, CODEX_PROVIDER], instances);
  await vi.waitFor(() => expect(pickerLabel()).toBe("6.2 Sol"));
  await userEvent.click(editor);
  await userEvent.keyboard("Say hello once{Enter}");

  await vi.waitFor(() => expect(launched).toHaveLength(1));
  expect(launched[0]).toMatchObject({
    threadId,
    text: "Say hello once",
    modelSelection: { instanceId: "codex", model: "gpt-6.2-sol" },
  });
  await vi.waitFor(() => expect(isThreadSubscribed(threadId)).toBe(true));
  await emitThreadEvent(threadId, {
    type: "turn-item.updated",
    payload: assistantItem(
      threadId,
      runId,
      "first-assistant-1",
      1,
      "Stubbed ChatGPT first answer.",
    ),
  });
  await expect.element(page.getByText("Stubbed ChatGPT first answer.")).toBeVisible();
  // A subsequent provider refresh must not re-send or duplicate the first answer.
  setFakeProviders([signedOutPi, CODEX_PROVIDER], instances);
  expect(launched).toHaveLength(1);
  expect(document.body.textContent?.split("Stubbed ChatGPT first answer.").length).toBe(2);
});

it("routes a new chat to authenticated Claude instead of unauthenticated managed Codex", async () => {
  using _drafts = isolateDrafts();
  const signedOutCodex = {
    ...CODEX_PROVIDER,
    status: "warning",
    auth: { status: "unauthenticated", type: "chatgpt" },
  };
  const codexAndClaudeInstances = {
    codex: { driver: "codex", enabled: true, config: { setupMode: "managed" } },
    claudeAgent: { driver: "claudeAgent", enabled: true },
  } as never;

  await using chat = await openDraft("claude-over-signed-out-codex", [
    signedOutCodex,
    CLAUDE_PROVIDER,
  ]);
  setFakeProviders([signedOutCodex, CLAUDE_PROVIDER], codexAndClaudeInstances);

  await vi.waitFor(() => expect(pickerLabel()).toContain("Opus"));
  await userEvent.click(chat.editor);
  await userEvent.keyboard("Hi{Enter}");

  await vi.waitFor(() => expect(chat.launched).toHaveLength(1));
  expect(chat.launched[0]).toMatchObject({
    text: "Hi",
    modelSelection: { instanceId: "claudeAgent", model: "claude-opus-5-5" },
  });
});

it("dismisses Connect AI immediately when Continue is clicked on You're all set after connecting Claude", async () => {
  using _drafts = isolateDrafts();
  const signedOutClaude = {
    ...CLAUDE_PROVIDER,
    status: "warning",
    auth: { status: "unauthenticated" },
    setup: { canAuthenticate: true, canInstall: false },
  };
  const authInstances = {
    claudeAgent: { driver: "claudeAgent", enabled: true },
  } as never;
  await using _chat = await openDraft("claude-all-set-continue", []);
  using _startAuth = answerRpc(WS_METHODS.providerAuthStart, () =>
    Effect.succeed({
      instanceId: "claudeAgent",
      flowId: "claude-flow-1",
      phase: "waiting",
      authorizationUrl: null,
      expiresAt: null,
      message: null,
      interaction: null,
      credentialOwner: "provider",
    }),
  );

  await page.getByRole("button", { name: "Connect AI" }).click();
  const dialog = page.getByRole("dialog", { name: "Connect AI" });
  setFakeProviders([signedOutClaude], authInstances);
  await dialog.getByRole("button", { name: /^Claude Use your/ }).click();
  await expect.element(dialog.getByRole("heading", { name: "Sign in with Claude" })).toBeVisible();

  setFakeProviders(
    [
      {
        ...CLAUDE_PROVIDER,
        auth: { status: "authenticated", email: "bhargavi@builder.io" },
      },
    ],
    authInstances,
  );
  await expect.element(dialog.getByRole("heading", { name: "You're all set" })).toBeVisible();
  await expect.element(dialog.getByText("Signed in as bhargavi@builder.io.")).toBeVisible();
  await dialog.getByRole("button", { name: "Continue", exact: true }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await vi.waitFor(() => expect(pickerLabel()).toContain("Opus"));
});
