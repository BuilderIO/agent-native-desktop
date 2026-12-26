import "../../index.css";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ProviderAuthState } from "@t3tools/contracts/providerSetup";
import { type ServerProvider } from "@t3tools/contracts/server";
import { expect, it, vi } from "vite-plus/test";

import { act, render, stubGlobal } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { CodexSetupSection } from "./CodexSetupSection";

const mocks = vi.hoisted(() => ({
  complete: vi.fn(),
  cancel: vi.fn(),
  auth: vi.fn<() => ProviderAuthState>(),
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providerAuthState: (() => mocks.auth) as never,
      completeProviderAuth: mocks.complete as never,
      cancelProviderAuth: mocks.cancel as never,
    },
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) => command) as never,
}));
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((query: unknown) => ({
    data: query === mocks.auth ? mocks.auth() : null,
    error: null,
  })) as never,
}));

const environmentId = EnvironmentId.make("local");
const instanceId = ProviderInstanceId.make("codex");
const authorizationUrl = "https://example.invalid/authorize";

function setup() {
  mocks.auth.mockReset().mockReturnValue({
    instanceId,
    flowId: "current",
    phase: "waiting",
    authorizationUrl,
    expiresAt: null,
    message: null,
    interaction: null,
    credentialOwner: "provider",
  });
  mocks.cancel.mockReset().mockResolvedValue({ _tag: "Success", value: {} });
  mocks.complete.mockReset().mockResolvedValue({ _tag: "Success", value: {} });
  const callback = Promise.withResolvers<string>();
  return {
    callback,
    receiveProviderAuthCallback: vi.fn(() => callback.promise),
    cancelProviderAuthCallback: vi.fn(async () => {}),
    openExternal: vi.fn(async () => true),
  };
}

function card() {
  const provider: ServerProvider = {
    instanceId,
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: null,
    status: "warning",
    auth: { status: "unauthenticated" },
    checkedAt: "2026-12-15T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    setup: { canAuthenticate: true, canInstall: false },
  };
  return (
    <AppAtomRegistryProvider>
      <CodexSetupSection
        environmentId={environmentId}
        instanceId={instanceId}
        provider={provider}
        enabled
        mode="managed"
        onModeChange={vi.fn()}
      />
    </AppAtomRegistryProvider>
  );
}

it("restarts the desktop listener after a failed launch and reuses it while waiting", async () => {
  const bridge = setup();
  bridge.receiveProviderAuthCallback.mockRejectedValueOnce(new Error("browser unavailable"));
  using _bridge = stubGlobal("desktopBridge", bridge);
  await using screen = await render(card());
  const open = screen.getByRole("button", { name: "Open sign-in page" });
  await open.click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  await screen.getByText("Having trouble signing in?").click();
  const field = screen.getByLabelText("ChatGPT sign-in redirect URL");
  await field.fill("draft");
  await open.click();
  await expect.element(field).toHaveValue("draft");
  expect(bridge.receiveProviderAuthCallback).toHaveBeenCalledTimes(2);
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  bridge.openExternal.mockResolvedValueOnce(false);
  await screen.getByRole("button", { name: "Try sign-in in your browser" }).click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  await expect.element(field).toHaveValue("draft");
  await open.click();
  expect(bridge.openExternal).toHaveBeenCalledTimes(2);
  expect(bridge.receiveProviderAuthCallback).toHaveBeenCalledTimes(2);
  const callbackUrl = "http://127.0.0.1/auth/callback";
  await act(async () => bridge.callback.resolve(callbackUrl));
  expect(mocks.complete).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: { instanceId, flowId: "current", callbackUrl },
  });
});

it("ignores a cancelled listener's late failure when a new flow is waiting", async () => {
  const bridge = setup();
  using _bridge = stubGlobal("desktopBridge", bridge);
  await using screen = await render(card());
  await screen.getByRole("button", { name: "Open sign-in page" }).click();
  mocks.auth.mockReturnValue({
    ...mocks.auth(),
    flowId: "new",
    authorizationUrl: "https://example.invalid/new",
  });
  await screen.rerender(card());
  expect(bridge.cancelProviderAuthCallback).toHaveBeenCalledExactlyOnceWith(authorizationUrl);
  await act(async () => bridge.callback.reject(new Error("cancelled")));
  expect(screen.getByRole("alert").query()).toBeNull();
  expect(mocks.complete).not.toHaveBeenCalled();
});

it("leaves another card's pending sign-in alone on unmount", async () => {
  const bridge = setup();
  using _bridge = stubGlobal("desktopBridge", bridge);
  await using screen = await render(card());
  await screen.rerender(<></>);
  expect(bridge.cancelProviderAuthCallback).not.toHaveBeenCalled();
});

it("discards the return immediately on Cancel even before the server updates", async () => {
  const bridge = setup();
  using _bridge = stubGlobal("desktopBridge", bridge);
  await using screen = await render(card());
  await screen.getByRole("button", { name: "Open sign-in page" }).click();
  await screen.getByRole("button", { name: "Cancel sign-in" }).click();
  await act(() => bridge.callback.resolve("http://127.0.0.1/auth/callback"));
  expect(bridge.cancelProviderAuthCallback).toHaveBeenCalledExactlyOnceWith(authorizationUrl);
  expect(mocks.complete).not.toHaveBeenCalled();
});

it("surfaces a port-busy callback error and ignores a stale return after a fresh retry", async () => {
  const bridge = setup();
  const firstCallback = Promise.withResolvers<string>();
  const secondCallback = Promise.withResolvers<string>();
  const portBusyMessage =
    "The ChatGPT callback port is in use on this computer. Close the other sign-in and try again, or paste the redirect URL in Agent-Native.";
  bridge.receiveProviderAuthCallback
    .mockRejectedValueOnce(new Error(portBusyMessage))
    .mockReturnValueOnce(firstCallback.promise)
    .mockReturnValueOnce(secondCallback.promise);
  using _bridge = stubGlobal("desktopBridge", bridge);
  await using screen = await render(card());

  const open = screen.getByRole("button", { name: "Open sign-in page" });
  await open.click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent(portBusyMessage);

  await open.click();
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();

  const freshUrl = "https://example.invalid/fresh";
  mocks.auth.mockReturnValue({
    ...mocks.auth(),
    flowId: "fresh",
    authorizationUrl: freshUrl,
  });
  await screen.rerender(card());
  await open.click();
  expect(bridge.cancelProviderAuthCallback).toHaveBeenCalledExactlyOnceWith(authorizationUrl);

  await act(() =>
    firstCallback.resolve("http://127.0.0.1:51001/auth/callback?state=old&code=stale"),
  );
  expect(mocks.complete).not.toHaveBeenCalled();

  const freshCallback = "http://127.0.0.1:51002/auth/callback?state=fresh&code=ok";
  await act(() => secondCallback.resolve(freshCallback));
  expect(mocks.complete).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: { instanceId, flowId: "fresh", callbackUrl: freshCallback },
  });
});
