import { environmentThreadDetails } from "~/state/threads";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentServerConfigsAtom } from "~/state/server";
import { primaryEnvironmentIdAtom } from "~/state/primaryEnvironment";
import { importForInstall, sessionForThread } from "./installSession";
import { claimModTool } from "./modInstall";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { t3Guest } from "@agent-native/shell/t3Guest";
import { editorSourceById } from "@agent-native/shell/editorSources";
import { appControl } from "./liveAppState";
import type { publicationTurn } from "./publicationChat";
import { ModCollection } from "./ModCard";
import { ReviewMod, CommunityMods } from "./CommunityMods";
import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { StrictMode } from "react";
import { RegistryContext } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WorkspaceAppAutomation } from "../preview/WorkspaceAppAutomation";
import { act, render, stubGlobal } from "../../../test/render";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { TooltipProvider } from "../ui/tooltip";
import { AppPublishing, GitHubGet, AppListingPane, ChatGitHubImport } from "./CommunityApps";
import { Menu, MenuPopup, MenuTrigger } from "../ui/menu";
import { SidebarProvider } from "../ui/sidebar";
import { LauncherNavigation } from "./LauncherNavigation";
import { LauncherHome } from "./LauncherHome";
import { completeConnectAi, readConnectAi, closeConnectAi } from "~/lib/connectAi";
import { useAdaptationHost } from "./useAdaptationHost";
import { activeEditor, selectLauncherPage, closeEditor, requestStoreDetail } from "./library";
import { requestStoreGet } from "./storeGet";
import icon from "./icons/figcraft.png";
import first from "./gallery/figcraft-1.webp";
import second from "./gallery/figcraft-2.webp";

// Exercise the GitHub fallback on hosts without the managed editor installers.
vi.hoisted(() => {
  vi.stubGlobal("launcherPackages", { macToolsSupported: false });
});
const destination = { account: "d".repeat(64), name: "Designer" };
const openWorkspaceApp = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock("@agent-native/shell", async (original) => ({
  ...(await original<typeof import("@agent-native/shell")>()),
  openWorkspaceApp,
  currentWorkspaceAppMode: () => "panel",
}));
const background = vi.hoisted(() => vi.fn());
vi.mock("./backgroundAction", async (original) => ({
  ...(await original<typeof import("./backgroundAction")>()),
  useBackgroundAction: () => null,
  runBackgroundAction: background,
}));
const { source, nav } = vi.hoisted(() => ({
  source: vi.fn(),
  nav: vi.fn(),
}));
vi.unstubAllGlobals();
vi.mock("./publicationChat", () => ({
  publicationTurn: (async (id, _workspace, button, _title, instructions, register) => {
    const threadKey = "local:publisher";
    const confirmation = "clicked";
    const { confirmPublication } = await import("./publication");
    const invoke = (app: string, key: string) =>
      id.startsWith("local:")
        ? confirmPublication(key, app, confirmation)
        : appControl(
            { action: "publish", app, confirmation },
            {
              threadKey: key,
              threadId: "publisher",
              current: () => true,
              installReviewed: vi.fn(),
            },
          );
    expect(instructions(confirmation)).toContain(
      id.startsWith("local:") ? "app_open_publish_app" : "app_open_publish_mod",
    );
    const release = register!(threadKey, confirmation, () => button.isConnected);
    try {
      expect((await invoke(id, "local:other")).status).toBe("unavailable");
      expect((await invoke("other", threadKey)).status).toBe("unavailable");
      const result = invoke(id, threadKey);
      expect((await invoke(id, threadKey)).status).toBe("unavailable");
      // A blocked receipt is verified, then reported back as a tool failure.
      expect(["ok", "failed"]).toContain((await result).status);
      return "completed";
    } finally {
      release();
    }
  }) satisfies typeof publicationTurn,
}));
vi.mock("./library", async (original) => ({
  ...(await original<typeof import("./library")>()),
  acquireForMod: async () => true,
}));
vi.mock("./useAdaptationHost", () => ({ useAdaptationHost: vi.fn() }));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => vi.fn() }));
vi.mock("./sourceClient", async (original) => ({
  ...(await original<typeof import("./sourceClient")>()),
  source,
  hasSource: true,
  hasT3: true,
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => nav,
}));
const broker = vi.hoisted(() => ({ requests: undefined as unknown, respond: vi.fn() }));
vi.mock("~/state/preview", () => ({
  previewEnvironment: {
    workspaceAppRequests: () => broker.requests,
    workspaceAppRespond: "respond",
  },
}));
vi.mock("@t3tools/client-runtime/state/runtime", async (original) => ({
  ...(await original<typeof import("@t3tools/client-runtime/state/runtime")>()),
  runAtomCommand: async (_: unknown, command: unknown, payload: unknown) => {
    if (command === "respond") broker.respond(payload);
    return { _tag: "Success", value: undefined };
  },
}));
const { makeChat, send } = vi.hoisted(() => ({ makeChat: vi.fn(), send: vi.fn() }));
vi.mock("./modJobGateway", () => ({
  modJobGateway: { createThread: makeChat, sendTurn: send },
  resumeModJobs: vi.fn(),
}));
vi.mock("./modAppChat", async (original) => ({
  ...(await original<typeof import("./modAppChat")>()),
  openModChat: async (_router: unknown, ref: ScopedThreadRef) =>
    nav({ to: "/$environmentId/$threadId", params: ref }),
}));
vi.mock("~/state/waitForAtomValue", () => ({ waitForAtomValue: async () => true }));
let number = 0;
let currentConfig: unknown;
function setupAccount() {
  // Reconnecting updates the same fixture within a test.
  if (currentConfig) return;
  const read = appAtomRegistry.get.bind(appAtomRegistry);
  const account = vi.spyOn(appAtomRegistry, "get").mockImplementation((atom) => {
    if (atom === primaryEnvironmentIdAtom) return "local";
    if (atom === environmentServerConfigsAtom) return new Map([["local", currentConfig]]);
    return read(atom);
  });
  makeChat.mockImplementation(async () => ({
    environmentId: "local",
    threadId: ThreadId.make("import-" + ++number),
  }));
  send.mockClear();
  onTestFinished(() => {
    account.mockRestore();
    currentConfig = undefined;
  });
}
const listing = {
  name: "Studio",
  description: "Sketch layouts, refine typography and export your designs locally.",
  icon,
  tiles: [first, second],
  recipe: "output: public",
  repo: "example/studio",
  revision: "a".repeat(40),
  id: "studio",
  stars: 123,
};
function setup(
  model: string | null = "claude-sonnet-5-5",
  additional: "chatgpt" | { work: "ready" | "empty" | "legacy" } | null = null,
  provider = { instanceId: "claude", driver: "claudeAgent", displayName: "Claude" },
) {
  setupAccount();
  source.mockReset().mockImplementation(async ({ action }) => {
    if (action === "communityList") return { listings: [listing] };
    if (action === "communityPreview")
      return {
        listing,
        destination: { ...destination, repo: listing.repo },
        proposalDigest: "b".repeat(64),
      };
    if (action === "communityPublish")
      return { submission: { repo: listing.repo, revision: listing.revision, status: "approved" } };
    if (action === "githubImport")
      return { id: "studio", workspace: "/local/studio", prompt: "Build the local app." };
    return { apps: [] };
  });
  const account = {
    ...provider,
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated", profileId: "test" },
    models: [{ slug: model, name: provider.displayName, isCustom: false, capabilities: null }],
    slashCommands: [],
    skills: [],
  };
  const work = additional && additional !== "chatgpt" ? additional.work : null;
  const config = {
    providers: [
      ...(additional === "chatgpt"
        ? [
            {
              ...account,
              instanceId: "codex",
              driver: "codex",
              displayName: "ChatGPT",
              models: [{ slug: "gpt-6.3-astra", name: "GPT", isCustom: false, capabilities: null }],
            },
          ]
        : []),
      ...(model ? [account] : []),
      ...(work
        ? [
            {
              ...account,
              instanceId: "claude-work",
              displayName: "Claude Work",
              auth: { ...account.auth, profileId: "work" },
              models:
                work === "empty"
                  ? []
                  : account.models.map((entry) => ({ ...entry, isLegacy: work === "legacy" })),
            },
          ]
        : []),
    ],
    settings: {
      providerInstances: {
        [account.instanceId]: { driver: account.driver, enabled: true, config: {} },
        ...(work ? { "claude-work": { driver: account.driver, enabled: true, config: {} } } : {}),
      },
      projectSettingsOverrides: {},
    },
  };
  currentConfig = config;
  const start = vi.fn(async (_input?: unknown) => ({ _tag: "Success" }));
  send.mockImplementation(async (ref: ScopedThreadRef, text, context, install) => {
    const session = sessionForThread(ref)!;
    if (session.repository) {
      await start({
        input: { modelSelection: install.modelSelection, message: { text, context } },
      });
      await importForInstall(ref, session.repository.repo);
    } else if (session.active?.modId) {
      await claimModTool(ref, {
        operation: "appControl",
        action: "installMod",
        app: session.appId,
        mods: [session.active.modId],
      });
    }
  });
  vi.mocked(useAdaptationHost).mockReturnValue({
    localId: "local",
    platform: "linux",
    config,
    currentConfig: () => config,
    start,
    local: {
      ready: true,
      open: async (_: unknown, create: (ref: unknown) => Promise<unknown>) => {
        await create({ environmentId: "local", projectId: "project" });
        return { ok: true };
      },
    },
  } as unknown as ReturnType<typeof useAdaptationHost>);
  return start;
}
function Store() {
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <div className="h-screen bg-background text-foreground">
          <LauncherHome initialPage="store" entries={[]} onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
        </div>
      </TooltipProvider>
    </GTProvider>
  );
}
it("only opens the latest chat import when two requests name the same repository", async () => {
  using _bridge = stubGlobal("desktopBridge", {});
  const start = setup();
  nav.mockClear();
  broker.respond.mockClear();
  const detail = Atom.make({
    projection: {
      runs: [{ id: "import", userMessageId: "request", status: "running" }],
      messages: [{ id: "request", role: "user", runId: "import" }],
    },
  });
  using _detail = vi
    .spyOn(environmentThreadDetails, "quietThreadAtom")
    .mockReturnValue(detail as never);
  const request = (requestId: string, repo = listing.repo) =>
    AsyncResult.success({
      type: "request",
      connectionId: "connection",
      request: {
        requestId,
        threadId: "chat",
        input: { operation: "importGithubApp", installRunId: "import", repo },
      },
    });
  const requests = Atom.make(request("invalid", "example/.."));
  broker.requests = requests;
  const registry = AtomRegistry.make();
  const first = Promise.withResolvers<unknown>();
  const second = Promise.withResolvers<unknown>();
  source
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce({ cancelled: true })
    .mockReturnValueOnce(second.promise);
  await using _screen = await render(
    <RegistryContext.Provider value={registry}>
      <GTProvider translations={{ en: {} }} locale="en">
        <StrictMode>
          <WorkspaceAppAutomation
            environmentId={EnvironmentId.make("local")}
            visibleThreadId="chat"
          />
        </StrictMode>
      </GTProvider>
    </RegistryContext.Provider>,
  );
  try {
    await vi.waitFor(() => expect(broker.respond).toHaveBeenCalledOnce());
    expect(source).not.toHaveBeenCalled();
    await act(() => registry.set(requests, request("first")));
    await vi.waitFor(() => expect(source).toHaveBeenCalledOnce());
    await act(() => registry.set(requests, request("second")));
    await vi.waitFor(() => expect(source).toHaveBeenCalledTimes(3));
    expect(source).toHaveBeenNthCalledWith(2, {
      action: "cancelOpen",
      requestId: source.mock.calls[0]?.[0].requestId,
    });
    await act(async () => first.resolve({ id: "old", workspace: "/old", prompt: "Old" }));
    expect(start).not.toHaveBeenCalled();
    expect(nav).not.toHaveBeenCalled();
    await act(async () => second.resolve({ id: "studio", workspace: "/new", prompt: "New" }));
    await vi.waitFor(() => expect(activeEditor()).toBe("local:studio"));
    expect(start).toHaveBeenCalledOnce();
    expect(nav).toHaveBeenCalledOnce();
    expect(
      broker.respond.mock.calls.map(([reply]) => [
        reply.input.requestId,
        reply.input.result.status,
      ]),
    ).toEqual([
      ["invalid", "failed"],
      ["first", "failed"],
      ["second", "opened"],
    ]);
    expect(broker.respond.mock.calls[1]?.[0].input.result).toMatchObject({
      detail: "The import dialog was closed or replaced.",
    });
  } finally {
    closeEditor("local:studio");
    selectLauncherPage("home");
  }
});

it("offers a GitHub import for an unmatched app and keeps a pasted repository URL", async () => {
  setup("claude-opus-5-5");
  await page.viewport(1120, 740);
  await using screen = await render(<Store />);
  const search = screen.getByRole("searchbox", { name: "Search" });
  await search.fill("ardour");
  await expect.element(screen.getByText("No results found.")).toBeVisible();
  const action = screen.getByRole("button", { name: "Import from GitHub" });
  await expect.element(action).toBeVisible();
  expect(action.element().querySelector("svg.tabler-icon-brand-github")).toBeTruthy();
  await screen.getByRole("button", { name: "Clear search" }).click();
  await expect.element(search).toHaveValue("");
  await expect.element(action).not.toBeInTheDocument();
  await search.fill("ardour");
  await action.click();
  const url = page.getByRole("textbox", { name: "GitHub repository URL" });
  await expect.element(url).toHaveValue("");
  await page.getByRole("button", { name: "Cancel" }).click();
  await screen.getByRole("tab", { name: "Apps", exact: true }).click();
  const repo = "https://github.com/Ardour/ardour.git";
  await search.fill(repo);
  await page.viewport(470, 700);
  await expect.element(action).toBeVisible();
  await action.click();
  await expect.element(url).toHaveValue(repo);
  await expect
    .element(page.getByRole("dialog").getByRole("button", { name: "Import", exact: true }))
    .toBeEnabled();
  await page.getByRole("button", { name: "Cancel" }).click();
  await search.fill("JS Paint");
  await expect.element(action).not.toBeInTheDocument();
});

it("puts Import mod in the Mods tab and keeps a pasted mod link", async () => {
  setup("claude-opus-5-5");
  await page.viewport(1120, 740);
  await using screen = await render(<Store />);
  await screen.getByRole("tab", { name: "Mods", exact: true }).click();
  const header = screen.getByRole("button", { name: "Import mod", exact: true });
  await expect.element(header).toBeVisible();
  expect(screen.getByRole("button", { name: "Import", exact: true }).query()).toBeNull();
  const search = screen.getByRole("searchbox", { name: "Search" });
  const link = "https://github.com/example/focus-mod";
  await search.fill(link);
  await expect.element(screen.getByText("You can add a mod using its GitHub URL.")).toBeVisible();
  await screen.getByRole("button", { name: "Import mod from GitHub" }).click();
  await expect.element(page.getByRole("textbox", { name: "GitHub mod URL" })).toHaveValue(link);
  await page.getByRole("button", { name: "Cancel" }).click();
  await search.fill("no such mod");
  await screen.getByRole("button", { name: "Import mod from GitHub" }).click();
  await expect.element(page.getByRole("textbox", { name: "GitHub mod URL" })).toHaveValue("");
  await page.getByRole("button", { name: "Cancel" }).click();
  await search.fill("");
  await screen.getByRole("tab", { name: "Apps", exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Import", exact: true })).toBeVisible();
});

it("keeps the URL but withdraws the import when account setup is dismissed", async () => {
  setup(null);
  await using screen = await render(<Store />);
  await screen.getByRole("button", { name: "Import", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Import from GitHub" });
  const url = dialog.getByRole("textbox", { name: "GitHub repository URL" });
  await url.fill("Ardour/ardour");
  await dialog.getByRole("button", { name: "Connect AI" }).click();
  expect(readConnectAi()).toBeTruthy();
  await act(() => closeConnectAi());
  setup();
  completeConnectAi("claude");
  await expect.element(url).toHaveValue("Ardour/ardour");
  expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "githubImport" }));
  expect(send).not.toHaveBeenCalled();
});

it("continues GitHub import with a newly connected Claude without requiring Sonnet", async () => {
  setup(null);
  await using screen = await render(<Store />);
  try {
    await screen.getByRole("button", { name: "Import", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Import from GitHub" });
    const url = dialog.getByRole("textbox", { name: "GitHub repository URL" });
    const repo = "https://github.com/Ardour/ardour.git";
    await url.fill(repo);
    await dialog.getByRole("button", { name: "Connect AI" }).click();
    expect(readConnectAi()).not.toBeNull();
    const start = setup("claude-opus-5-5", "chatgpt");
    await act(async () =>
      completeConnectAi("claude", {
        instanceId: ProviderInstanceId.make("claude"),
        model: "claude-opus-5-5",
      }),
    );
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(source).toHaveBeenCalledWith({
      action: "githubImport",
      buildThread: expect.stringMatching(/^local:import-/),
      requestId: expect.any(String),
      repo: "Ardour/ardour",
    });
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          modelSelection: { instanceId: "claude", model: "claude-opus-5-5" },
        }),
      }),
    );
  } finally {
    closeConnectAi();
    closeEditor("local:studio");
    selectLauncherPage("home");
  }
});

it.each(["ready", "empty", "legacy"] as const)(
  "keeps the second Claude account from Connect AI with %s models",
  async (work) => {
    setup(null);
    await using screen = await render(<Store />);
    try {
      await screen.getByRole("button", { name: "Import", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Import from GitHub" });
      const url = dialog.getByRole("textbox", { name: "GitHub repository URL" });
      const instanceId = ProviderInstanceId.make("claude-work");
      const model = "claude-opus-5-5";
      await url.fill("example/studio");
      await dialog.getByRole("button", { name: "Connect AI" }).click();
      const request = readConnectAi();
      const initial = setup(model, { work });
      const selection = work === "ready" ? { instanceId, model } : null;
      await act(() => completeConnectAi("claude", selection, request, instanceId));

      if (!selection) {
        await expect.element(url).toHaveValue("example/studio");
        expect(source).not.toHaveBeenCalledWith(
          expect.objectContaining({ action: "githubImport" }),
        );
        expect(initial).not.toHaveBeenCalled();
        return;
      }
      const start = initial;
      await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
      expect(start).toHaveBeenCalledWith(
        expect.objectContaining({
          input: expect.objectContaining({ modelSelection: { instanceId, model } }),
        }),
      );
    } finally {
      closeConnectAi();
      closeEditor("local:studio");
      selectLauncherPage("home");
    }
  },
);

it.each(["My Apps", "Apps & Mods"])(
  "imports from %s through the shared GitHub dialog",
  async (destination) => {
    const start = setup();
    nav.mockClear();
    await page.viewport(1120, 780);
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <SidebarProvider className="h-screen">
            <aside className="w-56 shrink-0">
              <LauncherNavigation onNew={vi.fn()} />
            </aside>
            <LauncherHome entries={[]} onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
          </SidebarProvider>
        </TooltipProvider>
      </GTProvider>,
    );
    try {
      const sidebar = screen.getByRole("complementary");
      const home = sidebar.getByRole("button", { name: "My Apps", exact: true });
      const store = sidebar.getByRole("button", { name: "Apps & Mods", exact: true });
      await store.click();
      await expect.element(store).toHaveAttribute("aria-current", "page");
      await expect.element(home).toBeVisible();
      const main = screen.getByRole("main");
      const trigger = main.getByRole("button", { name: "Import", exact: true });
      await expect.element(trigger).toHaveLength(1);
      if (destination === "My Apps") {
        await home.click();
        await expect.element(home).toHaveAttribute("aria-current", "page");
      } else {
        await main.getByRole("tab", { name: "Apps", exact: true }).click();
      }
      await expect
        .element(main.getByRole("heading", { name: destination, level: 1 }))
        .toBeVisible();
      await expect.element(trigger).toHaveLength(1);
      await expect
        .element(main.getByRole("button", { name: "Import app" }))
        .not.toBeInTheDocument();
      await trigger.click();
      const dialog = page.getByRole("dialog", { name: "Import from GitHub" });
      const url = dialog.getByRole("textbox", { name: "GitHub repository URL" });
      await url.fill("example/cancelled");
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect.element(dialog).not.toBeInTheDocument();
      expect(start).not.toHaveBeenCalled();
      expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "githubImport" }));
      (trigger.element() as HTMLElement).focus();
      await userEvent.keyboard("{Enter}");
      await expect.element(url).toHaveValue("");
      await url.fill("https://github.com.example.org/owner/app");
      const submit = dialog.getByRole("button", { name: "Import", exact: true });
      await expect.element(submit).toBeDisabled();
      const alert = dialog.getByRole("alert");
      await expect.element(alert).toHaveClass("text-destructive");
      await expect
        .element(alert)
        .toHaveTextContent("Enter a GitHub repository URL like https://github.com/owner/repo.");
      await expect.element(url).toHaveAttribute("aria-invalid", "true");
      await url.fill("https://github.com/example/studio");
      await expect.element(alert).not.toBeInTheDocument();
      await expect.element(submit).toBeEnabled();
      if (destination === "Apps & Mods") await submit.click();
      else await userEvent.keyboard("{Enter}");
      await vi.waitFor(() =>
        expect(source).toHaveBeenCalledWith({
          action: "githubImport",
          buildThread: expect.stringMatching(/^local:import-/),
          requestId: expect.any(String),
          repo: "example/studio",
        }),
      );
      await expect.element(dialog).not.toBeInTheDocument();
      expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "localImport" }));
      expect(source.mock.calls.filter(([request]) => request.action === "githubImport")).toEqual([
        [
          {
            action: "githubImport",
            requestId: expect.any(String),
            repo: "example/studio",
            buildThread: "local:" + send.mock.calls[0]![0].threadId,
          },
        ],
      ]);
      expect(start).toHaveBeenCalledOnce();
      expect(start).toHaveBeenCalledWith(
        expect.objectContaining({
          input: expect.objectContaining({
            message: expect.objectContaining({ text: expect.stringContaining("example/studio") }),
          }),
        }),
      );
      expect(nav).toHaveBeenLastCalledWith({
        to: "/$environmentId/$threadId",
        params: { environmentId: "local", threadId: expect.any(String) },
      });
    } finally {
      closeEditor("local:studio");
      selectLauncherPage("home");
    }
  },
);
it("keeps an upstream update in its background conversation while staging the exact revision", async () => {
  setup();
  nav.mockClear();
  let staged = false;
  const target = "b".repeat(40);
  const receipt = Promise.withResolvers<{
    message: string;
    status: string;
    updateAvailable: boolean;
  }>();
  background.mockImplementationOnce(async ({ execute }) => {
    expect(staged).toBe(false);
    const result = await execute(new AbortController().signal);
    receipt.resolve(result);
    return result;
  });
  source.mockImplementation(async ({ action }) => {
    if (action === "githubStatus")
      return {
        github: {
          repo: listing.repo,
          revision: listing.revision,
          isPrivate: false,
          ...(staged ? { pending: target } : { update: target }),
        },
      };
    if (action === "localWorkspace") return { workspace: "/local/studio" };
    if (action === "githubUpdate") {
      staged = true;
      return { workspace: "/local/studio", prompt: "Review the restored revision." };
    }
    return {};
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <AppPublishing id="studio" disabled={false} onPublish={vi.fn()}>
        {(actions) => (
          <Menu>
            <MenuTrigger>App options</MenuTrigger>
            <MenuPopup>{actions}</MenuPopup>
          </Menu>
        )}
      </AppPublishing>
    </GTProvider>,
  );
  try {
    await screen.getByRole("button", { name: "App options" }).click();
    await page.getByRole("menuitem", { name: "Update from GitHub" }).click();
    expect(await receipt.promise).toMatchObject({
      status: "ok",
      updateAvailable: true,
      message: expect.stringContaining("Review the restored revision."),
    });
    expect(nav).not.toHaveBeenCalled();
    expect(page.getByRole("dialog").query()).toBeNull();
  } finally {
    closeEditor("local:studio");
  }
});
it("shows only curated community apps on Discover and keeps apps and mods searchable in Community", async () => {
  setup();
  const other = {
    ...listing,
    id: "note",
    repo: "jordan/notes",
    name: "Note Garden",
    description: "Organize your notes.",
    stars: 5,
    tiles: [],
    icon: "",
  };
  source.mockImplementation(async ({ action }) => {
    if (action === "communityList") return { listings: [{ ...listing, featured: true }, other] };
    if (action === "modDirectory")
      return {
        publicMods: [
          {
            repo: "jordan/mods",
            revision: listing.revision,
            digest: "compact",
            listing: {
              title: "Compact labels",
              summary: "Use shorter labels.",
              screenshots: [],
              extras: {},
            },
            mod: {
              app: "squoosh",
              base: editorSourceById("squoosh")!.revision,
              name: "Compact labels",
            },
          },
        ],
      };
    return { apps: [] };
  });
  await page.viewport(1120, 780);
  await using screen = await render(<Store />);
  const studio = screen.getByRole("button", { name: "Get Studio", exact: true });
  const notes = screen.getByRole("button", { name: "Get Note Garden", exact: true });
  const mod = screen.getByRole("button", { name: "Get Compact labels" });
  const search = screen.getByRole("searchbox", { name: "Search" });
  await expect.element(studio).toBeVisible();
  expect(notes.query()).toBeNull();
  await screen.getByRole("tab", { name: "Community", exact: true }).click();
  await expect.element(notes).toBeVisible();
  await expect.element(mod).toBeVisible();
  await page.viewport(372, 790);
  const main = screen.getByRole("main").element();
  expect(main.scrollWidth).toBeLessThanOrEqual(main.clientWidth);
  await page.viewport(1120, 780);
  await search.fill("jordan");
  await expect.element(notes).toBeVisible();
  await expect.element(mod).toBeVisible();
  expect(studio.query()).toBeNull();
  await search.fill("excalidraw");
  await expect.element(screen.getByText("No results found.")).toBeVisible();
  await search.fill("jordan");
  await screen.getByRole("tab", { name: "Discover" }).click();
  await expect.element(notes).toBeVisible();
  await expect.element(mod).toBeVisible();
  await search.fill("");
  await expect.element(studio).toBeVisible();
  expect(notes.query()).toBeNull();
  await screen
    .getByRole("region", { name: "Community apps" })
    .getByRole("button", { name: "See all" })
    .click();
  await expect.element(notes).toBeVisible();
  expect(source.mock.calls.filter(([request]) => request.action === "communityList")).toHaveLength(
    1,
  );
});

it.each(["empty", "populated"])(
  "offers import and creation when Community is %s",
  async (state) => {
    setup();
    source.mockImplementation(async ({ action }) => {
      if (action === "communityList") return { listings: state === "empty" ? [] : [listing] };
      if (action === "create") return { id: "new-app", workspace: "/local/new-app" };
      return { apps: [] };
    });
    await page.viewport(state === "empty" ? 960 : 360, 760);
    await using screen = await render(<Store />);
    await screen.getByRole("tab", { name: "Apps", exact: true }).click();
    const section = screen.getByRole("region", { name: "Community apps" });
    expect(!!screen.getByRole("tab", { name: "Community", exact: true }).query()).toBe(
      state === "populated",
    );
    await expect
      .element(
        state === "empty"
          ? section.getByText(
              "Import a GitHub repo or create an app, then publish it to Apps & Mods from My Apps.",
            )
          : section.getByRole("button", { name: "Get Studio" }),
      )
      .toBeVisible();

    expect(section.element().scrollWidth).toBeLessThanOrEqual(section.element().clientWidth);
    await section.getByRole("button", { name: "Import repo" }).click();
    const dialog = page.getByRole("dialog", { name: "Import from GitHub" });
    await dialog.getByRole("button", { name: "Cancel" }).click();
    expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "githubImport" }));
    try {
      await section.getByRole("button", { name: "Create app" }).click();
      await vi.waitFor(() => expect(activeEditor()).toBe("local:new-app"));
    } finally {
      closeEditor("local:new-app");
    }
  },
);
it("renders fallback artwork for listings without manifest or screenshots, links @owner, shows trust note, and reports", async () => {
  setup();
  const bareListing = {
    id: "plain-1",
    repo: "alice/plain-app",
    revision: "c".repeat(40),
    stars: 42,
    name: "Plain App",
    description: "",
    icon: "",
    tiles: [],
    recipe: "",
  };
  source.mockImplementation(async ({ action }) => {
    if (action === "communityList") return { listings: [listing, bareListing] };
    if (action === "communityReport") return {};
    if (action === "githubImport")
      return { id: "plain-1", workspace: "/local/plain-1", prompt: "Build the local app." };
    return { apps: [] };
  });
  await page.viewport(1120, 780);
  await using screen = await render(<Store />);
  await screen.getByRole("tab", { name: "Community", exact: true }).click();
  const section = screen.getByRole("region", { name: "Community apps" });
  const ownerLink = section.getByRole("link", { name: "@alice", exact: true });
  await expect.element(ownerLink).toHaveAttribute("href", "https://github.com/alice");
  const repoLink = section.getByRole("link", { name: /alice\/plain-app/ });
  await expect
    .element(repoLink)
    .toHaveAttribute("href", "https://github.com/alice/plain-app/tree/" + bareListing.revision);
  const plainCard = section.getByRole("article").nth(1);
  const fallbackImg = plainCard.element().querySelector("img");
  expect(fallbackImg?.getAttribute("src")).toMatch(/^data:image\/svg\+xml,/);
  expect(
    plainCard.element().querySelectorAll('[role="group"][aria-label="Screenshots"]'),
  ).toHaveLength(0);

  // Report sends POST payload with id, revision, and reason.
  await plainCard.getByRole("button", { name: "Report", exact: true }).click();
  const report = page.getByRole("dialog", { name: "What is wrong with this app?" });
  await expect.element(report).toBeVisible();
  await report.getByRole("textbox", { name: "What is wrong with this app?" }).fill("Broken build");
  await report.getByRole("button", { name: "Send report", exact: true }).click();
  await expect.element(plainCard.getByRole("status")).toHaveTextContent("Report sent.");
  expect(source).toHaveBeenCalledWith({
    action: "communityReport",
    id: "plain-1",
    revision: bareListing.revision,
    reason: "Broken build",
  });

  // Compact trust note with external @owner link and info popover appears before any code runs on Get.
  await section.getByRole("button", { name: "Get Plain App", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect
    .element(
      dialog.getByText(
        "Only install if you trust @alice. This code hasn’t been independently reviewed.",
      ),
    )
    .toBeVisible();
  const noteOwnerLinks = dialog.getByRole("link", { name: "@alice", exact: true }).all();
  expect(noteOwnerLinks.length).toBeGreaterThanOrEqual(2);
  for (const link of noteOwnerLinks) {
    expect(link.element().getAttribute("href")).toBe("https://github.com/alice");
    expect(link.element().getAttribute("target")).toBe("_blank");
  }
  await dialog.getByRole("button", { name: "About community code", exact: true }).click();
  await expect
    .element(
      page.getByText(
        "Community code can change any part of the app. It could read your files, run commands or send data over the internet.",
      ),
    )
    .toBeVisible();
  expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "githubImport" }));
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
});

it("installs the reviewed revision from Community", async () => {
  setup();
  await using screen = await render(<Store />);
  try {
    await screen.getByRole("tab", { name: "Community", exact: true }).click();
    const section = screen.getByRole("region", { name: "Community apps" });
    await section.getByRole("button", { name: "Get Studio", exact: true }).click();
    await expect
      .element(page.getByRole("dialog").getByRole("group", { name: "Screenshots" }))
      .toBeVisible();
    await expect
      .element(
        page.getByText(
          "Only install if you trust @example. This code hasn’t been independently reviewed.",
        ),
      )
      .toBeVisible();
    await page.getByRole("button", { name: "Import", exact: true }).click();
    await vi.waitFor(() =>
      expect(source).toHaveBeenCalledWith({
        action: "githubImport",
        buildThread: expect.stringMatching(/^local:import-/),
        requestId: expect.any(String),
        repo: listing.repo,
        revision: listing.revision,
      }),
    );
  } finally {
    closeEditor("local:studio");
  }
});
it("uses chat for a missing listing and distinguishes a malformed listing on refresh", async () => {
  setup();
  const prefix = "Error invoking remote method 'desktop:launcher-source': LauncherPackageError: ";
  source
    .mockRejectedValueOnce(new Error(prefix + "Add listing.json (at most 16 KiB)."))
    .mockRejectedValueOnce(new Error(prefix + "listing.json must be valid JSON."))
    .mockResolvedValueOnce({});
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <AppListingPane id="studio" close={vi.fn()} />
    </GTProvider>,
  );
  const generate = screen.getByRole("button", { name: "Generate Store listing" });
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("Ask your agent to prepare a listing.");
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  await expect.element(generate).not.toBeInTheDocument();
  const refresh = screen.getByRole("button", { name: "Refresh" });
  await refresh.click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("listing.json must be valid JSON.");
  await refresh.click();
  await expect.element(generate).not.toBeInTheDocument();
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
});

it.each([
  "This project appears to require a native desktop app. Use the project's installer or choose a repository that builds a static web app.",
  "GitHub couldn't find this revision. Check the commit or default branch and try again.",
])("keeps the import recovery step in the dialog and chat for %s", async (detail) => {
  const start = setup();
  const onSettled = vi.fn();
  source.mockRejectedValueOnce(
    new Error("Error invoking remote method 'desktop:launcher-source': Error: " + detail),
  );
  await using _screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ChatGitHubImport
        signal={new AbortController().signal}
        repo="example/studio"
        onSettled={onSettled}
        close={vi.fn()}
      />
    </GTProvider>,
  );
  await expect.element(page.getByRole("alert")).toHaveTextContent(detail);
  expect(onSettled).toHaveBeenCalledWith({ status: "failed", detail });
  expect(start).not.toHaveBeenCalled();
});

it("treats cancelling the offline check as a declined import without showing an error", async () => {
  const start = setup();
  const onSettled = vi.fn();
  const close = vi.fn();
  source.mockResolvedValueOnce({ cancelled: true });
  await using _screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ChatGitHubImport
        signal={new AbortController().signal}
        repo="example/studio"
        onSettled={onSettled}
        close={close}
      />
    </GTProvider>,
  );
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(onSettled.mock.calls).toEqual([[{ status: "declined" }]]);
  expect(page.getByRole("alert").query()).toBeNull();
  expect(start).not.toHaveBeenCalled();
});

it("reports a provider-neutral connection prompt for a chat import without an account", async () => {
  setup(null);
  const onSettled = vi.fn();
  await using _screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ChatGitHubImport
        signal={new AbortController().signal}
        repo="example/studio"
        onSettled={onSettled}
        close={vi.fn()}
      />
    </GTProvider>,
  );
  await expect.element(page.getByRole("status")).toHaveTextContent("Connect AI to continue");
  expect(onSettled).toHaveBeenCalledWith({ status: "failed", detail: "Connect AI to continue" });
});

it("opens Agent Native from a signed-out listing and leaves submission to the person", async () => {
  setup();
  source.mockResolvedValueOnce({
    listing,
    proposalDigest: "b".repeat(64),
    receiptError: "Sign in to Agent Native to submit your listing.",
    signInRequired: "store",
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <AppListingPane id="studio" close={vi.fn()} />
    </GTProvider>,
  );
  const submit = screen.getByRole("button", { name: "Submit for review" });
  const signIn = screen.getByRole("button", { name: "Sign in", exact: true });
  await expect.element(screen.getByText(listing.description)).toBeVisible();
  expect(submit.query()).toBeNull();
  await signIn.click();
  expect(openWorkspaceApp).toHaveBeenCalledWith(
    expect.objectContaining({ catalogId: "dispatch" }),
    "panel",
    { persist: false },
  );
  await expect.element(screen.getByText(listing.description)).toBeVisible();
  await screen.getByRole("button", { name: "Refresh" }).click();
  await expect.element(submit).toBeEnabled();
  expect(signIn.query()).toBeNull();
  expect(source.mock.calls.map(([request]) => request.action)).toEqual([
    "communityPreview",
    "communityPreview",
  ]);
});

it("publishes only on explicit confirmation and shows automatic public listing status approved", async () => {
  setup();
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <AppListingPane id="studio" close={vi.fn()} />
    </GTProvider>,
  );
  await expect.element(screen.getByRole("region", { name: "Listing" })).toBeVisible();
  expect(screen.getByRole("textbox").query()).toBeNull();
  const submit = page.getByRole("button", { name: "Submit for review" });
  await expect.element(submit).toBeEnabled();
  expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "communityPublish" }));
  source.mockRejectedValueOnce(
    new Error(
      "Error invoking remote method 'desktop:launcher-source': LauncherPackageError: Try again later.",
    ),
  );
  await submit.click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Try again later.");
  await submit.click();
  await expect.element(page.getByText("Published")).toBeVisible();
  await expect.element(page.getByText("Public on GitHub. Listed in Apps & Mods.")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Withdraw" })).not.toBeInTheDocument();
});

it("shows both public listing screenshots and explains who receives them before submission", async () => {
  const modDraft = {
    mod: { app: "figcraft", base: listing.revision, patch: "+ Show selected panel" },
    listing: {
      title: "Focus mode",
      summary: "Keep the current panel in view.",
      screenshots: listing.tiles,
      extras: { icon: "🎯" },
    },
  };
  source.mockReset().mockResolvedValue({
    modDraft,
    destination: { ...destination, repo: "designer/agent-native-mods", path: "mods/focus-mode" },
    proposalDigest: "a".repeat(64),
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ReviewMod id="figcraft" workspace="/local/studio" />
    </GTProvider>,
  );
  const preview = screen.getByRole("article", { name: "Focus mode" });
  await expect.element(preview.getByText("for FigCraft")).toBeVisible();
  await expect.element(preview.getByText(modDraft.listing.summary)).toBeVisible();
  const shots = preview.getByRole("region", { name: "Screenshots" });
  await expect.element(shots.getByText("(2)")).toBeVisible();
  expect(preview.getByRole("button", { name: /^View Focus mode screenshot/ }).all()).toHaveLength(
    2,
  );
  const secondShot = preview.getByRole("button", {
    name: "View Focus mode screenshot 2 of 2",
  });
  await secondShot.click();
  const dialog = page.getByRole("dialog", { name: "Focus mode" });
  await expect
    .element(dialog.getByRole("img", { name: "Focus mode screenshot 2 of 2" }))
    .toHaveAttribute("src", second);
  await userEvent.keyboard("{Escape}");
  const submit = screen.getByRole("button", { name: "Publish on GitHub" });
  await expect.element(submit).toBeEnabled();
  await expect
    .element(
      screen.getByText(
        "Publishing makes your mod public on GitHub and lists it in Apps & Mods after basic checks.",
        { exact: false },
      ),
    )
    .toBeVisible();
  expect(source).toHaveBeenCalledExactlyOnceWith({
    action: "modProposal",
    includeDestination: true,
    id: "figcraft",
    workspace: "/local/studio",
  });
});

it("keeps a submitted draft visible without Submit while its status cannot be read", async () => {
  const draft = {
    modDraft: {
      mod: { app: "figcraft", base: listing.revision, patch: "+ Show selected panel" },
      listing: {
        title: "Focus mode",
        summary: "Keep the current panel in view.",
        screenshots: listing.tiles,
        extras: { icon: "🎯" },
      },
    },
    proposalDigest: "a".repeat(64),
  };
  source
    .mockReset()
    .mockResolvedValueOnce({ ...draft, receiptError: "Could not reach mod review." })
    .mockResolvedValueOnce({
      ...draft,
      signInRequired: "store",
      receiptError: "Sign in to Agent Native to submit your listing.",
    })
    .mockResolvedValueOnce({
      ...draft,
      signInRequired: "github",
      receiptError: "Sign in to GitHub CLI to publish.",
    })
    .mockResolvedValueOnce({ ...draft, receipt: { id: "one", status: "pending" } });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ReviewMod id="figcraft" workspace="/local/studio" />
    </GTProvider>,
  );
  await expect.element(screen.getByText("Keep the current panel in view.")).toBeVisible();
  await expect.element(page.getByRole("alert")).toHaveTextContent("Could not reach mod review.");
  expect(page.getByRole("button", { name: "Submit for review" }).query()).toBeNull();
  // The disclosure stays readable: what is private, and what would be shared.
  await expect
    .element(
      page.getByText(
        "Publishing makes your mod public on GitHub and lists it in Apps & Mods after basic checks.",
        { exact: false },
      ),
    )
    .toBeVisible();
  const files = page.getByRole("button", { name: "View files" });
  await files.click();
  await expect.element(page.getByRole("dialog").getByText("+ Show selected panel")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(files).toHaveFocus();
  const signIn = page.getByRole("button", { name: "Sign in", exact: true });
  const refresh = page.getByRole("button", { name: "Refresh" });
  expect(signIn.query()).toBeNull();
  await refresh.click();
  await expect.element(signIn).toBeEnabled();
  await refresh.click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("Sign in to GitHub CLI to publish.");
  expect(signIn.query()).toBeNull();
  await refresh.click();
  await expect.element(page.getByText("Submitted for review")).toBeVisible();
  expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "modSubmit" }));
});

it("requires review of the selected change and shows a blocked submission", async () => {
  const modDraft = {
    mod: {
      app: "figcraft",
      base: listing.revision,
      patch: "- Show all panels\n+ Show selected panel",
    },
    listing: {
      title: "Focus mode",
      summary: "Keep the current panel in view.",
      screenshots: listing.tiles,
      extras: { icon: "🎯" },
    },
  };
  const modBundle = {
    id: "focus-mode",
    path: "mods/focus-mode",
    files: {
      "mod.json": JSON.stringify({ schemaVersion: 2, id: "focus-mode", app: "figcraft" }, null, 2),
      "changes.patch": "+ Show selected panel\n",
      "README.md": "# Focus mode\n\nKeep the current panel in view.\n",
    },
  };
  const modDestination = {
    ...destination,
    repo: "designer/agent-native-mods",
    path: "mods/focus-mode",
  };
  source
    .mockReset()
    .mockResolvedValueOnce({
      modDraft,
      modBundle,
      destination: modDestination,
      proposalDigest: "a".repeat(64),
    })
    .mockResolvedValueOnce({
      receipt: { id: "one", status: "blocked", reason: "Remove private content." },
    });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ReviewMod id="figcraft" workspace="/local/studio" />
    </GTProvider>,
  );
  await expect.element(screen.getByRole("region", { name: "Listing" })).toBeVisible();
  expect(screen.getByRole("textbox").query()).toBeNull();
  // Exact diff and thumbnails are shown before ZIP export or public upload.
  await expect.element(screen.getByRole("region", { name: "Changes included" })).toBeVisible();
  await expect.element(screen.getByText("+ Show selected panel", { exact: false })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Export ZIP" })).toBeEnabled();
  const publish = page.getByRole("button", { name: "Publish on GitHub" });
  await expect.element(publish).toBeEnabled();
  await expect
    .element(page.getByText(/designer\/agent-native-mods\/mods\/focus-mode/))
    .toBeVisible();
  expect(source).toHaveBeenCalledTimes(1);
  expect(page.getByRole("button", { name: "Share with team" }).query()).toBeNull();
  await publish.click();
  await expect.element(page.getByText(/Remove private content/)).toBeVisible();
  expect(source).toHaveBeenLastCalledWith({
    action: "modPublish",
    account: destination.account,
    repo: modDestination.repo,
    modPath: modDestination.path,
    id: "figcraft",
    workspace: "/local/studio",
    reviewedDigest: "a".repeat(64),
  });
  await expect.element(page.getByText(/Remove private content/)).toBeVisible();
  await expect.element(publish).not.toBeInTheDocument();
  source.mockRejectedValueOnce(new Error("Listing unavailable"));
  await screen.rerender(
    <GTProvider translations={{ en: {} }} locale="en">
      <ReviewMod id="figcraft" workspace="/local/other" />
    </GTProvider>,
  );
  await expect.element(screen.getByText("Listing unavailable")).toBeVisible();
  await expect.element(screen.getByText("Focus mode")).not.toBeInTheDocument();
  await expect.element(screen.getByText(/Remove private content/)).not.toBeInTheDocument();
  await expect.element(publish).not.toBeInTheDocument();
});

it("saves local details, exports ZIP locally, and publishes directly with server verification", async () => {
  const workspace = "/fixture/posthog";
  const modDraft = {
    mod: { app: "posthog", base: listing.revision, patch: "+ Use flat buttons" },
    listing: {
      title: "Simple buttons",
      summary: "Remove the raised effect.",
      screenshots: listing.tiles,
      extras: { icon: "🎯" },
    },
  };
  const listingEdit = { title: "Quiet buttons", summary: "Use thin outlines.", icon: "🪶" };
  const revised = {
    ...modDraft,
    listing: {
      ...modDraft.listing,
      title: listingEdit.title,
      summary: listingEdit.summary,
      extras: { icon: listingEdit.icon },
    },
  };
  const modBundle = {
    id: "quiet-buttons",
    path: "mods/quiet-buttons",
    files: {
      "mod.json": JSON.stringify(
        { schemaVersion: 2, id: "quiet-buttons", app: "posthog" },
        null,
        2,
      ),
      "changes.patch": "+ Use flat buttons",
      "README.md": "# Quiet buttons\n\nUse thin outlines.\n",
    },
  };
  const modDestination = {
    ...destination,
    repo: "designer/agent-native-mods",
    path: "mods/quiet-buttons",
  };
  const reviewedDigest = "b".repeat(64);
  source
    .mockReset()
    .mockResolvedValueOnce({
      modDraft,
      modBundle,
      destination: modDestination,
      proposalDigest: "a".repeat(64),
    })
    .mockResolvedValueOnce({
      modDraft: revised,
      modBundle,
      destination: modDestination,
      proposalDigest: reviewedDigest,
    })
    .mockResolvedValueOnce({ exported: true, path: "/tmp/quiet-buttons.zip" })
    .mockResolvedValueOnce({
      receipt: {
        id: "review-001",
        status: "approved",
        repo: modDestination.repo,
        revision: listing.revision,
        path: modDestination.path,
      },
    });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ReviewMod id="posthog" workspace={workspace} />
    </GTProvider>,
  );
  await screen.getByRole("button", { name: "Edit details" }).click();
  const publish = screen.getByRole("button", { name: "Publish on GitHub" });
  expect(publish.query()).toBeNull();
  await screen.getByRole("textbox", { name: "Name" }).fill(listingEdit.title);
  await screen.getByRole("textbox", { name: "Icon" }).fill(listingEdit.icon);
  await screen.getByRole("textbox", { name: "Description" }).fill(listingEdit.summary);
  await screen.getByRole("button", { name: "Save details" }).click();
  await expect.element(screen.getByText(listingEdit.title)).toBeVisible();
  expect(source).toHaveBeenLastCalledWith({
    action: "modProposal",
    includeDestination: true,
    id: "posthog",
    workspace,
    reviewedDigest: "a".repeat(64),
    listingEdit,
  });
  await screen.getByRole("button", { name: "Export ZIP" }).click();
  expect(source).toHaveBeenLastCalledWith({
    action: "modExportZip",
    id: "posthog",
    workspace,
    reviewedDigest,
    repo: modDestination.repo,
  });
  await publish.click();
  await expect.element(screen.getByText("Published")).toBeVisible();
  expect(source).toHaveBeenCalledTimes(4);
  expect(source).toHaveBeenLastCalledWith({
    action: "modPublish",
    account: destination.account,
    repo: modDestination.repo,
    modPath: modDestination.path,
    id: "posthog",
    workspace,
    reviewedDigest,
  });
  expect(screen.getByText(/review-001/).query()).toBeNull();
  await screen.getByRole("button", { name: "View files" }).click();
  const files = page.getByRole("dialog", { name: listingEdit.title });
  await expect.element(files.getByRole("tab", { name: "mod.json" })).toBeVisible();
  await expect
    .element(files.getByRole("tab", { name: "changes.patch" }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(files.getByText(/review-001/)).toBeVisible();
  await expect.element(files.getByText("+ Use flat buttons")).toBeVisible();
  await files.getByRole("tab", { name: "mod.json" }).click();
  await expect.element(files.getByText(/quiet-buttons/)).toBeVisible();
  await files.getByRole("tab", { name: "README.md" }).click();
  await expect.element(files.getByText("# Quiet buttons")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  expect(publish.query()).toBeNull();
});

it("withdraws the displayed Store receipt only after confirmation and allows republishing", async () => {
  const digest = "d".repeat(64);
  const modDestination = {
    ...destination,
    repo: "designer/agent-native-mods",
    path: "mods/focus-mode",
  };
  source
    .mockReset()
    .mockResolvedValueOnce({
      modDraft: {
        mod: { app: "figcraft", base: listing.revision, patch: "+ Show selected panel" },
        listing: {
          title: "Focus mode",
          summary: "Keep the current panel in view.",
          screenshots: listing.tiles,
          extras: { icon: "🎯" },
        },
      },
      proposalDigest: digest,
      receipt: {
        id: "one",
        status: "approved",
        repo: modDestination.repo,
        revision: listing.revision,
        path: modDestination.path,
      },
    })
    .mockResolvedValueOnce({ receipt: { id: "one", status: "withdrawn" } })
    .mockResolvedValueOnce({
      modDraft: {
        mod: { app: "figcraft", base: listing.revision, patch: "+ Show selected panel" },
        listing: {
          title: "Focus mode",
          summary: "Keep the current panel in view.",
          screenshots: listing.tiles,
          extras: { icon: "🎯" },
        },
      },
      proposalDigest: digest,
      destination: modDestination,
      receipt: { id: "one", status: "withdrawn" },
    })
    .mockResolvedValueOnce({
      receipt: {
        id: "two",
        status: "approved",
        repo: modDestination.repo,
        revision: listing.revision,
        path: modDestination.path,
      },
    });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ReviewMod id="figcraft" workspace="/local/studio" />
      <ConfirmDialogHost />
    </GTProvider>,
  );
  const withdraw = screen.getByRole("button", { name: "Withdraw" });
  await expect.element(screen.getByText("Published")).toBeVisible();
  await withdraw.click();
  await expect
    .element(
      page
        .getByRole("alertdialog", { name: "Withdraw this mod from Apps & Mods?" })
        .getByText(/GitHub repository will stay public/),
    )
    .toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  expect(source).toHaveBeenCalledTimes(1);
  await withdraw.click();
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect.element(screen.getByText("Withdrawn")).toBeVisible();
  expect(source).toHaveBeenCalledWith({
    action: "modWithdraw",
    reviewedDigest: digest,
    receiptId: "one",
  });
  await expect.element(screen.getByRole("link")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Publish on GitHub" }).click();
  await expect.element(screen.getByText("Published")).toBeVisible();
  await withdraw.click();
  await expect
    .element(page.getByRole("alertdialog", { name: "Withdraw this mod from Apps & Mods?" }))
    .toBeVisible();
  source.mockRejectedValueOnce(
    new Error("Error invoking remote method 'desktop:launcher-source': Error: Review unavailable."),
  );
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Review unavailable.");
  await expect.element(withdraw).toBeEnabled();
});

it("lets an approved local app retry GitHub sign-in before creating its repository", async () => {
  const approved = {
    listing: { ...listing, repo: undefined, revision: undefined },
    proposalDigest: "c".repeat(64),
    receipt: { id: "one", status: "approved" },
  };
  source
    .mockReset()
    .mockResolvedValueOnce({
      ...approved,
      signInRequired: "github",
      receiptError: "Sign in to GitHub CLI to publish.",
    })
    .mockResolvedValueOnce({
      ...approved,
      destination: { ...destination, repo: "example/studio" },
    });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <AppListingPane id="studio" close={vi.fn()} />
    </GTProvider>,
  );
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Sign in to GitHub CLI to publish.");
  await screen.getByRole("button", { name: "Refresh" }).click();
  await expect.element(screen.getByRole("button", { name: "Publish on GitHub" })).toBeEnabled();
  expect(source.mock.calls.map(([request]) => request.action)).toEqual([
    "communityPreview",
    "communityPreview",
  ]);
});

it("keeps local drafts private until approval and a separate explicit GitHub action", async () => {
  source
    .mockReset()
    .mockResolvedValueOnce({
      listing: { ...listing, repo: undefined, revision: undefined },
      proposalDigest: "c".repeat(64),
      destination,
    })
    .mockResolvedValueOnce({ receipt: { id: "one", status: "pending" } })
    .mockResolvedValueOnce({
      listing: { ...listing, repo: undefined, revision: undefined },
      proposalDigest: "c".repeat(64),
      receipt: { id: "one", status: "pending" },
    })
    .mockResolvedValueOnce({
      listing: { ...listing, repo: undefined, revision: undefined },
      proposalDigest: "c".repeat(64),
      destination: { ...destination, repo: "example/studio" },
      receipt: { id: "one", status: "approved" },
    })
    .mockResolvedValueOnce({
      submission: { repo: "example/studio", revision: listing.revision, status: "approved" },
    });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <AppListingPane id="studio" close={vi.fn()} />
    </GTProvider>,
  );
  await expect.element(screen.getByText(/Only reviewers receive your app files/)).toBeVisible();
  await screen.getByRole("button", { name: "View files" }).click();
  await expect.element(page.getByRole("dialog").getByText(listing.recipe)).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await screen.getByRole("button", { name: "Submit for review" }).click();
  await expect.element(screen.getByRole("button", { name: "Check review status" })).toBeVisible();
  expect(source).toHaveBeenLastCalledWith({
    id: "studio",
    action: "communityDraft",
    account: destination.account,
    reviewedDigest: "c".repeat(64),
  });
  await screen.getByRole("button", { name: "Check review status" }).click();
  await screen.getByRole("button", { name: "Check review status" }).click();
  expect(source).toHaveBeenLastCalledWith({
    action: "communityPreview",
    id: "studio",
    includeDestination: true,
  });
  expect(
    source.mock.calls.filter(([request]) => request.action === "communityPreview"),
  ).toHaveLength(3);
  expect(source.mock.calls.filter(([request]) => request.action === "communityDraft")).toHaveLength(
    1,
  );
  expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "communityPublish" }));
  await expect.element(screen.getByText(/stay public if you withdraw/)).toBeVisible();
  await screen.getByRole("button", { name: "Publish on GitHub" }).click();
  await vi.waitFor(() =>
    expect(source).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: "communityPublish" }),
    ),
  );
  await expect
    .element(screen.getByRole("link", { name: /View source on GitHub/ }))
    .toHaveAttribute("href", "https://github.com/example/studio/tree/" + listing.revision);
  await expect.element(screen.getByText("Published")).toBeVisible();
  await expect.element(screen.getByText("Public on GitHub. Listed in Apps & Mods.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Check review status" }).query()).toBeNull();
  expect(screen.getByRole("button", { name: "Publish on GitHub" }).query()).toBeNull();
});

it("gets a catalog repository with a connected Builder.io account without asking for a URL", async () => {
  const start = setup("builder/test-model", null, {
    instanceId: "builder",
    driver: "pi",
    displayName: "Builder.io",
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <GitHubGet repo="example/studio" name="Studio" />
    </GTProvider>,
  );
  try {
    await screen.getByRole("button", { name: "Get Studio", exact: true }).click();
    await expect.element(page.getByText("example/studio", { exact: true })).toBeVisible();
    expect(page.getByRole("textbox").query()).toBeNull();
    await expect.element(page.getByText("Builder.io", { exact: true }).first()).toBeVisible();
    await page.getByRole("button", { name: "Import", exact: true }).click();
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          modelSelection: { instanceId: "builder", model: "builder/test-model" },
        }),
      }),
    );
    expect(source).toHaveBeenCalledWith({
      action: "githubImport",
      buildThread: expect.stringMatching(/^local:import-/),
      requestId: expect.any(String),
      repo: "example/studio",
    });
  } finally {
    closeEditor("local:studio");
  }
});

it.each([
  ["drawDB", "drawdb-io/drawdb", "Copy join"],
  ["Mermaid Live Editor", "mermaid-js/mermaid-live-editor", "Number edges"],
  ["StackEdit", "benweet/stackedit", "Check anchors"],
  ["SVG-Edit", "SVG-Edit/svgedit", "Merge shades"],
  ["Graphviz Online", "dreampuf/GraphvizOnline", "Trace branch"],
  ["JSON Crack", "AykutSarac/jsoncrack.com", "Create patch"],
] as const)(
  "offers the %s repository from Store details and waits for confirmation",
  async (name, repo, localMod) => {
    const start = setup();
    await using screen = await render(<Store />);
    const search = screen.getByRole("searchbox", { name: "Search" });
    const result = screen.getByRole("button", { name: new RegExp("^" + name + " ") }).first();
    await search.fill(localMod);
    await expect.element(result).not.toBeInTheDocument();
    await search.fill(name);
    await result.click();
    await expect.element(screen.getByText("Import from GitHub", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("No mods yet.")).toBeInTheDocument();
    await screen.getByRole("button", { name: `Get ${name}`, exact: true }).click();
    await expect.element(page.getByText(repo, { exact: true })).toBeVisible();
    expect(page.getByRole("textbox", { name: "GitHub repository URL" }).query()).toBeNull();
    expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "githubImport" }));
    try {
      await page.getByRole("button", { name: "Import", exact: true }).click();
      await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
      expect(source).toHaveBeenCalledWith({
        action: "githubImport",
        buildThread: expect.stringMatching(/^local:import-/),
        requestId: expect.any(String),
        repo,
      });
    } finally {
      closeEditor("local:studio");
    }
  },
);

it("publishes mods to the personal agent-native-mods repo and links the pinned folder", async () => {
  const modDraft = {
    mod: { app: "figcraft", base: listing.revision, patch: "-old\n+new" },
    listing: {
      title: "Focus mode",
      summary: "Focus on the selected panel.",
      extras: { icon: "🎯" },
      screenshots: listing.tiles,
    },
  };
  const modBundle = {
    id: "focus-mode",
    path: "mods/focus-mode",
    files: {
      "mod.json": JSON.stringify(
        { schemaVersion: 2, id: "focus-mode", app: "figcraft", base: listing.revision },
        null,
        2,
      ),
      "changes.patch": "-old\n+new",
      "README.md": "# Focus mode\n\nFocus on the selected panel.\n",
    },
  };
  const digest = "f".repeat(64);
  const github = {
    repo: "designer/agent-native-mods",
    revision: listing.revision,
    path: "mods/focus-mode",
  };
  source
    .mockReset()
    .mockResolvedValueOnce({
      modDraft,
      modBundle,
      proposalDigest: digest,
      destination: { ...destination, repo: github.repo, path: github.path },
    })
    .mockResolvedValueOnce({ receipt: { id: "review", status: "approved", ...github } });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ReviewMod id="figcraft" workspace="/saved" />
    </GTProvider>,
  );
  const publish = page.getByRole("button", { name: "Publish on GitHub" });
  await expect.element(publish).toBeEnabled();
  expect(source).toHaveBeenCalledTimes(1);
  await expect.element(page.getByText(/github\.com\/designer\/agent-native-mods/)).toBeVisible();
  await expect.element(page.getByText(/Publishing makes your mod public on GitHub/)).toBeVisible();
  const files = page.getByRole("button", { name: "View files" });
  files.element().focus();
  await userEvent.keyboard("{Enter}");
  const dialog = page.getByRole("dialog", { name: modDraft.listing.title });
  await expect
    .element(dialog.getByRole("tab", { name: "changes.patch" }))
    .toHaveAttribute("aria-selected", "true");
  expect(dialog.element().textContent).toContain(modDraft.mod.patch);
  await dialog.getByRole("tab", { name: "mod.json" }).click();
  expect(dialog.element().textContent).toContain(listing.revision);
  await userEvent.keyboard("{Escape}");
  await expect.element(files).toHaveFocus();
  expect(source).toHaveBeenCalledTimes(1);
  await publish.click();
  await expect.element(page.getByRole("link", { name: /View source on GitHub/ })).toBeVisible();
  expect(source).toHaveBeenLastCalledWith({
    action: "modPublish",
    account: destination.account,
    repo: github.repo,
    modPath: github.path,
    id: "figcraft",
    workspace: "/saved",
    reviewedDigest: digest,
  });
  const link = page.getByRole("link", { name: /View source on GitHub/ });
  const url =
    "https://github.com/designer/agent-native-mods/tree/" + listing.revision + "/mods/focus-mode";
  await expect.element(link).toHaveAttribute("href", url);
  await expect.element(publish).not.toBeInTheDocument();
  await expect.element(page.getByText(/Apps & Mods → Import mod/)).toBeVisible();
  using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  await page.getByRole("button", { name: "Copy GitHub link" }).click();
  expect(write).toHaveBeenCalledExactlyOnceWith(url);
  await expect.element(page.getByRole("button", { name: "Copied" })).toBeVisible();
  source.mockImplementation(async ({ action }) =>
    action === "modDirectory"
      ? {
          publicMods: [
            { ...modDraft, digest, ...github, installable: true },
            { ...modDraft, digest: "unlinked" },
          ],
        }
      : action === "modRevoked"
        ? {}
        : {},
  );
  await screen.rerender(
    <GTProvider translations={{ en: {} }} locale="en">
      <CommunityMods query="" />
    </GTProvider>,
  );
  await expect.element(page.getByRole("button", { name: "Download mod" })).not.toBeInTheDocument();
  await page.getByRole("button", { name: modDraft.listing.title, exact: true }).click();
  await expect.element(page.getByRole("button", { name: "Download mod" })).toBeVisible();
  await expect
    .element(page.getByRole("link", { name: /View source on GitHub/ }))
    .toHaveAttribute(
      "href",
      "https://github.com/designer/agent-native-mods/tree/" + listing.revision + "/mods/focus-mode",
    );
  expect(page.getByRole("article").all()).toHaveLength(1);
});

it("bounds a very large patch in the inline changes and the package tabs", async () => {
  const patch = Array.from({ length: 3000 }, (_, i) => `+line ${i}`).join("\n");
  const digest = "e".repeat(64);
  source.mockReset().mockResolvedValue({
    modDraft: {
      mod: { app: "figcraft", base: listing.revision, patch },
      listing: {
        title: "Focus mode",
        summary: "Focus on the selected panel.",
        extras: { icon: "🎯" },
        screenshots: listing.tiles,
      },
    },
    modBundle: {
      id: "focus-mode",
      path: "mods/focus-mode",
      files: {
        "mod.json": JSON.stringify(
          { schemaVersion: 2, id: "focus-mode", app: "figcraft", base: listing.revision },
          null,
          2,
        ),
        "changes.patch": patch,
        "README.md": "# Focus mode\n",
      },
    },
    proposalDigest: digest,
    destination: { ...destination, repo: "designer/agent-native-mods", path: "mods/focus-mode" },
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ReviewMod id="figcraft" workspace="/saved" />
    </GTProvider>,
  );
  const changes = screen.getByRole("region", { name: "Changes included" });
  await expect.element(changes.getByText(/Showing 250 of 3000 lines/)).toBeVisible();
  await expect.element(changes.getByText("+line 0")).toBeVisible();
  expect(changes.element().textContent).not.toContain("+line 2999");
  const firstRow = changes.element().querySelector("pre > div");
  expect(firstRow?.className).toContain("bg-diff-addition");
  await screen.getByRole("button", { name: "View files" }).click();
  const dialog = page.getByRole("dialog", { name: "Focus mode" });
  await expect
    .element(dialog.getByRole("tab", { name: "changes.patch" }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(dialog.getByText(/Showing 250 of 3000 lines/)).toBeVisible();
  expect(dialog.element().querySelectorAll("pre > div")).toHaveLength(250);
  await dialog.getByRole("button", { name: "Show more lines" }).click();
  await expect.element(dialog.getByText(/Showing 500 of 3000 lines/)).toBeVisible();
  await expect.element(dialog.getByText("+line 499")).toBeVisible();
  expect(dialog.element().textContent).not.toContain("+line 2999");
  await dialog.getByRole("tab", { name: "mod.json" }).click();
  await expect.element(dialog.getByText(/a{40}/)).toBeVisible();
  await userEvent.keyboard("{Escape}");
});

it("keeps failed Community search retryable and shows the empty state only for no matches", async () => {
  setup();
  const directory = Promise.withResolvers<void>();
  let offline = true;
  source.mockImplementation(async ({ action }) => {
    if (action === "modDirectory") {
      await directory.promise;
      return {
        publicMods: [
          {
            repo: "example/compact",
            revision: listing.revision,
            digest: "compact",
            listing: {
              title: "Compact labels",
              summary: "Shorten the label",
              screenshots: [],
              extras: {},
            },
            installable: true,
            mod: {
              app: "squoosh",
              base: editorSourceById("squoosh")!.revision,
              name: "Compact labels",
            },
          },
        ],
      };
    }
    if (action !== "communityList") return { apps: [] };
    if (offline) throw new Error("offline");
    return { listings: [listing] };
  });
  await page.viewport(540, 780);
  await using screen = await render(<Store />);
  const search = screen.getByRole("searchbox", { name: "Search" });
  const empty = screen.getByText("No results found.");
  const main = screen.getByRole("main").element();
  expect(main.scrollWidth).toBeLessThanOrEqual(main.clientWidth);
  await search.fill("example/studio");
  await expect.element(screen.getByText("Could not load Community apps.")).toBeVisible();
  await expect.element(empty).not.toBeInTheDocument();
  offline = false;
  await screen.getByRole("button", { name: "Retry", exact: true }).click();
  const region = screen.getByRole("region", { name: "Community apps" });
  await expect
    .element(region.getByRole("button", { name: "Get Studio", exact: true }))
    .toBeVisible();
  await expect.element(empty).not.toBeInTheDocument();
  await expect.element(search).toHaveValue("example/studio");
  expect(region.getByRole("button", { name: "Import repo" }).query()).toBeNull();
  expect(region.getByRole("button", { name: "Create app" }).query()).toBeNull();
  await search.fill("compact labels");
  await expect.element(screen.getByText("Loading mods…")).toBeVisible();
  await expect.element(empty).not.toBeVisible();
  directory.resolve();
  await expect.element(screen.getByRole("button", { name: "Get Compact labels" })).toBeVisible();
  await expect.element(empty).not.toBeVisible();
  await search.fill("nonexistent-app-999");
  await expect.element(empty).toBeVisible();
  await search.fill("JS Paint");
  await expect.element(empty).not.toBeInTheDocument();
});

it("offers Get for tested and untested mods, and ignores a late result after leaving", async () => {
  setup();
  const ready = Promise.withResolvers<{ patch: string; item: { name: string } }>();
  const entry = {
    repo: "example/compact",
    revision: listing.revision,
    listing: { title: "Compact", summary: "Shorten the label", screenshots: [], extras: {} },
  };
  source.mockImplementation(async ({ action }) => {
    if (action === "modDirectory")
      return {
        publicMods: ["squoosh", "unknown", "t3"].map((app) => ({
          ...entry,
          digest: app,
          installable: app === "squoosh",
          mod: {
            app,
            base:
              app === "t3"
                ? "stale-revision"
                : (editorSourceById(app)?.revision ?? listing.revision),
            name: "Compact",
          },
        })),
      };
    if (action === "editorStageCommunity") return ready.promise;
    return {};
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <CommunityMods query="" />
    </GTProvider>,
  );
  const get = screen.getByRole("button", { name: /^Get Compact/ });
  await expect.element(get).toHaveLength(2);
  await screen.rerender(
    <GTProvider translations={{ en: {} }} locale="en">
      <CommunityMods query="" active="t3" />
    </GTProvider>,
  );
  await expect.element(get).toHaveLength(1);
  await expect.element(get).toHaveAttribute("data-store-action", "get");
  await screen.rerender(
    <GTProvider translations={{ en: {} }} locale="en">
      <CommunityMods query="compact" active="squoosh" />
    </GTProvider>,
  );
  await expect.element(get).toHaveLength(1);
  await expect.element(get).toHaveAttribute("data-store-action", "get");
  await get.click();
  await vi.waitFor(() =>
    expect(source).toHaveBeenCalledWith({
      action: "editorStageCommunity",
      id: "squoosh",
      reviewedDigest: "squoosh",
    }),
  );
  await expect.element(get).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("progressbar", { name: /Preparing.*Compact/ }))
    .toBeVisible();
  await screen.rerender(<div>Other page</div>);
  await act(async () => {
    ready.resolve({ patch: "-old\n+new", item: { name: "Compact" } });
    await ready.promise;
  });
  await vi.waitFor(() =>
    expect(source).toHaveBeenCalledWith({
      action: "modCheck",
      id: "squoosh",
      reviewedPatch: "-old\n+new",
    }),
  );
  await vi.waitFor(() =>
    expect(source).toHaveBeenCalledWith({
      action: "editorDiscard",
      id: "squoosh",
      reviewedPatch: "-old\n+new",
    }),
  );
  expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "editorPreview" }));
});

it("retries an offline Community mod directory without losing the search or showing a late error", async () => {
  setup();
  const pending = Promise.withResolvers<never>();
  const entry = {
    digest: "compact",
    repo: "example/compact",
    revision: listing.revision,
    installable: true,
    listing: { title: "Compact", summary: "Shorten labels", screenshots: [], extras: {} },
    mod: { app: "squoosh", base: editorSourceById("squoosh")!.revision },
  };
  let directoryCalls = 0;
  source.mockReset().mockImplementation(async ({ action }) => {
    if (action === "modDirectory") {
      directoryCalls++;
      if (directoryCalls === 1) throw new Error("offline");
      if (directoryCalls === 2)
        return {
          publicMods: [
            entry,
            { ...entry, digest: "old", mod: { ...entry.mod, base: listing.revision } },
          ],
        };
      return { publicMods: [entry] };
    }
    if (action === "editorStageCommunity") return pending.promise;
    return {};
  });
  const view = (query: string) => (
    <GTProvider translations={{ en: {} }} locale="en">
      <CommunityMods query={query} />
    </GTProvider>
  );
  await using screen = await render(view("compact"));
  await screen.getByRole("button", { name: "Retry" }).click();
  const get = screen.getByRole("button", { name: "Get Compact" });
  await expect.element(get).toHaveLength(2);
  await get.first().click();
  await screen.rerender(view("other app"));
  await act(async () => {
    pending.reject(new Error("unavailable"));
    await expect(pending.promise).rejects.toThrow("unavailable");
  });
  await expect.element(screen.getByRole("status")).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("heading", { name: "Community mods" }))
    .not.toBeInTheDocument();
});

it("sends only the selected community mod to the install chat when titles match", async () => {
  setup();
  const title = "Compact inbox";
  const publicMods = ["first", "second"].map((digest) => ({
    digest,
    repo: "example/" + digest,
    revision: listing.revision,
    installable: true,
    listing: { title, summary: "Shorten labels", screenshots: [], extras: {} },
    mod: { app: "t3", base: t3Guest.revision, name: title, patch: digest },
  }));
  source
    .mockReset()
    .mockImplementation(async ({ action }) =>
      action === "modDirectory" ? { publicMods } : { apps: [] },
    );
  using cleanup = new DisposableStack();
  cleanup.defer(() => requestStoreDetail(null));
  requestStoreGet("mods", title, "community:second");
  await using screen = await render(<Store />);
  const applications = () =>
    source.mock.calls.map(([request]) => request).filter((request) => request.action === "apply");
  await vi.waitFor(() =>
    expect(applications()).toEqual([{ action: "apply", id: "t3", reviewedDigest: "second" }]),
  );
  await expect.element(screen.getByRole("button", { name: "Get Compact inbox" })).toHaveLength(2);
  expect(applications()).toHaveLength(1);
});

it("rechecks the displayed T3 listing and opens only a current revision for review", async () => {
  setup();
  const entry = {
    digest: "inbox",
    repo: "example/inbox",
    revision: listing.revision,
    installable: true,
    listing: { title: "Compact inbox", summary: "Shorten labels", screenshots: [], extras: {} },
    mod: { app: "t3", base: t3Guest.revision, name: "Compact inbox", patch: "change" },
  };
  const directory = { publicMods: [entry] };
  let applies = 0;
  source.mockReset().mockImplementation(async ({ action }) => {
    if (action === "modDirectory") return directory;
    if (action === "apply") {
      // A withdrawal at Get must be visible even with the install chat in the background.
      if (++applies === 1)
        throw new Error(
          "Error invoking remote method 'desktop:launcher-source': LauncherPackageError: This mod was blocked and can’t be installed.",
        );
      return { patch: entry.mod.patch };
    }
    if (action === "modCheck") return { safety: { warnings: [], hosts: [], files: [] } };
    return {};
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ModCollection>
        <CommunityMods query="" />
      </ModCollection>
    </GTProvider>,
  );
  await screen.getByRole("button", { name: "Compact inbox", exact: true }).click();
  const get = screen.getByRole("button", { name: "Get Compact inbox" });
  await get.click();
  await vi.waitFor(() =>
    expect(source).toHaveBeenCalledWith({
      action: "apply",
      id: "t3",
      reviewedDigest: entry.digest,
    }),
  );
  const blocked = screen.getByRole("alert");
  await expect.element(blocked).toHaveTextContent("This mod was blocked and can’t be installed.");
  await screen.getByRole("button", { name: "Back to mods" }).click();
  await expect.element(blocked).toBeVisible();
  await get.click();
  await expect.element(blocked).not.toBeInTheDocument();
  await vi.waitFor(() =>
    expect(
      source.mock.calls
        .map(([request]) => request)
        .filter((request) => request.action !== "modRevoked"),
    ).toEqual([
      { action: "modDirectory" },
      { action: "apply", id: "t3", reviewedDigest: entry.digest },
      { action: "apply", id: "t3", reviewedDigest: entry.digest },
      { action: "modCheck", id: "t3", reviewedPatch: entry.mod.patch },
    ]),
  );
  nav.mockClear();
  await screen.getByRole("button", { name: "Continue in chat" }).click();
  expect(nav).toHaveBeenCalledWith({
    to: "/$environmentId/$threadId",
    params: expect.objectContaining({ threadId: expect.any(String) }),
  });
});

it("keeps the offline retry button in view when another request fails", async () => {
  setup();
  const retry = Promise.withResolvers<never>();
  let retrying = false;
  source.mockImplementation(async ({ action }) => {
    if (action !== "communityList") return { apps: [] };
    if (!retrying) throw new Error("offline");
    return retry.promise;
  });
  await page.viewport(1460, 900);
  await using screen = await render(<Store />);
  await screen.getByRole("tab", { name: "Apps", exact: true }).click();
  const button = screen.getByRole("button", { name: "Retry", exact: true });
  await expect.element(button).toBeVisible();
  const main = screen.getByRole("main").element();
  main.scrollTop = main.scrollHeight;
  const position = main.scrollTop;
  expect(position).toBeGreaterThan(0);
  const trigger = button.element();
  retrying = true;
  await button.click();
  expect(trigger.isConnected).toBe(true);
  await expect.element(button).toHaveAttribute("aria-busy", "true");
  retry.reject(new Error("still offline"));
  await expect.element(button).toHaveAttribute("aria-busy", "false");
  expect(button.element()).toBe(trigger);
  expect(main.scrollTop).toBe(position);
  expect(trigger.getBoundingClientRect().bottom).toBeLessThanOrEqual(innerHeight);
});

it("routes a known desktop repository to the supported installer instead of cloning a web approximation", async () => {
  const start = setup();
  await using screen = await render(<Store />);
  await screen.getByRole("button", { name: "Import", exact: true }).click();
  await page
    .getByRole("textbox", { name: "GitHub repository URL" })
    .fill("https://github.com/dbeaver/dbeaver.git");
  await page.getByRole("button", { name: "View DBeaver in Apps & Mods" }).click();
  await expect.element(screen.getByRole("heading", { name: "DBeaver", exact: true })).toBeVisible();
  expect(start).not.toHaveBeenCalled();
  expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "githubImport" }));
});

it("opens the pinned GitHub review from a community mod for an unlisted app", async () => {
  setup();
  const linked = {
    id: "garden",
    digest: "garden",
    linked: true,
    repo: "jordan/mods",
    revision: listing.revision,
    path: "mods/focus",
    mod: { app: "example/garden" },
    listing: { title: "Garden focus", summary: "A quiet workspace.", extras: {}, screenshots: [] },
  };
  source.mockImplementation(async ({ action }) =>
    action === "modDirectory" ? { linkedMods: [linked] } : {},
  );
  await using screen = await render(<Store />);
  await screen.getByRole("searchbox", { name: "Search" }).fill("example/garden");
  await screen.getByRole("button", { name: "Get Garden focus" }).click();
  const dialog = page.getByRole("dialog", { name: "Import mod from GitHub" });
  const pinned = "https://github.com/jordan/mods/tree/" + listing.revision + "/mods/focus";
  await expect.element(dialog.getByRole("textbox", { name: "GitHub mod URL" })).toHaveValue(pinned);
  await dialog.getByRole("button", { name: "Preview", exact: true }).click();
  await expect.element(dialog.getByText("Could not read this mod.")).toBeVisible();
  expect(source).toHaveBeenCalledWith({ action: "modUrlPreview", modUrl: pinned });
  expect(source).not.toHaveBeenCalledWith(
    expect.objectContaining({ action: "editorStageCommunity" }),
  );
  expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "modFullSourceRun" }));
  await dialog.getByRole("button", { name: "Cancel" }).click();
});
