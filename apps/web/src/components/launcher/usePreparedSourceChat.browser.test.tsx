import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { createRef, useImperativeHandle } from "react";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { DraftId, useComposerDraftStore, readComposerDraftPrompt } from "~/composerDraftStore";
import {
  activeEditorChat,
  activeCraftChat,
  activeSourceChat,
  setEditor,
  showModListing,
  useLibrary,
} from "./library";
import { editorFeatureTarget, startEditorFeature } from "./editorFeatureRequest";
import { preparedSourceCheckout, preparedSourceWorkspace, sourceBaseline } from "./sourceTurn";
import { useAdaptationHost } from "./useAdaptationHost";
import { usePreparedSourceChat } from "./useSourceChat";

const source = vi.hoisted(() => vi.fn());
vi.mock("./sourceClient", () => ({
  source,
  hasT3: true,
  hasSource: true,
}));
vi.mock("./useAdaptationHost", () => ({ useAdaptationHost: vi.fn() }));
const shell = vi.hoisted(() => vi.fn());
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  readThreadShell: shell,
}));

const environmentId = EnvironmentId.make("local");
const projectId = ProjectId.make("project");
const ref = { environmentId, threadId: ThreadId.make("original") };
const modelSelection = { instanceId: ProviderInstanceId.make("connected"), model: "current" };
const request = {
  appId: "figcraft",
  title: "FigCraft",
  workspace: "/tmp/managed/figcraft",
  prompt: "Add a new tool",
  ref,
  modelSelection,
  runtimeMode: "approval-required" as const,
  isCurrent: () => true,
};

function fixture(draft: boolean, provider = "codex") {
  source.mockReset().mockResolvedValue({ draftDigest: "" });
  const driver = ProviderDriverKind.make(provider);
  const account = {
    instanceId: modelSelection.instanceId,
    driver,
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated", profileId: "original" },
    models: [{ slug: modelSelection.model, name: "Current", isCustom: false, capabilities: null }],
  };
  const config = {
    providers: [account],
    settings: {
      providerInstances: { connected: { driver, enabled: true, config: {} } },
      projectSettingsOverrides: {},
    },
  };
  type Start = ReturnType<typeof useAdaptationHost>["start"];
  const start = vi.fn(async (_request: Parameters<Start>[0]) => ({ _tag: "Success" }));
  const currentConfig = vi.fn(() => config);
  vi.mocked(useAdaptationHost).mockReturnValue({
    localId: environmentId,
    local: { ready: true },
    config,
    currentConfig,
    start,
  } as unknown as ReturnType<typeof useAdaptationHost>);
  shell.mockReturnValue(draft ? null : { projectId, interactionMode: "default" });
  const chat = createRef<ReturnType<typeof usePreparedSourceChat>>();
  function Prepared() {
    const send = usePreparedSourceChat();
    useImperativeHandle(chat, () => send, [send]);
    return null;
  }
  setEditor(request.appId);
  const drafts = useComposerDraftStore.getState();
  const draftId = DraftId.make("draft-original");
  if (draft)
    drafts.setProjectDraftThreadId({ environmentId, projectId }, draftId, {
      threadId: ref.threadId,
    });
  const target = draft ? draftId : ref;
  drafts.setPrompt(target, "unfinished note");
  return {
    chat,
    start,
    currentConfig,
    config,
    target,
    account,
    element: (
      <GTProvider translations={{ en: {} }} locale="en">
        <Prepared />
      </GTProvider>
    ),
    [Symbol.dispose]() {
      setEditor(null);
      drafts.clearDraftThread(target);
      drafts.setPrompt(ref, "");
    },
  };
}

it.each([true, false])(
  "uses the existing ID, selection and permissions without consuming composer text (draft=%s)",
  async (draft) => {
    using f = fixture(draft);
    await using screen = await render(f.element);
    const send = f.chat.current!;
    const first = send(request);
    await expect(send(request)).rejects.toThrow("already starting");
    expect(await first).toEqual(ref);
    expect(f.start).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        environmentId,
        input: expect.objectContaining({
          threadId: ref.threadId,
          modelSelection,
          runtimeMode: "approval-required",
          message: expect.objectContaining({
            text: expect.stringContaining(request.prompt),
            context: expect.objectContaining({
              appChat: true,
              records: [
                expect.objectContaining({
                  payload: expect.objectContaining({
                    note: expect.stringContaining(request.workspace),
                  }),
                }),
              ],
            }),
          }),
          ...(draft
            ? {
                titleSeed: request.title,
                bootstrap: {
                  createThread: expect.objectContaining({ projectId, title: request.title }),
                },
              }
            : {}),
        }),
      }),
    );
    if (!draft)
      expect(f.start.mock.calls[0]).not.toMatchObject([
        { input: { bootstrap: expect.anything() } },
      ]);
    expect(screen.router?.state.location.pathname).toBe("/");
    expect(activeSourceChat(request.workspace)).toBeFalsy();
    expect(activeEditorChat()).toBe(request.appId);
    expect(activeCraftChat()).toMatchObject({ id: request.appId, source: false });
    expect(readComposerDraftPrompt(f.target)).toBe("unfinished note");
  },
);

it("keeps the publish request and screenshot refinement in the same app chat", async () => {
  using f = fixture(false);
  await using _screen = await render(f.element);
  setEditor("posthog", true);
  const workspace = "/tmp/managed/posthog";
  for (const [listing, prompt] of [
    ["create", "Publish this as a mod"],
    ["refine", "Use 🪶 and show the new buttons in the first screenshot."],
  ] as const) {
    await f.chat.current!({
      ...request,
      title: "PostHog",
      appId: "posthog",
      workspace,
      prompt,
      listing,
    });
    const { input } = f.start.mock.calls.at(-1)![0];
    expect(input.threadId).toBe(ref.threadId);
    expect(input.bootstrap).toBeUndefined();
    expect(input.message.text).toContain(prompt);
    expect(input.message.context).toMatchObject({
      records: [
        {
          payload: {
            appId: "posthog",
            note: expect.stringContaining(
              listing === "create" ? "just the saved change" : "Preserve the selected patch",
            ),
          },
        },
      ],
    });
    expect(input.message.context).toMatchObject({
      records: [
        {
          payload: {
            note: expect.stringContaining(
              "Do not change the app, commit, submit, upload or publish",
            ),
          },
        },
      ],
    });
    expect(input.message.context).toMatchObject({
      records: [
        {
          payload: {
            note: expect.stringContaining("representative screenshots with synthetic data"),
          },
        },
      ],
    });
    expect(input.message.context).toMatchObject({
      records: [
        {
          payload: {
            note: expect.stringContaining("no fake images"),
          },
        },
      ],
    });
    expect(input.message.context).toMatchObject({
      records: [{ payload: { note: expect.stringContaining(".agent-native-mod-guide.md") } }],
    });
    expect(JSON.stringify(input.message.context)).not.toContain("agent_native_apply_source");
    expect(preparedSourceWorkspace(input.message.messageId, "posthog")).toBe(workspace);
    expect(sourceBaseline(input.message.messageId, "posthog", workspace)?.listingRequested).toBe(
      true,
    );
  }
  expect(readComposerDraftPrompt(f.target)).toBe("unfinished note");
});

it("scopes a prepared T3 feature to one message in the original Auto chat", async () => {
  using f = fixture(false);
  await using _screen = await render(f.element);
  setEditor("t3", true);
  const workspace = "/tmp/managed/t3";
  expect(activeCraftChat()).toBeNull();
  await f.chat.current!({ ...request, appId: "t3", title: "T3", workspace, runtimeMode: "auto" });
  expect(f.start).toHaveBeenCalledOnce();
  const { input } = f.start.mock.calls[0]![0];
  expect(input).toMatchObject({ threadId: ref.threadId, modelSelection, runtimeMode: "auto" });
  expect(input.bootstrap).toBeUndefined();
  expect(input.message.context).toMatchObject({
    appChat: true,
    records: [{ payload: { appId: "t3", note: expect.stringContaining(workspace) } }],
  });
  expect(preparedSourceWorkspace(input.message.messageId, "t3")).toBe(workspace);
  expect(preparedSourceWorkspace(input.message.messageId, "figcraft")).toBeNull();
  expect(activeEditorChat()).toBe("t3");
  expect(activeSourceChat(workspace)).toBeNull();
  expect(readComposerDraftPrompt(f.target)).toBe("unfinished note");
});

it("keeps a scoped PhotoCraft customization and follow-up in the same Auto chat", async () => {
  using f = fixture(false, "claudeAgent");
  await using _screen = await render(f.element);
  setEditor("photocraft", true);
  const workspace = "/tmp/managed/photocraft";
  const prompt =
    "I meant PhotoCraft, not this app: give the comment box in PhotoCraft's Layer comments panel a thin accent-colored border. Change nothing else.";
  const followUp = "Make the border a little thicker.";
  const first = editorFeatureTarget("photocraft", prompt)!;
  expect(first.id).toBe("photocraft");
  source.mockResolvedValueOnce({ workspace });
  const target = { ...request, runtimeMode: "auto" as const };
  for (const text of [prompt, followUp]) {
    const previous = f.start.mock.calls.at(-1)?.[0].input.message.text;
    const feature = editorFeatureTarget(first.id, text, false, previous);
    expect(feature?.id).toBe(first.id);
    if (!feature) throw new Error("PhotoCraft was not selected");
    const result = await startEditorFeature(
      { ...target, appId: feature.id, title: feature.name, prompt: text },
      () => activeEditorChat() === "photocraft",
      f.chat.current!,
      preparedSourceCheckout(feature.id, ref.threadId) ?? undefined,
    );
    expect(result).toBe("started");
    expect(f.start.mock.calls.at(-1)?.[0].input).toMatchObject({
      threadId: ref.threadId,
      runtimeMode: "auto",
      modelSelection,
      message: {
        text: expect.stringContaining(text),
        context: { records: [{ payload: { appId: "photocraft", sourceEditor: "prepared" } }] },
      },
    });
  }
  expect(source.mock.calls.filter(([input]) => input.action === "editorPrepare")).toEqual([
    [{ action: "editorPrepare", id: "photocraft", authorized: true }],
  ]);
  const messageIds = f.start.mock.calls.map(([call]) => call.input.message.messageId);
  expect(new Set(messageIds).size).toBe(2);
  for (const id of messageIds) {
    expect(sourceBaseline(id, "photocraft", workspace)).toMatchObject({
      digest: "",
      thread: ref.threadId,
    });
  }
  expect(readComposerDraftPrompt(f.target)).toBe("unfinished note");
  expect(activeCraftChat()).toMatchObject({ id: "photocraft", source: false });
});

it("refuses stale routing and changed accounts, then skips focus if the user leaves during a send", async () => {
  using f = fixture(false);
  await using screen = await render(f.element);
  const send = f.chat.current!;
  await expect(send({ ...request, isCurrent: () => false })).rejects.toThrow("active chat changed");
  f.currentConfig.mockReturnValueOnce({
    ...f.config,
    providers: [{ ...f.account, auth: { ...f.account.auth, profileId: "other" } }],
  });
  await expect(send(request)).rejects.toThrow("connected model changed");
  expect(f.start).not.toHaveBeenCalled();
  f.start.mockImplementationOnce(async () => {
    setEditor("photocraft");
    return { _tag: "Success" };
  });
  const result = send(request);
  expect(await result).toEqual(ref);
  expect(f.start).toHaveBeenCalledOnce();
  expect(activeSourceChat(request.workspace)).toBeFalsy();
  expect(screen.router?.state.location.pathname).toBe("/");
});

it("refreshes the mod listing preview when re-validated with the same message id", async () => {
  setEditor("figcraft", true);
  function Probe() {
    const { proposalMessage, proposalWorkspace, proposalRevision } = useLibrary();
    return (
      <output data-testid="listing">
        {proposalMessage ?? ""}|{proposalWorkspace ?? ""}|{proposalRevision}
      </output>
    );
  }
  await using screen = await render(<Probe />);
  try {
    const listing = screen.getByTestId("listing");
    const initial = Number(listing.element().textContent?.split("|")[2]);
    showModListing("/tmp/managed/figcraft", "message:edit", "figcraft");
    await expect
      .element(listing)
      .toHaveTextContent(`message:edit|/tmp/managed/figcraft|${initial + 1}`);
    showModListing("/tmp/managed/figcraft", "message:edit", "figcraft");
    await expect
      .element(listing)
      .toHaveTextContent(`message:edit|/tmp/managed/figcraft|${initial + 2}`);
    showModListing("/tmp/managed/figcraft");
    await expect.element(listing).toHaveTextContent(`||${initial + 3}`);
  } finally {
    setEditor(null);
  }
});

it("keeps an explicitly opened source workspace attached after a follow-up", async () => {
  using f = fixture(false);
  await using _screen = await render(f.element);
  setEditor(request.appId, true, { source: request.workspace });
  await f.chat.current!(request);
  expect(activeSourceChat(request.workspace)).toBe(request.appId);
  expect(activeEditorChat()).toBeNull();
  expect(f.start).toHaveBeenCalledOnce();
});
