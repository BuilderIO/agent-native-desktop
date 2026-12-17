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
import { appThread, launchTab } from "./appThread";
import { activeEditor, closeEditor, openPhotoCopy, setEditor } from "./library";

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

// One Edit copy once started a persisted chat on every Home visit while the copy stayed active.
it("opens one chat for a copy and settles on it without bouncing through Home", async () => {
  using _environment = installFakeEnvironment([], { providers: [], acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  enableLauncherPreview();
  const creates = () => dispatchedCommands().filter((command) => command.type === "thread.create");
  let copy = "";
  try {
    const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false });
    const scratch = await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
    setEditor("figcraft");
    await openPhotoCopy(new File(["selection"], "Selection.png", { type: "image/png" }));
    copy = activeEditor()!;
    expect(copy).toMatch(/^photo-copy-/);
    await vi.waitFor(() => expect(creates()).toHaveLength(1));
    const ref = { environmentId: ENVIRONMENT_ID, threadId: creates()[0]!.threadId };
    await vi.waitFor(() => expect(router.state.location.pathname).toContain(ref.threadId));
    // Let any bounce play out: a settled route starts no further Home visit.
    const settledAt = starts.count;
    await vi
      .waitFor(
        () => {
          throw new Error("hold");
        },
        { timeout: 1200, interval: 100 },
      )
      .catch(() => {});
    expect(starts.count).toBe(settledAt);
    expect(starts.count).toBeLessThanOrEqual(3);
    expect(creates()).toHaveLength(1);
    expect(launchTab(scopedThreadKey(ref))).toBe("editor:photocraft");
    for (let visit = 0; visit < 4; visit++)
      expect(await appThread(scratch, `editor:${copy}`, "Selection.png", null)).toEqual(ref);
    expect(creates()).toHaveLength(1);
  } finally {
    if (copy) closeEditor(copy);
    setEditor(null);
    localStorage.removeItem("agent-native:launcher-preview");
    useLauncherThreads.setState(new Map(), true);
  }
});
