import { IconPlus } from "@tabler/icons-react";
import { ShellIcon } from "../icons";
import {
  clearWorkspaceSettingsTarget,
  useWorkspaceSettingsTarget,
  type WorkspaceSummary,
} from "../workspaceAppGroups";

export interface WorkspacesSettingsLabels {
  readonly title: string;
  readonly description: string;
  readonly detail: (workspace: WorkspaceSummary) => string;
  readonly reconnect: string;
  readonly disconnect: string;
  readonly connect: string;
}

const ghostButton =
  "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs text-muted-foreground inset-ring inset-ring-edge transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand disabled:pointer-events-none disabled:opacity-40";

export const workspaceSettingsRowId = (workspaceId: string) => `workspace-settings-${workspaceId}`;

/** Settings › Connections: the workspaces serving the sidebar's apps. */
export function WorkspacesSettingsCard({
  workspaces,
  labels,
  busyWorkspaceId = null,
  onReconnect,
  onDisconnect,
  onConnect,
}: {
  readonly workspaces: readonly WorkspaceSummary[];
  readonly labels: WorkspacesSettingsLabels;
  readonly busyWorkspaceId?: string | null;
  readonly onReconnect: (workspace: WorkspaceSummary) => void;
  /** Offered for hosted workspaces only; Labs and local workspaces cannot be removed here. */
  readonly onDisconnect: (workspace: WorkspaceSummary) => void;
  readonly onConnect: () => void;
}) {
  const target = useWorkspaceSettingsTarget();
  // Clearing the target right away makes this a one-shot scroll, so later renders leave the page alone.
  const scrollToTarget = (workspaceId: string) => (row: HTMLDivElement | null) => {
    if (!row || target !== workspaceId) return;
    row.scrollIntoView({ block: "nearest" });
    clearWorkspaceSettingsTarget();
  };

  return (
    <section
      id="workspaces"
      aria-labelledby="workspaces-settings-title"
      className="flex flex-col gap-2.5"
    >
      <div className="flex flex-col gap-1 px-1">
        <h3 id="workspaces-settings-title" className="text-[13px] font-semibold text-foreground">
          {labels.title}
        </h3>
        <p className="text-xs text-faint">{labels.description}</p>
      </div>
      {workspaces.length ? (
        <div className="overflow-hidden rounded-xl bg-card inset-ring inset-ring-hairline">
          {workspaces.map((workspace) => {
            const busy = busyWorkspaceId === workspace.workspaceId;
            return (
              <div
                key={workspace.workspaceId}
                id={workspaceSettingsRowId(workspace.workspaceId)}
                ref={scrollToTarget(workspace.workspaceId)}
                data-workspace-id={workspace.workspaceId}
                className="flex items-center gap-5 border-hairline px-3.5 py-3 not-first:border-t"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-[550] text-foreground">
                    {workspace.name}
                  </div>
                  <div className="truncate text-xs text-muted-foreground">
                    {labels.detail(workspace)}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onReconnect(workspace)}
                  className={ghostButton}
                >
                  {labels.reconnect}
                </button>
                {workspace.kind === "hosted" ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onDisconnect(workspace)}
                    className={ghostButton}
                  >
                    {labels.disconnect}
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
      <div>
        <button type="button" onClick={onConnect} className={ghostButton}>
          <ShellIcon icon={IconPlus} size={14} />
          {labels.connect}
        </button>
      </div>
    </section>
  );
}
