import "~/index.css";
import "~/components/ChatView";
import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { createMemoryHistory } from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";
import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { showThreadTab, useLauncherThreads } from "~/launcherThreadTabs";
import { useComposerDraftStore } from "~/composerDraftStore";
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
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { appThread, launchTab } from "./appThread";
import { activeEditor, closeEditor, openPhotoCopy, setEditor, visibleChatEditor } from "./library";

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
  EditorFrame: ({ editorId }: { editorId: string }) => (
    <div data-guest={editorId} style={{ width: 400, height: 300 }} />
  ),
}));

// Recent selects a thread; the pane must follow that thread's app, not stay on the previous guest.
it("switches the editor pane when Recent selects another app while a copy is open", async () => {
  using _environment = installFakeEnvironment([], { providers: [], acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  enableLauncherPreview();
  const creates = () => dispatchedCommands().filter((command) => command.type === "thread.create");
  const routed = (router: ReturnType<typeof getRouter>) => router.state.location.pathname;
  let copy = "";
  try {
    const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false });
    const scratch = await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
    const open = async (id: "photocraft" | "figcraft", name: string, prompt: string) => {
      const ref = await appThread(scratch, `editor:${id}`, name, null);
      showThreadTab(scopedThreadKey(ref), `editor:${id}`, true, name);
      await router.navigate({ to: "/$environmentId/$threadId", params: ref });
      await vi.waitFor(() => expect(routed(router)).toContain(ref.threadId));
      setEditor(id, true);
      useComposerDraftStore.getState().setPrompt(ref, prompt);
      return ref;
    };
    const photo = await open("photocraft", "PhotoCraft", "PINE");
    const fig = await open("figcraft", "FigCraft", "CEDAR");
    await openPhotoCopy(new File(["selection"], "Selection.png", { type: "image/png" }));
    copy = activeEditor()!;
    expect(copy).toMatch(/^photo-copy-/);
    await vi.waitFor(() => expect(routed(router)).toContain(photo.threadId));
    await vi
      .waitFor(
        () => {
          throw new Error("hold");
        },
        { timeout: 1500, interval: 100 },
      )
      .catch(() => {});
    expect(creates()).toHaveLength(2);
    expect(routed(router)).toContain(photo.threadId);
    expect(activeEditor()).toBe(copy);
    expect(launchTab(scopedThreadKey(photo))).toBe("editor:photocraft");
    expect(useLauncherThreads.getState().get(scopedThreadKey(photo))?.active).toBe(
      `editor:${copy}`,
    );
    const guest = document.querySelector<HTMLElement>(`[data-guest="${copy}"]`);
    expect(guest).not.toBeNull();
    expect(guest!.getBoundingClientRect().width).toBeGreaterThan(0);
    expect(visibleChatEditor()).toBe(copy);
    expect(useLauncherThreads.getState().get(scopedThreadKey(photo))?.tabs).toEqual([
      "editor:photocraft",
      `editor:${copy}`,
    ]);
    // The copy is window-local: only its PhotoCraft chat records it, never the chat it was opened from.
    expect(useLauncherThreads.getState().get(scopedThreadKey(fig))?.tabs).toEqual([
      "editor:figcraft",
    ]);
    expect(useLauncherThreads.getState().get(scopedThreadKey(photo))?.tabs).toEqual([
      "editor:photocraft",
      `editor:${copy}`,
    ]);
    await router.navigate({ to: "/$environmentId/$threadId", params: fig });
    await vi.waitFor(() => expect(routed(router)).toContain(fig.threadId));
    // The test session has no FigCraft tab to mount, so the pane must at least release the copy.
    expect(activeEditor()).not.toBe(copy);
    expect(useLauncherThreads.getState().get(scopedThreadKey(fig))?.active).toBe("editor:figcraft");
    await router.navigate({ to: "/$environmentId/$threadId", params: photo });
    await vi.waitFor(() => expect(routed(router)).toContain(photo.threadId));
    expect(activeEditor()).toBe(copy);
    expect(creates()).toHaveLength(2);
    expect(useComposerDraftStore.getState().getComposerDraft(photo)?.prompt).toBe("PINE");
    expect(useComposerDraftStore.getState().getComposerDraft(fig)?.prompt).toBe("CEDAR");
  } finally {
    if (copy) closeEditor(copy);
    setEditor(null);
    localStorage.removeItem("agent-native:launcher-preview");
    useLauncherThreads.setState(new Map(), true);
  }
});
