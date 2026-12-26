import { scopeThreadRef, scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts/settings";
import { createModelSelection } from "@t3tools/shared/model";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const mocks = vi.hoisted(() => ({
  setModelSelection: null as ((value: unknown) => Promise<AtomCommandResult<void, unknown>>) | null,
}));

vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() => (value: unknown) => mocks.setModelSelection?.(value)) as never,
}));

vi.mock(import("../../state/threads"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentThreadShells: {
      ...actual.environmentThreadShells,
      threadShellAtom: ((ref: { threadId: string }) => shellAtom(ref.threadId)) as never,
    },
  };
});

import { render } from "../../../test/render";
import { NO_PROVIDER_MODEL_SELECTION } from "../../providerInstances";
import { readPickedChatModel, registerChatPicker, chatWriterInput } from "./pickedChatModel";
import {
  DraftId,
  composerTargetKey,
  queuedRunEditDraftId,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { AppAtomRegistryProvider, appAtomRegistry } from "../../rpc/atomRegistry";
import { useComposerSelection } from "./useComposerSelection";

// Kept alive so a shell set before the hook mounts is still there when it saves a pick.
const shellAtom = Atom.family((_threadId: string) => Atom.make<unknown>(null).pipe(Atom.keepAlive));

function setup() {
  const setModelSelection = vi.fn<(value: unknown) => Promise<AtomCommandResult<void, unknown>>>();
  mocks.setModelSelection = setModelSelection;
  return { setModelSelection };
}

const environmentId = EnvironmentId.make("environment-local");
const cursor = ProviderInstanceId.make("cursor");
const stored = createModelSelection(cursor, "claude-opus-5-5", [{ id: "effort", value: "medium" }]);

const providers: ReadonlyArray<ServerProvider> = [
  {
    instanceId: cursor,
    driver: ProviderDriverKind.make("cursor"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [{ slug: "auto-smart", name: "Auto", isCustom: false, capabilities: {} }],
    slashCommands: [],
    skills: [],
  },
];

// The hook reads only the thread's identity and stored selection.
function cursorThread(id: string) {
  return { environmentId, id: ThreadId.make(id), modelSelection: stored } as EnvironmentThreadShell;
}

function Picker(props: {
  thread: EnvironmentThreadShell;
  runtime: Parameters<typeof useComposerSelection>[0]["activeRuntime"];
  model?: string;
  settings?: UnifiedSettings;
  providers?: ReadonlyArray<ServerProvider>;
  draftTarget?: Parameters<typeof useComposerSelection>[0]["composerDraftTarget"];
}) {
  const { onProviderModelSelectStable } = useComposerSelection({
    environmentId,
    composerDraftTarget: props.draftTarget ?? scopeThreadRef(environmentId, props.thread.id),
    draftThread: null,
    activeThread: props.thread,
    activeRuntime: props.runtime,
    activeProjectSettings: { settings: { newWorktreesStartFromOrigin: false } },
    settings: props.settings ?? DEFAULT_UNIFIED_SETTINGS,
    providerStatuses: props.providers ?? providers,
    lockedProvider: null,
    supportsProviderSwitchingViaHandoff: true,
    multipleModelSelections: null,
    runtimeMode: "full-access",
    isLocalDraftThread: false,
    canOverrideServerThreadEnvMode: false,
    setPendingServerThreadEnvModeEntry: () => {},
    setPendingServerThreadStartFromOriginByThreadId: () => {},
    scheduleComposerFocus: () => {},
  });
  return (
    <button
      type="button"
      onClick={() =>
        onProviderModelSelectStable(
          props.thread.modelSelection.instanceId,
          props.model ?? stored.model,
        )
      }
    >
      Pick the model
    </button>
  );
}

it("keeps unavailable or incomplete draft models out of handwritten commits", () => {
  const draftId = DraftId.make("loading");
  const target = scopeThreadRef(environmentId, ThreadId.make("draft-loading"));
  const store = useComposerDraftStore.getState();
  store.setProjectDraftThreadId(
    scopeProjectRef(environmentId, ProjectId.make("project")),
    draftId,
    {
      threadId: target.threadId,
    },
  );
  const context = {
    selectedModelSelection: stored,
    providerAvailable: false,
    multipleModelSelections: null,
  };
  const unregister = registerChatPicker(composerTargetKey(draftId), {
    current: { getSendContext: () => context },
  });
  try {
    expect.soft(chatWriterInput(target).pickedModelSelection).toBeNull();
    context.providerAvailable = true;
    for (const selection of [
      { instanceId: ProviderInstanceId.make("antigravity"), model: "" },
      { ...NO_PROVIDER_MODEL_SELECTION, model: "default" },
      NO_PROVIDER_MODEL_SELECTION,
    ]) {
      context.selectedModelSelection = selection;
      expect.soft(chatWriterInput(target).pickedModelSelection).toBeNull();
    }
    context.selectedModelSelection = stored;
    expect(chatWriterInput(target).pickedModelSelection).toEqual(stored);
  } finally {
    unregister();
    store.clearDraftThread(draftId);
  }
});

it("never sends the saved model during or after a failed picker save", async () => {
  const { setModelSelection } = setup();
  const pending = Promise.withResolvers<AtomCommandResult<void, unknown>>();
  setModelSelection.mockReturnValue(pending.promise);
  const thread = cursorThread("thread-pick");
  appAtomRegistry.set(shellAtom(thread.id), thread);
  const target = scopeThreadRef(environmentId, thread.id);
  const key = composerTargetKey(target);
  const next = createModelSelection(cursor, "auto-smart");
  const local = createModelSelection(ProviderInstanceId.make("opencode"), "lab/local");
  const context = {
    selectedModelSelection: stored,
    providerAvailable: true,
    multipleModelSelections: null as readonly (typeof stored)[] | null,
  };
  const ref = { current: { getSendContext: () => context } };
  const unregister = registerChatPicker(key, ref);
  try {
    await using _screen = await render(
      <AppAtomRegistryProvider>
        <Picker thread={thread} runtime={null} model={next.model} />
      </AppAtomRegistryProvider>,
    );
    context.providerAvailable = false;
    expect(readPickedChatModel(target, ref)).toBeNull();
    expect(chatWriterInput(target)).toEqual({ threadId: target.threadId });
    context.providerAvailable = true;
    expect(readPickedChatModel(target)).toEqual(stored);
    await page.getByRole("button", { name: "Pick the model" }).click();
    expect(setModelSelection).toHaveBeenCalledTimes(1);
    expect(readPickedChatModel(target)).toBeNull();
    context.selectedModelSelection = next;
    expect(readPickedChatModel(target)).toEqual(next);
    pending.resolve(AsyncResult.failure(Cause.fail(new Error("offline"))));
    await pending.promise;
    expect(chatWriterInput(target).pickedModelSelection).toEqual(next);
    context.multipleModelSelections = [stored, next];
    expect(readPickedChatModel(target)).toBeNull();
    context.multipleModelSelections = null;
    context.providerAvailable = false;
    expect(readPickedChatModel(target, ref)).toBeNull();
    expect(chatWriterInput(target).pickedModelSelection).toBeNull();
    context.providerAvailable = true;
    useComposerDraftStore.getState().setModelSelection(target, local, { explicit: true });
    expect(readPickedChatModel(target, ref)).toBeNull();
    context.selectedModelSelection = local;
    expect(chatWriterInput(target).pickedModelSelection).toEqual(local);
    const other = { ...context };
    const second = { current: { getSendContext: () => other } };
    expect(readPickedChatModel(target, second)).toBeNull();
    using _second = { [Symbol.dispose]: registerChatPicker(key, second) };
    expect(readPickedChatModel(target)).toEqual(local);
    expect(chatWriterInput(target).pickedModelSelection).toEqual(local);
    other.selectedModelSelection = stored;
    expect(readPickedChatModel(target)).toBeNull();
    expect(readPickedChatModel(target, ref)).toEqual(local);
  } finally {
    unregister();
  }
  expect(chatWriterInput(target).pickedModelSelection).toEqual(local);
});

it("saves a re-picked model again when its first save failed", async () => {
  const { setModelSelection } = setup();
  setModelSelection
    .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("offline"))))
    .mockResolvedValue(AsyncResult.success(undefined));
  const thread = cursorThread("thread-cursor-retry");
  appAtomRegistry.set(shellAtom(thread.id), thread);
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <Picker thread={thread} runtime={null} model="auto-smart" />
    </AppAtomRegistryProvider>,
  );
  const pick = page.getByRole("button", { name: "Pick the model" });
  await pick.click();
  await vi.waitFor(() => expect(setModelSelection).toHaveBeenCalledTimes(1));
  await pick.click();

  const autoSave = expect.objectContaining({
    input: {
      threadId: thread.id,
      modelSelection: expect.objectContaining({ instanceId: cursor, model: "auto-smart" }),
    },
  });
  await vi.waitFor(() => expect(setModelSelection.mock.calls).toEqual([[autoSave], [autoSave]]));
});

it("keeps a queued edit's model pick in its own draft", async () => {
  const { setModelSelection } = setup();
  const thread = cursorThread("thread-queued-edit");
  const threadRef = scopeThreadRef(environmentId, thread.id);
  const draftTarget = queuedRunEditDraftId(threadRef, RunId.make("queued-run"));
  await using _screen = await render(
    <Picker thread={thread} runtime={null} model="auto-smart" draftTarget={draftTarget} />,
  );
  await page.getByRole("button", { name: "Pick the model" }).click();
  const store = useComposerDraftStore.getState();
  expect(store.getComposerDraft(draftTarget)?.modelSelectionByProvider[cursor]?.model).toBe(
    "auto-smart",
  );
  expect(store.getComposerDraft(threadRef)).toBeNull();
  expect(setModelSelection).not.toHaveBeenCalled();
});

it("keeps a started thread's hidden model when its checked row is picked again", async () => {
  const { setModelSelection } = setup();
  setModelSelection.mockResolvedValue(AsyncResult.success(undefined));
  const codex = ProviderInstanceId.make("codex");
  const sol = createModelSelection(codex, "gpt-6.1-sol", [{ id: "effort", value: "xhigh" }]);
  const thread = {
    environmentId,
    id: ThreadId.make("thread-hidden-model"),
    modelSelection: sol,
  } as EnvironmentThreadShell;
  const codexProviders: ReadonlyArray<ServerProvider> = [
    {
      ...providers[0]!,
      instanceId: codex,
      driver: ProviderDriverKind.make("codex"),
      models: [
        { slug: "gpt-6.1-sol", name: "Sol", isCustom: false, capabilities: {} },
        { slug: "gpt-6-astra", name: "Astra", isCustom: false, isDefault: true, capabilities: {} },
      ],
    },
  ];
  const settings: UnifiedSettings = {
    ...DEFAULT_UNIFIED_SETTINGS,
    providerModelPreferences: { [codex]: { hiddenModels: ["gpt-6.1-sol"], modelOrder: [] } },
  };
  appAtomRegistry.set(shellAtom(thread.id), thread);
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <Picker
        thread={thread}
        runtime={null}
        model="gpt-6.1-sol"
        settings={settings}
        providers={codexProviders}
      />
    </AppAtomRegistryProvider>,
  );
  await page.getByRole("button", { name: "Pick the model" }).click();

  const draft = useComposerDraftStore
    .getState()
    .getComposerDraft(scopeThreadRef(environmentId, thread.id));
  expect(draft?.modelSelectionByProvider[codex]?.model).not.toBe("gpt-6-astra");
  for (const [call] of setModelSelection.mock.calls) {
    expect(call).not.toMatchObject({ input: { modelSelection: { model: "gpt-6-astra" } } });
  }
});
