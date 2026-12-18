import { expect, it, vi } from "vite-plus/test";
import { chatTabsFor, useChatSidebarTabs } from "~/chatSidebarTabs";
import { showThreadTab, threadSelection, useLauncherThreads } from "~/launcherThreadTabs";
import { modJobGateway } from "./modJobGateway";

const { command, shell, providers } = vi.hoisted(() => ({
  providers: vi.fn<() => unknown[]>(() => []),
  command: vi.fn(async (): Promise<unknown> => ({
    _tag: "Success",
    value: { id: "scratch", defaultModelSelection: { instanceId: "codex", model: "configured" } },
  })),
  shell: vi.fn<() => { runtimeMode: string } | null>(() => null),
}));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({ runAtomCommand: command }));
vi.mock("~/state/entities", () => ({ readThreadShell: shell }));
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
