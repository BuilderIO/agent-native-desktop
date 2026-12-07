import {
  AppIconBadge,
  DESKTOP_ORIGIN_ALLOWLIST,
  desktopWorkspaces,
  resolveWorkspaceApps,
  WorkspaceAppSurface,
  type ShellAppEntry,
} from "@agent-native/shell";
import type { AlwaysOnConnectionsResult, EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ArrowLeftIcon, CheckCircle2Icon } from "lucide-react";
import { useState } from "react";

import { isElectron } from "../../env";
import { ensureLocalApi } from "../../localApi";
import { useAssistantConnectionQuery } from "../alwaysOn/useAlwaysOnConnections";
import { WorkspaceAppAutomation } from "../preview/WorkspaceAppAutomation";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";

const APPS = [
  { key: "mail", catalogId: "mail-2" },
  { key: "calendar", catalogId: "calendar-2" },
  { key: "content", catalogId: "content-2" },
  { key: "slack", catalogId: "slack-2" },
] as const satisfies ReadonlyArray<{ key: keyof AlwaysOnConnectionsResult; catalogId: string }>;

function getPreviewConfig(environmentId: EnvironmentId, profileId: string) {
  const bridge = window.desktopBridge?.preview;
  if (!bridge) return Promise.reject(new Error("Desktop bridge unavailable"));
  return bridge.getPreviewConfig(environmentId, profileId);
}

export function OnboardingAppsStep({
  environmentId,
  agentReady,
  busy,
  onBack,
  onContinue,
}: {
  readonly environmentId: EnvironmentId;
  readonly agentReady: boolean;
  readonly busy: boolean;
  readonly onBack: () => void;
  readonly onContinue: () => void;
}) {
  const gt = useGT();
  const query = useAssistantConnectionQuery(environmentId, true);
  const [activeApp, setActiveApp] = useState<ShellAppEntry | null>(null);
  const [openError, setOpenError] = useState(false);
  const entries = resolveWorkspaceApps(desktopWorkspaces(true), DESKTOP_ORIGIN_ALLOWLIST).entries;
  const names = {
    mail: gt("Gmail / Mail"),
    calendar: gt("Google Calendar"),
    content: gt("Notion / Docs"),
    slack: gt("Slack / Team Chat"),
  };

  function connect(entry: ShellAppEntry) {
    setOpenError(false);
    if (isElectron) {
      setActiveApp(entry);
    } else {
      void ensureLocalApi()
        .shell.openExternal(entry.url)
        .catch(() => setOpenError(true));
    }
  }

  if (activeApp) {
    return (
      <div className="absolute inset-0 z-20 flex min-h-0 flex-col bg-background">
        <WorkspaceAppAutomation environmentId={environmentId} visibleThreadId={null} />
        <div className="border-b border-border p-2">
          <Button
            size="sm"
            variant="ghost-muted"
            onClick={() => {
              setActiveApp(null);
              query.refresh();
            }}
          >
            <ArrowLeftIcon className="size-3.5" />
            <T>Back to setup</T>
          </Button>
        </div>
        <div className="relative min-h-0 flex-1">
          <WorkspaceAppSurface
            entry={activeApp}
            environmentId={environmentId}
            getConfig={getPreviewConfig}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="mt-6 flex flex-col gap-4">
      <ul className="divide-y divide-border rounded-xl border border-border bg-card">
        {APPS.map(({ key, catalogId }) => {
          const entry = entries.find((candidate) => candidate.catalogId === catalogId);
          const status = query.error
            ? "unknown"
            : (query.data?.[key] ?? (query.isPending ? "syncing" : "unknown"));
          return (
            <li key={key} className="flex min-h-16 items-center gap-3 px-3 py-2.5">
              {entry ? <AppIconBadge entry={entry} size="md" /> : null}
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-foreground">{names[key]}</div>
                {key === "slack" ? (
                  <p className="text-xs text-muted-foreground">
                    <T>Alpha integration. Workspace admin approval may be required.</T>
                  </p>
                ) : null}
                <div
                  className="flex items-center gap-1.5 text-xs text-muted-foreground"
                  role="status"
                >
                  {status === "connected" ? (
                    <>
                      <CheckCircle2Icon className="size-3.5" aria-hidden="true" />
                      <T>Connected</T>
                    </>
                  ) : status === "syncing" ? (
                    <>
                      <Spinner size="sm" />
                      <T>Syncing</T>
                    </>
                  ) : status === "reconnect" ? (
                    <T>Connection expired</T>
                  ) : status === "unknown" ? (
                    <T>Could not check connection</T>
                  ) : (
                    <T>Not connected</T>
                  )}
                </div>
              </div>
              {status === "not_connected" && entry ? (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => connect(entry)}>
                  <T>Connect</T>
                </Button>
              ) : status === "unknown" || status === "reconnect" ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || (status === "unknown" && query.isPending)}
                  onClick={() => {
                    if (status === "reconnect" && entry) connect(entry);
                    else query.refresh();
                  }}
                >
                  <T>Retry</T>
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {openError ? (
        <p role="alert" className="text-sm text-destructive">
          <T>Could not open the app. Please try again.</T>
        </p>
      ) : null}
      <div className="flex min-h-14 items-center gap-3 rounded-xl border border-border px-3 py-2.5">
        <p className="flex-1 text-sm text-foreground">
          {agentReady ? <T>Agent connected</T> : <T>Connect your agent to get the morning brief</T>}
        </p>
        {agentReady ? (
          <CheckCircle2Icon className="size-4 text-muted-foreground" aria-hidden="true" />
        ) : (
          <Button size="sm" variant="outline" disabled={busy} onClick={onBack}>
            <T>Connect agent</T>
          </Button>
        )}
      </div>
      <div className="flex items-center justify-between gap-3">
        <Button size="sm" variant="ghost-muted" disabled={busy} onClick={onBack}>
          <ArrowLeftIcon className="size-3.5" />
          <T>Back</T>
        </Button>
        <Button size="lg" variant="contrast" disabled={busy} onClick={onContinue}>
          <T>Open workspace</T>
        </Button>
      </div>
    </div>
  );
}
