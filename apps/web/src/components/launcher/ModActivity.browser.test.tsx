import "../../../test/storeAgent";
import "~/index.css";
import { runAdvancedAction } from "./customModAdvanced";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { rememberThreadLayout } from "~/appChatStore";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { showThreadTab, threadSelection, useLauncherThreads } from "~/launcherThreadTabs";
import { projectUserMessageForProvider } from "@t3tools/shared/composerContextReferences";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";

import { createMemoryStorage } from "~/lib/storage";
import { act, fakeTimers, render, stubGlobal } from "../../../test/render";
import { modJobGateway } from "./modJobGateway";

const { navigate, createThread, sendTurn, toast, closeToast } = vi.hoisted(() => ({
  navigate: vi.fn(),
  toast: vi.fn(),
  closeToast: vi.fn(),
  createThread: vi.fn(),
  sendTurn: vi.fn(),
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useRouter: () => ({ navigate, state: { location: { pathname: "/" } } }),
}));
vi.mock("~/state/environments", async (original) => ({
  ...(await original<typeof import("~/state/environments")>()),
  readPrimaryEnvironmentId: () => "local",
}));
vi.mock("../ui/toast", async (original) => ({
  ...(await original<typeof import("../ui/toast")>()),
  toastManager: { add: toast, close: closeToast },
}));
vi.mock("./modJobGateway", () => ({
  modJobGateway: { createThread, sendTurn },
  resumeModJobs: vi.fn(),
}));
const repairShell = vi.hoisted(() => ({ hasPendingApprovals: false, hasPendingUserInput: false }));
vi.mock("~/state/entities", async (original) => {
  const actual = await original<typeof import("~/state/entities")>();
  return {
    ...actual,
    useQuietThreadShell: (ref: Parameters<typeof actual.useQuietThreadShell>[0]) => {
      const shell = actual.useQuietThreadShell(ref);
      return ref?.threadId === "code-repair" ? { ...repairShell } : shell;
    },
  };
});
const t3Chat = vi.hoisted(() => ({
  current: null as null | { ref: { environmentId: string; threadId: string } },
}));
vi.mock("./modAppChat", async (original) => {
  const actual = await original<typeof import("./modAppChat")>();
  return {
    ...actual,
    currentModAppChat: (app: string) =>
      app === "t3" && t3Chat.current ? t3Chat.current : actual.currentModAppChat(app as never),
  };
});
const confirmRollback = vi.hoisted(() => vi.fn());
vi.mock("~/confirmDialog", () => ({ requestConfirmDialog: confirmRollback }));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => vi.fn() }));
const source = vi.hoisted(() => vi.fn());
vi.mock("./sourceClient", async (original) => ({
  ...(await original<typeof import("./sourceClient")>()),
  hasSource: true,
  hasT3: true,
  source,
}));

it("opens a completed job after the first silent attempt had no model", async () => {
  createThread.mockClear();
  sendTurn.mockClear();
  toast.mockClear();
  // The activity store reads its persisted history at module initialization.
  using _storage = stubGlobal("localStorage", createMemoryStorage());
  const [{ ModNotifications }, { modJobStore }, { attachModJobChat }] = await Promise.all([
    import("./ModActivity"),
    import("./modJobs"),
    import("./modJobChat"),
  ]);
  const item = {
    id: "excalidraw:code",
    appId: "excalidraw",
    name: "Code window",
    installed: false,
    phase: "idle" as const,
  };
  const job = modJobStore.begin([item.id], [item])!;
  createThread.mockResolvedValueOnce(null);
  await attachModJobChat(modJobStore, job.id, modJobGateway);
  const dest = { environmentId: "synthetic", threadId: "new" };
  createThread.mockResolvedValueOnce(dest);
  await using _screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ModNotifications />
    </GTProvider>,
  );
  modJobStore.observe({
    busy: false,
    items: [{ ...item, phase: "failed", failure: { kind: "conflict" } }],
  });
  expect(modJobStore.get(job.id)?.chat).toBe("unavailable");
  const other = modJobStore.beginT3Update();
  modJobStore.finishT3Update("succeeded");
  // Only the failed job raises a toast with a chat. A finished, unasked install has none.
  expect(toast).toHaveBeenCalledOnce();
  expect(toast.mock.calls[0]![0].actionProps.children).toBe("Open chat");
  const open = toast.mock.calls[0]![0].actionProps.onClick as () => void;
  // The failure needs an agent, so its own conversation opens with one recovery turn.
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect(modJobStore.get(job.id)?.asked).toBe(true));
  open();
  await vi.waitFor(() =>
    expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ params: dest })),
  );
  expect(createThread).toHaveBeenCalledTimes(2);
  expect(sendTurn).toHaveBeenCalledOnce();
  expect(modJobStore.get(other.id)?.chat).toBe("pending");
  expect(modJobStore.get(job.id)).toMatchObject({
    status: "failed",
    chat: "ready",
    thread: dest,
    asked: true,
  });
});

it("offers help for a failed Get while another builds and follows Retry in the original chat", async () => {
  using _storage = stubGlobal("localStorage", createMemoryStorage());
  sendTurn.mockClear();
  const [{ ModChatStatus }, { modJobStore }, { attachModJobChat }] = await Promise.all([
    import("./ModActivity"),
    import("./modJobs"),
    import("./modJobChat"),
  ]);
  const inbox = {
    id: "t3:inbox",
    appId: "t3",
    name: "Inbox",
    installed: false,
    phase: "idle" as const,
  };
  const tools = {
    id: "figcraft:tools",
    appId: "figcraft",
    name: "Tools",
    installed: false,
    phase: "building" as const,
  };
  const first = modJobStore.begin([inbox.id], [inbox, tools])!;
  const second = modJobStore.begin([tools.id], [inbox, tools])!;
  const thread = { environmentId: "synthetic", threadId: "inbox" };
  createThread.mockResolvedValueOnce(thread);
  await attachModJobChat(modJobStore, first.id, modJobGateway);
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ModChatStatus {...thread} />
    </GTProvider>,
  );
  const help = screen.getByRole("button", { name: "Ask agent for help" });
  expect(help.query()).toBeNull();
  modJobStore.observe({
    busy: true,
    items: [
      {
        ...inbox,
        phase: "failed",
        error: "Your draft changed during installation. diff --git a/private b/private",
      },
      tools,
    ],
  });
  await expect.element(help).toBeVisible();
  expect(modJobStore.get(second.id)?.status).toBe("running");
  expect(sendTurn).not.toHaveBeenCalled();
  await help.click();
  await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
  const [destination, text, context] = vi.mocked(modJobGateway.sendTurn).mock.calls[0]!;
  expect(destination).toEqual(thread);
  expect(text).toContain("Mods · Inbox");
  expect(text).not.toContain(first.id);
  expect(text).not.toMatch(/diff --git|private|Tools|instructions/);
  const projected = projectUserMessageForProvider({ text, context });
  expect(projected).toContain(first.id);
  expect(projected).toContain(inbox.id);
  expect(projected).toContain("Your edits changed while this installed. Nothing was overwritten.");
  expect(projected).not.toContain(second.id);
  expect(projected).toContain("diff --git a/private b/private");
  expect(projected).not.toContain("Tools");
  expect(modJobStore.resume([inbox.id])?.id).toBe(first.id);
  expect(screen.getByText("Installing Inbox").query()).toBeNull();
  modJobStore.observe({ busy: true, items: [{ ...inbox, installed: true }, tools] });
  expect(screen.getByText("Installed Inbox").query()).toBeNull();
  expect(modJobStore.get(first.id)).toMatchObject({ status: "succeeded", thread });
  expect(modJobStore.get(second.id)?.status).toBe("running");
  expect(sendTurn).toHaveBeenCalledOnce();
  modJobStore.observe({ busy: false, items: [{ ...tools, phase: "installed", installed: true }] });
  expect(modJobStore.get(second.id)?.status).toBe("succeeded");
});

it("opens a failure toast in the collapsed app draft", async () => {
  vi.clearAllMocks();
  const { ModNotifications, ModChatStatus } = await import("./ModActivity");
  const { activeEditorChat, setEditor, toggleEditorChat } = await import("./library");
  const { currentModAppChat } = await import("./modAppChat");
  const { modJobStore } = await import("./modJobs");
  const ref = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("app-chat") };
  const draft = DraftId.make("unsent");
  const drafts = useComposerDraftStore.getState();
  drafts.setProjectDraftThreadId(
    { environmentId: ref.environmentId, projectId: ProjectId.make("scratch") },
    draft,
    { threadId: ref.threadId },
  );
  drafts.setPrompt(draft, "keep this prompt");
  const key = scopedThreadKey(ref);
  threadSelection.current = key;
  showThreadTab(key, "editor:excalidraw", false);
  setEditor("excalidraw", true);
  toggleEditorChat();
  try {
    const current = currentModAppChat("excalidraw");
    expect(current).toEqual({ ref, draftId: draft });
    expect(currentModAppChat("t3")).toBeNull();
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <ModNotifications />
        <ModChatStatus {...ref} />
      </GTProvider>,
    );
    const bind = (name: string) => {
      const item = {
        id: "excalidraw:" + name,
        appId: "excalidraw",
        name,
        installed: false,
        phase: "idle" as const,
      };
      const job = modJobStore.begin([item.id], [item])!;
      modJobStore.patch(job.id, (j) => ({
        ...j,
        thread: current!.ref,
        chat: "ready",
        asked: true,
      }));
      return item;
    };
    const failed = bind("Excalidraw");
    modJobStore.observe({ busy: false, items: [{ ...failed, phase: "failed" }] });
    const next = bind("Diagram tools");
    expect(activeEditorChat()).toBeNull();
    const action = toast.mock.calls.at(-1)![0].actionProps;
    expect(action.children).toBe("Open chat");
    action.onClick();
    await vi.waitFor(() => expect(activeEditorChat()).toBe("excalidraw"));
    await expect
      .element(screen.getByRole("status"))
      .toHaveTextContent(
        "Installing Excalidraw failed. Couldn’t verify the installation. Try again.",
      );
    expect(screen.getByRole("button", { name: "Ask agent for help" }).query()).toBeNull();
    toggleEditorChat();
    modJobStore.observe({ busy: false, items: [{ ...next, phase: "failed" }] });
    toast.mock.calls.at(-1)![0].actionProps.onClick();
    await vi.waitFor(() => expect(activeEditorChat()).toBe("excalidraw"));
    expect(drafts.getComposerDraft(draft)?.prompt).toBe("keep this prompt");
    expect(navigate).not.toHaveBeenCalled();
    expect(createThread).not.toHaveBeenCalled();
    expect(sendTurn).not.toHaveBeenCalled();
    // A new window only knows the persisted layout. Preserve all tabs on the draft route.
    const layout = {
      active: "editor:excalidraw",
      tabs: ["editor:figcraft", "editor:excalidraw"],
      chat: false,
    } as const;
    rememberThreadLayout(key, layout);
    threadSelection.current = null;
    setEditor(null);
    useLauncherThreads.setState(new Map(), true);
    const last = bind("Code tools");
    modJobStore.observe({ busy: false, items: [{ ...last, phase: "failed" }] });
    toast.mock.calls.at(-1)![0].actionProps.onClick();
    await vi.waitFor(() =>
      expect(navigate).toHaveBeenCalledWith({
        to: "/draft/$draftId",
        params: { draftId: draft },
      }),
    );
    expect(useLauncherThreads.getState().get(key)).toMatchObject({ ...layout, chat: true });
    expect(drafts.getComposerDraft(draft)?.prompt).toBe("keep this prompt");
    expect(createThread).not.toHaveBeenCalled();
    expect(sendTurn).not.toHaveBeenCalled();
  } finally {
    threadSelection.current = null;
    setEditor(null);
    useLauncherThreads.setState(new Map(), true);
    drafts.clearDraftThread(draft);
  }
});

it("dismisses only the retried job’s failure, even when it fails again during dismissal", async () => {
  vi.clearAllMocks();
  using _storage = stubGlobal("localStorage", createMemoryStorage());
  const { ModNotifications } = await import("./ModActivity");
  const { modJobStore } = await import("./modJobs");
  await using _screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ModNotifications />
    </GTProvider>,
  );
  const first = {
    id: "t3:first",
    appId: "t3",
    name: "First",
    installed: false,
    phase: "failed" as const,
  };
  const other = { ...first, id: "t3:other", name: "Other" };
  toast.mockReturnValueOnce("first").mockReturnValueOnce("other").mockReturnValueOnce("again");
  for (const item of [first, other]) {
    modJobStore.begin([item.id], [item]);
    modJobStore.observe({ busy: false, items: [item] });
  }
  expect(toast).toHaveBeenCalledTimes(2);
  expect(closeToast).not.toHaveBeenCalled();
  modJobStore.resume([first.id]);
  expect(closeToast.mock.calls).toEqual([["first"]]);
  modJobStore.observe({ busy: false, items: [first] });
  expect(toast).toHaveBeenCalledTimes(3);
  toast.mock.calls[0]![0].onRemove();
  modJobStore.resume([first.id]);
  expect(closeToast.mock.calls).toEqual([["first"], ["again"]]);
  modJobStore.observe({ busy: false, items: [{ ...first, phase: "installed", installed: true }] });
  expect(toast).toHaveBeenCalledTimes(3);
});

it.each(["pending", "immediate"])(
  "shows %s PhotoCraft activation in the chat that requested Get",
  async (activation) => {
    vi.clearAllMocks();
    using _storage = stubGlobal("localStorage", createMemoryStorage());
    const { editorSourceById } = await import("@agent-native/shell/editorSources");
    const { ModChatStatus } = await import("./ModActivity");
    const { EditorModStore } = await import("./EditorModStore");
    const { acquire, closeEditor, editors, noteModChanges, setTabEdition } =
      await import("./library");
    const app = editors.find((entry) => entry.id === "photocraft")!;
    const id = app.id + ":" + editorSourceById(app.id)!.reviewedPatchSha256;
    const ref = {
      environmentId: EnvironmentId.make("local"),
      threadId: ThreadId.make("photo-" + activation),
    };
    const key = scopedThreadKey(ref);
    const finish = Promise.withResolvers<void>();
    let installed = false;
    source.mockImplementation(async ({ action }) => {
      if (action === "reviewedInstall") {
        await finish.promise;
        installed = true;
      }
      const item = {
        id,
        appId: app.id,
        name: "History wipe",
        installed,
        phase: installed ? "installed" : "idle",
      };
      return { reviewedStatus: { items: [item], busy: false, canRetry: false } };
    });
    await acquire({ ...app, url: "about:blank" }, "open");
    threadSelection.current = key;
    showThreadTab(key, "editor:photocraft", false);
    const activate = () => setTabEdition(app.id, "about:blank");
    if (activation === "immediate") window.addEventListener("launcher-mods-changed", activate);
    try {
      const view = (store: boolean) => (
        <GTProvider translations={{ en: {} }} locale="en">
          <div className="relative h-screen w-96 bg-background text-foreground">
            {store && <EditorModStore tab={{ app, version: "1", url: "about:blank" }} />}
            <ModChatStatus {...ref} />
          </div>
        </GTProvider>
      );
      await using screen = await render(view(true));
      await screen.getByRole("button", { name: "Get History wipe" }).click();
      await screen.rerender(view(false));
      // The chat the Get was asked from never announces the install, running or finished.
      expect(screen.container.textContent).toBe("");
      finish.resolve();
      await vi.waitFor(() => expect(installed).toBe(true));
      if (activation === "pending") await act(activate);
      await act(() => noteModChanges([{ appId: app.id, id: "photocraft:other" }]));
      expect(screen.container.textContent).toBe("");
      expect(source.mock.calls.filter(([request]) => request.action === "reviewedInstall")).toEqual(
        [[{ action: "reviewedInstall", authorized: true, ids: [id] }]],
      );
      expect(sendTurn).not.toHaveBeenCalled();
      expect(createThread).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("launcher-mods-changed", activate);
      finish.resolve();
      closeEditor(app.id);
      threadSelection.current = null;
      useLauncherThreads.setState(new Map(), true);
      source.mockReset();
    }
  },
);

it("clears the live chat status after T3 rollback but keeps the successful Get in the job store", async () => {
  vi.clearAllMocks();
  using _storage = stubGlobal("localStorage", createMemoryStorage());
  const { ModChatStatus } = await import("./ModActivity");
  const { T3Editor } = await import("./T3Editor");
  const { modJobStore } = await import("./modJobs");
  const thread = { environmentId: "local", threadId: "rollback" };
  const item = {
    id: "t3:last-project",
    name: "New Chat in Last Project",
    appId: "t3",
    description: "Start a new chat in the last project.",
    phase: "idle" as const,
    installed: false,
  };
  const job = modJobStore.begin([item.id], [item])!;
  modJobStore.patch(job.id, (j) => ({ ...j, thread, chat: "ready" }));
  let installed = true;
  source.mockImplementation(async ({ action }) => {
    if (action === "rollback") installed = false;
    if (action === "reviewedList") {
      const row = { ...item, installed, phase: installed ? "installed" : "idle" };
      return { reviewedStatus: { busy: false, items: [row], canRetry: false } };
    }
    return { saved: true, canRollback: installed, mods: [] };
  });
  confirmRollback.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  try {
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <T3Editor visible drawer />
        <ModChatStatus {...thread} />
      </GTProvider>,
    );
    const summary = screen.getByText("Installed New Chat in Last Project");
    expect(summary.query()).toBeNull();
    await screen.getByRole("button", { name: "Custom mods" }).click();
    const rollback = () => vi.waitFor(() => expect(runAdvancedAction("t3", "restore")).toBe(true));
    await rollback();
    await vi.waitFor(() => expect(confirmRollback).toHaveBeenCalledTimes(1));
    expect(source).not.toHaveBeenCalledWith({ action: "rollback" });
    await rollback();
    await vi.waitFor(() => expect(source).toHaveBeenCalledWith({ action: "rollback" }));
    await screen.getByRole("button", { name: "Back to mods" }).click();
    await expect.element(screen.getByRole("button", { name: "Get " + item.name })).toBeVisible();
    await expect.element(summary).not.toBeInTheDocument();
    expect(modJobStore.get(job.id)).toMatchObject({ status: "succeeded", thread });
    expect(sendTurn).not.toHaveBeenCalled();
    expect(createThread).not.toHaveBeenCalled();
  } finally {
    source.mockReset();
    confirmRollback.mockReset();
  }
});

it("shows no install line at the top of a chat while its mod installs", async () => {
  using _storage = stubGlobal("localStorage", createMemoryStorage());
  const [{ ModChatStatus }, { modJobStore }] = await Promise.all([
    import("./ModActivity"),
    import("./modJobs"),
  ]);
  const item = {
    id: "t3:fixed-dark",
    appId: "t3",
    name: "Fixed Dark Mode",
    installed: false,
    phase: "building" as const,
  };
  const job = modJobStore.begin([item.id], [item])!;
  const thread = { environmentId: "local", threadId: "unrelated" };
  modJobStore.patch(job.id, (j) => ({ ...j, thread, chat: "ready" }));
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ModChatStatus {...thread} />
    </GTProvider>,
  );
  expect(screen.container.textContent).toBe("");
});

const failedItem = (name: string) => ({
  id: "excalidraw:" + name,
  appId: "excalidraw",
  name,
  installed: false,
  phase: "idle" as const,
});

it("keeps a failed repair in its running thread without starting a scratch conversation", async () => {
  vi.clearAllMocks();
  using _clock = fakeTimers();
  const { ModNotifications, ModChatStatus } = await import("./ModActivity");
  const { modJobStore } = await import("./modJobs");
  const thread = { environmentId: "local", threadId: "code-repair" };
  const item = failedItem("Code window");
  const job = modJobStore.begin([item.id], [item])!;
  modJobStore.patch(job.id, (j) => ({
    ...j,
    thread,
    asked: true,
    chat: "ready",
    repairMessageId: "message-one",
    repairRequestId: "copy-one",
  }));
  source.mockResolvedValue({
    reviewedStatus: {
      items: [{ ...item, phase: "failed", failure: { kind: "conflict" } }],
      busy: false,
      canRetry: true,
    },
  });
  const view = () => (
    <GTProvider translations={{ en: {} }} locale="en">
      <ModNotifications />
      <ModChatStatus {...thread} />
    </GTProvider>
  );
  await using screen = await render(view());
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("Resolving conflict with agent");
  await act(() => vi.advanceTimersByTime(12_000));
  expect(screen.getByRole("status").element().textContent).toContain("12s");
  repairShell.hasPendingApprovals = true;
  await screen.rerender(view());
  await expect.element(screen.getByRole("status")).toHaveTextContent("Waiting for approval");
  await act(() => vi.advanceTimersByTime(60_000));
  expect(screen.getByRole("status").element().textContent).not.toMatch(/\ds/);
  repairShell.hasPendingApprovals = false;
  repairShell.hasPendingUserInput = true;
  await screen.rerender(view());
  await expect.element(screen.getByRole("status")).toHaveTextContent("Waiting for your answer");
  repairShell.hasPendingUserInput = false;
  await screen.rerender(view());
  await act(() => vi.advanceTimersByTime(1_000));
  expect(screen.getByRole("status").element().textContent).toContain("13s");
  modJobStore.observe({
    busy: false,
    items: [{ ...item, phase: "failed", failure: { kind: "conflict" } }],
  });
  repairShell.hasPendingApprovals = true;
  await screen.rerender(view());
  await expect.element(screen.getByRole("status")).toHaveTextContent("Waiting for approval");
  expect(screen.getByRole("button", { name: "Retry" }).query()).toBeNull();
  repairShell.hasPendingApprovals = false;
  await screen.rerender(view());
  await expect.element(screen.getByRole("button", { name: "Retry" })).toBeVisible();
  expect(screen.getByRole("status").element().textContent).toContain(
    "overlaps another one you installed",
  );
  expect(createThread).not.toHaveBeenCalled();
  expect(sendTurn).not.toHaveBeenCalled();
  expect(navigate).not.toHaveBeenCalled();
});

it("opens its own conversation with one recovery turn only for failures an agent can fix", async () => {
  vi.clearAllMocks();
  const { ModNotifications, ModChatStatus } = await import("./ModActivity");
  const { modJobStore } = await import("./modJobs");
  const dest = { environmentId: "synthetic", threadId: "recovery" };
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ModNotifications />
      <ModChatStatus environmentId="local" threadId="unrelated-chat" />
    </GTProvider>,
  );
  for (const error of ["No network: download failed", "Not enough free space on disk"]) {
    const item = failedItem(error);
    modJobStore.begin([item.id], [item]);
    modJobStore.observe({ busy: false, items: [{ ...item, phase: "failed", error }] });
  }
  for (const kind of [
    "unknown",
    "blocked-preview",
    "operation-unavailable",
    "stale-revision",
    "deletion-prevented",
    "no-change",
    "unclear-place",
    "irreversible",
    "draft-changed",
    "unsaved-edits",
  ] as const) {
    const item = failedItem(kind);
    modJobStore.begin([item.id], [item]);
    modJobStore.observe({
      busy: false,
      items: [
        {
          ...item,
          phase: "failed",
          error: "This conflicts with the other changes",
          failure: { kind },
        },
      ],
    });
    if (kind === "unclear-place") {
      expect(toast.mock.calls.at(-1)![0].actionProps.children).toBe("Ask agent for help");
    }
    if (kind === "stale-revision") {
      const refresh = vi.fn();
      window.addEventListener("launcher-source-updated", refresh, { once: true });
      const action = toast.mock.calls.at(-1)![0].actionProps;
      expect(action.children).toBe("Refresh");
      action.onClick();
      expect(refresh).toHaveBeenCalledOnce();
    }
  }
  const cancelled = failedItem("Cancelled");
  const cancelledJob = modJobStore.begin([cancelled.id], [cancelled])!;
  modJobStore.patch(cancelledJob.id, (job) => ({ ...job, status: "cancelled" }));
  await act(async () => {});
  expect(createThread).not.toHaveBeenCalled();
  expect(sendTurn).not.toHaveBeenCalled();
  expect(navigate).not.toHaveBeenCalled();

  createThread.mockResolvedValueOnce({ ...dest, threadId: "manual-help" });
  const ask = toast.mock.calls.find(
    ([options]) => options.actionProps?.children === "Ask agent for help",
  );
  ask![0].actionProps.onClick();
  await vi.waitFor(() => expect(navigate).toHaveBeenCalledOnce());
  expect(sendTurn).toHaveBeenCalledOnce();
  vi.clearAllMocks();

  createThread.mockResolvedValue(dest);
  const item = failedItem("Conflicting");
  const job = modJobStore.begin([item.id], [item])!;
  modJobStore.observe({
    busy: false,
    items: [{ ...item, phase: "failed", failure: { kind: "conflict" } }],
  });
  await vi.waitFor(() =>
    expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ params: dest })),
  );
  expect(sendTurn).toHaveBeenCalledOnce();
  expect(screen.getByRole("status").query()).toBeNull();
  expect(createThread).toHaveBeenCalledOnce();
  expect(modJobStore.get(job.id)).toMatchObject({ asked: true, thread: dest });
  // The same job failing again after a retry never earns a second turn.
  modJobStore.resume([item.id], job.id);
  modJobStore.observe({
    busy: false,
    items: [{ ...item, phase: "failed", failure: { kind: "conflict" } }],
  });
  await act(async () => {});
  expect(sendTurn).toHaveBeenCalledOnce();
});

it("gives a T3 replay its own conversation and never binds the current chat", async () => {
  vi.clearAllMocks();
  const { beginReplay } = await import("./ModActivity");
  const { modJobStore } = await import("./modJobs");
  const dest = { environmentId: "synthetic", threadId: "replay" };
  t3Chat.current = { ref: { environmentId: "local", threadId: "users-chat" } };
  createThread.mockResolvedValueOnce(dest);
  try {
    beginReplay();
    await vi.waitFor(() => expect(createThread).toHaveBeenCalledOnce());
    await vi.waitFor(() =>
      expect(modJobStore.list().find((job) => job.kind === "t3-update")?.thread).toEqual(dest),
    );
  } finally {
    t3Chat.current = null;
    modJobStore.finishT3Update("cancelled");
  }
});
