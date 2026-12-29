import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  startedTurn: null as ReturnType<typeof deferred<unknown>> | null,
}));

vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() => async (value: { readonly input: unknown }) => {
    state.startedTurn?.resolve(value.input);
    return AsyncResult.success(undefined);
  }) as never,
}));

import { closeConnectAi, completeConnectAi, readConnectAi } from "../../lib/connectAi";
import { render } from "../../../test/render";
import type { ComposerHandleRef } from "../../composerHandleContext";
import { ThreadErrorBanner } from "./ThreadErrorBanner";
import { useComposerResume } from "./useComposerResume";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function setup() {
  const startedTurn = deferred<unknown>();
  state.startedTurn = startedTurn;
  return { startedTurn };
}

const threadA = ThreadId.make("thread:a");
const threadAModel = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" };
const threadBModel = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-opus" };

function composerShowing(selectedModelSelection: typeof threadAModel) {
  return { getSendContext: () => ({ selectedModelSelection }) } as never;
}

function ResumeButton(props: {
  readonly reconnect?: boolean;
  readonly build?: Parameters<typeof useComposerResume>[0]["build"];
  readonly composerRef: ComposerHandleRef;
  readonly persistSettings: () => Promise<AtomCommandResult<void, unknown>>;
}) {
  const { onResume } = useComposerResume({
    environmentId: EnvironmentId.make("environment:test"),
    routeThreadKey: "environment:test:thread:a",
    currentRouteThreadKeyRef: { current: "environment:test:thread:a" },
    activeThread: { id: threadA, interactionMode: "plan" } as never,
    reconnect: props.reconnect
      ? { plan: "chatgpt", instanceId: threadAModel.instanceId }
      : undefined,
    build: props.build,
    transportRetry: !props.build && !props.reconnect,
    resumableRunId: props.build ? null : RunId.make("run:disconnected"),
    canResume: true,
    isSendBusy: false,
    isRevertingCheckpoint: false,
    threadDetailLoading: false,
    activeEnvironmentUnavailable: false,
    runtimeMode: "full-access",
    localCheckoutBranchMismatch: null,
    composerRef: props.composerRef,
    persistThreadSettingsForNextTurn: props.persistSettings,
    clearUsageLimitsFor: () => undefined,
    scrollToEnd: () => undefined,
    setThreadError: () => undefined,
  });
  if (props.reconnect)
    return <ThreadErrorBanner error="invalid_grant" errorCode="api_error_401" onRetry={onResume} />;
  return (
    <button type="button" onClick={() => void onResume()}>
      Resume
    </button>
  );
}

it("resumes the waiting run once after reconnect and forgets a dismissed attempt", async () => {
  const { startedTurn } = setup();
  const persistSettings = vi.fn(async () => AsyncResult.success(undefined));
  await using screen = await render(
    <ResumeButton
      reconnect
      composerRef={{ current: composerShowing(threadAModel) }}
      persistSettings={persistSettings}
    />,
  );
  await expect.element(screen.getByText("Sign in again")).toBeVisible();
  const button = screen.getByRole("button", { name: "Reconnect" });
  await button.click();
  const dismissed = readConnectAi();
  closeConnectAi();
  await button.click();
  const current = readConnectAi();
  completeConnectAi("chatgpt", threadAModel, dismissed);
  expect(persistSettings).not.toHaveBeenCalled();
  completeConnectAi("chatgpt", null, current, threadAModel.instanceId);
  completeConnectAi("chatgpt", threadAModel, current);
  expect(await startedTurn.promise).toMatchObject({
    threadId: threadA,
    manualContinuationOfRunId: "run:disconnected",
    modelSelection: threadAModel,
  });
  expect(persistSettings).toHaveBeenCalledTimes(1);
});

it("continues on the resumed thread's model after the composer moves to another thread", async () => {
  const { startedTurn } = setup();
  const settingsPersisted = deferred<AtomCommandResult<void, unknown>>();
  // ChatView keeps one composer across thread routes, so its ref follows navigation.
  const composerRef: ComposerHandleRef = { current: composerShowing(threadAModel) };
  const persistSettings = vi.fn(() => settingsPersisted.promise);
  await using screen = await render(
    <ResumeButton composerRef={composerRef} persistSettings={persistSettings} />,
  );

  await screen.getByRole("button", { name: "Resume" }).click();
  composerRef.current = composerShowing(threadBModel);
  settingsPersisted.resolve(AsyncResult.success(undefined));

  expect(await startedTurn.promise).toMatchObject({
    threadId: threadA,
    manualContinuationOfRunId: "run:disconnected",
    modelSelection: threadAModel,
    interactionMode: "plan",
  });
  await screen.getByRole("button", { name: "Resume" }).click();
  expect(persistSettings).toHaveBeenCalledTimes(1);
});

it.each([true, false])(
  "uses the selected AI for a held build and after Stop (Connect AI: %s)",
  async (connect) => {
    const { startedTurn } = setup();
    const composerRef: ComposerHandleRef = {
      current: composerShowing(connect ? threadAModel : threadBModel),
    };
    const held = RunId.make("held");
    await using screen = await render(
      <ResumeButton
        composerRef={composerRef}
        persistSettings={async () => AsyncResult.success(undefined)}
        build={{
          held,
          expectedRun: null,
          connect: connect
            ? async () => {
                composerRef.current = composerShowing(threadBModel);
                return true;
              }
            : undefined,
        }}
      />,
    );
    await screen.getByRole("button", { name: "Resume" }).click();
    expect(await startedTurn.promise).toEqual({
      threadId: threadA,
      runId: held,
      modelSelection: threadBModel,
    });
    const stopped = setup();
    await screen.rerender(
      <ResumeButton
        composerRef={composerRef}
        persistSettings={async () => AsyncResult.success(undefined)}
        build={{ held: undefined, expectedRun: held, connect: undefined }}
      />,
    );
    await screen.getByRole("button", { name: "Resume" }).click();
    expect(await stopped.startedTurn.promise).toMatchObject({
      threadId: threadA,
      expectedStoppedRunId: held,
      modelSelection: threadBModel,
    });
  },
);
