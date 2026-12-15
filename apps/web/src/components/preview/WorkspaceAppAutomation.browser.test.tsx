import {
  DESKTOP_ORIGIN_ALLOWLIST,
  desktopWorkspaces,
  resolveWorkspaceApps,
  setWorkspaceAppEnvironment,
} from "@agent-native/shell";
import { EnvironmentId } from "@t3tools/contracts";
import { Atom, AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { act, render, stubGlobal } from "../../../test/render";
import { OnboardingAppPane } from "../onboarding/OnboardingAppPane";
import { WorkspaceAppAutomation } from "./WorkspaceAppAutomation";

const commands = vi.hoisted(() =>
  vi.fn(async () => ({ _tag: "Success", value: { status: "connected" } })),
);
vi.mock("@t3tools/client-runtime/state/runtime", async (original) => ({
  ...(await original<typeof import("@t3tools/client-runtime/state/runtime")>()),
  runAtomCommand: commands,
}));
vi.mock("~/state/preview", () => ({
  previewEnvironment: { workspaceAppRequests: () => Atom.make(AsyncResult.initial()) },
}));

it("discovers an app opened during first setup before the chat host mounts", async ({
  onTestFinished,
}) => {
  const environmentId = EnvironmentId.make("setup");
  const next = EnvironmentId.make("other");
  const entry = resolveWorkspaceApps(desktopWorkspaces(), DESKTOP_ORIGIN_ALLOWLIST).entries.find(
    (app) => app.appId === "calendar",
  )!;
  setWorkspaceAppEnvironment(null);
  onTestFinished(() => setWorkspaceAppEnvironment(null));
  using _bridge = stubGlobal("desktopBridge", {
    preview: {
      getPreviewConfig: async () => ({ partition: "persist:t3code-preview-agent-native-app-test" }),
    },
  });
  const setup = (connection: EnvironmentId) => (
    <>
      <WorkspaceAppAutomation environmentId={connection} visibleThreadId={null} />
      <OnboardingAppPane environmentId={environmentId} entry={entry} onBack={vi.fn()} />
    </>
  );
  await using screen = await render(setup(environmentId));
  const guest = await vi.waitFor(() => {
    const element = screen.container.querySelector("webview");
    if (!element) throw new Error("Missing setup guest");
    return element;
  });
  Object.assign(guest, { getURL: () => entry.url, executeJavaScript: async () => true });
  commands.mockClear();
  await act(async () => {
    guest.dispatchEvent(new Event("dom-ready"));
  });
  expect(commands).toHaveBeenCalledWith(
    expect.anything(),
    expect.anything(),
    { environmentId, input: { app: entry.appId } },
    expect.anything(),
  );

  await screen.rerender(setup(next));
  expect(screen.container.querySelector("webview")).toBe(guest);
  commands.mockClear();
  await act(async () => {
    guest.dispatchEvent(new Event("dom-ready"));
  });
  expect(commands).not.toHaveBeenCalled();
});
