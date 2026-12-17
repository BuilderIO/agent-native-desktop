import "~/index.css";
import "~/components/ChatView";
import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { createMemoryHistory } from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";
import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { useLauncherThreads } from "~/launcherThreadTabs";
import { enableLauncherPreview } from "~/lib/appLauncher";
import { getRouter } from "~/router";
import { waitForProject } from "~/state/entities";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  dispatchedCommands,
  installFakeEnvironment,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";
import { appThread } from "./appThread";
import { readThreadLayout, rememberThreadLayout } from "~/appChatStore";
import { showThreadTab } from "~/launcherThreadTabs";
import { acquire, activeEditor, closeEditor, editors, setEditor } from "./library";
import { reopenEditor } from "./reopenEditor";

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
const starts = vi.hoisted(() => ({ count: 0 }));
vi.mock("~/hooks/useScratchProject", () => ({
  useScratchProject: () => ({
    scratchEnvironmentId: () => ENVIRONMENT_ID,
    scratchWorkspaceRootFor: () => null,
    openScratchProject: async () => {
      starts.count++;
      return project;
    },
  }),
}));
vi.mock("./sourceClient", async (original) => ({
  ...(await original<typeof import("./sourceClient")>()),
  hasT3: true,
  hasSource: true,
  source: vi.fn(async () => ({})),
}));
vi.hoisted(() => {
  vi.stubGlobal("launcherPackages", {
    ensure: async (id: string) => ({
      url: location.protocol + "//" + id + ".artcraft.invalid/",
      version: "0.24.6",
      checkedAt: 1,
    }),
  });
});
vi.mock("./FigcraftTabs", async (original) => ({
  ...(await original<typeof import("./FigcraftTabs")>()),
  EditorFrame: ({ editorId }: { editorId: string }) => <div data-guest={editorId} />,
}));

// Reopening an editor to apply a mod, started from the Store, must return to the chat the drawing
// was already in. Home would start a new thread.
it("returns to the editor's own chat after Reopen from the Store", async () => {
  using _environment = installFakeEnvironment([], { providers: [], acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  enableLauncherPreview();
  const creates = () => dispatchedCommands().filter((command) => command.type === "thread.create");
  const board = editors.find((app) => app.id === "excalidraw")!;
  try {
    const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false });
    const scratch = await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
    const ref = await appThread(scratch, "editor:excalidraw", board.name, null);
    await acquire({ ...board, url: "about:blank" }, "open");
    showThreadTab(scopedThreadKey(ref), "editor:excalidraw", true, board.name);
    await router.navigate({ to: "/$environmentId/$threadId", params: ref });
    // The user opens the Store, then reopens the drawing from its notice.
    await router.navigate({ to: "/", search: {} });
    await reopenEditor(board.id, board.name, router);
    await vi.waitFor(() => expect(router.state.location.pathname).toContain(ref.threadId));
    await vi.waitFor(() => expect(activeEditor()).toBe(board.id));
    expect(creates()).toHaveLength(1);
  } finally {
    closeEditor(board.id);
    setEditor(null);
    localStorage.removeItem("agent-native:launcher-preview");
    useLauncherThreads.setState(new Map(), true);
  }
});

it("starts the editor's first chat after Reopen when it has none yet", async () => {
  using _environment = installFakeEnvironment([], { providers: [], acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  enableLauncherPreview();
  const board = editors.find((app) => app.id === "excalidraw")!;
  try {
    const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false });
    await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
    await acquire({ ...board, url: "about:blank" }, "open");
    await reopenEditor(board.id, board.name, router);
    await vi.waitFor(() =>
      expect(router.state.location.pathname).toContain("/environment-render/"),
    );
    await vi.waitFor(() => expect(activeEditor()).toBe(board.id));
  } finally {
    closeEditor(board.id);
    setEditor(null);
    localStorage.removeItem("agent-native:launcher-preview");
    useLauncherThreads.setState(new Map(), true);
  }
});

it("keeps the other tabs of a saved chat strip when reopening one editor", async () => {
  using _environment = installFakeEnvironment([], { providers: [], acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  enableLauncherPreview();
  const board = editors.find((app) => app.id === "excalidraw")!;
  try {
    const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false });
    const scratch = await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
    const ref = await appThread(scratch, "editor:excalidraw", board.name, null);
    const key = scopedThreadKey(ref);
    // Only the saved layout remembers this strip, as after a restart.
    rememberThreadLayout(key, {
      tabs: ["editor:photocraft", "editor:excalidraw"],
      active: "editor:excalidraw",
      chat: true,
    });
    useLauncherThreads.setState(new Map(), true);
    await acquire({ ...board, url: "about:blank" }, "open");
    await reopenEditor(board.id, board.name, router);
    await vi.waitFor(() => expect(router.state.location.pathname).toContain(ref.threadId));
    expect(useLauncherThreads.getState().get(key)?.tabs).toEqual([
      "editor:photocraft",
      "editor:excalidraw",
    ]);
    expect(readThreadLayout(key)?.tabs).toEqual(["editor:photocraft", "editor:excalidraw"]);
  } finally {
    closeEditor(board.id);
    setEditor(null);
    localStorage.removeItem("agent-native:launcher-preview");
    useLauncherThreads.setState(new Map(), true);
  }
});
