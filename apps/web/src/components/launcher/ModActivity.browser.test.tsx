import "~/index.css";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { rememberThreadLayout } from "~/appChatStore";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { showThreadTab, threadSelection, useLauncherThreads } from "~/launcherThreadTabs";
import { projectUserMessageForProvider } from "@t3tools/shared/composerContextReferences";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { createMemoryStorage } from "~/lib/storage";
import { render, stubGlobal } from "../../../test/render";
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
vi.mock("./modJobGateway", () => ({ modJobGateway: { createThread, sendTurn } }));

it("opens a completed job after the first silent attempt had no model", async () => {
  createThread.mockClear();
  sendTurn.mockClear();
  // The activity store reads its persisted history at module initialization.
  using _storage = stubGlobal("localStorage", createMemoryStorage());
  const [{ ModActivity }, { modJobStore }, { attachModJobChat }] = await Promise.all([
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
  modJobStore.observe({ busy: false, items: [{ ...item, installed: true }] });
  expect(modJobStore.get(job.id)?.chat).toBe("unavailable");
  const other = modJobStore.beginT3Update();
  modJobStore.finishT3Update("succeeded");
  const dest = { environmentId: "synthetic", threadId: "new" };
  createThread.mockResolvedValueOnce(dest);
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ModActivity />
    </GTProvider>,
  );
  const row = screen.getByText("Installed Code window").element().parentElement!;
  const open = page.elementLocator(row).getByRole("button", { name: "Open chat" });
  await open.click();
  expect(createThread).toHaveBeenCalledTimes(2);
  await vi.waitFor(() =>
    expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ params: dest })),
  );
  await open.click();
  expect(createThread).toHaveBeenCalledTimes(2);
  expect(modJobStore.get(other.id)?.chat).toBe("pending");
  expect(sendTurn).not.toHaveBeenCalled();
  expect(modJobStore.get(job.id)).toMatchObject({
    status: "succeeded",
    chat: "ready",
    thread: dest,
    asked: false,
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
  expect(projected).toContain("Your draft changed while the mod was installing.");
  expect(projected).not.toContain(second.id);
  expect(projected).not.toMatch(/diff --git|private|Tools/);
  expect(modJobStore.resume([inbox.id])?.id).toBe(first.id);
  await expect.element(screen.getByText("Installing Inbox")).toBeVisible();
  modJobStore.observe({ busy: true, items: [{ ...inbox, installed: true }, tools] });
  await expect.element(screen.getByText("Installed Inbox")).toBeVisible();
  expect(modJobStore.get(first.id)).toMatchObject({ status: "succeeded", thread });
  expect(modJobStore.get(second.id)?.status).toBe("running");
  expect(sendTurn).toHaveBeenCalledOnce();
  modJobStore.observe({ busy: false, items: [{ ...tools, phase: "installed", installed: true }] });
  expect(modJobStore.get(second.id)?.status).toBe("succeeded");
});

it("opens a failure toast in the collapsed app draft and selects the right queued job", async () => {
  vi.clearAllMocks();
  const { ModActivity, ModNotifications, ModChatStatus } = await import("./ModActivity");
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
        <ModActivity />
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
      modJobStore.patch(job.id, (j) => ({ ...j, thread: current!.ref, chat: "ready" }));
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
      .toHaveTextContent("Installing Excalidraw failed. The install did not finish.");
    expect(screen.getByRole("button", { name: "Ask agent for help" }).query()).toBeNull();
    toggleEditorChat();
    const row = screen.getByText("Installing Diagram tools").element().parentElement!;
    await page.elementLocator(row).getByRole("button", { name: "Open chat" }).click();
    await expect.element(screen.getByRole("status")).toHaveTextContent("Installing Diagram tools");
    expect(activeEditorChat()).toBe("excalidraw");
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
    await page.elementLocator(row).getByRole("button", { name: "Open chat" }).click();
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
    modJobStore.observe({ busy: false, items: [{ ...next, installed: true }] });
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
