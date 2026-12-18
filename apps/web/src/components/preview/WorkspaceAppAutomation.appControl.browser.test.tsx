import { EnvironmentId } from "@t3tools/contracts";
import { Atom, AsyncResult } from "effect/reactivity";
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
        input: { operation: "appControl", action: "installMod", mods: ["figcraft:a"] },
      },
    }),
  );
  await using _screen = await render(
    <WorkspaceAppAutomation environmentId={environmentId} visibleThreadId="another-chat" />,
  );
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
    { operation: "appControl", action: "installMod", mods: ["figcraft:a"] },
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
