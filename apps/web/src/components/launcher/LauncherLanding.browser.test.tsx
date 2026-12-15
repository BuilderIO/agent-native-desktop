import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { ORCHESTRATION_V2_WS_METHODS, WS_METHODS } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { enableLauncherPreview } from "~/lib/appLauncher";
import { useLauncherThreads } from "~/launcherThreadTabs";
import {
  applyDispatchCatalog,
  DESKTOP_WORKSPACES,
  workspaceAppEntries,
  openWorkspaceApp,
  hideWorkspaceApp,
  shellAppKey,
  toggleWorkspaceAppChat,
} from "@agent-native/shell";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily; importing it keeps its first transform out of the timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { waitForProject } from "~/state/entities";
import {
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  installFakeEnvironment,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";

// Exercise the production launcher, routing and composer with a fake socket and controlled scratch creation.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const project = { environmentId: ENVIRONMENT_ID, id: PROJECT_ID };
const openScratchProject = vi.fn(async (): Promise<typeof project | null> => project);
vi.mock("~/hooks/useScratchProject", () => ({
  useScratchProject: () => ({
    scratchEnvironmentId: () => ENVIRONMENT_ID,
    scratchWorkspaceRootFor: () => null,
    openScratchProject,
  }),
}));

it("lets me type in a new Docs chat before its guest loads and keeps the draft when hidden", async () => {
  using _environment = installFakeEnvironment([], { providers: [CODEX_PROVIDER] });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  // Fresh drafts wait for the workspace's t3.json defaults before first send.
  using _file = answerRpc(WS_METHODS.projectsReadFile, () =>
    Effect.succeed({
      relativePath: "t3.json",
      byteLength: 0,
      contents: "",
      truncated: false,
      exists: false,
    }),
  );
  const sent: string[] = [];
  using _send = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    (input: { initialMessage?: { text: string } }) => {
      sent.push(input.initialMessage?.text ?? "");
      return Effect.never;
    },
  );
  enableLauncherPreview();
  try {
    applyDispatchCatalog({
      builder: true,
      apps: DESKTOP_WORKSPACES[0]!.apps.map((app) => ({
        path: app.startPath,
        name: app.displayName,
      })),
    });
    const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
    await router.load();
    await page.viewport(1240, 800);
    await using app = await render(<AppRoot router={router} />, { router: false });
    await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
    const docs = workspaceAppEntries().find((app) => app.displayName === "Docs")!;
    expect(docs).toBeDefined();
    const pending = Promise.withResolvers<typeof project | null>();
    openScratchProject.mockReturnValueOnce(pending.promise);
    await act(async () => {
      await openWorkspaceApp(docs, "fullPage", { persist: false });
    });
    await vi.waitFor(() => expect(openScratchProject).toHaveBeenCalledOnce(), { timeout: 3000 });
    await act(() => {
      toggleWorkspaceAppChat();
    });
    expect(app.container.textContent).not.toContain("Start a chat");
    await act(() => pending.resolve(null));
    await expect.element(page.getByText("Couldn’t start a new thread")).toBeVisible();
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toBeVisible();
    const path = router.state.location.pathname;
    expect(path).toMatch(/^\/draft\//);
    expect([...useLauncherThreads.getState().values()]).toMatchObject([
      { active: "workspace:" + shellAppKey(docs), chat: true },
    ]);
    await userEvent.click(editor);
    await userEvent.keyboard("Summarize this document");
    await act(() => {
      toggleWorkspaceAppChat();
    });
    await expect.element(editor).not.toBeVisible();
    await act(() => {
      toggleWorkspaceAppChat();
    });
    await expect.element(editor).toBeVisible();
    await expect.element(editor).toHaveTextContent("Summarize this document");
    expect(router.state.location.pathname).toBe(path);
    expect(openScratchProject).toHaveBeenCalledTimes(2);
    expect(sent).toEqual([]);
    await userEvent.click(editor);
    await userEvent.keyboard("{End}{Enter}");
    await vi.waitFor(() => expect(sent).toEqual(["Summarize this document"]), { timeout: 4000 });
  } finally {
    hideWorkspaceApp();
    applyDispatchCatalog(null);
    localStorage.removeItem("agent-native:launcher-preview");
    useLauncherThreads.setState(new Map(), true);
  }
});
