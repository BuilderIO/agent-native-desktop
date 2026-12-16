import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { WS_METHODS } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import { expect } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { applyDispatchCatalog, DESKTOP_WORKSPACES } from "@agent-native/shell";
import { enableLauncherPreview } from "~/lib/appLauncher";
import { useComposerDraftStore } from "~/composerDraftStore";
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
  type FakeThread,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";
import { closeEditor } from "./library";

// Keep the build and cold return in separate browser files. Unmounting AppRoot
// leaves the environment's thread cache alive for the rest of the file.
export async function renderLocalApp(saved?: FakeThread) {
  await using stack = new AsyncDisposableStack();
  stack.use(
    installFakeEnvironment([], {
      providers: [CODEX_PROVIDER],
      acceptCommands: true,
    }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  stack.use(
    answerRpc(WS_METHODS.projectsReadFile, () =>
      Effect.succeed({
        relativePath: "t3.json",
        byteLength: 0,
        contents: "",
        truncated: false,
        exists: false,
      }),
    ),
  );
  enableLauncherPreview();
  stack.defer(() => {
    if (saved) {
      useComposerDraftStore
        .getState()
        .clearDraftThread({ environmentId: ENVIRONMENT_ID, threadId: saved.id });
    }
    closeEditor("local:reading");
    applyDispatchCatalog(null);
    useLauncherThreads.setState(new Map(), true);
    localStorage.removeItem("agent-native:launcher-preview");
  });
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
  // AppRoot owns the memory router for both launcher journeys.
  const app = stack.use(await render(<AppRoot router={router} />, { router: false }));
  await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const editor = page.getByTestId("composer-editor");
  const close = button("Close app pane");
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
  const resources = stack.move();
  return {
    app,
    router,
    button,
    editor,
    close,
    options,
    item,
    checkStrip,
    [Symbol.asyncDispose]: () => resources.disposeAsync(),
  };
}
