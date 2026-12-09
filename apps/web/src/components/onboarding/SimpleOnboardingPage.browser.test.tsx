import "../../index.css";

import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type DesktopPreviewAccount,
  type ProviderAuthState,
  type ServerProvider,
} from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts/settings";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { act, render, stubGlobal } from "../../../test/render";
import { AppAtomRegistryProvider, appAtomRegistry } from "../../rpc/atomRegistry";
import { SimpleOnboardingPage } from "./SimpleOnboardingPage";

const mocks = vi.hoisted(() => ({
  providers: () => {},
  connectionData: null as import("@t3tools/contracts").AlwaysOnConnectionsResult | null,
  refreshConnections: vi.fn(),
  connectionsPending: false,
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
  const readAgentNativeAccount = vi.fn(async () => account);
  return {
    onDone,
    readAgentNativeAccount,
    bridge: stubGlobal("desktopBridge", { preview: { readAgentNativeAccount } }),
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
  await expect
    .element(screen.getByRole("heading", { name: "Create or log in to your Agent-Native account" }))
    .toBeVisible();
  expect(onDone).not.toHaveBeenCalled();
});
