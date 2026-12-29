import { act, fakeTimers, render } from "../../../../test/render";
import { RegistryProvider } from "@effect/atom-react";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { type DesktopNativeApproval, type DesktopVoiceResult } from "@t3tools/contracts/ipc";
import * as Atom from "effect/reactivity/Atom";
import { type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import {
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
} from "../../../hooks/useSettings";

import "~/index.css";

const state = vi.hoisted(() => ({
  listWorkspaces: vi.fn(),
  snapshot: vi.fn(),
  workspaceListener: null as (() => void) | null,
  listApprovals: vi.fn(),
  decide: vi.fn(),
  voicePreferences: vi.fn(),
  updateVoicePreferences: vi.fn(),
  setVoiceEnabled: vi.fn(),
  getLoginItem: vi.fn(),
  setLoginItem: vi.fn(),
  voiceSetup: vi.fn(),
  abortVoiceSetup: vi.fn(),
  scope: { kind: "all" } as { kind: string; environmentId?: string },
}));

vi.mock(import("../SettingsScopeContext"), async (original) => ({
  ...(await original()),
  useSettingsScope: (() => ({ scope: state.scope })) as never,
}));
vi.mock(import("../../../state/primaryEnvironment"), async (original) => ({
  ...(await original()),
  localEnvironmentIdAtom: Atom.make("local") as never,
}));

vi.mock(import("../settingsLayout"), () => ({
  SettingsPageContainer: (({ children }: { children: ReactNode }) => children) as never,
  SettingsRow: ({ title, description, control, children, devicePreference: _device, ...props }) => (
    <div {...props}>
      <h3>{title}</h3>
      <p>{description}</p>
      {control}
      {children}
    </div>
  ),
  SettingsSection: (({
    children,
    headerAction,
    title,
  }: {
    children: ReactNode;
    headerAction?: ReactNode;
    title: string;
  }) => (
    <section aria-label={title}>
      {headerAction}
      {children}
    </section>
  )) as never,
}));

import { LaunchAtLoginSettingsRow } from "./LaunchAtLoginSettingsRow";
import { NativeSettings } from "./NativeSettings";
import { VoiceNativeSettings } from "./VoiceNativeSettings";

const connection = {
  authority: "https://workspace.example",
  workspaceId: "ws-1",
  kind: "hosted" as const,
};
const approval: DesktopNativeApproval = {
  id: "private-approval-id",
  capability: "clipboard.read",
  expiresAt: 99,
  context: {
    connection,
    identity: {
      authority: connection.authority,
      workspaceId: connection.workspaceId,
      principalId: "private-principal",
      epoch: "private-epoch",
      revocation: "private-revocation",
    },
    environmentId: "private-environment",
    sessionId: "private-session",
    threadId: "private-thread",
    runId: "private-run",
    target: "/apps/calendar",
    generation: "private-generation",
  },
};

const voicePreferences = {
  version: 1 as const,
  mode: "local" as const,
  modelId: "cohere" as const,
  allowCloudFallback: false,
  cleanupEnabled: false,
  dictionary: [],
  language: "en",
};

function installBridge() {
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: {
      getClientPlatform: () => "darwin",
      workspaces: {
        list: state.listWorkspaces,
        snapshot: state.snapshot,
        select: vi.fn(),
        subscribe: (listener: () => void) => {
          state.workspaceListener = listener;
          return () => {
            state.workspaceListener = null;
          };
        },
      },
      approvals: { list: state.listApprovals, decide: state.decide },
      native: {
        voiceSetup: state.voiceSetup,
        abortVoiceSetup: state.abortVoiceSetup,
        onVoiceSetupEvent: () => () => {},
        voicePreferences: state.voicePreferences,
        updateVoicePreferences: state.updateVoicePreferences,
        setVoiceEnabled: state.setVoiceEnabled,
        getLoginItem: state.getLoginItem,
        setLoginItem: state.setLoginItem,
        listPermissions: async () => ({ status: "unavailable" }),
        openPermissionHelp: async () => undefined,
        openClips: async () => undefined,
      },
    },
  });
}

async function setup(
  approvals: readonly DesktopNativeApproval[] = [],
  voice: unknown = { status: "unavailable" },
  progress: unknown = null,
  appBundlePath?: string,
) {
  state.listWorkspaces.mockReset().mockResolvedValue([{ connection, label: "Design workspace" }]);
  state.snapshot.mockReset().mockResolvedValue({
    status: "ok",
    apps: [
      { id: "calendar", path: "/apps/calendar", url: "https://workspace.example/apps/calendar" },
    ],
    selected: "calendar",
  });
  state.listApprovals.mockReset().mockResolvedValue(approvals);
  state.decide.mockReset().mockResolvedValue({ status: "ok", value: undefined });
  state.voicePreferences.mockReset().mockResolvedValue(voice);
  state.updateVoicePreferences.mockReset();
  state.setVoiceEnabled.mockReset().mockResolvedValue({ status: "unavailable" });
  state.voiceSetup.mockReset().mockImplementation(async (command) =>
    command.type === "checkPermissions"
      ? {
          status: "ok",
          permissions: {
            microphone: "granted",
            accessibility: "granted",
            inputMonitoring: "granted",
          },
        }
      : { status: "ok", completion: null, progress, appBundlePath },
  );
  state.abortVoiceSetup.mockReset().mockResolvedValue({ status: "ok" });
  installBridge();
  // The Voice native surface moved out of Desktop Settings into its own component (per-app
  // settings placement, orchestrator 11/4 06:50). Render it alongside NativeSettings so this file
  // keeps covering the Voice behaviour; the app renders it inside the Voice pane instead.
  return render(
    <RegistryProvider>
      <VoiceNativeSettings />
      <NativeSettings />
    </RegistryProvider>,
    { router: "/settings/native" },
  );
}

it("renders available voice preferences and writes only the selected preference", async () => {
  const preferences = {
    version: 1,
    mode: "local",
    modelId: "cohere",
    allowCloudFallback: false,
    cleanupEnabled: false,
    dictionary: [],
    language: "en",
  };
  const changed = { ...preferences, mode: "cloud" };
  await using _screen = await setup([], {
    status: "ok",
    preferences,
    state: "Voice disabled",
    enabled: false,
  });
  state.updateVoicePreferences.mockResolvedValue({
    status: "ok",
    preferences: changed,
    state: "Voice disabled",
    enabled: false,
  });
  await expect.element(page.getByRole("heading", { name: "Voice settings" })).toBeVisible();
  await page.getByRole("radio", { name: /Cloud/ }).click();
  expect(state.updateVoicePreferences).toHaveBeenCalledWith(changed);
});

it("refreshes the voice session while mounted and clears a signed-out snapshot", async () => {
  using _timers = fakeTimers();
  const preferences = {
    version: 1,
    mode: "local",
    modelId: "cohere",
    allowCloudFallback: false,
    cleanupEnabled: false,
    dictionary: [],
    language: "en",
  };
  await using screen = await setup([], {
    status: "ok",
    preferences,
    state: "Voice model downloading",
    enabled: false,
  });
  await act(async () => {});
  expect(screen.container.textContent).toContain("Voice model downloading");
  state.voicePreferences.mockResolvedValue({ status: "unavailable" });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(screen.container.textContent).toContain("Sign in to a Voice workspace");
  expect(screen.container.textContent).not.toContain("Voice model downloading");
});

function setupLogin(enabled: boolean | null, scope: typeof state.scope = { kind: "all" }) {
  state.scope = scope;
  state.getLoginItem.mockReset().mockResolvedValue(enabled);
  state.setLoginItem.mockReset();
  state.voicePreferences.mockClear();
  state.listWorkspaces.mockReset().mockResolvedValue([]);
  installBridge();
  return render(<LaunchAtLoginSettingsRow />);
}

it("changes the machine login item without opening a Voice workspace", async () => {
  await using _screen = await setupLogin(false);
  const toggle = page.getByRole("switch", { name: "Launch at login" });
  await expect.element(toggle).not.toBeChecked();
  expect(state.setLoginItem).not.toHaveBeenCalled();
  state.setLoginItem.mockResolvedValue(true);
  state.getLoginItem.mockResolvedValue(true);
  await toggle.click();
  await expect.element(toggle).toBeChecked();
  expect(state.setLoginItem).toHaveBeenCalledExactlyOnceWith(true);
  expect(state.voicePreferences).not.toHaveBeenCalled();
  expect(state.listWorkspaces).not.toHaveBeenCalled();
});

it.each(["refused", "threw"])("reports when changing the login item %s", async (failure) => {
  await using _screen = await setupLogin(false);
  if (failure === "refused") state.setLoginItem.mockResolvedValue(false);
  else state.setLoginItem.mockRejectedValue(new Error("Denied"));
  const toggle = page.getByRole("switch", { name: "Launch at login" });
  await toggle.click();
  await expect
    .element(page.getByRole("alert").filter({ hasText: "Could not change launch at login" }))
    .toBeVisible();
  await expect.element(toggle).not.toBeChecked();
  await expect.element(toggle).toBeEnabled();
  expect(state.setLoginItem).toHaveBeenCalledExactlyOnceWith(true);
});

it("refreshes login on focus without treating an unreadable setting as off", async () => {
  using _timers = fakeTimers();
  await using screen = await setupLogin(true);
  await act(async () => {});
  const toggle = screen.getByRole("switch", { name: "Launch at login" });
  expect(toggle.element()).toBeChecked();

  state.getLoginItem.mockResolvedValue(false);
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(toggle.element()).not.toBeChecked();

  state.getLoginItem.mockResolvedValue(null);
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(screen.container.querySelector('[role="switch"]')).toBeNull();
  expect(screen.container.textContent).toContain("Unavailable");
  expect(state.setLoginItem).not.toHaveBeenCalled();
});

it.each(["linux", "web", "older shell", "no setter"])(
  "hides launch at login without support: %s",
  async (shell) => {
    using _timers = fakeTimers();
    await using screen = await setupLogin(true);
    await act(async () => {});
    expect(screen.container.querySelector('[role="switch"]')).not.toBeNull();
    const bridge = window.desktopBridge as unknown as {
      getClientPlatform: () => string;
      native: Record<string, unknown>;
    };
    if (shell === "linux") bridge.getClientPlatform = () => "linux";
    if (shell === "web") Reflect.deleteProperty(window, "desktopBridge");
    // Older shells have only the Voice method, which returns a Voice result.
    const setLaunchAtLogin = vi.fn();
    if (shell === "older shell") bridge.native = { setLaunchAtLogin };
    if (shell === "no setter") bridge.native = { getLoginItem: state.getLoginItem };
    await screen.rerender(<LaunchAtLoginSettingsRow key="unsupported" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(screen.container.textContent).toBe("");
    expect(setLaunchAtLogin).not.toHaveBeenCalled();
  },
);

it("shows launch at login for this Mac but not for a remote machine", async () => {
  using _timers = fakeTimers();
  await using screen = await setupLogin(true, { kind: "environment", environmentId: "local" });
  await act(async () => {});
  await expect.element(screen.getByRole("switch", { name: "Launch at login" })).toBeChecked();
  state.getLoginItem.mockClear();
  state.scope = { kind: "environment", environmentId: "remote" };
  await screen.rerender(<LaunchAtLoginSettingsRow key="remote" />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(screen.container.textContent).toBe("");
  expect(state.getLoginItem).not.toHaveBeenCalled();
});

it("sends one change for two quick clicks and ignores an older read", async () => {
  using _timers = fakeTimers();
  await using screen = await setupLogin(false);
  await act(async () => {});
  const toggle = screen.getByRole("switch", { name: "Launch at login" });
  const read = Promise.withResolvers<boolean>();
  state.getLoginItem.mockReturnValue(read.promise);
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  const write = Promise.withResolvers<boolean>();
  state.setLoginItem.mockReturnValue(write.promise);
  await act(async () => {
    const element = toggle.element() as HTMLElement;
    element.click();
    element.click();
    window.dispatchEvent(new Event("focus"));
  });
  expect(state.setLoginItem).toHaveBeenCalledExactlyOnceWith(true);
  state.getLoginItem.mockResolvedValue(true);
  await act(async () => write.resolve(true));
  expect(toggle.element()).toBeChecked();
  await act(async () => read.resolve(false));
  expect(toggle.element()).toBeChecked();
});

it("clears a refused change once the setting is fixed outside the app", async () => {
  using _timers = fakeTimers();
  await using screen = await setupLogin(false);
  await act(async () => {});
  state.setLoginItem.mockResolvedValue(false);
  const toggle = screen.getByRole("switch", { name: "Launch at login" });
  await act(async () => (toggle.element() as HTMLElement).click());
  expect(screen.container.querySelector('[role="alert"]')).not.toBeNull();
  state.getLoginItem.mockResolvedValue(true);
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(toggle.element()).toBeChecked();
  expect(screen.container.querySelector('[role="alert"]')).toBeNull();
});

it("enables voice dictation through the backend and reflects the returned state", async () => {
  await using _screen = await setup([], {
    status: "ok",
    preferences: voicePreferences,
    state: "Voice disabled",
    enabled: false,
  });
  state.setVoiceEnabled.mockResolvedValue({
    status: "ok",
    preferences: voicePreferences,
    state: "Voice enabled",
    enabled: true,
  });
  await page.getByRole("button", { name: "Enable voice dictation" }).click();
  expect(state.setVoiceEnabled).toHaveBeenCalledWith(true);
  await expect.element(page.getByRole("button", { name: "Disable voice dictation" })).toBeVisible();
  await page.getByRole("button", { name: "Disable voice dictation" }).click();
  expect(state.setVoiceEnabled).toHaveBeenLastCalledWith(false);
});

it("keeps the voice control disabled while a change is pending and does not repeat it", async () => {
  await using _screen = await setup([], {
    status: "ok",
    preferences: voicePreferences,
    state: "Voice disabled",
    enabled: false,
  });
  let resolveEnable: (value: DesktopVoiceResult) => void = () => {};
  state.setVoiceEnabled.mockReturnValue(
    new Promise<DesktopVoiceResult>((resolve) => {
      resolveEnable = resolve;
    }),
  );
  await page.getByRole("button", { name: "Enable voice dictation" }).click();
  expect(state.setVoiceEnabled).toHaveBeenCalledTimes(1);
  await expect
    .element(page.getByRole("button", { name: "Updating voice dictation" }))
    .toBeDisabled();
  expect(state.setVoiceEnabled).toHaveBeenCalledTimes(1);
  resolveEnable({
    status: "ok",
    preferences: voicePreferences,
    state: "Voice enabled",
    enabled: true,
  });
  await expect.element(page.getByRole("button", { name: "Disable voice dictation" })).toBeVisible();
});

const staleVoicePollCases: readonly (readonly [string, DesktopVoiceResult])[] = [
  [
    "a disabled snapshot",
    { status: "ok", preferences: voicePreferences, state: "Voice disabled", enabled: false },
  ],
  ["an unavailable snapshot", { status: "unavailable" }],
];

it.each(staleVoicePollCases)(
  "keeps a successful enable when an older poll resolves to %s afterwards",
  async (_label, stalePoll) => {
    using _timers = fakeTimers();
    await using screen = await setup([], {
      status: "ok",
      preferences: voicePreferences,
      state: "Voice disabled",
      enabled: false,
    });
    await act(async () => {});
    expect(screen.getByRole("button", { name: "Enable voice dictation" }).element()).toBeTruthy();

    let resolveStalePoll: (value: DesktopVoiceResult) => void = () => {};
    state.voicePreferences.mockReturnValueOnce(
      new Promise<DesktopVoiceResult>((resolve) => {
        resolveStalePoll = resolve;
      }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });

    state.setVoiceEnabled.mockResolvedValueOnce({
      status: "ok",
      preferences: voicePreferences,
      state: "Voice enabled",
      enabled: true,
    });
    await act(async () => {
      const button = screen.getByRole("button", { name: "Enable voice dictation" }).element();
      if (!(button instanceof HTMLButtonElement)) throw new Error("Expected a native button");
      button.click();
    });
    await act(async () => {});
    expect(screen.getByRole("button", { name: "Disable voice dictation" }).element()).toBeTruthy();

    await act(async () => {
      resolveStalePoll(stalePoll);
    });
    await act(async () => {});
    expect(screen.getByRole("button", { name: "Disable voice dictation" }).element()).toBeTruthy();
    expect(screen.container.textContent).toContain("Voice enabled");
  },
);

it("surfaces a voice enable failure and leaves the control retryable", async () => {
  await using _screen = await setup([], {
    status: "ok",
    preferences: voicePreferences,
    state: "Voice disabled",
    enabled: false,
  });
  state.setVoiceEnabled.mockRejectedValueOnce(new Error("bridge failed"));
  await page.getByRole("button", { name: "Enable voice dictation" }).click();
  await expect
    .element(page.getByRole("alert").filter({ hasText: "Could not update voice dictation" }))
    .toBeVisible();
  await expect.element(page.getByRole("button", { name: "Enable voice dictation" })).toBeEnabled();
});

it("keeps the authenticated voice snapshot and retries after an unavailable enable response", async () => {
  await using _screen = await setup([], {
    status: "ok",
    preferences: voicePreferences,
    state: "Voice disabled",
    enabled: false,
  });
  state.setVoiceEnabled.mockResolvedValueOnce({ status: "unavailable" });
  await page.getByRole("button", { name: "Enable voice dictation" }).click();
  await expect
    .element(page.getByRole("alert").filter({ hasText: "Voice dictation is unavailable" }))
    .toBeVisible();
  await expect.element(page.getByRole("button", { name: "Enable voice dictation" })).toBeEnabled();
  await expect.element(page.getByText("Voice disabled")).toBeVisible();
  state.setVoiceEnabled.mockResolvedValueOnce({
    status: "ok",
    preferences: voicePreferences,
    state: "Voice enabled",
    enabled: true,
  });
  await page.getByRole("button", { name: "Enable voice dictation" }).click();
  await expect.element(page.getByRole("button", { name: "Disable voice dictation" })).toBeVisible();
});

it("restores a saved setup step instead of resetting to welcome", async () => {
  await using screen = await setup(
    [],
    {
      status: "ok",
      setupRequired: true,
      enabled: false,
      state: "Voice disabled",
      preferences: voicePreferences,
    },
    { version: 1, step: "shortcut", shortcut: "control+space" },
  );
  await expect.element(page.getByRole("heading", { name: "Make it a habit." })).toBeVisible();
  expect(screen.container.textContent).not.toContain("Speak your next sentence.");
});

it("shows a completed setup result instead of resetting to welcome", async () => {
  await using screen = await setup(
    [],
    {
      status: "ok",
      setupRequired: true,
      enabled: false,
      state: "Voice disabled",
      preferences: voicePreferences,
    },
    { version: 1, step: "complete", shortcut: "fn" },
  );
  await expect.element(page.getByText("That’s your voice.")).toBeVisible();
  expect(screen.container.textContent).not.toContain("Speak your next sentence.");
});

it("opens guarded voice setup when enabling reports setup is required", async () => {
  await using _screen = await setup([], {
    status: "ok",
    preferences: voicePreferences,
    state: "Voice disabled",
    enabled: false,
  });
  state.setVoiceEnabled.mockResolvedValue({
    status: "ok",
    preferences: voicePreferences,
    state: "Voice disabled",
    enabled: false,
    setupRequired: true,
  });
  await page.getByRole("button", { name: "Enable voice dictation" }).click();
  expect(state.setVoiceEnabled).toHaveBeenCalledWith(true);
  await expect
    .element(page.getByRole("heading", { name: "Speak your next sentence." }))
    .toBeVisible();
  expect(state.voiceSetup.mock.calls.filter(([command]) => command.type === "open")).toHaveLength(
    1,
  );
});

it("shows an honest empty approvals state and workspace catalog, then refreshes on invalidation", async () => {
  await using screen = await setup();
  await expect.element(page.getByText("No pending approvals.")).toBeVisible();
  await expect.element(page.getByText("Design workspace")).toBeVisible();
  expect(screen.container.textContent).not.toContain("private-principal");
  expect(screen.container.textContent).not.toContain("private-run");

  state.snapshot.mockResolvedValue({ status: "unavailable", apps: [], selected: null });
  state.workspaceListener?.();
  await expect.element(page.getByText("Catalog unavailable")).toBeVisible();
});

it("hides Add local workspace until Connect workspaces is enabled in Labs", async () => {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, workspaceConnectionsEnabled: false });
  try {
    {
      await using _screen = await setup();
      await expect.element(page.getByText("Design workspace")).toBeVisible();
      await expect
        .element(page.getByRole("button", { name: "Add local workspace", exact: true }))
        .not.toBeInTheDocument();
      await expect
        .element(page.getByRole("button", { name: "Retry local", exact: true }))
        .not.toBeInTheDocument();
    }

    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, workspaceConnectionsEnabled: true });
    {
      await using _screen = await setup();
      await expect
        .element(page.getByRole("button", { name: "Add local workspace", exact: true }))
        .toBeVisible();
      await expect
        .element(page.getByRole("button", { name: "Retry local", exact: true }))
        .toBeVisible();
    }
  } finally {
    __resetClientSettingsPersistenceForTests();
  }
});

it("keeps approval read failures visible and retries instead of showing an empty success", async () => {
  await using _screen = await setup();
  state.listApprovals.mockRejectedValueOnce(new Error("bridge failed"));
  await page
    .getByRole("region", { name: "Native approvals" })
    .getByRole("button", { name: "Refresh" })
    .click();
  await expect.element(page.getByText("Could not read native approvals.")).toBeVisible();
  state.listApprovals.mockResolvedValueOnce([approval]);
  await page
    .getByRole("region", { name: "Native approvals" })
    .getByRole("button", { name: "Refresh" })
    .click();
  await expect.element(page.getByText("clipboard.read", { exact: false })).toBeVisible();
});

it.each([
  ["Deny", false],
  ["Approve", true],
] as const)("sends %s through the approval decision API", async (label, approve) => {
  await using _screen = await setup([approval]);
  await expect.element(page.getByText("clipboard.read", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: label }).click();
  expect(state.decide).toHaveBeenCalledWith(approval.id, approve);
  await vi.waitFor(() => expect(state.listApprovals).toHaveBeenCalledTimes(2));
  expect(document.body.textContent).not.toContain("private-principal");
});

it("opens first-run guided voice setup and keeps a failed open retryable", async () => {
  await using screen = await setup([], {
    status: "ok",
    setupRequired: true,
    enabled: false,
    state: "Voice disabled",
    preferences: {
      version: 1,
      mode: "local",
      modelId: "cohere",
      allowCloudFallback: false,
      cleanupEnabled: false,
      dictionary: [],
      language: "en",
    },
  });
  await expect
    .element(page.getByRole("heading", { name: "Speak your next sentence." }))
    .toBeVisible();
  await page.getByRole("button", { name: "Set up later" }).click();
  await expect.element(page.getByRole("button", { name: "Run guided voice setup" })).toBeEnabled();
  state.voiceSetup.mockResolvedValueOnce({ status: "error", message: "Voice session changed" });
  await page.getByRole("button", { name: "Run guided voice setup" }).click();
  await expect
    .element(page.getByRole("alert").filter({ hasText: "Voice session changed" }))
    .toBeVisible();
  await expect.element(page.getByRole("button", { name: "Run guided voice setup" })).toBeEnabled();
  await page.getByRole("button", { name: "Run guided voice setup" }).click();
  await expect
    .element(page.getByRole("heading", { name: "Speak your next sentence." }))
    .toBeVisible();
  expect(state.voiceSetup.mock.calls.filter(([command]) => command.type === "open")).toHaveLength(
    3,
  );
  expect(state.voiceSetup.mock.calls.some(([command]) => command.type === "close")).toBe(true);
  expect(screen.container.textContent).not.toContain("private-principal");
});

it("opens guided voice setup in an isolated light dialog outside native settings", async () => {
  await using _screen = await setup([], {
    status: "ok",
    setupRequired: true,
    enabled: false,
    state: "Voice disabled",
    preferences: voicePreferences,
  });
  const dialog = page.getByRole("dialog", { name: "Voice setup" });
  await expect.element(dialog).toBeVisible();
  await expect
    .element(dialog.getByRole("heading", { name: "Speak your next sentence." }))
    .toBeVisible();
  const popup = document.querySelector<HTMLElement>('[role="dialog"][data-slot="dialog-popup"]');
  expect(popup?.closest('section[aria-label="Voice"]')).toBeNull();
  expect(popup && getComputedStyle(popup).colorScheme).toBe("light");
  await dialog.getByRole("button", { name: "Set up later" }).click();
  await expect.element(page.getByRole("dialog", { name: "Voice setup" })).not.toBeInTheDocument();
});

it("shows the exact bundle and detects a grant after opening System Settings", async () => {
  await using _screen = await setup(
    [],
    {
      status: "ok",
      setupRequired: true,
      enabled: false,
      state: "Voice disabled",
      preferences: voicePreferences,
    },
    { version: 1, step: "accessibility", shortcut: "fn" },
    "/Applications/Voice QA.app",
  );
  const dialog = page.getByRole("dialog", { name: "Voice setup" });
  await expect.element(dialog).toBeVisible();
  let granted = false;
  state.voiceSetup.mockImplementation(async (command) =>
    command.type === "checkPermissions"
      ? {
          status: "ok",
          permissions: {
            microphone: "granted",
            accessibility: granted ? "granted" : "denied",
            inputMonitoring: "granted",
          },
        }
      : { status: "ok" },
  );
  await dialog.getByRole("button", { name: "Check again" }).click();
  await expect.element(dialog.getByRole("button", { name: "Allow accessibility" })).toBeEnabled();
  await expect
    .element(dialog.getByText("/Applications/Voice QA.app", { exact: true }))
    .toBeVisible();
  await expect
    .element(dialog.getByRole("button", { name: "Continue", exact: true }))
    .toBeDisabled();
  await dialog.getByRole("button", { name: "Allow accessibility" }).click();
  await expect
    .element(
      dialog.getByText("Waiting for you in System Settings. Enable access, then return here."),
    )
    .toBeVisible();
  granted = true;
  // Returning from System Settings triggers the same automatic focus refresh as the app.
  window.dispatchEvent(new Event("focus"));
  await expect.element(dialog.getByText("Voice can now paste text anywhere")).toBeVisible();
  await expect.element(dialog.getByRole("button", { name: "Continue", exact: true })).toBeEnabled();
});
