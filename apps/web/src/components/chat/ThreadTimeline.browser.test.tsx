import { createRef, type ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { EnvironmentId, MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";
import { modContext } from "~/lib/appViewContext";
import { environmentThreadDetails } from "~/state/threads";
import { render } from "../../../test/render";
import { rememberNativeInstall } from "../launcher/library";
import { forgetSavedInstall, writeSavedInstall } from "../launcher/savedInstalls";
import { ThreadTimeline } from "./ThreadTimeline";
import "~/index.css";

const sentence =
  "The model opencode/beam-free isn't available. Choose another model and try again.";
const environmentId = EnvironmentId.make("environment-local");
const at = DateTime.makeUnsafe("2026-11-13T00:00:00Z");

function failedRun(id: string, context?: object) {
  const runId = RunId.make(id);
  const shared = {
    threadId: ThreadId.make("get"),
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 0,
    title: null,
    startedAt: at,
    completedAt: at,
    updatedAt: at,
  };
  return [
    {
      ...shared,
      id: id + "-sent",
      type: "user_message",
      status: "completed",
      messageId: id,
      text: "Install",
      context,
    },
    {
      ...shared,
      id: id + "-error",
      type: "error",
      status: "failed",
      title: "Provider error",
      failure: {
        class: "provider_error",
        code: "model_unavailable",
        message: sentence,
        retryable: null,
      },
    },
  ].map((item) => ({ visibility: "local", item }));
}

const props = (runs: string[]): ComponentProps<typeof ThreadTimeline> => {
  const runId = RunId.make(runs.at(-1)!);
  return {
    installRuns: runs.map((run) => RunId.make(run)),
    threadDetailRef: { environmentId, threadId: ThreadId.make("get") },
    entriesInput: { optimisticMessages: [] },
    draftEntries: null,
    activeThreadKey: "environment-local:get",
    syncing: false,
    detailLoading: false,
    isWorking: false,
    canOperateThread: true,
    listRef: createRef(),
    latestRun: { runId, status: "failed", startedAt: null, completedAt: null, turnEnded: true },
    turnDiffSummaries: [],
    routeThreadKey: "environment-local:get",
    onOpenThread: () => {},
    supportsConversationRollback: false,
    onRevertToTurnCount: () => {},
    isRevertingCheckpoint: false,
    onImageExpand: () => {},
    activeThreadEnvironmentId: environmentId,
    markdownCwd: undefined,
    resolvedTheme: "light",
    timestampFormat: "locale",
    workspaceRoot: undefined,
    runs: [],
    anchorMessageId: null,
    onAnchorReady: () => {},
    onAnchorSizeChanged: () => {},
    contentInsetEndAdjustment: 0,
    onIsAtEndChange: () => {},
    liveFollowEnabled: true,
    emptyPlaceholderInset: 0,
  };
};

it("says once why a Store Get ended when every model was refused before any answer", async () => {
  const runs = ["first", "second", "third"];
  using _items = vi
    .spyOn(environmentThreadDetails, "timelineVisibleTurnItemsAtom")
    .mockReturnValue(Atom.make(runs.flatMap((run) => failedRun(run))) as never);
  const container = document.createElement("div");
  container.style.height = "600px";
  await using screen = await render(<ThreadTimeline {...props(runs)} />, { container });
  await expect.element(screen.getByText(sentence)).toBeVisible();
  expect(screen.getByText(sentence).elements()).toHaveLength(1);
});

it("does not bring back the error of an app that a later start finds installed", async () => {
  const get = (app: string) => ({
    version: 1,
    records: [modContext(app, "", app, "agent_native_app_get")],
  });
  rememberNativeInstall("opendaw", "1.0");
  const container = document.createElement("div");
  container.style.height = "600px";
  for (const [app, shown] of [
    ["opendaw", 0],
    ["figcraft", 1],
  ] as const) {
    using _items = vi
      .spyOn(environmentThreadDetails, "timelineVisibleTurnItemsAtom")
      .mockReturnValue(Atom.make(failedRun("only", get(app))) as never);
    await using screen = await render(
      <ThreadTimeline {...props(["only"])} activeThreadKey={"environment-local:" + app} />,
      { container },
    );
    await expect.poll(() => screen.getByText(sentence).elements().length).toBe(shown);
  }
});

it("says in the chat which model a Get went on with", async () => {
  const container = document.createElement("div");
  container.style.height = "600px";
  const createdAt = "2026-11-13T00:00:00Z";
  const record = modContext("Notes", "", "opendaw", "app_install_mod", undefined, ["notes"], {
    from: "Beam Free",
    to: "Big Pickle",
  });
  await using screen = await render(
    <ThreadTimeline
      {...props(["retry"])}
      draftEntries={[
        {
          id: "retry",
          kind: "message",
          createdAt,
          message: {
            id: MessageId.make("retry"),
            role: "user",
            runId: RunId.make("retry"),
            text: "Continue setup",
            context: { version: 1, records: [record] },
            streaming: false,
            createdAt,
            updatedAt: createdAt,
          },
        },
      ]}
    />,
    { container },
  );
  await expect
    .element(screen.getByText("Beam Free isn’t available, so Get is using Big Pickle."))
    .toBeVisible();
});

it("shows a refused Get's error as soon as its saved install ends", async () => {
  const saved = {
    id: "refused",
    environmentId,
    threadId: ThreadId.make("get"),
    appId: "figcraft",
    name: "FigCraft",
    messageId: MessageId.make("refused"),
    createdAt: 0,
    resumes: 1,
  };
  writeSavedInstall(saved);
  using _saved = { [Symbol.dispose]: () => forgetSavedInstall(saved.id) };
  using _items = vi
    .spyOn(environmentThreadDetails, "timelineVisibleTurnItemsAtom")
    .mockReturnValue(Atom.make(failedRun("refused")) as never);
  const container = document.createElement("div");
  container.style.height = "600px";
  await using screen = await render(
    <ThreadTimeline {...props(["refused"])} activeThreadKey="environment-local:refused" />,
    { container },
  );
  await expect.element(screen.getByText("Install", { exact: true }).first()).toBeVisible();
  expect(screen.getByText(sentence).elements()).toHaveLength(0);
  writeSavedInstall({ ...saved, ended: "expired" });
  await expect.element(screen.getByText(sentence)).toBeVisible();
});
