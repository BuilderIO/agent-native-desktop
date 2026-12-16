import { createMemoryHistory, useRouter } from "@tanstack/react-router";
import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { WS_METHODS } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { applyDispatchCatalog, DESKTOP_WORKSPACES } from "@agent-native/shell";
import { enableLauncherPreview } from "~/lib/appLauncher";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { useLauncherThreads } from "~/launcherThreadTabs";
import "~/index.css";
import { AppRoot } from "~/AppRoot";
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
  launchFakeThread,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";
import { closeEditor } from "./library";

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
vi.mock(import("~/env"), async (original) => ({ ...(await original()), isElectron: true }));
const mock = vi.hoisted(() => ({
  saved: false,
  preview: vi.fn(async () => ({ url: "data:text/html,<h1>Reading list</h1>" })),
}));
vi.mock("./sourceClient", async (original) => ({
  ...(await original<typeof import("./sourceClient")>()),
  hasSource: true,
  hasT3: false,
  source: async ({ action }: { action: string }) => {
    if (action === "create") return { workspace: "/projects/new-app", id: "reading" };
    if (action === "localWorkspace") return { workspace: "/projects/new-app" };
    if (action === "localPreview") return mock.preview();
    if (action === "localSave") mock.saved = true;
    if (action === "localOpen") return { url: "data:text/html,<h1>Saved reading list</h1>" };
    if (action === "localList")
      return {
        apps: mock.saved ? [{ id: "reading", name: "Reading list", canRollback: false }] : [],
      };
    return {};
  },
}));
const draft = DraftId.make("reading-list");
vi.mock(import("./useSourceChat"), async (original) => ({
  ...(await original()),
  useSourceChat: () => {
    const router = useRouter();
    return async (workspace: string) => {
      expect(workspace).toBe("/projects/new-app");
      useComposerDraftStore
        .getState()
        .setLogicalProjectDraftThreadId(
          "reading-app",
          scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID),
          draft,
          { envMode: "local" },
        );
      await router.navigate({ to: "/draft/$draftId", params: { draftId: draft } });
      return draft;
    };
  },
}));

it("starts a new app with just chat, opens the first working preview and respects a closed pane", async () => {
  using _environment = installFakeEnvironment([], {
    providers: [CODEX_PROVIDER],
    acceptCommands: true,
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  using _file = answerRpc(WS_METHODS.projectsReadFile, () =>
    Effect.succeed({
      relativePath: "t3.json",
      byteLength: 0,
      contents: "",
      truncated: false,
      exists: false,
    }),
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
    await page.viewport(1280, 832);
    await using app = await render(<AppRoot router={router} />, { router: false });
    await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await button("Create new app").click();
    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toBeVisible();
    await expect.element(button("Build a reading list")).toBeVisible();
    await page.screenshot({ path: "test-results/new-app-start.png" });
    const heading = page.getByRole("heading", { name: "What would you like to build?" });
    await expect.element(heading).toBeVisible();
    expect(app.container.querySelectorAll("h1")).toHaveLength(1);
    const stack = app.container
      .querySelector("[data-chat-composer-stack]")!
      .getBoundingClientRect();
    const surface = app.container
      .querySelector("[data-chat-composer-overlay]")!
      .getBoundingClientRect();
    expect(Math.abs(stack.left + stack.width / 2 - surface.left - surface.width / 2)).toBeLessThan(
      5,
    );
    expect(
      app.container.querySelector('[data-chat-composer-stack] input[type="search"]'),
    ).toBeNull();
    expect(app.container.querySelectorAll("[data-editor-suggestions] button")).toHaveLength(3);
    expect(button("Preview").query()).toBeNull();
    expect(page.getByTestId("launcher-home").query()).toBeNull();
    expect(mock.preview).not.toHaveBeenCalled();
    await page.viewport(840, 800);
    await expect.element(heading).toBeVisible();
    await expect.element(button("Make a habit tracker")).toBeVisible();
    await page.screenshot({ path: "test-results/new-app-narrow.png" });
    await page.viewport(1280, 832);
    await button("Build a reading list").click();
    await expect.element(editor).toHaveTextContent("Build a reading list");
    await page.screenshot({ path: "test-results/new-app-idea.png" });
    const store = useComposerDraftStore.getState();
    const ref = { environmentId: ENVIRONMENT_ID, threadId: store.getDraftSession(draft)!.threadId };
    const finish = (n: number) => launchFakeThread(threadWithHistory(ref.threadId, n));
    mock.preview.mockRejectedValueOnce(new Error("Missing index"));
    await act(async () => {
      store.markDraftThreadPromoting(draft, ref);
      finish(1);
      await router.navigate({ to: "/$environmentId/$threadId", params: ref });
      store.finalizePromotedDraftThread(draft);
    });
    await vi.waitFor(() => expect(mock.preview).toHaveBeenCalledTimes(1));
    expect(button("Preview").query()).toBeNull();
    const snapshot = Promise.withResolvers<{ url: string }>();
    mock.preview.mockReturnValueOnce(snapshot.promise);
    await act(() => {
      finish(2);
    });
    await vi.waitFor(() => expect(mock.preview).toHaveBeenCalledTimes(2));
    const close = button("Close app pane");
    await act(async () => {
      await router.navigate({ to: "/", search: {} });
    });
    await act(async () => {
      snapshot.resolve({ url: "data:text/html,<h1>Reading list</h1>" });
      await snapshot.promise;
    });
    await vi.waitFor(() => expect(close.query()).toBeNull());
    await act(async () => {
      await router.navigate({ to: "/$environmentId/$threadId", params: ref });
    });
    await expect.element(close).toBeVisible();
    const options = button("App options");
    const item = (name: string) => page.getByRole("menuitem", { name, exact: true });
    const checkStrip = async () => {
      await expect.element(options).toBeVisible();
      const dots = options.element().getBoundingClientRect();
      const x = close.element().getBoundingClientRect();
      expect(dots.top).toBe(x.top);
      expect(x.left - dots.right).toBeGreaterThanOrEqual(0);
      expect(x.left - dots.right).toBeLessThan(12);
      expect(button("Hide chat").query()).toBeNull();
      expect(button("Preview").query()).toBeNull();
      expect(button("Publish to App Store").query()).toBeNull();
    };
    await checkStrip();
    const frame = app.container.querySelector("[data-style-tab] iframe");
    expect(frame?.getAttribute("src")).toContain("Reading list");
    await page.screenshot({ path: "test-results/new-app-preview.png" });
    await options.click();
    await expect.element(item("Keep in My Apps")).toBeEnabled();
    expect(item("Preview").query()).toBeNull();
    expect(item("Publish to App Store").query()).toBeNull();
    await userEvent.keyboard("{Escape}");
    await close.click();
    await vi.waitFor(() => expect(close.query()).toBeNull());
    await act(() => {
      finish(3);
    });
    await page.screenshot({ path: "test-results/new-app-closed.png" });
    await act(async () => {
      await router.navigate({ to: "/", search: {} });
      await router.navigate({ to: "/$environmentId/$threadId", params: ref });
    });
    await expect.element(editor).toBeVisible();
    await vi.waitFor(() => expect(close.query()).toBeNull());
    expect(mock.preview).toHaveBeenCalledTimes(2);
    await page.screenshot({ path: "test-results/new-app-return.png" });
    await button("Open app pane").click();
    await checkStrip();
    expect(app.container.querySelector("[data-style-tab] iframe")).toBe(frame);
    await options.click();
    await item("Keep in My Apps").click();
    await vi.waitFor(() =>
      expect(app.container.querySelector("[data-style-tab] iframe")?.getAttribute("src")).toContain(
        "Saved reading list",
      ),
    );
    for (const width of [1280, 840]) {
      await page.viewport(width, 800);
      await checkStrip();
      await options.click();
      await expect.element(item("Publish to App Store")).toBeEnabled();
      await expect.element(item("Hide chat")).toBeEnabled();
      expect(item("Preview").query()).toBeNull();
      expect(item("Save changes").query()).toBeNull();
      await page.screenshot({ path: `test-results/new-app-actions-${width}.png` });
      await userEvent.keyboard("{Escape}");
    }
    await options.click();
    await item("Publish to App Store").click();
    await button("Close listing").click();
    await checkStrip();

    // Return through Recent without a mounted editor that remembers the build draft.
    await page.viewport(1280, 832);
    const goHome = async () => {
      await button("My Apps").first().click();
      await vi.waitFor(() => expect(router.state.location.pathname).toBe("/"));
    };
    await goHome();
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#a5d8ff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((value) => resolve(value!)));
    const file = new File([blob], "tile.png", { type: blob.type });
    await act(() => {
      closeEditor("local:reading");
      store.setPrompt(ref, "Keep my book open");
      store.addImage(ref, {
        type: "image",
        id: "tile",
        name: file.name,
        mimeType: file.type,
        sizeBytes: file.size,
        previewUrl: canvas.toDataURL(),
        file,
      });
    });
    const path = `/${ref.environmentId}/${ref.threadId}`;
    const recent = () =>
      page.elementLocator(
        app.container.querySelector<HTMLElement>(`[data-sidebar-row="${scopedThreadKey(ref)}"]`)!,
      );
    await recent().click();
    const expectChat = async () => {
      await expect.element(editor).toBeVisible();
      expect(router.state.location.pathname).toBe(path);
      await expect.element(editor).toHaveTextContent("Keep my book open");
      await expect.element(page.getByRole("img", { name: file.name })).toBeVisible();
    };
    await expectChat();
    await checkStrip();
    const saved = app.container.querySelector("[data-style-tab] iframe");
    expect(saved).not.toBeNull();
    await button("Close chat sidebar").click();
    await expect.element(editor).not.toBeVisible();
    await button("Chat").click();
    await expectChat();
    expect(app.container.querySelector("[data-style-tab] iframe")).toBe(saved);
    await options.click();
    await item("Hide chat").click();
    await expect.element(editor).not.toBeVisible();
    expect(router.state.location.pathname).toBe(path);
    await goHome();
    await recent().click();
    await checkStrip();
    await expect.element(editor).not.toBeVisible();
    await options.click();
    await item("Edit with agent").click();
    await expectChat();
    expect(app.container.querySelector("[data-style-tab] iframe")).toBe(saved);
    await page.screenshot({ path: "test-results/new-app-chat-restored.png" });
  } finally {
    mock.saved = false;
    closeEditor("local:reading");
    applyDispatchCatalog(null);
    useLauncherThreads.setState(new Map(), true);
    localStorage.removeItem("agent-native:launcher-preview");
  }
});
