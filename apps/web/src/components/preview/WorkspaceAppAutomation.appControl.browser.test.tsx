import { appAtomRegistry, AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { environmentThreadDetails } from "~/state/threads";
import { modContext } from "~/lib/appViewContext";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";
import { render, stubGlobal } from "../../../test/render";
import { WorkspaceAppAutomation } from "./WorkspaceAppAutomation";

const host = vi.hoisted(() => ({
  requests: undefined as unknown,
  appControl: vi.fn(),
  install: vi.fn(),
}));
const commands = vi.hoisted(() => vi.fn(async () => ({ _tag: "Success", value: undefined })));
vi.mock("@t3tools/client-runtime/state/runtime", async (original) => ({
  ...(await original<typeof import("@t3tools/client-runtime/state/runtime")>()),
  runAtomCommand: commands,
}));
vi.mock("~/state/preview", () => ({
  previewEnvironment: {
    workspaceAppRequests: () => host.requests,
    workspaceAppRespond: "respond",
  },
}));
vi.mock("~/state/environments", async (original) => ({
  ...(await original<typeof import("~/state/environments")>()),
  readPrimaryEnvironmentId: () => "local",
}));
vi.mock("../launcher/liveAppState", () => ({ appControl: host.appControl }));
vi.mock("../launcher/useReviewedMods", async (original) => ({
  ...(await original<typeof import("../launcher/useReviewedMods")>()),
  reviewedModsForAgent: { install: host.install },
}));

const environmentId = EnvironmentId.make("local");

// Agent tools act on the app, so a chat that is hidden, or never shown in this window, reaches them.
it("answers app tools for a chat that is not on screen with the launcher's structured result", async () => {
  using _bridge = stubGlobal("desktopBridge", { getClientPlatform: () => "darwin" });
  const projection = {
    runs: [{ id: "run", userMessageId: "message", status: "running" }],
    messages: [{ id: "message", runId: "run", role: "user", text: "Install figcraft:a" }],
  };
  const detail = Atom.make<{ projection: typeof projection } | null>(null);
  using _detail = vi
    .spyOn(environmentThreadDetails, "quietThreadAtom")
    .mockReturnValue(detail as never);
  const state = {
    appId: "figcraft",
    displayName: "FigCraft",
    kind: "local-source-dev",
    running: true,
    mode: "dev",
    devServer: null,
    workspace: "/managed/figcraft",
    activeJobs: [],
    installedMods: [],
    availableModsCount: 0,
    lastError: null,
  };
  host.appControl.mockImplementation(
    async (_input: unknown, context: { installReviewed: (ids: string[]) => void }) => {
      context.installReviewed(["figcraft:a"]);
      return { status: "ok", message: "Installing figcraft:a in the background.", state };
    },
  );
  host.requests = Atom.make(
    AsyncResult.success({
      type: "request",
      connectionId: "connection",
      request: {
        requestId: "app-control",
        threadId: "background-chat",
        input: {
          operation: "appControl",
          action: "installMod",
          installRunId: "run",
          mods: ["figcraft:a"],
        },
      },
    }),
  );
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <WorkspaceAppAutomation environmentId={environmentId} visibleThreadId="another-chat" />
    </AppAtomRegistryProvider>,
  );
  expect(host.appControl).not.toHaveBeenCalled();
  appAtomRegistry.set(detail, { projection });
  const answer = await vi.waitFor(() => {
    const found = (commands.mock.calls as unknown as unknown[][]).find(
      ([, , payload]) =>
        (payload as { input?: { requestId?: string } } | undefined)?.input?.requestId ===
        "app-control",
    );
    if (!found) throw new Error("No answer yet");
    return found[2] as { input: { ok: boolean; result: unknown } };
  });
  expect(answer.input).toMatchObject({
    ok: true,
    result: { status: "ok", state: { appId: "figcraft", mode: "dev" } },
  });
  expect(host.appControl).toHaveBeenCalledWith(
    { operation: "appControl", action: "installMod", installRunId: "run", mods: ["figcraft:a"] },
    expect.objectContaining({
      threadId: "background-chat",
      threadKey: expect.stringContaining("background-chat"),
    }),
  );
  // Store Gets queue with the launcher's router and adaptation host, like a click on Get.
  expect(host.install).toHaveBeenCalledWith(
    ["figcraft:a"],
    expect.objectContaining({ router: expect.anything() }),
  );
});

it.each([
  { operation: "appControl", action: "installMod", app: "figcraft", mods: ["figcraft:a"] },
  { operation: "acquireApp", action: "get", app: "figcraft" },
  { operation: "importGithubApp", repo: "example/figcraft" },
])("rejects a delayed $operation from a Store turn after restart", async (input) => {
  using _bridge = stubGlobal("desktopBridge", { getClientPlatform: () => "darwin" });
  const detail = Atom.make({
    projection: {
      runs: [{ id: "store", userMessageId: "selection", status: "running" }],
      messages: [
        {
          id: "selection",
          role: "user",
          runId: "store",
          context: { records: [modContext("FigCraft", "Get FigCraft", "figcraft")] },
        },
      ],
    },
  });
  using _detail = vi
    .spyOn(environmentThreadDetails, "quietThreadAtom")
    .mockReturnValue(detail as never);
  host.appControl.mockClear();
  commands.mockClear();
  const requestId = "stale-" + input.operation;
  host.requests = Atom.make(
    AsyncResult.success({
      type: "request",
      connectionId: "connection",
      request: {
        requestId,
        threadId: "restored-chat",
        input: { ...input, installRunId: "store" },
      },
    }),
  );
  await using _screen = await render(
    <WorkspaceAppAutomation environmentId={environmentId} visibleThreadId="restored-chat" />,
  );
  await vi.waitFor(() =>
    expect(commands).toHaveBeenCalledWith(
      expect.anything(),
      "respond",
      expect.objectContaining({
        input: expect.objectContaining({
          requestId,
          result: expect.objectContaining({
            status: "unavailable",
            message: "This selection belongs to another turn.",
          }),
        }),
      }),
    ),
  );
  expect(host.appControl).not.toHaveBeenCalled();
});

it("opens the mod import review in the chat that asked", async () => {
  using _bridge = stubGlobal("desktopBridge", { getClientPlatform: () => "darwin" });
  commands.mockClear();
  const link = "https://github.com/author/mods/tree/main/mods/dark-title";
  host.requests = Atom.make(
    AsyncResult.success({
      type: "request",
      connectionId: "connection",
      request: {
        requestId: "import-mod",
        threadId: "visible-chat",
        input: { operation: "importModLink", link },
      },
    }),
  );
  await using screen = await render(
    <WorkspaceAppAutomation environmentId={environmentId} visibleThreadId="visible-chat" />,
  );
  await expect.element(screen.getByRole("textbox", { name: "GitHub mod URL" })).toHaveValue(link);
  await vi.waitFor(() =>
    expect(commands).toHaveBeenCalledWith(
      expect.anything(),
      "respond",
      expect.objectContaining({
        input: expect.objectContaining({
          requestId: "import-mod",
          result: { status: "opened" },
        }),
      }),
    ),
  );
});
