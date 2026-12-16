import "../../index.css";
import { page, userEvent } from "vite-plus/test/browser";
import { WelcomeSettingsDialog } from "../settings/WelcomeSettingsDialog";
import { EditorFrame } from "../launcher/FigcraftTabs";
import { DISPATCH_ENTRY } from "./OnboardingAccountStep";

import {
  coldStartUrl,
  DESKTOP_ORIGIN_ALLOWLIST,
  desktopWorkspaces,
  rememberWorkspaceAppPage,
  resolveWorkspaceApps,
} from "@agent-native/shell";

import {
  BUILDER_PROVIDER_INSTANCE_ID,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSetupError,
  type DesktopPreviewAccount,
  type ProviderAuthState,
  type ServerProvider,
} from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts/settings";
import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { act, render, stubGlobal } from "../../../test/render";
import { AppAtomRegistryProvider, appAtomRegistry } from "../../rpc/atomRegistry";
import { SimpleOnboardingPage } from "./SimpleOnboardingPage";

const mocks = vi.hoisted(() => ({
  providers: () => {},
  connectionData: null as import("@t3tools/contracts").AlwaysOnConnectionsResult | null,
  refreshConnections: vi.fn(),
  connectionsPending: false,
  connectBuilder: vi.fn(),
  start: vi.fn(),
  complete: vi.fn(),
  cancel: vi.fn(),
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    providersIgnoringCheckedAtAtom: (() => mocks.providers()) as never,
    serverEnvironment: {
      ...actual.serverEnvironment,
      connectBuilder: mocks.connectBuilder as never,
      startProviderAuth: mocks.start as never,
      completeProviderAuth: mocks.complete as never,
      cancelProviderAuth: mocks.cancel as never,
    },
  };
});

vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) => command) as never,
}));

vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useServerConfigs: (() =>
    new Map([
      [
        environmentId,
        {
          environment: { capabilities: {} },
        },
      ],
    ])) as never,
}));

vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: mocks.connectionData,
    error: null,
    refresh: mocks.refreshConnections,
    isPending: mocks.connectionsPending,
  })) as never,
}));

vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: ((_: EnvironmentId, select: (settings: UnifiedSettings) => unknown) =>
    select({
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [BUILDER_PROVIDER_INSTANCE_ID]: { driver: ProviderDriverKind.make("pi"), config: {} },
        [codexId]: { driver: ProviderDriverKind.make("codex"), config: { setupMode: "managed" } },
      },
    })) as never,
}));

const environmentId = EnvironmentId.make("local");
const authorizationUrl = "https://example.com/authorize";
const callbackUrl = "http://localhost:1455/auth/callback?code=test";
const codexId = ProviderInstanceId.make("codex");
const claudeId = ProviderInstanceId.make("claudeAgent");

function provider(id: ProviderInstanceId, driver: string): ServerProvider {
  return {
    instanceId: id,
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: null,
    status: "warning",
    auth: { status: "unauthenticated" },
    checkedAt: "2026-11-25T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    setup: { canAuthenticate: true, canInstall: false },
  };
}

function setup() {
  mocks.connectionData = null;
  mocks.connectionsPending = false;
  mocks.refreshConnections.mockReset();
  const codex = provider(codexId, "codex");
  const claude = provider(claudeId, "claudeAgent");
  const providers = Atom.make<ReadonlyArray<ServerProvider>>([codex, claude]);
  mocks.providers = () => providers;
  mocks.start.mockReset().mockImplementation(async ({ input: { instanceId } }) => ({
    _tag: "Success",
    value: {
      instanceId,
      flowId: instanceId,
      phase: "waiting",
      authorizationUrl: instanceId === codexId ? authorizationUrl : null,
      expiresAt: null,
      message: null,
      interaction: null,
      credentialOwner: "provider",
    } satisfies ProviderAuthState,
  }));
  mocks.complete.mockReset().mockImplementation(async () => {
    appAtomRegistry.set(providers, [
      { ...codex, status: "ready", auth: { status: "authenticated" } },
      claude,
    ]);
    return { _tag: "Success", value: {} };
  });
  mocks.cancel.mockReset().mockResolvedValue({ _tag: "Success", value: {} });

  const callback = Promise.withResolvers<string>();
  return {
    providers,
    callback,
    receiveProviderAuthCallback: vi.fn(() => callback.promise),
    cancelProviderAuthCallback: vi.fn(async () => {}),
  };
}

it("preserves pending ChatGPT sign-in across Back and while setting up Claude", async () => {
  const bridge = setup();
  using _bridge = stubGlobal("desktopBridge", bridge);
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage environmentId={environmentId} onDone={vi.fn()} />
    </AppAtomRegistryProvider>,
  );

  await screen.getByRole("button", { name: /ChatGPT plan/ }).click();
  await expect.element(screen.getByRole("button", { name: "Open sign-in page" })).toBeVisible();
  expect(bridge.receiveProviderAuthCallback).toHaveBeenCalledExactlyOnceWith(authorizationUrl);

  await screen.getByRole("button", { name: "Back" }).click();
  expect(mocks.cancel).not.toHaveBeenCalled();
  expect(bridge.cancelProviderAuthCallback).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: /ChatGPT plan/ }).click();
  await expect.element(screen.getByRole("button", { name: "Open sign-in page" })).toBeVisible();
  expect(mocks.start).toHaveBeenCalledTimes(1);

  await screen.getByRole("button", { name: "Back" }).click();
  await screen.getByRole("button", { name: /Claude plan/ }).click();
  await expect.element(screen.getByRole("heading", { name: "Sign in with Claude" })).toBeVisible();
  await act(() => bridge.callback.resolve(callbackUrl));
  expect(mocks.complete).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: { instanceId: codexId, flowId: codexId, callbackUrl },
  });
  await expect.element(screen.getByRole("heading", { name: "Sign in with Claude" })).toBeVisible();
  await screen.getByRole("button", { name: "Back" }).click();
  await expect
    .element(screen.getByRole("button", { name: /ChatGPT plan Connected/ }))
    .toBeVisible();
  expect(mocks.cancel).not.toHaveBeenCalled();
  expect(bridge.cancelProviderAuthCallback).not.toHaveBeenCalled();
});

it("cancels only the selected provider when Cancel is clicked", async () => {
  const bridge = setup();
  using _bridge = stubGlobal("desktopBridge", bridge);
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage environmentId={environmentId} onDone={vi.fn()} />
    </AppAtomRegistryProvider>,
  );

  await screen.getByRole("button", { name: /ChatGPT plan/ }).click();
  await expect.element(screen.getByRole("button", { name: "Open sign-in page" })).toBeVisible();
  await screen.getByRole("button", { name: "Back" }).click();
  await screen.getByRole("button", { name: /Claude plan/ }).click();
  await screen.getByRole("button", { name: "Cancel" }).click();

  expect(mocks.cancel).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: { instanceId: claudeId, flowId: claudeId },
  });
  expect(bridge.cancelProviderAuthCallback).not.toHaveBeenCalled();
  await act(() => bridge.callback.resolve(callbackUrl));
  await expect
    .element(screen.getByRole("button", { name: /ChatGPT plan Connected/ }))
    .toBeVisible();
});

it("reopens a failed ChatGPT handoff and ignores a late callback after cancellation", async () => {
  const bridge = setup();
  bridge.receiveProviderAuthCallback.mockRejectedValueOnce(new Error("browser unavailable"));
  using _bridge = stubGlobal("desktopBridge", bridge);
  const onDone = vi.fn();
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage directToStore environmentId={environmentId} onDone={onDone} />
    </AppAtomRegistryProvider>,
  );
  await screen.getByRole("button", { name: /^ChatGPT Use your/ }).click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  await screen.getByRole("button", { name: "Open sign-in page" }).click();
  expect(bridge.receiveProviderAuthCallback).toHaveBeenCalledTimes(2);
  expect(mocks.start).toHaveBeenCalledOnce();
  await screen.getByRole("button", { name: "Cancel" }).click();
  expect(bridge.cancelProviderAuthCallback).toHaveBeenCalledExactlyOnceWith(authorizationUrl);
  await screen.getByRole("button", { name: /^Claude Use your/ }).click();
  await act(() => bridge.callback.resolve(callbackUrl));
  await expect.element(screen.getByRole("heading", { name: "Sign in with Claude" })).toBeVisible();
  expect(mocks.complete).not.toHaveBeenCalled();
  expect(onDone).not.toHaveBeenCalled();
});

it("keeps the ChatGPT loopback listener alive when reopening a closed sign-in tab fails", async () => {
  const bridge = setup();
  const openExternal = vi
    .fn<() => Promise<boolean>>()
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true);
  using _bridge = stubGlobal("desktopBridge", { ...bridge, openExternal });
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage directToStore environmentId={environmentId} onDone={vi.fn()} />
    </AppAtomRegistryProvider>,
  );

  await screen.getByRole("button", { name: /^ChatGPT Use your/ }).click();
  const reopen = screen.getByRole("button", { name: "Open sign-in page" });
  await expect.element(reopen).toBeVisible();
  expect(bridge.receiveProviderAuthCallback).toHaveBeenCalledTimes(1);

  await reopen.click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  expect(bridge.cancelProviderAuthCallback).not.toHaveBeenCalled();

  await reopen.click();
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  expect(openExternal).toHaveBeenCalledTimes(2);
  expect(bridge.receiveProviderAuthCallback).toHaveBeenCalledTimes(1);

  await act(() => bridge.callback.resolve(callbackUrl));
  expect(mocks.complete).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: { instanceId: codexId, flowId: codexId, callbackUrl },
  });
});

it("ignores a stale ChatGPT return after a fresh retry and keeps manual paste open on an invalid code", async () => {
  const bridge = setup();
  const firstCallback = Promise.withResolvers<string>();
  const secondCallback = Promise.withResolvers<string>();
  const firstUrl = "https://auth.openai.com/api/accounts/authorize?state=first";
  const secondUrl = "https://auth.openai.com/api/accounts/authorize?state=second";
  bridge.receiveProviderAuthCallback
    .mockReset()
    .mockReturnValueOnce(firstCallback.promise)
    .mockReturnValueOnce(secondCallback.promise);
  mocks.start
    .mockReset()
    .mockResolvedValueOnce({
      _tag: "Success",
      value: {
        instanceId: codexId,
        flowId: "flow-1",
        phase: "waiting",
        authorizationUrl: firstUrl,
        expiresAt: null,
        message: null,
        interaction: null,
        credentialOwner: "provider",
      } satisfies ProviderAuthState,
    })
    .mockResolvedValueOnce({
      _tag: "Success",
      value: {
        instanceId: codexId,
        flowId: "flow-2",
        phase: "waiting",
        authorizationUrl: secondUrl,
        expiresAt: null,
        message: null,
        interaction: null,
        credentialOwner: "provider",
      } satisfies ProviderAuthState,
    });
  // Return a Failure AtomCommandResult on bad manual paste, then succeed on the fresh callback.
  mocks.complete
    .mockReset()
    .mockResolvedValueOnce(
      Exit.fail(
        new ProviderSetupError({
          instanceId: codexId,
          operation: "validate",
          detail: "This redirect URL does not belong to the active ChatGPT sign-in.",
        }),
      ),
    )
    .mockImplementationOnce(async () => {
      appAtomRegistry.set(bridge.providers, [
        { ...provider(codexId, "codex"), status: "ready", auth: { status: "authenticated" } },
        provider(claudeId, "claudeAgent"),
      ]);
      return { _tag: "Success", value: {} };
    });
  using _bridge = stubGlobal("desktopBridge", bridge);
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage directToStore environmentId={environmentId} onDone={vi.fn()} />
    </AppAtomRegistryProvider>,
  );

  await screen.getByRole("button", { name: /^ChatGPT Use your/ }).click();
  await expect.element(screen.getByRole("button", { name: "Open sign-in page" })).toBeVisible();
  expect(bridge.receiveProviderAuthCallback).toHaveBeenCalledExactlyOnceWith(firstUrl);

  // Pasting an invented bad redirect URL keeps the sign-in screen open with an inline alert.
  await screen.getByRole("button", { name: "Having trouble signing in?" }).click();
  await screen
    .getByPlaceholder("Paste the browser address")
    .fill("http://127.0.0.1:1/auth/callback?state=wrong&code=bad");
  await screen.getByRole("button", { name: "Continue" }).click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Open sign-in page" })).toBeVisible();

  // Cancel attempt 1, start fresh retry attempt 2, then deliver stale return from attempt 1.
  await screen.getByRole("button", { name: "Cancel" }).click();
  expect(bridge.cancelProviderAuthCallback).toHaveBeenCalledExactlyOnceWith(firstUrl);
  await screen.getByRole("button", { name: /^ChatGPT Use your/ }).click();
  await expect.element(screen.getByRole("button", { name: "Open sign-in page" })).toBeVisible();
  expect(bridge.receiveProviderAuthCallback).toHaveBeenNthCalledWith(2, secondUrl);

  await act(() =>
    firstCallback.resolve("http://127.0.0.1:50001/auth/callback?state=first&code=stale"),
  );
  expect(mocks.complete).toHaveBeenCalledTimes(1);

  const freshCallback = "http://127.0.0.1:50002/auth/callback?state=second&code=fresh";
  await act(() => secondCallback.resolve(freshCallback));
  expect(mocks.complete).toHaveBeenCalledTimes(2);
  expect(mocks.complete).toHaveBeenLastCalledWith({
    environmentId,
    input: { instanceId: codexId, flowId: "flow-2", callbackUrl: freshCallback },
  });
});

it("keeps the ChatGPT paste box open after a rejected paste, then retires the live listener on a good paste", async () => {
  const bridge = setup();
  mocks.complete.mockReset().mockResolvedValue({ _tag: "Success", value: {} });
  mocks.complete.mockResolvedValueOnce(
    Exit.fail(
      new ProviderSetupError({
        instanceId: codexId,
        operation: "validate",
        detail: "This redirect URL does not belong to the active ChatGPT sign-in.",
      }),
    ),
  );
  using _bridge = stubGlobal("desktopBridge", bridge);
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage directToStore environmentId={environmentId} onDone={vi.fn()} />
    </AppAtomRegistryProvider>,
  );

  await screen.getByRole("button", { name: /^ChatGPT Use your/ }).click();
  await screen.getByRole("button", { name: "Having trouble signing in?" }).click();
  const paste = screen.getByPlaceholder("Paste the browser address");
  await paste.fill("http://127.0.0.1:1/auth/callback?state=wrong&code=bad");
  await screen.getByRole("button", { name: "Continue" }).click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  expect(bridge.cancelProviderAuthCallback).not.toHaveBeenCalled();

  await paste.fill(callbackUrl);
  await screen.getByRole("button", { name: "Continue" }).click();
  expect(bridge.cancelProviderAuthCallback).toHaveBeenCalledExactlyOnceWith(authorizationUrl);
  expect(mocks.complete).toHaveBeenCalledTimes(2);

  await act(() => bridge.callback.resolve(callbackUrl));
  expect(mocks.complete).toHaveBeenCalledTimes(2);
});

it("keeps the Claude code box open after a partial code and accepts the full one", async () => {
  const bridge = setup();
  mocks.complete.mockReset().mockResolvedValue({ _tag: "Success", value: {} });
  mocks.complete.mockResolvedValueOnce(
    AsyncResult.failure(
      Cause.fail(
        new ProviderSetupError({
          instanceId: claudeId,
          operation: "validate",
          detail: "That isn't the full code.",
        }),
      ),
    ),
  );
  using _bridge = stubGlobal("desktopBridge", bridge);
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage environmentId={environmentId} onDone={vi.fn()} />
    </AppAtomRegistryProvider>,
  );

  await screen.getByRole("button", { name: /Claude plan/ }).click();
  await screen.getByRole("button", { name: "Have a sign-in code?" }).click();
  const code = screen.getByPlaceholder("Paste sign-in code");
  await code.fill("abc123");
  await screen.getByRole("button", { name: "Continue" }).click();

  await expect.element(screen.getByRole("alert")).toHaveTextContent("That isn't the full code.");
  await expect.element(screen.getByRole("heading", { name: "Sign in with Claude" })).toBeVisible();

  await code.fill("abc123#state");
  await screen.getByRole("button", { name: "Continue" }).click();

  await expect.element(screen.getByRole("heading", { name: "Finishing sign-in..." })).toBeVisible();
  expect(mocks.complete).toHaveBeenLastCalledWith({
    environmentId,
    input: { instanceId: claudeId, flowId: claudeId, callbackUrl: "abc123#state" },
  });
  expect(mocks.start).toHaveBeenCalledOnce();
  expect(mocks.cancel).not.toHaveBeenCalled();
});

it("keeps app readiness separate from agent setup", async () => {
  setup();
  const open = vi.fn();
  using _open = stubGlobal("open", open);
  mocks.connectionData = {
    mail: "connected",
    calendar: "syncing",
    content: "unknown",
    slack: "not_connected",
  };
  const onDone = vi.fn();
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage environmentId={environmentId} onDone={onDone} />
    </AppAtomRegistryProvider>,
  );

  await screen.getByRole("button", { name: "Skip for now" }).click();
  await expect.element(screen.getByRole("heading", { name: "Connect your apps" })).toBeVisible();
  const row = (name: string) => screen.getByRole("listitem").filter({ hasText: name });
  await expect.element(row("Gmail").getByRole("status", { name: "Connected" })).toBeVisible();
  await expect
    .element(row("Google Calendar").getByRole("status", { name: "Connecting" }))
    .toBeVisible();
  await expect
    .element(row("Gmail").getByText("Connected", { exact: true }))
    .not.toBeInTheDocument();
  await expect
    .element(row("Google Calendar").getByText("Syncing", { exact: true }))
    .not.toBeInTheDocument();
  await expect.element(row("Notion").getByText("Could not check connection")).toBeVisible();
  await row("Notion").getByRole("button", { name: "Connect" }).click();
  expect(open).toHaveBeenCalledWith(
    expect.stringContaining("/content-2"),
    "_blank",
    "noopener,noreferrer",
  );
  await row("Notion").getByRole("button", { name: "Retry" }).click();
  expect(mocks.refreshConnections).toHaveBeenCalled();
  await expect
    .element(row("Slack").getByText("Alpha, your Slack admin may need to approve"))
    .toBeVisible();
  await expect.element(row("Slack").getByRole("button", { name: "Connect" })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Open workspace" }))
    .toHaveClass("border-input");
  await expect
    .element(screen.getByText("Connect your agent to get the morning brief"))
    .not.toBeInTheDocument();

  await screen.getByRole("button", { name: "Open workspace" }).click();
  expect(onDone).toHaveBeenCalledExactlyOnceWith(undefined);
});

it("lets a user with no apps skip, and promotes the workspace action at three apps", async () => {
  setup();
  const disconnected = {
    mail: "not_connected",
    calendar: "not_connected",
    content: "not_connected",
    slack: "not_connected",
  } as const;
  mocks.connectionData = disconnected;
  const onDone = vi.fn();
  const renderPage = () => (
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage environmentId={environmentId} onDone={onDone} />
    </AppAtomRegistryProvider>
  );
  await using screen = await render(renderPage());

  await screen.getByRole("button", { name: "Skip for now" }).click();
  await expect.element(screen.getByRole("heading", { name: "Connect your apps" })).toBeVisible();
  const open = vi.fn();
  using _open = stubGlobal("open", open);
  for (const [name, path] of [
    ["Gmail", "/mail-2/home?addAccounts=1"],
    ["Google Calendar", "/calendar-2/add-calendar-account"],
  ] as const) {
    const row = screen.getByRole("listitem").filter({ hasText: name });
    await row.getByRole("button", { name: "Connect" }).click();
    expect(open).toHaveBeenLastCalledWith(
      `https://labs.agent-native.com${path}`,
      "_blank",
      "noopener,noreferrer",
    );
  }
  await screen.getByRole("button", { name: "Skip for now" }).click();
  expect(onDone).toHaveBeenCalledExactlyOnceWith(undefined);

  const workspace = screen.getByRole("button", { name: "Open workspace" });
  mocks.connectionData = { ...disconnected, mail: "syncing" };
  await screen.rerender(renderPage());
  await expect.element(workspace).toHaveClass("border-input");

  mocks.connectionData = {
    ...disconnected,
    mail: "syncing",
    calendar: "connected",
    content: "connected",
  };
  await screen.rerender(renderPage());
  await expect.element(workspace).toHaveClass("bg-primary");
});

function renderWithAccount(account: DesktopPreviewAccount, onDone = vi.fn()) {
  setup();
  mocks.connectionData = null;
  const readAgentNativeAccount = vi.fn(
    async (_env: EnvironmentId, _profile: string, _url: string) => account,
  );
  const signOutAgentNativeAccount = vi.fn(async (): Promise<DesktopPreviewAccount> => ({
    status: "signed-out",
  }));
  return {
    onDone,
    signOutAgentNativeAccount,
    readAgentNativeAccount,
    bridge: stubGlobal("desktopBridge", {
      preview: {
        readAgentNativeAccount,
        signOutAgentNativeAccount,
        getPreviewConfig: async () => ({
          partition: "persist:t3code-preview-agent-native-app-test",
        }),
      },
    }),
  };
}

it("asks for the Agent-Native account after AI setup, and only gates the apps step", async () => {
  const { onDone, readAgentNativeAccount, bridge } = renderWithAccount({ status: "signed-out" });
  using _bridge = bridge;
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage environmentId={environmentId} onDone={onDone} />
    </AppAtomRegistryProvider>,
  );

  await expect.element(screen.getByRole("button", { name: /ChatGPT plan/ })).toBeVisible();
  expect(readAgentNativeAccount).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Skip for now" }).click();
  await expect
    .element(screen.getByRole("heading", { name: "Create or log in to your Agent-Native account" }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Sign in or create account" }))
    .toBeVisible();

  await screen.getByRole("button", { name: "Skip for now" }).click();
  expect(onDone).toHaveBeenCalledExactlyOnceWith(undefined);
  await expect
    .element(screen.getByRole("heading", { name: "Connect your apps" }))
    .not.toBeInTheDocument();
});

it("keeps the live editor document and its unsaved canvas through Welcome, Skip, Settings and Escape", async ({
  onTestFinished,
}) => {
  await page.viewport(1460, 900);
  const root = document.documentElement;
  const inset = "--desktop-window-controls-inset";
  const priorInset = root.style.getPropertyValue(inset);
  const wasMac = root.classList.contains("electron-macos");
  root.classList.add("electron-macos");
  onTestFinished(() => {
    root.classList.toggle("electron-macos", wasMac);
    root.style.setProperty(inset, priorInset);
  });
  const checkControls = (name: string) => {
    const button = page.getByRole("button", { name, exact: true }).element();
    for (const zoom of [0.75, 1.25, 1]) {
      root.style.setProperty(inset, `${90 / zoom}px`);
      expect(button.getBoundingClientRect().left * zoom).toBeGreaterThanOrEqual(89.9);
    }
  };
  const { bridge, signOutAgentNativeAccount } = renderWithAccount({ status: "signed-out" });
  using _bridge = bridge;
  await using screen = await render(
    <AppAtomRegistryProvider>
      <div hidden>
        <EditorFrame
          visible={false}
          editorId="figcraft"
          name="FigCraft"
          url="about:blank"
          unified
          appearance={undefined}
        />
      </div>
      <WelcomeSettingsDialog environmentId={environmentId} />
    </AppAtomRegistryProvider>,
  );
  const frame = screen.container.querySelector("iframe")!;
  const doc = frame.contentDocument!;
  // A transient drawing exists only in this browsing context. A restored tab cannot recreate it.
  const canvas = doc.createElement("canvas");
  doc.body.append(canvas);
  const ctx = canvas.getContext("2d")!;
  canvas.height = 200;
  ctx.fillRect(0, 0, 250, 175);
  const checkDrawing = () => {
    expect(screen.container.querySelector("iframe")?.contentDocument).toBe(doc);
    expect(doc.querySelector("canvas")).toBe(canvas);
    expect(ctx.getImageData(249, 174, 1, 1).data[3]).toBe(255);
  };
  const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Welcome page" });
  for (const exit of ["skip", "settings", "escape"]) {
    await click("Open");
    await expect.element(dialog).toBeVisible();
    checkDrawing();
    checkControls("Settings");
    await click("Skip for now");
    if (exit === "skip") {
      await click("Sign in or create account");
      checkControls("Cancel sign-in");
      await click("Cancel sign-in");
      await click("Skip for now");
    } else if (exit === "settings") {
      await click("Settings");
    } else {
      await userEvent.keyboard("{Escape}");
    }
    await expect.element(dialog).not.toBeInTheDocument();
    checkDrawing();
  }
  expect(signOutAgentNativeAccount).not.toHaveBeenCalled();
});

it("opens account pickers without replacing the saved workspace view", async ({
  onTestFinished,
}) => {
  const entries = resolveWorkspaceApps(desktopWorkspaces(), DESKTOP_ORIGIN_ALLOWLIST).entries;
  const mail = entries.find((entry) => entry.appId === "mail")!;
  const saved = coldStartUrl(mail);
  onTestFinished(() => rememberWorkspaceAppPage(mail, saved));
  const conversation = mail.url + "/home?thread=keep-this-thread";
  rememberWorkspaceAppPage(mail, conversation);
  expect(coldStartUrl(mail)).toBe(conversation);
  const { onDone, bridge } = renderWithAccount({ status: "signed-in", email: "qa@example.com" });
  using _bridge = bridge;
  const open = vi.fn();
  using _open = stubGlobal("open", open);
  mocks.connectionData = {
    mail: "not_connected",
    calendar: "not_connected",
    content: "not_connected",
    slack: "not_connected",
  };
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage environmentId={environmentId} onDone={onDone} />
    </AppAtomRegistryProvider>,
  );
  await screen.getByRole("button", { name: "Skip for now" }).click();
  await screen.getByRole("button", { name: "Continue" }).click();
  for (const [name, path] of [
    ["Gmail", "/mail-2/home?addAccounts=1"],
    ["Google Calendar", "/calendar-2/add-calendar-account"],
    ["Gmail", "/mail-2/home?addAccounts=1"],
  ] as const) {
    const row = screen.getByRole("listitem").filter({ hasText: name });
    await row.getByRole("button", { name: "Connect" }).click();
    expect(open).not.toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(screen.container.querySelector("webview")?.getAttribute("src")).toBe(
        `https://labs.agent-native.com${path}`,
      ),
    );
    expect(screen.container.querySelector("webview")?.getAttribute("partition")).toBe(
      "persist:t3code-preview-agent-native-app-test",
    );
    const guest = screen.container.querySelector("webview")!;
    await act(async () => {
      guest.dispatchEvent(
        Object.assign(new Event("did-navigate"), { url: guest.getAttribute("src") }),
      );
    });
    expect(coldStartUrl(mail)).toBe(conversation);
    mocks.refreshConnections.mockClear();
    await screen.getByRole("button", { name: "Back to setup" }).click();
    expect(mocks.refreshConnections).toHaveBeenCalledOnce();
    await expect.element(row.getByRole("button", { name: "Connect" })).toBeVisible();
  }
  expect(onDone).not.toHaveBeenCalled();
});

it("lets a signed-in account continue to the apps step", async () => {
  const { onDone, bridge } = renderWithAccount({ status: "signed-in", email: "qa@example.com" });
  using _bridge = bridge;
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage environmentId={environmentId} onDone={onDone} />
    </AppAtomRegistryProvider>,
  );

  await screen.getByRole("button", { name: "Skip for now" }).click();
  await expect.element(screen.getByText("Signed in as qa@example.com.")).toBeVisible();
  await screen.getByRole("button", { name: "Continue" }).click();
  await expect.element(screen.getByRole("heading", { name: "Connect your apps" })).toBeVisible();
  await screen.getByRole("button", { name: "Back" }).click();
  await expect.element(screen.getByRole("heading", { name: "Connected" })).toBeVisible();
  await expect.element(screen.getByText("Signed in as qa@example.com.")).toBeVisible();
  expect(onDone).not.toHaveBeenCalled();
});

it.each([
  { base: "", status: undefined },
  { base: "/dispatch", status: 200 },
])("rechecks the account on $base/_agent-native/google/callback", async ({ base, status }) => {
  const { onDone, readAgentNativeAccount, bridge } = renderWithAccount({ status: "signed-out" });
  using _bridge = bridge;
  await using screen = await render(
    <AppAtomRegistryProvider>
      <div style={{ "--workspace-controls-left": "112px" } as React.CSSProperties}>
        <SimpleOnboardingPage environmentId={environmentId} onDone={onDone} />
      </div>
    </AppAtomRegistryProvider>,
  );
  await screen.getByRole("button", { name: "Skip for now" }).click();
  await screen.getByRole("button", { name: "Sign in or create account" }).click();
  const back = screen.getByRole("button", { name: "Cancel sign-in" });
  await expect.element(back).toBeVisible();
  await vi.waitFor(() => expect(screen.container.querySelector("webview")).toBeTruthy());
  const guest = screen.container.querySelector("webview")!;
  expect(back.element().getBoundingClientRect().left).toBeGreaterThanOrEqual(112);
  expect(getComputedStyle(back.element()).getPropertyValue("-webkit-app-region")).toBe("no-drag");
  expect(screen.container.querySelector("[data-workspace-app-header]")).toBeNull();
  const navigate = async (url: string, httpResponseCode?: number) => {
    await act(() => {
      guest.dispatchEvent(Object.assign(new Event("did-navigate"), { url, httpResponseCode }));
    });
  };
  const callback = "/_agent-native/google/callback";
  const app = new URL(readAgentNativeAccount.mock.calls[0]![2]).origin;
  await navigate("https://example.com" + callback, 200);
  await navigate(app + callback, 400);
  await navigate(app + callback, 302);
  await navigate(app + "/mail-2" + callback);
  await navigate(app + "/dispatch");
  expect(readAgentNativeAccount).toHaveBeenCalledTimes(1);
  readAgentNativeAccount.mockResolvedValueOnce({ status: "signed-in", email: "qa@example.com" });
  await navigate(app + base + callback + "?example=1#return", status);
  await expect.element(screen.getByText("Signed in as qa@example.com.")).toBeVisible();
  expect(readAgentNativeAccount).toHaveBeenCalledTimes(2);
  expect(onDone).not.toHaveBeenCalled();
});

it("keeps the sign-in form open until a return to Dispatch confirms the account", async () => {
  const { onDone, readAgentNativeAccount, bridge } = renderWithAccount({ status: "signed-out" });
  using _bridge = bridge;
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage environmentId={environmentId} onDone={onDone} />
    </AppAtomRegistryProvider>,
  );
  await screen.getByRole("button", { name: "Skip for now" }).click();
  await screen.getByRole("button", { name: "Sign in or create account" }).click();
  await vi.waitFor(() => expect(screen.container.querySelector("webview")).toBeTruthy());
  const guest = screen.container.querySelector("webview")!;
  const app = new URL(readAgentNativeAccount.mock.calls[0]![2]).origin;
  const navigate = (path: string) =>
    act(() => {
      guest.dispatchEvent(Object.assign(new Event("did-navigate"), { url: app + path }));
    });
  await navigate("/dispatch/apps");
  await navigate("/dispatch/sign-in");
  await expect.element(screen.getByRole("button", { name: "Cancel sign-in" })).toBeVisible();
  readAgentNativeAccount.mockResolvedValueOnce({ status: "signed-in", email: "qa@example.com" });
  await navigate("/dispatch/apps?from=sign-in");
  await expect.element(screen.getByText("Signed in as qa@example.com.")).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "Connected" })).toBeVisible();
  expect(onDone).not.toHaveBeenCalled();
});

it("retries a failed account check after Dispatch returns without repeating sign-in", async () => {
  const { onDone, readAgentNativeAccount, bridge } = renderWithAccount({ status: "signed-out" });
  using _bridge = bridge;
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage environmentId={environmentId} onDone={onDone} />
    </AppAtomRegistryProvider>,
  );
  await screen.getByRole("button", { name: "Skip for now" }).click();
  await screen.getByRole("button", { name: "Sign in or create account" }).click();
  await vi.waitFor(() => expect(screen.container.querySelector("webview")).toBeTruthy());
  const guest = screen.container.querySelector("webview")!;
  const check = Promise.withResolvers<DesktopPreviewAccount>();
  readAgentNativeAccount.mockReturnValueOnce(check.promise);
  await act(() => {
    guest.dispatchEvent(
      Object.assign(new Event("did-navigate"), { url: DISPATCH_ENTRY!.url + "/apps" }),
    );
  });
  expect(screen.container.querySelector("webview")).toBe(guest);
  await act(() => check.resolve({ status: "unavailable" }));
  await expect.element(screen.getByRole("alert")).toBeVisible();
  expect(screen.container.querySelector("webview")).toBeNull();
  readAgentNativeAccount.mockResolvedValueOnce({ status: "signed-in", email: "qa@example.com" });
  await screen.getByRole("button", { name: "Retry" }).click();
  await expect.element(screen.getByText("Signed in as qa@example.com.")).toBeVisible();
  await screen.getByRole("button", { name: "Continue" }).click();
  await expect.element(screen.getByRole("heading", { name: "Connect your apps" })).toBeVisible();
  expect(onDone).not.toHaveBeenCalled();
});

it("switches the Desktop email only after confirmation and verified logout, preserving the last Dispatch view", async ({
  onTestFinished,
}) => {
  const entry = DISPATCH_ENTRY!;
  const saved = coldStartUrl(entry);
  onTestFinished(() => rememberWorkspaceAppPage(entry, saved));
  const draft = entry.url + "/chat?thread=keep-this-draft";
  rememberWorkspaceAppPage(entry, draft);
  const { onDone, readAgentNativeAccount, signOutAgentNativeAccount, bridge } = renderWithAccount({
    status: "signed-in",
    email: "qa@example.com",
  });
  using _bridge = bridge;
  const onExit = vi.fn();
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage environmentId={environmentId} onDone={onDone} onExit={onExit} />
    </AppAtomRegistryProvider>,
  );
  const click = (name: string) => screen.getByRole("button", { name, exact: true }).click();
  await click("Skip for now");
  await click("Use a different account");
  await click("Cancel");
  expect(signOutAgentNativeAccount).not.toHaveBeenCalled();
  await expect.element(screen.getByText("Signed in as qa@example.com.")).toBeVisible();
  await click("Use a different account");
  await click("Sign out and continue");
  await expect.element(screen.getByRole("alert")).toBeVisible();
  expect(screen.container.querySelector("webview")).toBeNull();
  expect(signOutAgentNativeAccount).toHaveBeenCalledExactlyOnceWith(
    environmentId,
    entry.profileId,
    entry.url,
  );
  readAgentNativeAccount.mockResolvedValueOnce({ status: "signed-out" });
  await click("Sign out and continue");
  await vi.waitFor(() =>
    expect(screen.container.querySelector("webview")?.getAttribute("src")).toBe(
      "https://labs.agent-native.com/dispatch/sign-in?return=/dispatch/apps",
    ),
  );
  const guest = screen.container.querySelector("webview")!;
  readAgentNativeAccount.mockResolvedValueOnce({ status: "signed-in", email: "other@example.com" });
  await act(() => {
    guest.dispatchEvent(Object.assign(new Event("did-navigate"), { url: entry.url + "/apps" }));
  });
  await expect.element(screen.getByText("Signed in as other@example.com.")).toBeVisible();
  expect(coldStartUrl(entry)).toBe(draft);
  await click("Settings");
  expect(onExit).toHaveBeenCalledOnce();
  expect(onDone).not.toHaveBeenCalled();
});

it("ignores a slow Dispatch account check after cancelling and reopening sign-in", async () => {
  const { onDone, readAgentNativeAccount, bridge } = renderWithAccount({ status: "signed-out" });
  using _bridge = bridge;
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage environmentId={environmentId} onDone={onDone} />
    </AppAtomRegistryProvider>,
  );
  await screen.getByRole("button", { name: "Skip for now" }).click();
  await screen.getByRole("button", { name: "Sign in or create account" }).click();
  await vi.waitFor(() => expect(screen.container.querySelector("webview")).toBeTruthy());
  const guest = screen.container.querySelector("webview")!;
  const pending = Promise.withResolvers<DesktopPreviewAccount>();
  readAgentNativeAccount.mockReturnValueOnce(pending.promise);
  await act(() => {
    guest.dispatchEvent(
      Object.assign(new Event("did-navigate"), { url: DISPATCH_ENTRY!.url + "/apps" }),
    );
  });
  await screen.getByRole("button", { name: "Cancel sign-in" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Sign in or create account" }))
    .toBeVisible();
  expect(readAgentNativeAccount).toHaveBeenCalledTimes(3);
  await screen.getByRole("button", { name: "Sign in or create account" }).click();
  await act(() => pending.resolve({ status: "unavailable" }));
  await expect.element(screen.getByRole("button", { name: "Cancel sign-in" })).toBeVisible();
  expect(onDone).not.toHaveBeenCalled();
});

it("opens the desktop store without checking an account or requesting permissions", async () => {
  await page.viewport(320, 660);
  const { onDone, bridge, readAgentNativeAccount } = renderWithAccount({ status: "signed-out" });
  using _bridge = bridge;
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage directToStore environmentId={environmentId} onDone={onDone} />
    </AppAtomRegistryProvider>,
  );
  await expect
    .element(screen.getByRole("heading", { name: "Connect your AI", exact: true }))
    .toBeVisible();
  const intro = screen.getByText(/Connect an account to start chatting/).element() as HTMLElement;
  expect(intro.innerText).toBe(
    "Connect an account to start chatting.\nYou can connect more than one.",
  );
  await expect.element(screen.getByText("ChatGPT", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Claude", { exact: true })).toBeVisible();
  for (const pattern of [/^Use your ChatGPT/, /^Use your Claude/]) {
    const subtitle = screen.getByText(pattern).element();
    expect(subtitle.scrollWidth).toBeLessThanOrEqual(subtitle.clientWidth);
  }
  await expect.element(screen.getByRole("button", { name: /Builder/ })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Explore without AI" }).click();
  expect(onDone).toHaveBeenCalledExactlyOnceWith(undefined);
  expect(readAgentNativeAccount).not.toHaveBeenCalled();
  expect(mocks.start).not.toHaveBeenCalled();
});

it("hands other harnesses to the Settings provider setup without finishing onboarding", async () => {
  const { onDone, bridge } = renderWithAccount({ status: "signed-out" });
  using _bridge = bridge;
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage directToStore environmentId={environmentId} onDone={onDone} />
    </AppAtomRegistryProvider>,
    { router: "/welcome" },
  );
  await screen.getByRole("button", { name: "More providers" }).click();
  await vi.waitFor(() =>
    expect(screen.router?.state.location.pathname).toBe("/settings/providers"),
  );
  expect(onDone).not.toHaveBeenCalled();
});

function setupConnectedPlans() {
  const bridge = setup();
  appAtomRegistry.set(bridge.providers, [
    { ...provider(codexId, "codex"), status: "ready", auth: { status: "authenticated" } },
    { ...provider(claudeId, "claudeAgent"), status: "ready", auth: { status: "authenticated" } },
    { ...provider(BUILDER_PROVIDER_INSTANCE_ID, "pi"), status: "ready" },
  ]);
  return bridge;
}

it("shows Continue on both connected plans and retries a failed store transition", async () => {
  using _bridge = stubGlobal("desktopBridge", setupConnectedPlans());
  const onDone = vi
    .fn()
    .mockRejectedValueOnce(new Error("navigation failed"))
    .mockResolvedValue(undefined);
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage directToStore environmentId={environmentId} onDone={onDone} />
    </AppAtomRegistryProvider>,
  );
  const chatgpt = screen.getByRole("button", { name: /^ChatGPT Connected.*Continue/ });
  const claude = screen.getByRole("button", { name: /^Claude Connected.*Continue/ });
  await expect.element(chatgpt.getByText("Continue")).toBeVisible();
  await expect.element(claude.getByText("Continue")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /Builder/ })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Explore without AI" })).toBeVisible();

  await chatgpt.click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Setup did not finish. Please try again.");
  await expect.element(claude).toBeEnabled();
  await chatgpt.click();
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  expect(onDone.mock.calls).toEqual([["chatgpt"], ["chatgpt"]]);
  expect(mocks.start).not.toHaveBeenCalled();
});

it.each([
  ["chatgpt", "{Enter}"],
  ["claude", " "],
])("continues with the connected %s plan from the keyboard", async (plan, key) => {
  using _bridge = stubGlobal("desktopBridge", setupConnectedPlans());
  const onDone = vi.fn();
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage directToStore environmentId={environmentId} onDone={onDone} />
    </AppAtomRegistryProvider>,
  );
  const chatgpt = screen.getByRole("button", { name: /^ChatGPT Connected.*Continue/ });
  const claude = screen.getByRole("button", { name: /^Claude Connected.*Continue/ });
  await userEvent.tab();
  await expect.element(chatgpt).toHaveFocus();
  if (plan === "claude") {
    await userEvent.tab();
    await expect.element(claude).toHaveFocus();
  }
  await userEvent.keyboard(key);
  expect(onDone).toHaveBeenCalledExactlyOnceWith(plan);
  await expect.element(chatgpt).toBeDisabled();
  await expect.element(claude).toBeDisabled();
  expect(mocks.start).not.toHaveBeenCalled();
});

it("opens the store once after connecting ChatGPT without a second sign-in", async () => {
  const onDone = vi.fn();
  const bridge = setup();
  using _bridge = stubGlobal("desktopBridge", bridge);
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage environmentId={environmentId} directToStore onDone={onDone} />
    </AppAtomRegistryProvider>,
  );

  await screen.getByRole("button", { name: /^ChatGPT Use your/ }).click();
  await expect.element(screen.getByRole("button", { name: "Open sign-in page" })).toBeVisible();
  expect(bridge.receiveProviderAuthCallback).toHaveBeenCalledExactlyOnceWith(authorizationUrl);

  await act(() => bridge.callback.resolve(callbackUrl));
  await vi.waitFor(() => expect(onDone).toHaveBeenCalledExactlyOnceWith("chatgpt"), {
    timeout: 3500,
  });
});

it("keeps one Builder sign-in open through provider discovery until connected", async () => {
  const bridge = setup();
  const openExternal = vi.fn(async () => true);
  using _bridge = stubGlobal("desktopBridge", { ...bridge, openExternal });
  mocks.connectBuilder.mockReset().mockResolvedValue({
    _tag: "Success",
    value: { authUrl: authorizationUrl, expiresInMs: 60000 },
  });
  const onDone = vi.fn();
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage environmentId={environmentId} onDone={onDone} />
    </AppAtomRegistryProvider>,
  );
  await screen.getByRole("button", { name: /^Builder Sign in with your Builder/ }).click();
  await expect.element(screen.getByRole("button", { name: "Open sign-in page" })).toBeVisible();
  const builder = provider(BUILDER_PROVIDER_INSTANCE_ID, "pi");
  await act(() => appAtomRegistry.set(bridge.providers, [builder]));
  await act(() => appAtomRegistry.set(bridge.providers, []));
  await act(() => appAtomRegistry.set(bridge.providers, [{ ...builder, status: "ready" }]));
  await expect.element(screen.getByRole("button", { name: "Continue" })).toBeVisible();
  expect(openExternal).toHaveBeenCalledExactlyOnceWith(authorizationUrl);
  expect(mocks.connectBuilder).toHaveBeenCalledOnce();
  await screen.getByRole("button", { name: "Continue" }).click();
  await expect.element(screen.getByRole("heading", { name: "Connect your apps" })).toBeVisible();
  await screen.getByRole("button", { name: "Skip for now" }).click();
  expect(onDone).toHaveBeenCalledExactlyOnceWith("builder");
});

it("opens a fresh Builder sign-in only on a new attempt and ignores the canceled response", async () => {
  const bridge = setup();
  const openExternal = vi.fn(async () => true);
  using _bridge = stubGlobal("desktopBridge", { ...bridge, openExternal });
  const first = Promise.withResolvers<unknown>();
  mocks.connectBuilder
    .mockReset()
    .mockReturnValueOnce(first.promise)
    .mockResolvedValue({
      _tag: "Success",
      value: { authUrl: authorizationUrl, expiresInMs: 60000 },
    });
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage environmentId={environmentId} onDone={vi.fn()} />
    </AppAtomRegistryProvider>,
  );
  await screen.getByRole("button", { name: /^Builder Sign in with your Builder/ }).click();
  await screen.getByRole("button", { name: "Back" }).click();
  await screen.getByRole("button", { name: /^Builder Sign in with your Builder/ }).click();
  await expect.element(screen.getByRole("button", { name: "Open sign-in page" })).toBeVisible();
  await act(() =>
    first.resolve({
      _tag: "Success",
      value: { authUrl: "https://example.com/old", expiresInMs: 60000 },
    }),
  );
  expect(openExternal).toHaveBeenCalledExactlyOnceWith(authorizationUrl);
  await screen.getByRole("button", { name: "Open sign-in page" }).click();
  expect(openExternal).toHaveBeenNthCalledWith(2, authorizationUrl);
  expect(mocks.connectBuilder).toHaveBeenCalledTimes(2);
});
