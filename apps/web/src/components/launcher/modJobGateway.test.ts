import { expect, it, vi } from "vite-plus/test";
import { chatTabsFor, useChatSidebarTabs } from "~/chatSidebarTabs";
import { showThreadTab, threadSelection, useLauncherThreads } from "~/launcherThreadTabs";
import { modJobGateway } from "./modJobGateway";

const { command, shell, shells, providers } = vi.hoisted(() => ({
  providers: vi.fn<() => unknown[]>(() => []),
  command: vi.fn(async (): Promise<unknown> => ({
    _tag: "Success",
    value: { id: "scratch", defaultModelSelection: { instanceId: "codex", model: "configured" } },
  })),
  shells: vi.fn<() => unknown[]>(() => []),
  shell: vi.fn<() => { runtimeMode: string } | null>(() => null),
}));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({ runAtomCommand: command }));
vi.mock("~/state/entities", () => ({ readThreadShell: shell, readThreadShells: shells }));
vi.mock("~/lib/utils", () => ({ newThreadId: () => "job", newMessageId: () => "message" }));
vi.mock("../../rpc/atomRegistry", async () => {
  const { DEFAULT_SERVER_SETTINGS } = await import("@t3tools/contracts");
  return {
    appAtomRegistry: {
      get: (atom: string) => (atom === "providers" ? providers() : DEFAULT_SERVER_SETTINGS),
    },
  };
});
vi.mock("../../state/environments", () => ({ readPrimaryEnvironmentId: () => "local" }));
vi.mock("../../state/projects", () => ({ projectEnvironment: { openScratch: "scratch" } }));
vi.mock("../../state/server", () => ({
  primaryServerSettingsAtom: "settings",
  primaryServerProvidersAtom: "providers",
}));
vi.mock("../../state/threads", () => ({
  threadEnvironment: { create: "create", startTurn: "send" },
}));
vi.mock("./modJobs", () => ({ modJobStore: {} }));

function provider(instanceId: string, authenticated: boolean) {
  return {
    instanceId,
    driver: instanceId,
    installed: true,
    enabled: true,
    status: "ready",
    auth: { status: authenticated ? "authenticated" : "unauthenticated" },
    models: [{ slug: "default-" + instanceId, isCustom: false }],
  };
}

it("uses a connected provider for a mod chat when the saved provider has signed out", async () => {
  providers.mockReturnValueOnce([provider("codex", false), provider("claudeAgent", true)]);
  await modJobGateway.createThread("Inbox");
  expect(command).toHaveBeenLastCalledWith(
    expect.anything(),
    "create",
    expect.objectContaining({
      input: expect.objectContaining({
        modelSelection: { instanceId: "claudeAgent", model: "default-claudeAgent" },
      }),
    }),
    expect.anything(),
  );
});

it("starts a mod job in Auto and honors changes to the conversation on follow-up", async () => {
  providers.mockReturnValueOnce([provider("codex", true)]);
  const thread = await modJobGateway.createThread("Inbox");
  if (!thread) throw new Error("Expected a job thread");
  const input = (runtimeMode: string) =>
    expect.objectContaining({ input: expect.objectContaining({ runtimeMode }) });
  expect(command).toHaveBeenLastCalledWith(
    expect.anything(),
    "create",
    expect.objectContaining({
      input: expect.objectContaining({
        runtimeMode: "auto",
        modelSelection: { instanceId: "codex", model: "configured" },
      }),
    }),
    expect.anything(),
  );
  await modJobGateway.sendTurn(thread, "Add Inbox");
  expect(command).toHaveBeenLastCalledWith(
    expect.anything(),
    "send",
    input("auto"),
    expect.anything(),
  );
  shell.mockReturnValue({ runtimeMode: "approval-required" });
  await modJobGateway.sendTurn(thread, "Adjust Inbox");
  expect(command).toHaveBeenLastCalledWith(
    expect.anything(),
    "send",
    input("approval-required"),
    expect.anything(),
  );
});

it("opens an empty scratch chat in Explore without AI when no model is configured", async () => {
  command.mockClear().mockResolvedValueOnce({
    _tag: "Success",
    value: { id: "scratch", defaultModelSelection: null },
  });
  const thread = await modJobGateway.createThread("Mods · HyperFrames");
  expect(thread).toEqual({ environmentId: "local", threadId: "job" });
  expect(command).toHaveBeenCalledTimes(2);
  expect(command).toHaveBeenLastCalledWith(
    expect.anything(),
    "create",
    {
      environmentId: "local",
      input: expect.objectContaining({
        projectId: "scratch",
        title: "Mods · HyperFrames",
        modelSelection: { instanceId: expect.any(String), model: expect.any(String) },
      }),
    },
    expect.anything(),
  );
});

it("keeps a pending mod chat beside its original app after switching to Calendar", async () => {
  showThreadTab("local:photo", "editor:photocraft", true);
  showThreadTab("local:calendar", "workspace:calendar", true);
  threadSelection.current = "local:photo";
  try {
    const pending = modJobGateway.createThread("Photo adjustment");
    threadSelection.current = "local:calendar";
    await pending;
    expect(threadSelection.current).toBe("local:calendar");
    expect(chatTabsFor(useChatSidebarTabs.getState().groups, "local:job")).toEqual([
      "local:photo",
      "local:job",
    ]);
    expect(useLauncherThreads.getState().get("local:job")?.active).toBe("editor:photocraft");
  } finally {
    threadSelection.current = null;
  }
});

it.each([
  "idle",
  "cold Store",
  "cold Ghostty",
  "busy Ghostty",
  "hidden guest in Ghostty",
  "cold busy",
  "closed",
  "changed during lookup",
  "busy",
  "draft",
  "unrelated",
  "plan",
  "other model",
  "different project",
  "pending approval",
  "held queue",
] as const)("selects a scoped mod chat without changing the source (%s)", async (state) => {
  const { EnvironmentId, ThreadId, ProviderInstanceId } = await import("@t3tools/contracts");
  const { readThreadLayout, rememberAppLaunch, rememberThreadLayout, markChatTabClosed } =
    await import("~/appChatStore");
  const { useComposerDraftStore } = await import("~/composerDraftStore");
  const { scopedThreadKey } = await import("@t3tools/client-runtime/environment");
  const ref = {
    environmentId: EnvironmentId.make("local"),
    threadId: ThreadId.make("origin-" + state),
  };
  const from = scopedThreadKey(ref);
  const separate = state.endsWith("Ghostty");
  const editor = separate ? "ghostty" : "figcraft";
  const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "configured" };
  const origin = { from, active: "editor:figcraft" as const };
  const draft = useComposerDraftStore.getState();
  const source = {
    environmentId: ref.environmentId,
    id: ref.threadId,
    updatedAt: "2026-12-02T00:00:00Z",
    runtimeMode: "approval-required",
    interactionMode: state === "plan" ? "plan" : "default",
    projectId: state === "different project" ? "customer-project" : "scratch",
    originApp: null,
    archivedAt: null,
    modelSelection:
      state === "other model" ? { ...modelSelection, model: "another" } : modelSelection,
    runtime:
      state === "busy" || state === "cold busy" || state === "busy Ghostty"
        ? { status: "running" }
        : null,
    hasPendingApprovals: state === "pending approval",
    latestRun: state === "held queue" ? { status: "queued" } : null,
    source: {},
    pendingBackgroundTasks: [],
    lineage: {},
  };
  command.mockClear();
  shell.mockReturnValue(source);
  useChatSidebarTabs.setState({ groups: {}, sideChats: {} });
  useLauncherThreads.setState(new Map(), true);
  showThreadTab(from, "editor:calendar", true);
  showThreadTab(from, origin.active, false);
  threadSelection.current = from;
  if (state !== "unrelated") rememberAppLaunch(from, { editor });
  if (state === "draft") draft.setPrompt(ref, "keep me");
  const store = separate || state.startsWith("cold") || state === "closed";
  if (store) {
    const layout = useLauncherThreads.getState().get(from)!;
    rememberThreadLayout(
      from,
      separate
        ? {
            active: null,
            tabs: state === "hidden guest in Ghostty" ? ["editor:calendar"] : [],
            hiddenTab: state === "hidden guest in Ghostty" ? "editor:calendar" : undefined,
            chat: true,
          }
        : layout,
    );
    if (state === "closed") markChatTabClosed(from);
    const older = "local:previous-" + state;
    rememberAppLaunch(older, { editor: "figcraft" });
    rememberThreadLayout(older, layout);
    shells.mockReturnValue([
      source,
      {
        ...source,
        id: "previous-" + state,
        updatedAt: "2026-12-01T00:00:00Z",
        pinnedAt: "2026-12-01T00:00:00Z",
      },
      { ...source, environmentId: "remote", updatedAt: "2026-12-03T00:00:00Z" },
    ]);
    threadSelection.current = "local:unrelated";
    useLauncherThreads.setState(new Map(), true);
  }
  try {
    const pending = modJobGateway.createThread("Install", store ? null : origin, {
      environmentId: "local",
      modelSelection,
      editor,
      signal: new AbortController().signal,
    });
    if (state === "changed during lookup") draft.setPrompt(ref, "keep me");
    const session = await pending;
    expect(threadSelection.current).toBe(store ? "local:unrelated" : from);
    if (!store) expect(useLauncherThreads.getState().get(from)?.chat).toBe(false);
    if (state === "closed") {
      expect(session?.threadId).toBe("previous-" + state);
    } else if (state === "idle" || state === "cold Store" || state === "cold Ghostty") {
      expect(session).toEqual(ref);
      expect(command.mock.calls).toHaveLength(1);
    } else if (separate) {
      expect(session?.threadId).toBe("job");
      expect(chatTabsFor(useChatSidebarTabs.getState().groups, from)).toEqual(
        state === "busy Ghostty" ? [from, "local:job"] : [],
      );
      expect(readThreadLayout("local:job")).toMatchObject({ chat: true, active: null, tabs: [] });
      expect(useLauncherThreads.getState().get("local:job")?.active).toBeFalsy();
    } else {
      expect(session?.threadId).toBe("job");
      expect(command).toHaveBeenLastCalledWith(
        expect.anything(),
        "create",
        expect.objectContaining({
          input: expect.objectContaining({
            projectId: "scratch",
            runtimeMode: "approval-required",
          }),
        }),
        expect.anything(),
      );
      expect(chatTabsFor(useChatSidebarTabs.getState().groups, from)).toEqual([from, "local:job"]);
      expect(useLauncherThreads.getState().get("local:job")?.tabs).toEqual([
        "editor:calendar",
        origin.active,
      ]);
      if (state === "draft" || state === "changed during lookup")
        expect(draft.getComposerDraft(ref)?.prompt).toBe("keep me");
    }
  } finally {
    threadSelection.current = null;
    draft.setPrompt(ref, "");
    shell.mockReturnValue(null);
    shells.mockReturnValue([]);
  }
});
