import { act, fakeTimers, render } from "../../../../test/render";
import { RegistryProvider } from "@effect/atom-react";
import type { DesktopNativeApproval } from "@t3tools/contracts";
import { type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

const state = vi.hoisted(() => ({
  listWorkspaces: vi.fn(),
  snapshot: vi.fn(),
  workspaceListener: null as (() => void) | null,
  listApprovals: vi.fn(),
  decide: vi.fn(),
  voicePreferences: vi.fn(),
  updateVoicePreferences: vi.fn(),
  voiceSetup: vi.fn(),
  abortVoiceSetup: vi.fn(),
}));

vi.mock(import("../settingsLayout"), () => ({
  SettingsPageContainer: (({ children }: { children: ReactNode }) => children) as never,
  SettingsRow: ({ title, description, control, children, ...props }) => (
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

import { NativeSettings } from "./NativeSettings";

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

function installBridge() {
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: {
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
      : { status: "ok", completion: null },
  );
  state.abortVoiceSetup.mockReset().mockResolvedValue({ status: "ok" });
  installBridge();
  return render(
    <RegistryProvider>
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
