import { acceptAttachmentUploads } from "../../../test/attachmentUploads";
import { createMemoryHistory } from "@tanstack/react-router";
import { layoutStorage } from "@agent-native/shell/layoutPreferences";
import { appThread, launchTab } from "./appThread";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { createModelCapabilities } from "@t3tools/shared/model";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import { setExploringWithoutAI } from "~/lib/appLauncher";
import {
  acquire,
  activeEditor,
  closeEditor,
  editors,
  pendingAppSetup,
  rememberNativeInstall,
  requestStoreDetail,
  selectLauncherPage,
  removeEditor,
  setEditor,
  visibleChatEditor,
} from "./library";
import { applyThemeColorPreview, getDefaultThemeColors } from "~/themePalette";
import { refreshTheme } from "~/hooks/useTheme";
import { nativeAccessibility, nativeExternalListing } from "./nativeExternalClient";
import { modJobStore } from "./modJobs";
import { showThreadTab, useLauncherThreads } from "~/launcherThreadTabs";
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
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { waitForProject, waitForThreadShell } from "~/state/entities";
import {
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  PROJECT_ID,
  dispatchedCommands,
  setFakeProviders,
  answerRpc,
  installFakeEnvironment,
  launchFakeThread,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { act, render, stubGlobal } from "../../../test/render";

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

const native = vi.hoisted(() => ({
  source: vi.fn(async (_input: { action: string; id?: string }): Promise<object> => ({})),
}));
vi.mock("./sourceClient", async (load) => ({
  ...(await load<typeof import("./sourceClient")>()),
  hasT3: true,
  hasSource: true,
  source: native.source,
}));

const project = { environmentId: ENVIRONMENT_ID, id: PROJECT_ID };
const openScratchProject = vi.fn(async (): Promise<typeof project | null> => project);
vi.mock("~/hooks/useScratchProject", async (original) => ({
  ...(await original<typeof import("~/hooks/useScratchProject")>()),
  useScratchProject: () => ({
    scratchEnvironmentId: () => ENVIRONMENT_ID,
    scratchWorkspaceRootFor: () => null,
    openScratchProject,
  }),
}));

// One input event, where typing a key at a time takes seconds on a loaded CI runner.
const insertText = (text: string) => cdp().send("Input.insertText", { text });

const missingCodex = {
  ...CODEX_PROVIDER,
  installed: false,
  status: "error",
  auth: { status: "unknown" },
  message: "Could not start Codex CLI.",
};

async function docsLauncher(providers: readonly (typeof CODEX_PROVIDER)[]) {
  await using stack = new AsyncDisposableStack();
  stack.use(installFakeEnvironment([], { providers, acceptCommands: true }));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  // Fresh drafts wait for the workspace's t3.json defaults before first send.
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
  const sent = () => dispatchedCommands().filter((command) => command.type === "message.dispatch");
  const launches: string[] = [];
  const launchModels: ModelSelection[] = [];
  stack.use(
    answerRpc(
      ORCHESTRATION_V2_WS_METHODS.launchThread,
      (input: { initialMessage?: { text: string }; modelSelection: ModelSelection }) => {
        launchModels.push(input.modelSelection);
        launches.push(input.initialMessage?.text ?? "");
        return Effect.never;
      },
    ),
  );
  stack.defer(() => {
    hideWorkspaceApp();
    applyDispatchCatalog(null);
    useLauncherThreads.setState(new Map(), true);
    // Unmounting AppRoot leaves the fake environment's thread shells alive for the next test.
    appAtomRegistry.reset();
  });
  const catalog = {
    builder: true,
    apps: DESKTOP_WORKSPACES[0]!.apps.map((app) => ({
      path: app.startPath,
      name: app.displayName,
    })),
  };
  applyDispatchCatalog(catalog);
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  await page.viewport(1240, 800);
  const app = stack.use(await render(<AppRoot router={router} />, { router: false }));
  const scratch = await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
  const docs = workspaceAppEntries().find((entry) => entry.displayName === "Docs")!;
  expect(docs).toBeDefined();
  const editor = page.getByTestId("composer-editor");
  const created = () => dispatchedCommands().filter((command) => command.type === "thread.create");
  const resources = stack.move();
  return {
    router,
    app,
    scratch,
    docs,
    catalog,
    editor,
    sent,
    launches,
    launchModels,
    created,
    [Symbol.asyncDispose]: () => resources.disposeAsync(),
  };
}

function mockGhosttyDownload() {
  const app = editors.find((app) => app.id === "ghostty")!;
  let installed = false;
  const download = Promise.withResolvers<void>();
  native.source.mockImplementation(async ({ action, id }) => {
    if (id !== app.id) return {};
    if (action === "nativeExternalInstall") {
      await download.promise;
      installed = true;
    }
    return {
      ...(action === "nativeExternalPrepareEdit"
        ? {
            workspace: "/workspace/render",
            prompt: "Ghostty · Customize settings\n\nEdit this app profile.",
          }
        : {}),
      nativeExternal: {
        id,
        editableWorkspace: "/profile/ghostty",
        installed,
        supported: true,
        verified: true,
        source: "managed",
        running: false,
        version: "1.4.0",
        mods: nativeExternalListing(id)!.mods.map((mod) => ({ ...mod, enabled: false })),
      },
    };
  });
  return { app, download, installed: () => installed };
}

it("labels the sidebar destination and page Apps & Mods", async () => {
  await using _launcher = await docsLauncher([]);
  const destination = page.getByRole("button", { name: "Apps & Mods", exact: true });
  await expect.element(destination).toBeVisible();
  await destination.click();
  await expect.element(page.getByRole("heading", { name: "Apps & Mods", level: 1 })).toBeVisible();
});

async function clearGhosttyDownload(app: ReturnType<typeof mockGhosttyDownload>["app"]) {
  useComposerDraftStore
    .getState()
    .clearDraftThread(DraftId.make("store-setup:" + ENVIRONMENT_ID + ":ghostty"));
  requestStoreDetail(null);
  selectLauncherPage("home");
  closeEditor(app.id);
  await removeEditor(app);
  native.source.mockReset();
  setExploringWithoutAI(false);
}

it("keeps the mods page full width after Get without AI until a mod is selected", async () => {
  const { app, download, installed } = mockGhosttyDownload();
  setExploringWithoutAI(true);
  try {
    await using launcher = await docsLauncher([]);
    requestStoreDetail(app.id);
    await launcher.router.navigate({ to: "/", hash: "store" });
    const get = page.getByRole("button", { name: "Get Ghostty" }).first();
    await expect.element(get).toHaveAttribute("data-store-morph", "action");
    await get.click();
    await expect.element(page.getByRole("heading", { name: "Let’s add some mods" })).toBeVisible();
    await expect
      .element(
        page
          .getByRole("status")
          .filter({ hasText: /Ghostty/ })
          .first(),
      )
      .toHaveAttribute("data-store-morph", "action");
    expect(
      native.source.mock.calls.filter(([req]) => req.action === "nativeExternalInstall"),
    ).toHaveLength(1);
    const prompt = page.getByRole("textbox", { name: "What would you like to change?" });
    await prompt.click();
    await insertText("Give each project its own tab color");
    const mods = page.getByRole("region", { name: "Ghostty mods", exact: true });
    const next = page.getByRole("button", { name: "Next in Ghostty mods" });
    await next.click();
    await expect.poll(() => Math.abs(mods.element().scrollLeft)).toBeGreaterThan(0);
    await expect
      .element(page.getByRole("button", { name: "View all mods", exact: true }))
      .not.toBeInTheDocument();
    expect(mods.element().scrollWidth).toBeGreaterThan(mods.element().clientWidth);
    await expect.element(prompt).toHaveTextContent("Give each project its own tab color");
    await page.getByRole("button", { name: "Get Fix errors" }).first().click();
    const chooser = page.getByRole("region", { name: "Connect AI" });
    await expect.element(chooser).toBeVisible();
    expect(installed()).toBe(false);
    download.resolve();
    await expect
      .element(page.getByRole("button", { name: "Open Ghostty", exact: true }).first())
      .toBeVisible();
    await expect
      .element(page.getByRole("heading", { name: "Customize Ghostty any way you like" }))
      .toBeVisible();
    expect(visibleChatEditor()).toBeNull();
    expect(native.source).not.toHaveBeenCalledWith({ action: "nativeExternalLaunch", id: app.id });
    await expect.element(chooser).toBeVisible();
    expect(chooser.element().closest("[data-app-split-chat]")).toBeTruthy();
    expect(chooser.element().textContent).toContain(
      "Choose an account to add “Fix errors” to Ghostty.",
    );
    await chooser.getByRole("button", { name: "Close", exact: true }).click();
    await vi.waitFor(() => expect(launcher.router.state.location.pathname).not.toBe("/"));
    expect(visibleChatEditor()).toBeNull();
    await expect.element(prompt).toHaveTextContent("Give each project its own tab color");
    await prompt.click();
    await userEvent.keyboard("{Enter}");
    const popover = page.getByRole("dialog", { name: "Connect AI" });
    await expect.element(popover.getByText("ChatGPT", { exact: true })).toBeVisible();
    await expect.element(popover.getByText("Claude", { exact: true })).toBeVisible();
    await expect.element(chooser).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Submit message", exact: true }).last())
      .toBeEnabled();
    await userEvent.keyboard("{Escape}");
    await expect.element(popover).not.toBeInTheDocument();
    await expect.element(prompt).toHaveTextContent("Give each project its own tab color");
    expect(native.source).not.toHaveBeenCalledWith({
      action: "nativeExternalPrepareEdit",
      id: app.id,
    });
    expect(native.source.mock.calls.some(([r]) => r.action === "nativeExternalSetMod")).toBe(false);
    expect(launcher.sent()).toHaveLength(0);
  } finally {
    await clearGhosttyDownload(app);
  }
});

it("opens Ghostty after Get without AI and restores its route after returning to Apps", async () => {
  const { app, download } = mockGhosttyDownload();
  setExploringWithoutAI(true);
  try {
    await using launcher = await docsLauncher([]);
    requestStoreDetail(app.id);
    await launcher.router.navigate({ to: "/", hash: "store" });
    await page.getByRole("button", { name: "Get Ghostty", exact: true }).first().click();
    download.resolve();
    await expect.element(page.getByRole("button", { name: "Open Ghostty" }).first()).toBeVisible();
    await page.getByRole("button", { name: "Open Ghostty" }).first().click();
    await vi.waitFor(() =>
      expect(native.source).toHaveBeenCalledWith({
        action: "nativeExternalLaunch",
        id: app.id,
        front: true,
      }),
    );
    expect(native.source.mock.calls.some(([r]) => r.action === "nativeExternalSetMod")).toBe(false);
    expect(launcher.sent()).toHaveLength(0);
    const route = launcher.router.state.location.pathname;
    await page.getByRole("button", { name: "Back to Apps & Mods" }).click();
    await expect.element(page.getByRole("region", { name: "Apps", exact: true })).toBeVisible();
    expect(launcher.router.state.location.pathname).toBe("/");
    expect(visibleChatEditor()).toBeNull();
    await launcher.router.navigate({ href: route });
    await expect.element(page.getByRole("button", { name: "Open Ghostty" }).first()).toBeVisible();
  } finally {
    await clearGhosttyDownload(app);
  }
});

function desktopLauncherBridge() {
  return stubGlobal("desktopBridge", {
    ...window.desktopBridge,
    getClientPlatform: () => "linux",
    getLocalEnvironmentEnabled: () => true,
    getLocalEnvironmentBootstraps: () => [],
    getWindowZoomFactor: () => 1,
    onMenuAction: () => () => {},
    appShortcuts: { onOpen: () => () => {} },
    native: { onOpenApp: () => () => {} },
  });
}

it("keeps the newly connected model on the first Store customization", async () => {
  const { app, download } = mockGhosttyDownload();
  const { stickyActiveProvider, stickyModelSelectionByProvider } = useComposerDraftStore.getState();
  setExploringWithoutAI(true);
  try {
    await using launcher = await docsLauncher([]);
    requestStoreDetail(app.id);
    await launcher.router.navigate({ to: "/", hash: "store" });
    await page.getByRole("button", { name: "Get Ghostty", exact: true }).first().click();
    const prompt = page.getByRole("textbox", { name: "What would you like to change?" });
    await expect.element(prompt).toBeVisible();
    download.resolve();
    await expect
      .element(page.getByRole("button", { name: "Open Ghostty", exact: true }).first())
      .toBeVisible();
    // Enter can submit with the prompt visible but its Connect AI button below the fold.
    await page.viewport(1240, 630);
    prompt.element().scrollIntoView({ block: "end", behavior: "instant" });
    await prompt.click();
    using _bridge = desktopLauncherBridge();
    await insertText("Suggest three themes.");
    await userEvent.keyboard("{Enter}");
    const popover = page.getByRole("dialog", { name: "Connect AI" });
    await expect.element(popover).toBeVisible();
    await act(() =>
      setFakeProviders([
        {
          ...CODEX_PROVIDER,
          models: [
            CODEX_PROVIDER.models[0],
            {
              ...CODEX_PROVIDER.models[1],
              isDefault: true,
              capabilities: createModelCapabilities({
                optionDescriptors: [
                  {
                    id: "reasoningEffort",
                    label: "Reasoning effort",
                    type: "select",
                    options: [
                      { id: "low", label: "Low" },
                      { id: "medium", label: "Medium", isDefault: true },
                    ],
                    currentValue: "medium",
                  },
                ],
              }),
            },
          ],
        },
      ]),
    );
    expect(launcher.launches).toHaveLength(0);
    const chatgpt = popover.getByRole("button").filter({ hasText: "ChatGPT" });
    await expect.element(chatgpt.getByText("Continue", { exact: true })).toBeVisible();
    await chatgpt.click();
    await expect.element(popover).not.toBeInTheDocument();
    await vi.waitFor(
      () =>
        expect(launcher.launchModels).toMatchObject([
          {
            instanceId: CODEX_PROVIDER.instanceId,
            model: "gpt-6.3-astra",
          },
        ]),
      { timeout: 5000 },
    );
    expect(launcher.launches).toEqual([expect.stringContaining("Suggest three themes.")]);
    await expect
      .element(page.getByRole("button", { name: "GPT-6.3 Astra, Medium" }).first())
      .toBeVisible();
  } finally {
    useComposerDraftStore
      .getState()
      .clearDraftThread(DraftId.make("store-setup:" + ENVIRONMENT_ID + ":ghostty"));
    useComposerDraftStore.setState({ stickyActiveProvider, stickyModelSelectionByProvider });
    requestStoreDetail(null);
    selectLauncherPage("home");
    closeEditor(app.id);
    await removeEditor(app);
    native.source.mockReset();
    setExploringWithoutAI(false);
  }
});

it("sends the Store customization once from the new app workspace", async () => {
  const { app, download } = mockGhosttyDownload();
  setExploringWithoutAI(true);
  try {
    await using launcher = await docsLauncher([]);
    requestStoreDetail(app.id);
    await launcher.router.navigate({ to: "/", hash: "store" });

    await page.getByRole("button", { name: "Get Ghostty", exact: true }).first().click();
    const prompt = page.getByRole("textbox", { name: "What would you like to change?" });
    await expect.element(prompt).toBeVisible();
    download.resolve();
    await expect
      .element(page.getByRole("button", { name: "Open Ghostty", exact: true }).first())
      .toBeVisible();
    using _bridge = desktopLauncherBridge();
    await act(() =>
      setFakeProviders([
        {
          ...CLAUDE_PROVIDER,
          models: [
            ...CLAUDE_PROVIDER.models,
            { ...CLAUDE_PROVIDER.models[0]!, slug: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
          ],
          skills: [
            {
              name: "theme",
              path: "/skills/theme/SKILL.md",
              description: "Customize colors and typography",
              enabled: true,
            },
          ],
        },
      ]),
    );
    setExploringWithoutAI(false);
    await page.viewport(1400, 998);
    using uploads = acceptAttachmentUploads();
    await prompt.click();
    await insertText("$the");
    await expect
      .element(page.getByRole("option").filter({ hasText: "theme" }).first())
      .toBeVisible();
    await userEvent.keyboard("{Enter}");
    await insertText("Give each project its own tab color.");
    const input = document.querySelector<HTMLInputElement>(
      '[data-setup-composer] input[type="file"]',
    )!;
    const transfer = new DataTransfer();
    transfer.items.add(
      new File(["Work   #008883\nPersonal   #8769ec"], "palette.txt", { type: "text/plain" }),
    );
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(uploads.bytes.size).toBe(1));
    await page.getByRole("button", { name: "Submit message", exact: true }).last().click();
    await vi.waitFor(() =>
      expect(launcher.launches).toEqual([
        expect.stringContaining("$theme Give each project its own tab color. [palette.txt]"),
      ]),
    );
    expect(launcher.launches[0]).toContain("[Ghostty · Customize settings]");
    expect(launcher.sent()).toHaveLength(0);
  } finally {
    requestStoreDetail(null);
    selectLauncherPage("home");
    closeEditor(app.id);
    await removeEditor(app);
    native.source.mockReset();
    setExploringWithoutAI(false);
  }
});

it("skips an empty mod step and keeps the prompt on the setup page when AI setup is dismissed", async () => {
  const app = editors.find((a) => a.id === "opendaw")!;
  native.source.mockImplementation(async ({ action }) => {
    if (action === "reviewedList") return { reviewedStatus: { items: [], busy: false } };
    if (action === "editorInstall") throw new Error("fixture: cannot install");
    return { apps: [] };
  });
  setExploringWithoutAI(true);
  try {
    await using launcher = await docsLauncher([]);
    requestStoreDetail(app.id);
    await launcher.router.navigate({ to: "/", hash: "store" });
    await page.getByRole("button", { name: "Get openDAW" }).first().click();
    const tryAgain = page.getByRole("button", { name: "Try again", exact: true }).first();
    const resume = page.getByRole("button", { name: "Connect AI", exact: true }).first();
    await expect.element(tryAgain).toBeVisible();
    await expect.element(resume).toBeVisible();
    expect(
      tryAgain.element().compareDocumentPosition(resume.element()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const prompt = page.getByRole("textbox", { name: "What would you like to change?" });
    await expect.element(prompt).toBeVisible();
    await expect
      .element(page.getByRole("heading", { name: "Let’s add some mods" }))
      .not.toBeInTheDocument();
    expect(document.body.innerText).not.toMatch(/No mods yet|fixture: cannot install/);
    await resume.click();
    const pane = page.getByRole("region", { name: "Connect AI" });
    await expect.element(pane).toBeVisible();
    await expect.element(pane.getByText("Why?", { exact: true })).not.toBeInTheDocument();
    await pane.getByRole("button", { name: "Close", exact: true }).click();
    await expect.element(tryAgain).toBeVisible();
    await expect.element(resume).toBeVisible();
    await expect.element(prompt).toBeVisible();
    expect(launcher.sent()).toHaveLength(0);
  } finally {
    requestStoreDetail(null);
    selectLauncherPage("home");
    native.source.mockReset();
    setExploringWithoutAI(false);
  }
});

it("offers Try again before Connect AI on the setup page, retries twice in a row while keeping the user's draft, and shows plain space/download copy", async () => {
  const app = editors.find((a) => a.id === "hyperframes")!;
  let attempts = 0;
  native.source.mockImplementation(async ({ action, id }) => {
    if (action === "reviewedList") return { reviewedStatus: { items: [], busy: false } };
    if (action === "open" && id === "hyperframes") {
      attempts += 1;
      if (attempts === 1)
        throw new Error(
          "Not enough free space to install HyperFrames. Free up disk space and try again.",
        );
      if (attempts === 2)
        throw new Error("Could not download HyperFrames. Check your connection and try again.");
      return { version: "0.10.42" };
    }
    return { apps: [] };
  });
  setExploringWithoutAI(true);
  try {
    await using launcher = await docsLauncher([]);
    requestStoreDetail(app.id);
    await launcher.router.navigate({ to: "/", hash: "store" });
    await page.getByRole("button", { name: "Get HyperFrames" }).first().click();

    const tryAgain = page.getByRole("button", { name: "Try again", exact: true }).first();
    const connectAi = page.getByRole("button", { name: "Connect AI", exact: true }).first();
    await expect.element(tryAgain).toBeVisible();
    await expect.element(connectAi).toBeVisible();
    expect(
      tryAgain.element().compareDocumentPosition(connectAi.element()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await expect
      .element(
        page.getByText(
          "Not enough free space to install HyperFrames. Free up disk space and try again.",
        ),
      )
      .toBeVisible();
    expect(document.body.innerText).not.toContain("Check your connection");

    const prompt = page.getByRole("textbox", { name: "What would you like to change?" });
    await prompt.click();
    await insertText("Add chapter markers");
    await expect.element(prompt).toHaveTextContent("Add chapter markers");

    await tryAgain.click();
    await expect
      .element(
        page.getByText("Could not download HyperFrames. Check your connection and try again."),
      )
      .toBeVisible();
    expect(attempts).toBe(2);
    await expect.element(prompt).toHaveTextContent("Add chapter markers");

    await tryAgain.click();
    await vi.waitFor(() => expect(attempts).toBe(3));
    expect(launcher.sent()).toHaveLength(0);
  } finally {
    requestStoreDetail(null);
    selectLauncherPage("home");
    closeEditor(app.id);
    await removeEditor(app);
    native.source.mockReset();
    setExploringWithoutAI(false);
  }
});

it("offers Try again before Connect AI on the inline Store notice and retries twice in a row while keeping the Store filter", async () => {
  const app = editors.find((a) => a.id === "hyperframes")!;
  let attempts = 0;
  native.source.mockImplementation(async ({ action, id }) => {
    if (action === "open" && id === "hyperframes") {
      attempts += 1;
      if (attempts === 1)
        throw new Error(
          "Not enough free space to install HyperFrames. Free up disk space and try again.",
        );
      if (attempts === 2)
        throw new Error("Could not download HyperFrames. Check your connection and try again.");
      return { version: "0.10.42" };
    }
    return { apps: [] };
  });
  setExploringWithoutAI(true);
  try {
    await using launcher = await docsLauncher([]);
    await launcher.router.navigate({ to: "/", hash: "store" });
    const search = page.getByRole("searchbox").first();
    await search.fill("HyperFrames");
    await page.getByRole("button", { name: "Get HyperFrames" }).first().click();

    const tryAgain = page.getByRole("button", { name: "Try again", exact: true }).first();
    const connectAi = page.getByRole("button", { name: "Connect AI", exact: true }).first();
    await expect.element(tryAgain).toBeVisible();
    await expect.element(connectAi).toBeVisible();
    expect(
      tryAgain.element().compareDocumentPosition(connectAi.element()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await expect
      .element(
        page.getByText(
          "Not enough free space to install HyperFrames. Free up disk space and try again.",
        ),
      )
      .toBeVisible();
    await expect.element(search).toHaveValue("HyperFrames");

    await tryAgain.click();
    await expect
      .element(
        page.getByText("Could not download HyperFrames. Check your connection and try again."),
      )
      .toBeVisible();
    expect(attempts).toBe(2);
    await expect.element(search).toHaveValue("HyperFrames");

    await tryAgain.click();
    await vi.waitFor(() => expect(attempts).toBe(3));
    expect(launcher.sent()).toHaveLength(0);
  } finally {
    selectLauncherPage("home");
    closeEditor(app.id);
    await removeEditor(app);
    native.source.mockReset();
    setExploringWithoutAI(false);
  }
});

it("keeps B's failure in the top notice while showing A's failure and Try again on A's card, including after B is dismissed", async () => {
  const firstPending = Promise.withResolvers<never>();
  const secondPending = Promise.withResolvers<never>();
  let plannotatorAttempts = 0;
  let hyperframesAttempts = 0;
  native.source.mockImplementation(async ({ action, id }) => {
    if (action === "open" && id === "hyperframes") {
      hyperframesAttempts += 1;
      if (hyperframesAttempts === 1) return firstPending.promise;
      return { version: "0.10.42" };
    }
    if (action === "open" && id === "plannotator") {
      plannotatorAttempts += 1;
      if (plannotatorAttempts === 1) return secondPending.promise;
      return { version: "0.29.29" };
    }
    return { apps: [] };
  });
  setExploringWithoutAI(true);
  try {
    await using launcher = await docsLauncher([]);
    await launcher.router.navigate({ to: "/", hash: "store" });
    await page.getByRole("tab", { name: "Apps" }).click();
    await page.getByRole("button", { name: "Get HyperFrames", exact: true }).click();
    await page.getByRole("button", { name: "Get Plannotator", exact: true }).click();
    await vi.waitFor(() => {
      expect(hyperframesAttempts).toBe(1);
      expect(plannotatorAttempts).toBe(1);
    });

    // B fails first, then A fails later: B stays in the top notice while A shows on A's card.
    secondPending.reject(
      new Error("Could not download Plannotator. Check your connection and try again."),
    );
    await expect
      .element(
        page.getByText("Could not download Plannotator. Check your connection and try again."),
      )
      .toBeVisible();
    firstPending.reject(
      new Error("Not enough free space to install HyperFrames. Free up disk space and try again."),
    );
    await expect
      .element(
        page.getByText(
          "Not enough free space to install HyperFrames. Free up disk space and try again.",
        ),
      )
      .toBeVisible();
    // B's message stays in the top notice and dismissing B leaves A's card failure and Try again intact.
    await expect
      .element(
        page.getByText("Could not download Plannotator. Check your connection and try again."),
      )
      .toBeVisible();
    await page.getByRole("button", { name: "Dismiss", exact: true }).click();
    await expect
      .element(
        page.getByText("Could not download Plannotator. Check your connection and try again."),
      )
      .not.toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          "Not enough free space to install HyperFrames. Free up disk space and try again.",
        ),
      )
      .toBeVisible();

    // Even after B succeeds and opens, returning to Store still shows A's failure and Try again on A's card.
    await page.getByRole("button", { name: "Get Plannotator", exact: true }).click();
    await vi.waitFor(() => expect(activeEditor()).toBe("plannotator"));
    closeEditor("plannotator");
    selectLauncherPage("store");
    await launcher.router.navigate({ to: "/", hash: "store" });
    await page.getByRole("tab", { name: "Apps" }).click();
    await expect
      .element(
        page.getByText(
          "Not enough free space to install HyperFrames. Free up disk space and try again.",
        ),
      )
      .toBeVisible();

    // Retrying A from A's card runs HyperFrames again without re-running Plannotator.
    await page.getByRole("button", { name: "Try again", exact: true }).first().click();
    await vi.waitFor(() => expect(hyperframesAttempts).toBe(2));
    expect(plannotatorAttempts).toBe(2);
  } finally {
    selectLauncherPage("home");
    closeEditor("plannotator");
    closeEditor("hyperframes");
    await removeEditor(editors.find((a) => a.id === "plannotator")!);
    await removeEditor(editors.find((a) => a.id === "hyperframes")!);
    native.source.mockReset();
    setExploringWithoutAI(false);
  }
});

it("attaches only requested Meetily text, clears on focus change and never sends it", async () => {
  const phrase = "leave out the gift card page";
  native.source.mockClear();
  native.source.mockImplementation(async ({ action, id }) => {
    if (action === "nativeSelection") return { nativeSelectedText: phrase };
    if (id === "meetily")
      return {
        nativeExternal: {
          id,
          installed: true,
          running: true,
          verified: true,
          source: "managed",
          supported: true,
          version: "0.5.1",
          mods: nativeExternalListing(id)!.mods.map((mod) => ({ ...mod, enabled: false })),
        },
      };
    return {};
  });
  const access = vi.spyOn(nativeAccessibility, "granted").mockResolvedValue(false);
  const request = vi.spyOn(nativeAccessibility, "request").mockResolvedValue(undefined);
  try {
    await using launcher = await docsLauncher([CLAUDE_PROVIDER]);
    rememberNativeInstall("meetily", "0.5.1");
    await page
      .getByRole("region", { name: "Apps", exact: true })
      .getByRole("button", { name: "Meetily Community", exact: true })
      .click();
    await page.getByRole("button", { name: "Chat", exact: true }).first().click();
    const attach = page.getByRole("button", { name: "Attach Meetily Community selection" });
    await attach.click();
    await expect.element(page.getByRole("button", { name: "Allow Accessibility" })).toBeVisible();
    expect(request).not.toHaveBeenCalled();
    expect(native.source).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "nativeSelection" }),
    );
    access.mockResolvedValue(true);
    await attach.click();
    await expect.element(page.getByText(phrase)).toBeVisible();
    expect(native.source).toHaveBeenCalledWith({ action: "nativeSelection", id: "meetily" });
    await page.getByRole("button", { name: "Remove Selected text from context" }).click();
    await expect.element(page.getByText(phrase)).not.toBeInTheDocument();
    await attach.click();
    await expect.element(page.getByText(phrase)).toBeVisible();
    window.dispatchEvent(new Event("blur"));
    await expect.element(page.getByText(phrase)).not.toBeInTheDocument();
    expect(launcher.sent()).toHaveLength(0);
    expect(layoutStorage.getItem("agent-native:app-chats:v1")).not.toContain(phrase);
  } finally {
    closeEditor("meetily");
    native.source.mockReset();
    request.mockRestore();
    access.mockRestore();
  }
});

it("opens the managed Ghostty chat once and shares only a requested selection", async () => {
  native.source.mockClear();
  let selection = "";
  native.source.mockImplementation(async ({ action, id }) => {
    if (action === "nativeSelection") return { nativeSelectedText: selection };
    if (id === "ghostty")
      return {
        nativeExternal: {
          id,
          installed: true,
          supported: true,
          verified: true,
          source: "managed",
          running: true,
          version: "1.4.0",
          mods: nativeExternalListing(id)!.mods.map((mod) => ({ ...mod, enabled: false })),
        },
      };
    return {};
  });
  try {
    await using launcher = await docsLauncher([CLAUDE_PROVIDER]);
    const { router, created, sent, editor } = launcher;
    rememberNativeInstall("ghostty", "1.4.0");
    const open = async (first = false) => {
      await expect.element(page.getByRole("region", { name: "Apps", exact: true })).toBeVisible();
      await page
        .getByRole("region", { name: "Apps", exact: true })
        .getByRole("button", { name: "Ghostty", exact: true })
        .click();
      expect(native.source).toHaveBeenCalledWith({
        action: "nativeExternalLaunch",
        id: "ghostty",
        front: true,
      });
      if (first) {
        await expect
          .element(page.getByRole("button", { name: "Chat", exact: true }).first())
          .toBeVisible();
        expect(visibleChatEditor()).toBeNull();
        await page.getByRole("button", { name: "Chat", exact: true }).first().click();
      }
      await expect.element(editor).toBeVisible();
    };
    await open(true);
    expect(created()).toHaveLength(1);
    await expect.element(page.getByRole("button", { name: "Show Ghostty" })).toBeVisible();
    const path = router.state.location.pathname;
    await userEvent.click(editor);
    await insertText("Explain this error");
    await page.getByRole("button", { name: "My Apps", exact: true }).first().click();
    await open();
    expect(router.state.location.pathname).toBe(path);
    expect(created()).toHaveLength(1);
    await expect.element(editor).toHaveTextContent("Explain this error");
    await expect.element(page.getByRole("button", { name: "Get Fix errors" })).toBeVisible();
    const attach = page.getByRole("button", { name: "Attach Ghostty selection" });
    expect(native.source).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "nativeSelection" }),
    );
    await page.screenshot({ path: "test-results/ghostty-chat.png" });
    const { innerWidth, innerHeight } = window;
    const permissions = vi.spyOn(nativeAccessibility, "granted").mockResolvedValue(false);
    const request = vi.spyOn(nativeAccessibility, "request").mockResolvedValue(undefined);
    try {
      await attach.click();
      await expect.element(page.getByRole("button", { name: "Allow Accessibility" })).toBeVisible();
      expect(request).not.toHaveBeenCalled();
      expect(native.source).not.toHaveBeenCalledWith(
        expect.objectContaining({ action: "nativeSelection" }),
      );
      await page.getByRole("button", { name: "Allow Accessibility" }).click();
      expect(request).toHaveBeenCalledOnce();
      permissions.mockResolvedValue(true);
      await attach.click();
      await expect.element(page.getByText("No selected text available")).toBeVisible();
      selection = "synthetic build failed";
      await attach.click();
      await expect.element(page.getByText(selection)).toBeVisible();
      applyThemeColorPreview(getDefaultThemeColors("dark"), "dark", undefined);
      await page.viewport(780, 650);
      await page.screenshot({ path: "test-results/ghostty-selection.png" });
      refreshTheme();
      expect(layoutStorage.getItem("agent-native:app-chats:v1")).not.toContain(selection);
      expect(sent()).toHaveLength(0);
      await page.getByRole("button", { name: "Remove Selected text from context" }).click();
      await expect.element(page.getByText(selection)).not.toBeInTheDocument();
      await attach.click();
      await expect.element(page.getByText(selection)).toBeVisible();
      await userEvent.click(editor);
      await userEvent.keyboard("{End}{Enter}");
      await vi.waitFor(() => expect(sent()).toHaveLength(1));
      expect(sent()[0]?.context?.records).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            payload: expect.objectContaining({
              appId: "ghostty",
              note: expect.stringContaining("Never run or insert"),
              selection: expect.stringContaining(selection),
              liveAppState: expect.stringContaining("native-external"),
            }),
          }),
        ]),
      );
      await expect.element(attach).toBeVisible();
      expect(native.source).not.toHaveBeenCalledWith(
        expect.objectContaining({ action: "nativeExternalSetMod" }),
      );
    } finally {
      permissions.mockRestore();
      request.mockRestore();
      refreshTheme();
      await page.viewport(innerWidth, innerHeight);
    }
  } finally {
    closeEditor("ghostty");
    native.source.mockReset();
  }
});

it("keeps a new Docs draft while connecting AI, hiding chat and restoring the app", async () => {
  await using launcher = await docsLauncher([]);
  const { router, app, docs, editor, sent, launches, created: createdCommands } = launcher;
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
  expect(dispatchedCommands().filter((command) => command.type === "thread.create")).toHaveLength(
    0,
  );
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect.element(editor).toBeVisible();
  const path = router.state.location.pathname;
  const created = createdCommands();
  expect(created).toHaveLength(1);
  expect(created[0]).toMatchObject({ originApp: shellAppKey(docs), title: "Agent-Native Docs" });
  expect(path).toBe("/" + ENVIRONMENT_ID + "/" + created[0]!.threadId);
  expect(sent()).toEqual([]);
  expect(launches).toEqual([]);
  await act(() => setFakeProviders([missingCodex]));
  await userEvent.click(editor);
  await insertText("Summarize this document");
  const connect = page.getByRole("button", { name: "Connect AI", exact: true });
  await expect.element(connect).toBeVisible();
  await connect.click();
  const setup = page.getByRole("dialog", { name: "Connect AI" });
  await expect.element(setup).toBeVisible();
  expect(router.state.location.pathname).toBe(path);
  await setup.getByRole("button", { name: "Close", exact: true }).click();
  await expect.element(editor).toHaveTextContent("Summarize this document");
  expect(app.container.textContent).not.toContain(missingCodex.message);
  await connect.click();
  await expect.element(setup).toBeVisible();
  await act(() => setFakeProviders([missingCodex, CLAUDE_PROVIDER]));
  const claude = setup.getByRole("button", { name: /Claude.*Continue/ });
  await expect.element(claude).toBeVisible();
  await claude.click();
  await expect.element(setup).not.toBeInTheDocument();
  await expect.element(editor).toHaveTextContent("Summarize this document");
  expect(router.state.location.pathname).toBe(path);
  expect(app.container.textContent).not.toContain(missingCodex.message);
  expect([...useLauncherThreads.getState().values()]).toMatchObject([
    { active: "workspace:" + shellAppKey(docs), chat: true },
  ]);
  await act(() => {
    toggleWorkspaceAppChat();
  });
  await expect.element(editor).not.toBeVisible();
  const reopen = page.getByRole("button", { name: "Chat", exact: true });
  await expect.element(reopen).toHaveAttribute("title", "Chat");
  expect(reopen.element().textContent).toBe("");
  await reopen.click();
  await expect.element(editor).toBeVisible();
  expect(
    app.container.querySelector("[data-new-chat-beside-app]")?.getAttribute("aria-label"),
  ).toBe("New chat");
  await expect.element(editor).toHaveTextContent("Summarize this document");
  expect(router.state.location.pathname).toBe(path);
  expect(openScratchProject).toHaveBeenCalledTimes(2);
  expect(sent()).toEqual([]);
  expect(launches).toEqual([]);
});

it("restores a Docs chat after its window-local tabs and app entry are lost, then sends once", async () => {
  await using launcher = await docsLauncher([CLAUDE_PROVIDER]);
  const { router, app, scratch, docs, catalog, editor, sent, launches, created } = launcher;
  await act(async () => {
    await openWorkspaceApp(docs, "fullPage", { persist: false });
  });
  await vi.waitFor(() => expect(created()).toHaveLength(1));
  await act(() => {
    toggleWorkspaceAppChat();
  });
  await expect.element(editor).toBeVisible();
  await userEvent.click(editor);
  await insertText("Summarize this document");
  await expect.element(editor).toHaveTextContent("Summarize this document");
  const docsRef = { environmentId: ENVIRONMENT_ID, threadId: created()[0]!.threadId };
  const key = scopedThreadKey(docsRef);
  // Drop the whole window-local tab strip, then revisit the original route.
  await act(async () => {
    hideWorkspaceApp();
    await router.navigate({ to: "/", search: {} });
    useLauncherThreads.setState(new Map(), true);
    applyDispatchCatalog({ ...catalog, apps: catalog.apps.filter((app) => app.name !== "Docs") });
    await router.navigate({ to: "/$environmentId/$threadId", params: docsRef });
  });
  expect(workspaceAppEntries().some((app) => app.displayName === "Docs")).toBe(false);
  expect(useLauncherThreads.getState().has(key)).toBe(false);
  const row = app.container.querySelector('[data-sidebar-row="' + key + '"]');
  expect(row?.getAttribute("aria-label")).toMatch(/^Agent-Native Docs(,|$)/);
  expect(row?.querySelectorAll("[data-app-icon]")).toHaveLength(1);
  await act(() => {
    applyDispatchCatalog(catalog);
  });
  await vi.waitFor(() =>
    expect(useLauncherThreads.getState().get(key)?.active).toBe("workspace:" + shellAppKey(docs)),
  );
  await expect.element(editor).toHaveTextContent("Summarize this document");
  expect(
    await appThread(scratch, `workspace:${shellAppKey(docs)}`, docs.displayName, docs),
  ).toEqual(docsRef);
  await userEvent.click(editor);
  const heading = () => app.container.querySelector("[data-chat-header] h2")?.textContent;
  await vi.waitFor(() => expect(heading()).toBe("Claude"));
  await userEvent.keyboard("{End}{Enter}");
  await vi.waitFor(
    () =>
      expect(sent()).toMatchObject([
        {
          text: "Summarize this document",
          threadId: created()[0]!.threadId,
          titleSeed: "Agent-Native Docs",
          context: { appChat: true },
          modelSelection: {
            instanceId: CLAUDE_PROVIDER.instanceId,
            model: CLAUDE_PROVIDER.models[0]!.slug,
          },
        },
      ]),
    { timeout: 4000 },
  );
  expect(launches).toEqual([]);
  expect(created()).toHaveLength(1);
  // Deliver the asynchronous shell update, then reload the route without its window-local tabs.
  expect(heading()).toBe("Claude");
  await act(() => {
    launchFakeThread({
      id: docsRef.threadId,
      title: "Document summary",
      originApp: shellAppKey(docs),
      runs: [],
      items: [],
    });
  });
  await vi.waitFor(() => expect(heading()).toBe("Document summary"));
  await act(async () => {
    hideWorkspaceApp();
    await router.navigate({ to: "/", search: {} });
    useLauncherThreads.setState(new Map(), true);
    await router.navigate({ to: "/$environmentId/$threadId", params: docsRef });
  });
  await vi.waitFor(() => expect(heading()).toBe("Document summary"));
  expect(sent()).toHaveLength(1);
  const persisted = JSON.parse(layoutStorage.getItem("agent-native:app-chats:v1")!);
  expect(persisted.state.launchByThread[key].workspace).not.toHaveProperty("url");
  expect(created()).toHaveLength(1);
  expect(sent()).toHaveLength(1);
});

it("resumes the new chat for the original app after losing window-local tabs", async () => {
  await using launcher = await docsLauncher([CLAUDE_PROVIDER]);
  const { app, docs, router, scratch, created } = launcher;
  await act(async () => {
    await openWorkspaceApp(docs, "panel", { persist: false });
  });
  await vi.waitFor(() => expect(created()).toHaveLength(1));
  await page.getByRole("button", { name: "New tab", exact: true }).click();
  const picker = page.getByTestId("app-pane-picker");
  await expect.element(picker).toBeVisible();
  await expect.element(picker.getByRole("button", { name: "Side chat" })).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await expect.element(picker).not.toBeInTheDocument();
  await userEvent.click(
    app.container.querySelector<HTMLButtonElement>("[data-new-chat-beside-app]")!,
  );
  await expect.element(page.getByRole("navigation", { name: "Chats", exact: true })).toBeVisible();
  const draftId = DraftId.make(router.state.location.pathname.split("/").at(-1)!);
  const draft = useComposerDraftStore.getState().getDraftSession(draftId)!;
  const ref = { environmentId: ENVIRONMENT_ID, threadId: draft.threadId };
  await act(async () => {
    hideWorkspaceApp();
    await router.navigate({ to: "/", search: {} });
    useLauncherThreads.setState(new Map(), true);
    useComposerDraftStore.getState().clearDraftThread(draftId);
    launchFakeThread({
      id: ref.threadId,
      title: "Review the edits",
      createdAt: DateTime.makeUnsafe(draft.createdAt),
      runs: [],
      items: [],
    });
    await waitForThreadShell(ref);
  });
  expect(
    await appThread(scratch, `workspace:${shellAppKey(docs)}`, docs.displayName, docs),
  ).toEqual(ref);
  expect(created()).toHaveLength(1);
});

it("joins concurrent editor opens and restores an older app draft instead of creating another", async () => {
  using _environment = installFakeEnvironment([], { providers: [], acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const sent = () => dispatchedCommands().filter((command) => command.type === "message.dispatch");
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
    await using _app = await render(<AppRoot router={router} />, { router: false });
    const scratch = await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
    const [first, second] = await Promise.all([
      appThread(scratch, "editor:figcraft", "FigCraft", null),
      appThread(scratch, "editor:figcraft", "FigCraft", null),
    ]);
    expect(first).toEqual(second);
    expect(launchTab(scopedThreadKey(first))).toBe("editor:figcraft");
    const persisted = JSON.parse(layoutStorage.getItem("agent-native:app-chats:v1")!);
    expect(persisted.state.launchByThread[scopedThreadKey(first)]).toEqual({ editor: "figcraft" });
    expect(await appThread(scratch, "editor:figcraft", "FigCraft", null)).toEqual(first);
    const clips = workspaceAppEntries().find((app) => app.displayName === "Clips")!;
    const draftId = DraftId.make("older-clips");
    const store = useComposerDraftStore.getState();
    store.setLogicalProjectDraftThreadId(
      "old-clips",
      scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID),
      draftId,
      { originApp: shellAppKey(clips) },
    );
    store.setPrompt(draftId, "Keep this older note");
    const oldId = store.getDraftSession(draftId)!.threadId;
    const restored = await appThread(
      scratch,
      `workspace:${shellAppKey(clips)}`,
      clips.displayName,
      clips,
    );
    expect(restored.threadId).toBe(oldId);
    expect(store.getComposerDraft(restored)?.prompt).toBe("Keep this older note");
    expect(store.getDraftSession(draftId)).toBeNull();
    expect(dispatchedCommands().filter((command) => command.type === "thread.create")).toHaveLength(
      2,
    );
    expect(sent()).toEqual([]);
    store.clearDraftThread(restored);
  } finally {
    hideWorkspaceApp();
    applyDispatchCatalog(null);
    useLauncherThreads.setState(new Map(), true);
  }
});

it("keeps Connect AI and the unsent draft after closing the last editor tab", async () => {
  using _environment = installFakeEnvironment([], {
    providers: [missingCodex],
    acceptCommands: true,
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  setExploringWithoutAI(true);
  const board = editors.find((app) => app.id === "excalidraw")!;
  try {
    const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
    await router.load();
    await page.viewport(1240, 800);
    // AppRoot supplies the in-memory router.
    await using app = await render(<AppRoot router={router} />, { router: false });
    const scratch = await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
    const ref = await appThread(scratch, "editor:excalidraw", board.name, null);
    const key = scopedThreadKey(ref);
    await act(async () => {
      await acquire({ ...board, url: "about:blank" }, "open");
      setEditor(board.id, true);
      showThreadTab(key, "editor:excalidraw", true, board.name);
      await router.navigate({ to: "/$environmentId/$threadId", params: ref });
    });
    const editor = page.getByTestId("composer-editor");
    const connect = page.getByRole("button", { name: "Connect AI", exact: true });
    await userEvent.click(editor);
    await insertText("Keep my drawing notes");
    await expect.element(connect).toBeVisible();
    const path = router.state.location.pathname;
    await page.getByRole("button", { name: "Close Excalidraw", exact: true }).click();
    await page.getByRole("button", { name: "Confirm", exact: true }).click();
    await vi.waitFor(() => expect(useLauncherThreads.getState().get(key)?.tabs).toEqual([]));
    await expect.element(editor).toHaveTextContent("Keep my drawing notes");
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
    expect(app.container.textContent).not.toContain(missingCodex.message);
    await expect.element(connect).toBeVisible();
    await connect.click();
    const setup = page.getByRole("dialog", { name: "Connect AI" });
    await setup.getByRole("button", { name: "Close", exact: true }).click();
    await expect.element(editor).toHaveTextContent("Keep my drawing notes");
    expect(router.state.location.pathname).toBe(path);
    expect(dispatchedCommands().filter((command) => command.type === "thread.create")).toHaveLength(
      1,
    );
    expect(dispatchedCommands().some((command) => command.type === "message.dispatch")).toBe(false);
  } finally {
    closeEditor(board.id);
    setExploringWithoutAI(false);
    useLauncherThreads.setState(new Map(), true);
  }
});

it("keeps the app tab distinct and delivers a late title only to its own chat", async () => {
  using _environment = installFakeEnvironment([], {
    providers: [CODEX_PROVIDER],
    acceptCommands: true,
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const board = editors.find((app) => app.id === "excalidraw")!;
  const other = editors.find((app) => app.id === "figcraft")!;
  try {
    const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
    await router.load();
    await page.viewport(1240, 800);
    // AppRoot supplies the in-memory router.
    await using app = await render(<AppRoot router={router} />, { router: false });
    const scratch = await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
    const open = async (entry: typeof board) => {
      const ref = await appThread(scratch, `editor:${entry.id}`, entry.name, null);
      await act(async () => {
        await acquire({ ...entry, url: "about:blank" }, "open");
        setEditor(entry.id, true);
        showThreadTab(scopedThreadKey(ref), `editor:${entry.id}`, true, entry.name);
        await router.navigate({ to: "/$environmentId/$threadId", params: ref });
      });
      return ref;
    };
    const heading = () => app.container.querySelector("[data-chat-header] h2")?.textContent;
    const tab = () =>
      app.container.querySelector('[data-launcher-tab-target][aria-current="page"]')?.textContent;
    const drawing = await open(board);
    await vi.waitFor(() => expect([tab(), heading()]).toEqual(["Excalidraw", "ChatGPT"]));
    // Open the second editor from My Apps. Opening it inside the first chat
    // would correctly add a FigCraft tab to the drawing's own tab strip.
    await page.getByRole("button", { name: "My Apps", exact: true }).first().click();
    await vi.waitFor(() => expect(router.state.location.pathname).toBe("/"));
    await open(other);
    expect(useLauncherThreads.getState().get(scopedThreadKey(drawing))?.active).toBe(
      "editor:excalidraw",
    );
    await vi.waitFor(() => expect([tab(), heading()]).toEqual(["FigCraft", "ChatGPT"]));
    await act(() => {
      launchFakeThread({ id: drawing.threadId, title: "Signup flowchart", runs: [], items: [] });
    });
    await vi.waitFor(() =>
      expect(
        app.container.querySelector('[data-thread-item="' + scopedThreadKey(drawing) + '"]')
          ?.textContent,
      ).toContain("Signup flowchart"),
    );
    expect([tab(), heading()]).toEqual(["FigCraft", "ChatGPT"]);
    await act(() => router.navigate({ to: "/$environmentId/$threadId", params: drawing }));
    await vi.waitFor(() => expect([tab(), heading()]).toEqual(["Excalidraw", "Signup flowchart"]));
    expect(dispatchedCommands().some((c) => c.type === "message.dispatch")).toBe(false);
  } finally {
    closeEditor(board.id);
    closeEditor(other.id);
    useLauncherThreads.setState(new Map(), true);
  }
});

it.each(["Docs", "closed"])(
  "titles the original Calendar chat after restoring with the pane %s",
  async (pane) => {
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
      const scratch = await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
      const calendar = workspaceAppEntries().find((entry) => entry.displayName === "Calendar")!;
      const docs = workspaceAppEntries().find((entry) => entry.displayName === "Docs")!;
      const ref = await appThread(
        scratch,
        `workspace:${shellAppKey(calendar)}`,
        calendar.displayName,
        calendar,
      );
      const key = scopedThreadKey(ref);
      // The restored strip has no window-local name. Its selected tab can differ from the launch.
      await act(async () => {
        useLauncherThreads.setState(
          new Map([
            [
              key,
              {
                tabs: [`workspace:${shellAppKey(calendar)}`, `workspace:${shellAppKey(docs)}`],
                active: pane === "closed" ? null : `workspace:${shellAppKey(docs)}`,
                chat: true,
              },
            ],
          ]),
          true,
        );
        await router.navigate({ to: "/$environmentId/$threadId", params: ref });
      });
      const editor = page.getByTestId("composer-editor");
      await expect.element(editor).toBeVisible();
      await vi.waitFor(() =>
        expect(app.container.querySelector("[data-chat-header] h2")?.textContent).toBe("ChatGPT"),
      );
      expect(useLauncherThreads.getState().get(key)?.active).toBe(
        pane === "closed" ? null : `workspace:${shellAppKey(docs)}`,
      );
      await userEvent.click(editor);
      await insertText("Plan our kickoff");
      await userEvent.keyboard("{Enter}");
      await vi.waitFor(() =>
        expect(
          dispatchedCommands().filter((command) => command.type === "message.dispatch"),
        ).toMatchObject([
          { threadId: ref.threadId, titleSeed: "Calendar", context: { appChat: true } },
        ]),
      );
    } finally {
      hideWorkspaceApp();
      applyDispatchCatalog(null);
      useLauncherThreads.setState(new Map(), true);
    }
  },
);

it("shows the optional installs in the first editor chat without creating another thread", async () => {
  using _environment = installFakeEnvironment([], { providers: [], acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  // Other cases already launched Excalidraw and FigCraft. Use an editor
  // with no existing Recent so the one creation below is the real app chat.
  const photo = editors.find((app) => app.id === "photocraft")!;
  try {
    const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
    await router.load();
    await using app = await render(<AppRoot router={router} />, { router: false });
    await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
    const ids: string[] = [];
    await act(async () => {
      await acquire({ ...photo, url: "about:blank" }, "open", undefined, false, async () => {
        for (const name of ["Outline", "Palette"]) {
          const id = photo.id + ":" + name;
          const job = modJobStore.begin(
            [id],
            [{ id, appId: photo.id, name, installed: false, phase: "idle" }],
          )!;
          modJobStore.patch(job.id, (j) => ({ ...j, chat: "on-demand", status: "succeeded" }));
          ids.push(job.id);
          await pendingAppSetup(photo.id, job.id);
        }
      });
    });
    await vi.waitFor(() => expect(visibleChatEditor()).toBe(photo.id));
    const created = dispatchedCommands().filter((command) => command.type === "thread.create");
    expect(created).toHaveLength(1);
    const ref = { environmentId: ENVIRONMENT_ID, threadId: created[0]!.threadId };
    expect(ids).toHaveLength(2);
    for (const id of ids) expect(modJobStore.get(id)?.thread).toEqual(ref);
    expect(useLauncherThreads.getState().get(scopedThreadKey(ref))?.chat).toBe(true);
    // The chat holds the job without announcing it.
    expect(app.container.textContent).not.toContain("Installed Palette");
    expect(dispatchedCommands().some((command) => command.type === "message.dispatch")).toBe(false);
  } finally {
    closeEditor(photo.id);
    useLauncherThreads.setState(new Map(), true);
  }
});

// A PhotoCraft copy keeps its chat under PhotoCraft. Each visit to Home for the copy must find that
// chat; one click on Edit copy once started a new persisted thread on every visit.
it("opens the same chat on every Home visit for a PhotoCraft copy", async () => {
  using _environment = installFakeEnvironment([], { providers: [], acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  try {
    const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false });
    const scratch = await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
    const copy = await appThread(scratch, "editor:photo-copy-9", "Selection.png", null);
    for (let visit = 0; visit < 3; visit++)
      expect(await appThread(scratch, "editor:photo-copy-9", "Selection.png", null)).toEqual(copy);
    expect(await appThread(scratch, "editor:photocraft", "PhotoCraft", null)).toEqual(copy);
  } finally {
    useLauncherThreads.setState(new Map(), true);
  }
});
