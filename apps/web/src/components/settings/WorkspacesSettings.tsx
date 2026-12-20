import {
  WorkspacesSettingsCard,
  closeWorkspaceApp,
  getConnectedWorkspaces,
  getPinnedAppKeys,
  removeConnectedWorkspace,
  restoreConnectedWorkspace,
  syncHostedWorkspaces,
  useWorkspaceApp,
  useWorkspaceSummaries,
  type WorkspaceSummary,
} from "@agent-native/shell";
import { part, plural, useGT } from "gt-react";
import { useState } from "react";

import { ConnectWorkspaceDialog } from "../ConnectWorkspaceDialog";
import { toastManager } from "../ui/toast";

const UNDO_TOAST_MS = 4000;

/** Settings › Connections › Workspaces (ENG-14728, ref/10). Desktop only: workspaces need the bridge. */
export function WorkspacesSettings() {
  const gt = useGT();
  const workspaces = useWorkspaceSummaries(gt`Apps`);
  const openApp = useWorkspaceApp();
  const [busy, setBusy] = useState<string | null>(null);
  const [connectOpen, setConnectOpen] = useState(false);

  const reconnect = async (workspace: WorkspaceSummary) => {
    setBusy(workspace.workspaceId);
    try {
      if (workspace.kind === "local") await window.desktopBridge?.workspaces?.retryLocal?.();
      else await syncHostedWorkspaces();
      toastManager.add({
        type: "success",
        title: gt`Reconnected ${{ workspace: workspace.name }}`,
      });
    } catch {
      toastManager.add({
        type: "error",
        title: gt`Could not reach ${{ workspace: workspace.name }}. Try again.`,
      });
    }
    setBusy(null);
  };

  const disconnect = async (workspace: WorkspaceSummary) => {
    const connected = getConnectedWorkspaces();
    const index = connected.findIndex((candidate) => candidate.origin === workspace.origin);
    const saved = connected[index];
    if (!saved) return;
    const pins = getPinnedAppKeys();
    setBusy(workspace.workspaceId);
    try {
      await syncHostedWorkspaces(connected.filter((candidate) => candidate !== saved));
      removeConnectedWorkspace(saved.origin);
      if (openApp?.workspaceId === workspace.workspaceId) void closeWorkspaceApp();
      const toastId = toastManager.add({
        type: "info",
        title: gt`Disconnected ${{ workspace: workspace.name }}`,
        timeout: UNDO_TOAST_MS,
        actionProps: {
          children: gt`Undo`,
          onClick: () => {
            toastManager.close(toastId);
            try {
              restoreConnectedWorkspace(saved, index, pins);
            } catch {
              // Connected again some other way while the toast was up; nothing to restore.
              return;
            }
            void syncHostedWorkspaces().catch(() =>
              toastManager.add({
                type: "error",
                title: gt`Could not update workspace connections. Try again.`,
              }),
            );
          },
        },
      });
    } catch {
      toastManager.add({
        type: "error",
        title: gt`Could not update workspace connections. Try again.`,
      });
    }
    setBusy(null);
  };

  return (
    <>
      <WorkspacesSettingsCard
        workspaces={workspaces}
        busyWorkspaceId={busy}
        onReconnect={(workspace) => void reconnect(workspace)}
        onDisconnect={(workspace) => void disconnect(workspace)}
        onConnect={() => setConnectOpen(true)}
        labels={{
          title: gt`Workspaces`,
          description: gt`Workspaces serve the apps in your sidebar.`,
          detail: (workspace) =>
            gt`${{ address: workspace.address }} · ${plural(
              { count: workspace.appCount },
              {
                one: part`${{ count: workspace.appCount }} app`,
                other: part`${{ count: workspace.appCount }} apps`,
              },
            )}`,
          reconnect: gt`Reconnect`,
          disconnect: gt`Disconnect`,
          connect: gt`Connect a workspace`,
        }}
      />
      <ConnectWorkspaceDialog open={connectOpen} onOpenChange={setConnectOpen} />
    </>
  );
}
