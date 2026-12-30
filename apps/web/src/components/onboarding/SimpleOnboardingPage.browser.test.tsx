import { getLocalStorageItem, removeLocalStorageItem } from "../../hooks/useLocalStorage";
import { CodexCliNoticeDismissals } from "@t3tools/client-runtime/codex-cli-switch";
import "../../index.css";
import { StrictMode } from "react";
import { applyThemeColorPreview, getDefaultThemeColors } from "~/themePalette";
import { refreshTheme } from "~/hooks/useTheme";
import { setDesktopEventTransportForTest } from "../../lib/analytics";
import { page, userEvent } from "vite-plus/test/browser";
import { WelcomeSettingsDialog } from "../settings/WelcomeSettingsDialog";
import { EditorFrame } from "../launcher/FigcraftTabs";

import {
  BUILDER_PROVIDER_INSTANCE_ID,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  ProviderSetupError,
  type ProviderAuthState,
  type ProviderInstallState,
} from "@t3tools/contracts/providerSetup";
import { type DesktopPreviewAccount } from "@t3tools/contracts/ipc";
import { type ServerProvider } from "@t3tools/contracts/server";
import { type TelemetryTrackInput } from "@t3tools/contracts/telemetry";
import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts/settings";
import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render, stubGlobal } from "../../../test/render";
import { AppAtomRegistryProvider, appAtomRegistry } from "../../rpc/atomRegistry";
import {
  syncDocumentElectronPlatformClasses,
  syncDocumentWindowFullscreenAttribute,
} from "../../lib/windowControlsOverlay";
import { useComposerDraftStore } from "../../composerDraftStore";
import { SimpleOnboardingPage } from "./SimpleOnboardingPage";

const mocks = vi.hoisted(() => ({
  providers: () => {},
  start: vi.fn(),
  complete: vi.fn(),
  cancel: vi.fn(),
  update: vi.fn(),
  updateSettings: vi.fn(),
  refresh: vi.fn(),
  install: vi.fn(),
  installation: null as ProviderInstallState | null,
  /** Replaces `installation` with a live query. */
  installQuery: null as (() => unknown) | null,
  codexSetupMode: "managed" as "managed" | "existing",
  mutateInstance: vi.fn(),
  canManage: true,
}));

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => mocks.canManage,
  readEnvironmentScope: () => mocks.canManage,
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
      updateProvider: mocks.update as never,
      updateSettings: mocks.updateSettings as never,
      // Machine refresh replies carry no providers unless the caller asks for them.
      refreshProviders: (async (target: { input: { omitProviders?: boolean } }) => {
        const result = await mocks.refresh(target);
        return result?._tag === "Success" && target.input.omitProviders !== false
          ? { ...result, value: { providers: [] } }
          : result;
      }) as never,
      startProviderInstall: mocks.install as never,
      mutateProviderInstance: mocks.mutateInstance as never,
      providerInstallState: (() => mocks.installQuery?.() ?? "installation") as never,
    },
  };
});

vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) => command) as never,
}));

vi.mock(import("../../state/query"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useEnvironmentQuery: ((query: unknown) => {
      const isLive = query !== null && query === mocks.installQuery?.();
      const live = actual.useEnvironmentQuery(isLive ? (query as never) : null);
      if (isLive) return live;
      return {
        data: query === "installation" ? mocks.installation : null,
        error: null,
        refresh: vi.fn(),
        isPending: false,
      };
    }) as never,
  };
});

vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: ((_: EnvironmentId, select: (settings: UnifiedSettings) => unknown) =>
    select({
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [BUILDER_PROVIDER_INSTANCE_ID]: { driver: ProviderDriverKind.make("pi"), config: {} },
        [codexId]: {
          driver: ProviderDriverKind.make("codex"),
          config: {
            setupMode: mocks.codexSetupMode,
            ...(mocks.codexSetupMode === "existing" ? { switchedFromChatGpt: true } : {}),
          },
        },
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

function captureOnboarding() {
  const events: TelemetryTrackInput[] = [];
  setDesktopEventTransportForTest((_, input) => {
    if (input.event.startsWith("onboarding.")) events.push(input);
  });
  return { events, [Symbol.dispose]: () => setDesktopEventTransportForTest(null) };
}

function setup() {
  mocks.canManage = true;
  mocks.installation = null;
  mocks.installQuery = null;
  mocks.codexSetupMode = "managed";
  mocks.mutateInstance.mockReset();
  mocks.update.mockReset();
  mocks.refresh.mockReset();
  mocks.install.mockReset();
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

function claudeSetup() {
  const bridge = setup();
  const instanceId = ProviderInstanceId.make("work");
  const old: ServerProvider = {
    ...provider(instanceId, "claudeAgent"),
    status: "ready",
    version: "2.1.185",
    auth: { status: "authenticated", workspaceId: "work" },
    compatibilityAdvisory: {
      status: "graceful",
      message: null,
      recommendedVersion: null,
      recommendedRange: null,
    },
    models: [
      {
        slug: "claude-fable-5",
        name: "Claude Fable 5",
        isLegacy: true,
        isCustom: false,
        capabilities: null,
      },
    ],
    updateRequiredModels: [
      { slug: "claude-opus-5-5", name: "Claude Opus 5.5", minVersion: "2.1.280" },
    ],
    versionAdvisory: {
      status: "behind_latest",
      currentVersion: "2.1.185",
      latestVersion: "2.1.332",
      checkedAt: null,
      canUpdate: true,
      updateCommand: "claude update",
      message: null,
    },
  };
  const ready: ServerProvider = {
    ...old,
    version: "2.1.332",
    updateRequiredModels: [],
    models: [
      { slug: "claude-opus-5-5", name: "Claude Opus 5.5", isCustom: false, capabilities: null },
    ],
    updateState: {
      status: "succeeded",
      startedAt: null,
      finishedAt: null,
      message: null,
      output: null,
    },
  };
  const other = { ...ready, instanceId: claudeId };
  const show = (...values: ServerProvider[]) => appAtomRegistry.set(bridge.providers, values);
  const result = (...providers: ServerProvider[]) => ({ _tag: "Success", value: { providers } });
  show(old);
  mocks.update.mockResolvedValue(result(other, ready));
  mocks.refresh.mockImplementation(async () => {
    show(other, ready);
    return result(other, ready);
  });
  const onDone = vi.fn();
  const view = (
    <StrictMode>
      <AppAtomRegistryProvider>
        <SimpleOnboardingPage environmentId={environmentId} onDone={onDone} embedded />
      </AppAtomRegistryProvider>
    </StrictMode>
  );
  return { view, instanceId, old, ready, other, show, result, onDone };
}

it("updates only the selected Claude and continues once without another sign-in", async ({
  onTestFinished,
}) => {
  const f = claudeSetup();
  onTestFinished(() => refreshTheme());
  await using screen = await render(f.view);
  await screen.getByRole("button", { name: /Claude Code needs an update/ }).click();
  const update = screen.getByRole("button", { name: "Update and continue" });
  await expect.element(update).toBeVisible();
  expect(mocks.update).not.toHaveBeenCalled();
  expect(mocks.start).not.toHaveBeenCalled();
  for (const [width, theme] of [
    [360, "light"],
    [360, "dark"],
    [640, "light"],
  ] as const) {
    await page.viewport(width, 600);
    applyThemeColorPreview(getDefaultThemeColors(theme), theme, undefined);
    const button = update.element();
    expect(button.getBoundingClientRect().right).toBeLessThanOrEqual(width);
    expect(button.scrollWidth).toBeLessThanOrEqual(button.clientWidth);
  }
  const pending = Promise.withResolvers<ReturnType<typeof f.result>>();
  mocks.update.mockReturnValueOnce(pending.promise);
  await update.click();
  await act(() => f.show(f.other, f.ready));
  expect(f.onDone).not.toHaveBeenCalled();
  await act(() => pending.resolve(f.result(f.other, f.ready)));
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: { provider: "claudeAgent", instanceId: f.instanceId },
  });
  expect(mocks.refresh).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: { instanceId: f.instanceId, fresh: true, omitProviders: false },
  });
  expect(f.onDone).toHaveBeenCalledExactlyOnceWith({
    plan: "claude",
    instanceId: f.instanceId,
    selection: { instanceId: f.instanceId, model: "claude-opus-5-5" },
  });
  expect(mocks.install).not.toHaveBeenCalled();
  expect(mocks.start).not.toHaveBeenCalled();
});

it("opens Claude sign-in once only after a fresh check says it is needed", async () => {
  const f = claudeSetup();
  f.show({ ...f.old, status: "warning", auth: { status: "unknown" } });
  const signedOut: ServerProvider = {
    ...f.ready,
    status: "error",
    auth: { status: "unauthenticated" },
  };
  mocks.refresh.mockImplementationOnce(async () => {
    f.show(f.other, signedOut);
    return f.result(f.other, signedOut);
  });
  await using screen = await render(f.view);
  await screen.getByRole("button", { name: /Claude Code needs an update/ }).click();
  expect(mocks.start).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Update and continue" }).click();
  await expect.element(screen.getByRole("heading", { name: "Sign in with Claude" })).toBeVisible();
  expect(mocks.start).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: { instanceId: f.instanceId, callbackMode: "client" },
  });
  await act(() => f.show(f.other, f.ready));
  await vi.waitFor(() => expect(f.onDone).toHaveBeenCalledOnce(), { timeout: 3500 });
  expect(mocks.start).toHaveBeenCalledOnce();
});

it.each(["missing", "managed"] as const)(
  "installs a %s Claude copy and verifies it before continuing",
  async (source) => {
    const f = claudeSetup();
    f.show({
      ...f.old,
      installed: source === "managed",
      setup: { canInstall: true, canAuthenticate: true },
    });
    const install: ProviderInstallState = {
      driver: f.old.driver,
      operationId: null,
      phase: "idle",
      version: f.ready.version,
      installedVersion: source === "managed" ? f.old.version : null,
      canRemove: true,
      downloadedBytes: 0,
      totalBytes: null,
      message: null,
      source: source === "managed" ? "managed" : null,
    };
    mocks.installation = install;
    mocks.install.mockResolvedValue({
      _tag: "Success",
      value: { ...install, phase: "succeeded", installedVersion: f.ready.version },
    });
    await using screen = await render(f.view);
    await screen.getByRole("button", { name: /^Claude/ }).click();
    if (source === "managed")
      await screen.getByRole("button", { name: "Update and continue" }).click();
    await vi.waitFor(() => expect(f.onDone).toHaveBeenCalledOnce());
    expect(mocks.install).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: { instanceId: f.instanceId },
    });
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
  },
);

it("keeps failed, stale and wrong-account replies blocked until a verified retry", async () => {
  const f = claudeSetup();
  mocks.update
    .mockResolvedValueOnce(
      f.result({ ...f.old, updateState: { ...f.ready.updateState!, status: "failed" } }),
    )
    .mockResolvedValueOnce(
      f.result({ ...f.old, updateState: { ...f.ready.updateState!, status: "unchanged" } }),
    );
  mocks.refresh
    .mockResolvedValueOnce(f.result(f.old))
    .mockResolvedValueOnce(f.result(f.other))
    .mockResolvedValueOnce(
      f.result({ ...f.ready, auth: { status: "authenticated", workspaceId: "different" } }),
    );
  await using screen = await render(f.view);
  await screen.getByRole("button", { name: /Claude Code needs an update/ }).click();
  const update = screen.getByRole("button", { name: "Update and continue" });
  for (let i = 0; i < 4; i++) {
    await update.click();
    await expect.element(screen.getByRole("alert")).toBeVisible();
    expect(f.onDone).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
  }
  await update.click();
  expect(f.onDone).toHaveBeenCalledOnce();
});

it("rechecks offline and restricted installs without running a manual command", async () => {
  const f = claudeSetup();
  f.show({ ...f.old, versionAdvisory: { ...f.old.versionAdvisory!, canUpdate: false } });
  mocks.refresh.mockResolvedValueOnce({ _tag: "Failure", cause: Cause.fail("offline") });
  await using screen = await render(f.view);
  await screen.getByRole("button", { name: /Claude Code needs an update/ }).click();
  const check = screen.getByRole("button", { name: "Check again" });
  await check.click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Could not check Claude Code. Check your connection and try again.");
  await check.click();
  expect(f.onDone).toHaveBeenCalledOnce();
  expect(mocks.install).not.toHaveBeenCalled();
  expect(mocks.update).not.toHaveBeenCalled();
});

it("only offers an update after the account has permission and a reachable version", async () => {
  const f = claudeSetup();
  mocks.canManage = false;
  await using screen = await render(f.view);
  await screen.getByRole("button", { name: /Claude Code needs an update/ }).click();
  const check = screen.getByRole("button", { name: "Check again" });
  await expect.element(check).toBeVisible();
  mocks.canManage = true;
  await act(() =>
    f.show({
      ...f.old,
      versionAdvisory: { ...f.old.versionAdvisory!, status: "unknown", latestVersion: null },
    }),
  );
  mocks.refresh.mockImplementationOnce(async () => {
    f.show(f.old);
    return f.result(f.old);
  });
  await check.click();
  expect(mocks.update).not.toHaveBeenCalled();
  mocks.update.mockResolvedValueOnce(
    f.result({ ...f.ready, updateState: { ...f.ready.updateState!, status: "unchanged" } }),
  );
  await screen.getByRole("button", { name: "Update and continue" }).click();
  expect(f.onDone).toHaveBeenCalledOnce();
  expect(mocks.start).not.toHaveBeenCalled();
});

it("ignores a late Claude update after Cancel", async () => {
  const f = claudeSetup();
  const pending = Promise.withResolvers<ReturnType<typeof f.result>>();
  mocks.update.mockReturnValueOnce(pending.promise);
  await using screen = await render(f.view);
  await screen.getByRole("button", { name: /Claude Code needs an update/ }).click();
  await screen.getByRole("button", { name: "Update and continue" }).click();
  await screen.getByRole("button", { name: "Cancel" }).click();
  await act(() => pending.resolve(f.result(f.ready)));
  expect(mocks.refresh).not.toHaveBeenCalled();
  expect(f.onDone).not.toHaveBeenCalled();
  expect(mocks.start).not.toHaveBeenCalled();
});

it("preserves pending ChatGPT sign-in across Back and while setting up Claude", async () => {
  const bridge = setup();
  using _bridge = stubGlobal("desktopBridge", bridge);
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage environmentId={environmentId} onDone={vi.fn()} />
    </AppAtomRegistryProvider>,
  );

  await screen.getByRole("button", { name: /ChatGPT/ }).click();
  await expect.element(screen.getByRole("button", { name: "Open sign-in page" })).toBeVisible();
  expect(bridge.receiveProviderAuthCallback).toHaveBeenCalledExactlyOnceWith(authorizationUrl);

  await screen.getByRole("button", { name: "Back" }).click();
  expect(mocks.cancel).not.toHaveBeenCalled();
  expect(bridge.cancelProviderAuthCallback).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: /ChatGPT/ }).click();
  await expect.element(screen.getByRole("button", { name: "Open sign-in page" })).toBeVisible();
  expect(mocks.start).toHaveBeenCalledTimes(1);

  await screen.getByRole("button", { name: "Back" }).click();
  await screen.getByRole("button", { name: /Claude/ }).click();
  await expect.element(screen.getByRole("heading", { name: "Sign in with Claude" })).toBeVisible();
  await act(() => bridge.callback.resolve(callbackUrl));
  expect(mocks.complete).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: { instanceId: codexId, flowId: codexId, callbackUrl },
  });
  await expect.element(screen.getByRole("heading", { name: "Sign in with Claude" })).toBeVisible();
  await screen.getByRole("button", { name: "Back" }).click();
  await expect.element(screen.getByRole("button", { name: /ChatGPT Connected/ })).toBeVisible();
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

  await screen.getByRole("button", { name: /ChatGPT/ }).click();
  await expect.element(screen.getByRole("button", { name: "Open sign-in page" })).toBeVisible();
  await screen.getByRole("button", { name: "Back" }).click();
  await screen.getByRole("button", { name: /Claude/ }).click();
  await screen.getByRole("button", { name: "Cancel" }).click();

  expect(mocks.cancel).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: { instanceId: claudeId, flowId: claudeId },
  });
  expect(bridge.cancelProviderAuthCallback).not.toHaveBeenCalled();
  await act(() => bridge.callback.resolve(callbackUrl));
  await expect.element(screen.getByRole("button", { name: /ChatGPT Connected/ })).toBeVisible();
});

it("cancels a sign-in whose start acknowledgement arrives after dismissal", async () => {
  const bridge = setup();
  const reply = Promise.withResolvers<unknown>();
  mocks.start.mockReturnValueOnce(reply.promise);
  using _bridge = stubGlobal("desktopBridge", bridge);
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage environmentId={environmentId} onDone={vi.fn()} embedded />
    </AppAtomRegistryProvider>,
  );
  await screen.getByRole("button", { name: /Claude/ }).click();
  await vi.waitFor(() => expect(mocks.start).toHaveBeenCalledOnce());
  await screen.unmount();
  expect(mocks.cancel).not.toHaveBeenCalled();
  await act(async () => {
    reply.resolve({
      _tag: "Success",
      value: {
        instanceId: claudeId,
        flowId: "late-flow",
        phase: "waiting",
        authorizationUrl: null,
        expiresAt: null,
        message: null,
        interaction: null,
        credentialOwner: "provider",
      } satisfies ProviderAuthState,
    });
    await reply.promise;
  });
  expect(mocks.cancel).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: { instanceId: claudeId, flowId: "late-flow" },
  });
});

it("cancels a pending Claude sign-in when the Connect AI modal is dismissed without Cancel", async () => {
  const bridge = setup();
  using _bridge = stubGlobal("desktopBridge", bridge);
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage environmentId={environmentId} onDone={vi.fn()} embedded />
    </AppAtomRegistryProvider>,
  );

  await screen.getByRole("button", { name: /Claude/ }).click();
  await expect.element(screen.getByRole("button", { name: "Cancel" })).toBeVisible();
  expect(mocks.cancel).not.toHaveBeenCalled();

  await screen.unmount();

  expect(mocks.cancel).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: { instanceId: claudeId, flowId: claudeId },
  });
});

it("reopens a failed ChatGPT handoff and ignores a late callback after cancellation", async () => {
  const bridge = setup();
  bridge.receiveProviderAuthCallback.mockRejectedValueOnce(new Error("browser unavailable"));
  using _bridge = stubGlobal("desktopBridge", bridge);
  const onDone = vi.fn();
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage environmentId={environmentId} onDone={onDone} />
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
      <SimpleOnboardingPage environmentId={environmentId} onDone={vi.fn()} />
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
      <SimpleOnboardingPage environmentId={environmentId} onDone={vi.fn()} />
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
      <SimpleOnboardingPage environmentId={environmentId} onDone={vi.fn()} />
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

/** A first ChatGPT setup: nothing installed, and the instance not yet on the managed runtime. */
function firstChatGptSetup() {
  const bridge = setup();
  mocks.codexSetupMode = "existing";
  const fresh: ServerProvider = {
    ...provider(codexId, "codex"),
    installed: false,
    setup: { canAuthenticate: true, canInstall: true },
  };
  appAtomRegistry.set(bridge.providers, [fresh]);
  mocks.mutateInstance.mockImplementation(async ({ input }) => {
    mocks.codexSetupMode = input.providerInstanceMutation.instance.config.setupMode;
    appAtomRegistry.set(bridge.providers, [{ ...fresh }]);
    return { _tag: "Success", value: {} };
  });
  const idle: ProviderInstallState = {
    driver: fresh.driver,
    operationId: null,
    phase: "idle",
    version: "0.166.0",
    installedVersion: null,
    canRemove: false,
    downloadedBytes: 0,
    totalBytes: 100,
    message: null,
  };
  const downloading = { ...idle, operationId: "install-1", phase: "downloading" as const };
  const managed = Atom.make<ProviderInstallState>(idle).pipe(Atom.keepAlive);
  // Like the server: the installer to report on is picked when the subscription opens.
  const query = Atom.make((get) =>
    AsyncResult.success(mocks.codexSetupMode === "managed" ? get(managed) : idle),
  );
  mocks.installQuery = () => query;
  mocks.install.mockImplementation(async () => {
    appAtomRegistry.set(managed, downloading);
    return { _tag: "Success", value: downloading };
  });
  const report = (state: Partial<ProviderInstallState>) =>
    act(() => appAtomRegistry.set(managed, { ...downloading, ...state }));
  return { bridge, report };
}

it("follows a first ChatGPT download and opens sign-in when it finishes", async () => {
  const { bridge, report } = firstChatGptSetup();
  using _bridge = stubGlobal("desktopBridge", bridge);
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage environmentId={environmentId} onDone={vi.fn()} />
    </AppAtomRegistryProvider>,
  );
  await screen.getByRole("button", { name: /ChatGPT/ }).click();
  await vi.waitFor(() => expect(mocks.install).toHaveBeenCalledOnce());
  expect(
    mocks.mutateInstance.mock.calls[0]?.[0].input.providerInstanceMutation.instance.config,
  ).not.toHaveProperty("switchedFromChatGpt");
  await report({ downloadedBytes: 40 });
  await expect.element(screen.getByText("Downloading... 40%")).toBeVisible();
  expect(mocks.start).not.toHaveBeenCalled();
  await report({ phase: "succeeded", source: "managed", installedVersion: "0.166.0" });
  await expect.element(screen.getByRole("button", { name: "Open sign-in page" })).toBeVisible();
  expect(bridge.receiveProviderAuthCallback).toHaveBeenCalledExactlyOnceWith(authorizationUrl);
});

it("offers a retry when a download stops reporting", async () => {
  const { bridge, report } = firstChatGptSetup();
  using _bridge = stubGlobal("desktopBridge", bridge);
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage environmentId={environmentId} onDone={vi.fn()} />
    </AppAtomRegistryProvider>,
  );
  using _timers = fakeTimers();
  const click = (name: string | RegExp) =>
    act(async () => {
      (screen.getByRole("button", { name }).element() as HTMLElement).click();
      await vi.advanceTimersByTimeAsync(100);
    });
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  await click(/ChatGPT/);
  expect(mocks.install).toHaveBeenCalledOnce();
  await wait(2 * 60_000);
  // Every update restarts the clock, so a slow download is left alone.
  await report({ downloadedBytes: 41 });
  await wait(2 * 60_000);
  expect(screen.getByText("Downloading... 41%").query()).not.toBeNull();
  await wait(60_000);
  expect(
    screen.getByText("Could not finish downloading. Please try again.").query(),
  ).not.toBeNull();
  await click("Try again");
  expect(mocks.install).toHaveBeenCalledTimes(2);
  await report({ phase: "succeeded", source: "managed", installedVersion: "0.166.0" });
  await wait(100);
  expect(screen.getByRole("button", { name: "Open sign-in page" }).query()).not.toBeNull();
  expect(mocks.start).toHaveBeenCalledOnce();
});

it("says why a sign-in failed and clears it on retry", async () => {
  using _bridge = stubGlobal("desktopBridge", setup());
  const message = "Sign-in expired. Start again.";
  mocks.start.mockResolvedValueOnce({
    _tag: "Success",
    value: {
      instanceId: codexId,
      flowId: "flow-expired",
      phase: "failed",
      authorizationUrl: null,
      expiresAt: null,
      message,
      interaction: null,
      credentialOwner: "provider",
    } satisfies ProviderAuthState,
  });
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage environmentId={environmentId} onDone={vi.fn()} />
    </AppAtomRegistryProvider>,
  );
  await screen.getByRole("button", { name: /^ChatGPT Use your/ }).click();
  await expect.element(screen.getByText(message)).toBeVisible();
  await screen.getByRole("button", { name: "Try again" }).click();
  await expect.element(screen.getByText(message)).not.toBeInTheDocument();
  expect(mocks.start).toHaveBeenCalledTimes(2);
});

it("opens Claude in the client and retries a failed browser launch without starting another login", async () => {
  const bridge = setup();
  const openExternal = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  using _bridge = stubGlobal("desktopBridge", { ...bridge, openExternal });
  const url = "https://claude.ai/oauth/authorize";
  mocks.start.mockResolvedValueOnce({
    _tag: "Success",
    value: {
      instanceId: claudeId,
      flowId: "claude-local",
      phase: "waiting",
      authorizationUrl: url,
      interaction: {
        type: "browser",
        id: "claude-local",
        url,
        requiresConsent: false,
        callbackKind: "code",
        acceptsCallback: false,
      },
      expiresAt: null,
      message: null,
      credentialOwner: "provider",
    } satisfies ProviderAuthState,
  });
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage environmentId={environmentId} onDone={vi.fn()} />
    </AppAtomRegistryProvider>,
  );
  await screen.getByRole("button", { name: /Claude/ }).click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  expect(openExternal).toHaveBeenCalledExactlyOnceWith(url);
  await expect
    .element(screen.getByRole("button", { name: "Have a sign-in code?" }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Open sign-in page" }).click();
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  expect(openExternal).toHaveBeenCalledTimes(2);
  expect(mocks.start).toHaveBeenCalledOnce();
  expect(bridge.receiveProviderAuthCallback).not.toHaveBeenCalled();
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

  await screen.getByRole("button", { name: /Claude/ }).click();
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

function renderWithAccount(account: DesktopPreviewAccount, onDone = vi.fn()) {
  setup();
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

it("keeps the live editor document and its unsaved canvas through Welcome, Explore, Settings and Escape", async ({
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
  const { bridge } = renderWithAccount({ status: "signed-out" });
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
  for (const exit of ["explore", "settings", "escape"]) {
    await click("Open");
    await expect.element(dialog).toBeVisible();
    checkDrawing();
    checkControls("Settings");
    if (exit === "explore") {
      await click("Explore without AI");
    } else if (exit === "settings") {
      await click("Settings");
    } else {
      await userEvent.keyboard("{Escape}");
    }
    await expect.element(dialog).not.toBeInTheDocument();
    checkDrawing();
  }
});

it("opens the desktop store without checking an account or requesting permissions", async () => {
  using analytics = captureOnboarding();
  await page.viewport(320, 660);
  const { onDone, bridge, readAgentNativeAccount } = renderWithAccount({ status: "signed-out" });
  using _bridge = bridge;
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage environmentId={environmentId} onDone={onDone} />
    </AppAtomRegistryProvider>,
  );
  await expect
    .element(screen.getByRole("heading", { name: "Connect your AI", exact: true }))
    .toBeVisible();
  const intro = screen.getByText(/Connect an account to start chatting/).element() as HTMLElement;
  expect(intro.innerText).toBe(
    "Connect an account to start chatting.\nCustomize apps by telling the agent what to change.",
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
  expect(analytics.events.map(({ event }) => event)).toEqual([
    "onboarding.started",
    "onboarding.stage_viewed",
    "onboarding.skipped",
  ]);
  expect(readAgentNativeAccount).not.toHaveBeenCalled();
  expect(mocks.start).not.toHaveBeenCalled();
});

it.each([
  ["welcome", false, false],
  ["settings", false, true],
  ["connect_ai", true, true],
] as const)(
  "attributes plan events to %s without forwarding request context",
  async (source, embedded, canExit) => {
    using analytics = captureOnboarding();
    const { onDone, bridge } = renderWithAccount({ status: "signed-out" });
    using _bridge = bridge;
    await using screen = await render(
      <AppAtomRegistryProvider>
        <SimpleOnboardingPage
          environmentId={environmentId}
          embedded={embedded}
          context="private context"
          onDone={onDone}
          {...(canExit ? { onExit: vi.fn() } : {})}
          onMoreProviders={vi.fn()}
        />
      </AppAtomRegistryProvider>,
    );
    await screen.getByRole("button", { name: "More providers" }).click();
    expect(analytics.events.map(({ properties }) => properties?.source)).toEqual([
      source,
      source,
      source,
    ]);
    expect(JSON.stringify(analytics.events)).not.toContain("private context");
  },
);

it("offers Continue without AI within reach when the desktop Store is present", async () => {
  const { onDone, bridge } = renderWithAccount({ status: "signed-out" });
  using _bridge = bridge;
  const globals = globalThis as { launcherPackages?: unknown };
  globals.launcherPackages = { ensure: () => undefined };
  try {
    await page.viewport(320, 660);
    await using screen = await render(
      <AppAtomRegistryProvider>
        <SimpleOnboardingPage environmentId={environmentId} onDone={onDone} />
      </AppAtomRegistryProvider>,
    );
    const choice = screen.getByRole("button", { name: "Continue without AI" });
    await expect.element(choice).toBeVisible();
    expect(choice.element().hasAttribute("aria-describedby")).toBe(false);
    expect(choice.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(660);
    await choice.click();
    expect(onDone).toHaveBeenCalledExactlyOnceWith(undefined);
  } finally {
    delete globals.launcherPackages;
  }
});

it("hides Explore without AI in the Connect AI modal but keeps it on the full page", async () => {
  const { onDone, bridge } = renderWithAccount({ status: "signed-out" });
  using _bridge = bridge;
  const explore = { name: "Explore without AI" };
  await using modal = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage environmentId={environmentId} onDone={onDone} embedded />
    </AppAtomRegistryProvider>,
  );
  await expect.element(modal.getByRole("button", { name: "More providers" })).toBeVisible();
  await expect.element(modal.getByRole("button", explore)).not.toBeInTheDocument();
  await modal.unmount();

  await using page_ = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage environmentId={environmentId} onDone={onDone} />
    </AppAtomRegistryProvider>,
  );
  await expect.element(page_.getByRole("button", { name: "More providers" })).toBeVisible();
  await expect.element(page_.getByRole("button", explore)).toBeVisible();
});

it("passes the current router to a pending Get when choosing More providers", async () => {
  const { onDone, bridge } = renderWithAccount({ status: "signed-out" });
  using _bridge = bridge;
  const onExit = vi.fn();
  const onMoreProviders = vi.fn();
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage
        embedded
        environmentId={environmentId}
        onDone={onDone}
        onExit={onExit}
        onMoreProviders={onMoreProviders}
      />
    </AppAtomRegistryProvider>,
  );
  await screen.getByRole("button", { name: "More providers" }).click();
  expect(onMoreProviders).toHaveBeenCalledExactlyOnceWith(screen.router);
  expect(onExit).not.toHaveBeenCalled();
  expect(onDone).not.toHaveBeenCalled();
});

it("hands other harnesses to the Settings provider setup without finishing onboarding", async () => {
  using analytics = captureOnboarding();
  const { onDone, bridge } = renderWithAccount({ status: "signed-out" });
  using _bridge = bridge;
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage environmentId={environmentId} onDone={onDone} />
    </AppAtomRegistryProvider>,
    { router: "/welcome" },
  );
  await screen.getByRole("button", { name: "More providers" }).click();
  await vi.waitFor(() =>
    expect(screen.router?.state.location.pathname).toBe("/settings/providers"),
  );
  expect(onDone).not.toHaveBeenCalled();
  expect(analytics.events.slice(2)).toEqual([
    {
      event: "onboarding.plan_selected",
      properties: { plan: "more_providers", alreadyConnected: false, source: "welcome" },
    },
  ]);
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

it.each([
  ["chatgpt", codexId],
  ["claude", claudeId],
] as const)("requires fresh %s sign-in despite cached ready status", async (plan, instanceId) => {
  using _bridge = stubGlobal("desktopBridge", setupConnectedPlans());
  const started = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  const onDone = vi.fn(() => finished.resolve());
  const login = Promise.withResolvers<unknown>();
  mocks.start.mockImplementationOnce(() => {
    started.resolve();
    return login.promise;
  });
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage
        embedded
        environmentId={environmentId}
        onDone={onDone}
        reconnect={{ plan, instanceId }}
      />
    </AppAtomRegistryProvider>,
  );
  await started.promise;
  await expect.element(screen.getByText("Connected", { exact: true })).not.toBeInTheDocument();
  expect(mocks.start).toHaveBeenCalledTimes(1);
  expect(mocks.start.mock.calls[0]?.[0].input.instanceId).toBe(instanceId);
  expect(onDone).not.toHaveBeenCalled();
  login.resolve({ _tag: "Success", value: { instanceId, flowId: "fresh", phase: "succeeded" } });
  await finished.promise;
  expect(onDone).toHaveBeenCalledTimes(1);
  expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ plan, instanceId }));
});

it("shows Continue on both connected plans and retries a failed store transition", async () => {
  using analytics = captureOnboarding();
  using _bridge = stubGlobal("desktopBridge", setupConnectedPlans());
  const onDone = vi
    .fn()
    .mockRejectedValueOnce(new Error("navigation failed"))
    .mockResolvedValue(undefined);
  await using screen = await render(
    <StrictMode>
      <AppAtomRegistryProvider>
        <SimpleOnboardingPage environmentId={environmentId} onDone={onDone} />
      </AppAtomRegistryProvider>
    </StrictMode>,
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
  expect(onDone).toHaveBeenCalledTimes(2);
  expect(
    analytics.events.find(({ event }) => event === "onboarding.plan_failed")?.properties,
  ).toEqual({
    source: "welcome",
    plan: "chatgpt",
    stage: "finish",
  });
  expect(analytics.events.map(({ event }) => event)).toEqual([
    "onboarding.started",
    "onboarding.stage_viewed",
    "onboarding.plan_selected",
    "onboarding.plan_failed",
    "onboarding.plan_selected",
    "onboarding.plan_connected",
  ]);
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
      <SimpleOnboardingPage environmentId={environmentId} onDone={onDone} />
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
  expect(onDone).toHaveBeenCalledExactlyOnceWith({
    plan,
    instanceId: plan === "claude" ? claudeId : codexId,
    selection: null,
  });
  await expect.element(chatgpt).toBeDisabled();
  await expect.element(claude).toBeDisabled();
  expect(mocks.start).not.toHaveBeenCalled();
});

it("opens the store once after connecting ChatGPT without a second sign-in", async ({
  onTestFinished,
}) => {
  const noticeKey = "t3code:codex-cli-notice-dismissals";
  removeLocalStorageItem(noticeKey);
  onTestFinished(() => removeLocalStorageItem(noticeKey));
  const onDone = vi.fn();
  const bridge = setup();
  using _bridge = stubGlobal("desktopBridge", bridge);
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage environmentId={environmentId} onDone={onDone} />
    </AppAtomRegistryProvider>,
  );

  await screen.getByRole("button", { name: /^ChatGPT Use your/ }).click();
  await expect.element(screen.getByRole("button", { name: "Open sign-in page" })).toBeVisible();
  expect(bridge.receiveProviderAuthCallback).toHaveBeenCalledExactlyOnceWith(authorizationUrl);

  // An unrelated account finishing first cannot complete or replace this sign-in.
  await act(() =>
    appAtomRegistry.set(bridge.providers, [
      {
        ...provider(ProviderInstanceId.make("other"), "codex"),
        status: "ready",
        auth: { status: "authenticated" },
      },
      provider(codexId, "codex"),
    ]),
  );
  await expect.element(screen.getByRole("button", { name: "Open sign-in page" })).toBeVisible();
  expect(bridge.cancelProviderAuthCallback).not.toHaveBeenCalled();
  expect(onDone).not.toHaveBeenCalled();

  await act(() => bridge.callback.resolve(callbackUrl));
  await vi.waitFor(
    () =>
      expect(onDone).toHaveBeenCalledExactlyOnceWith({
        plan: "chatgpt",
        instanceId: codexId,
        selection: null,
      }),
    {
      timeout: 3500,
    },
  );
  expect(
    getLocalStorageItem(noticeKey, CodexCliNoticeDismissals)?.[`${environmentId}:${codexId}`],
  ).toBeGreaterThan(0);
});

it("clears the macOS traffic-light inset on the Welcome header in fullscreen and restores it on exit", async ({
  onTestFinished,
}) => {
  await page.viewport(1280, 800);
  const root = document.documentElement;
  const inset = "--desktop-window-controls-inset";
  const priorInset = root.style.getPropertyValue(inset);
  let listener: ((value: boolean) => void) | undefined;
  const disposePlatform = syncDocumentElectronPlatformClasses("MacIntel");
  const disposeFullscreen = syncDocumentWindowFullscreenAttribute("MacIntel", {
    getWindowFullscreenState: () => false,
    onWindowFullscreenStateChange: (cb) => {
      listener = cb;
      return () => {
        listener = undefined;
      };
    },
  });
  root.style.setProperty(inset, "90px");
  onTestFinished(() => {
    disposeFullscreen();
    disposePlatform();
    root.style.setProperty(inset, priorInset);
  });

  const { bridge } = renderWithAccount({ status: "signed-out" });
  using _bridge = bridge;
  await using screen = await render(
    <AppAtomRegistryProvider>
      <WelcomeSettingsDialog environmentId={environmentId} />
    </AppAtomRegistryProvider>,
  );

  await screen.getByRole("button", { name: "Open", exact: true }).click();
  const settingsButton = page.getByRole("button", { name: "Settings", exact: true });
  await expect.element(settingsButton).toBeVisible();

  // Normal macOS window reserves space for traffic lights.
  expect(settingsButton.element().getBoundingClientRect().left).toBeGreaterThanOrEqual(89.9);

  // Fullscreen hides traffic lights, so the header returns to the corner.
  listener?.(true);
  expect(settingsButton.element().getBoundingClientRect().left).toBeLessThan(24);

  // Leaving fullscreen restores the traffic-light inset.
  listener?.(false);
  expect(settingsButton.element().getBoundingClientRect().left).toBeGreaterThanOrEqual(89.9);
});

it("advances immediately when Continue is clicked in You're all set after connecting Claude and retries if still open", async () => {
  const bridge = setup();
  using _bridge = stubGlobal("desktopBridge", bridge);
  const onDone = vi.fn();
  const onExit = vi.fn();
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SimpleOnboardingPage
        environmentId={environmentId}
        embedded
        onDone={onDone}
        onExit={onExit}
      />
    </AppAtomRegistryProvider>,
  );

  await screen.getByRole("button", { name: /^Claude Use your/ }).click();
  await expect.element(screen.getByRole("heading", { name: "Sign in with Claude" })).toBeVisible();

  await act(() =>
    appAtomRegistry.set(bridge.providers, [
      provider(codexId, "codex"),
      {
        ...provider(claudeId, "claudeAgent"),
        status: "ready",
        auth: { status: "authenticated", email: "bhargavi@builder.io" },
        models: [
          { slug: "claude-opus-5-5", name: "Claude Opus 5.5", isCustom: false, capabilities: null },
        ],
      },
    ]),
  );

  await expect.element(screen.getByRole("heading", { name: "You're all set" })).toBeVisible();
  await expect.element(screen.getByText("Signed in as bhargavi@builder.io.")).toBeVisible();

  const continueButton = screen.getByRole("button", { name: "Continue", exact: true });
  await continueButton.click();
  expect(onDone).toHaveBeenCalledExactlyOnceWith({
    plan: "claude",
    instanceId: claudeId,
    selection: { instanceId: claudeId, model: "claude-opus-5-5" },
  });
  expect(onExit).not.toHaveBeenCalled();

  // If the host stayed open after the first completion, clicking Continue again must still dismiss.
  await continueButton.click();
  expect(onDone).toHaveBeenCalledTimes(2);
  expect(onExit).toHaveBeenCalledOnce();
});

it("persists Claude as the active default when continuing with Claude from WelcomeSettingsDialog after leaving ChatGPT mid-way", async ({
  onTestFinished,
}) => {
  const previousDrafts = useComposerDraftStore.getState();
  onTestFinished(() => {
    useComposerDraftStore.setState(previousDrafts, true);
    useComposerDraftStore.persist.clearStorage();
  });

  const bridge = setup();
  mocks.updateSettings.mockReset().mockResolvedValue({ _tag: "Success", value: {} });
  appAtomRegistry.set(bridge.providers, [
    provider(codexId, "codex"),
    {
      ...provider(claudeId, "claudeAgent"),
      status: "ready",
      auth: { status: "authenticated", email: "suallen@builder.io" },
      models: [
        {
          slug: "claude-opus-5-5",
          name: "Claude Opus 5.5",
          isDefault: true,
          isCustom: false,
          capabilities: null,
        },
      ],
    },
  ]);
  using _bridge = stubGlobal("desktopBridge", bridge);
  await using screen = await render(
    <AppAtomRegistryProvider>
      <WelcomeSettingsDialog environmentId={environmentId} />
    </AppAtomRegistryProvider>,
  );

  const dialog = page.getByRole("dialog", { name: "Welcome page" });
  await screen.getByRole("button", { name: "Open", exact: true }).click();
  await expect.element(dialog).toBeVisible();
  await dialog.getByRole("button", { name: /^ChatGPT Use your/ }).click();
  await expect.element(dialog.getByRole("button", { name: "Open sign-in page" })).toBeVisible();
  await dialog.getByRole("button", { name: "Settings", exact: true }).click();
  await expect.element(dialog).not.toBeInTheDocument();

  await screen.getByRole("button", { name: "Open", exact: true }).click();
  await expect.element(dialog).toBeVisible();
  await dialog.getByRole("button", { name: /^Claude Connected.*Continue/ }).click();
  await expect.element(dialog).not.toBeInTheDocument();

  expect(mocks.updateSettings).toHaveBeenCalledWith({
    environmentId,
    input: {
      patch: {
        defaultModelSelection: { instanceId: claudeId, model: "claude-opus-5-5" },
      },
    },
  });
  expect(useComposerDraftStore.getState().stickyActiveProvider).toBe(claudeId);
});
