import { render } from "../../../../test/render";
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
        listPermissions: async () => ({ status: "unavailable" }),
        openPermissionHelp: async () => undefined,
        openClips: async () => undefined,
      },
    },
  });
}

async function setup(approvals: readonly DesktopNativeApproval[] = []) {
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
  installBridge();
  return render(
    <RegistryProvider>
      <NativeSettings />
    </RegistryProvider>,
    { router: "/settings/native" },
  );
}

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
