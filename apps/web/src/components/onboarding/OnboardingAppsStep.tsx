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
import { ArrowLeftIcon, CheckIcon } from "lucide-react";
import { useState } from "react";

import { isElectron } from "../../env";
import { ensureLocalApi } from "../../localApi";
import { useAssistantConnectionQuery } from "../alwaysOn/useAlwaysOnConnections";
import { WorkspaceAppAutomation } from "../preview/WorkspaceAppAutomation";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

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
  allowSkip,
  busy,
  onBack,
  onContinue,
}: {
  readonly environmentId: EnvironmentId;
  readonly allowSkip: boolean;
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
    mail: gt("Gmail"),
    calendar: gt("Google Calendar"),
    content: gt("Notion"),
    slack: gt("Slack"),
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

  const appStatuses = APPS.map((app) => ({
    ...app,
    status: query.error
      ? "unknown"
      : (query.data?.[app.key] ?? (query.isPending ? "checking" : "unknown")),
  }));
  const connectedCount = appStatuses.filter(
    ({ status }) => status === "connected" || status === "syncing",
  ).length;
  const canSkip = allowSkip && connectedCount === 0;

  return (
    <div className="mt-6 flex flex-col gap-4">
      <ul className="divide-y divide-border rounded-xl border border-border bg-card">
        {appStatuses.map(({ key, catalogId, status }) => {
          const entry = entries.find((candidate) => candidate.catalogId === catalogId);
          const canRetry = status === "unknown" || status === "reconnect";
          const connectedLabel = status === "connected" ? gt("Connected") : gt("Connecting");
          return (
            <li key={key} className="flex min-h-16 items-center gap-3 px-3 py-2.5">
              {entry ? <AppIconBadge entry={entry} size="md" /> : null}
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-foreground">{names[key]}</div>
                {canRetry || key === "slack" ? (
                  <p className="text-xs text-muted-foreground">
                    {status === "reconnect" ? (
                      <T>Connection expired</T>
                    ) : status === "unknown" ? (
                      <T>Could not check connection</T>
                    ) : (
                      <T>Alpha, your Slack admin may need to approve</T>
                    )}
                  </p>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center justify-end gap-2">
                {status === "connected" || status === "syncing" ? (
                  <Tooltip>
                    <TooltipTrigger render={<span role="status" aria-label={connectedLabel} />}>
                      {status === "connected" ? (
                        <CheckIcon className="size-4 text-success-foreground" aria-hidden="true" />
                      ) : (
                        <Spinner size="md" tone="muted" aria-hidden="true" />
                      )}
                    </TooltipTrigger>
                    <TooltipPopup>{connectedLabel}</TooltipPopup>
                  </Tooltip>
                ) : status === "checking" ? (
                  <Spinner size="sm" tone="muted" />
                ) : null}
                {entry && (status === "not_connected" || canRetry) ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => connect(entry)}
                  >
                    <T>Connect</T>
                  </Button>
                ) : null}
                {canRetry ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy || query.isPending}
                    onClick={query.refresh}
                  >
                    <T>Retry</T>
                  </Button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      {openError ? (
        <p role="alert" className="text-sm text-destructive">
          <T>Could not open the app. Please try again.</T>
        </p>
      ) : null}
      <div className="flex items-center justify-between gap-3">
        <Button size="sm" variant="ghost-muted" disabled={busy} onClick={onBack}>
          <ArrowLeftIcon className="size-3.5" />
          <T>Back</T>
        </Button>
        <Button
          size="lg"
          variant={connectedCount >= 3 ? "default" : "outline"}
          disabled={busy || (!allowSkip && connectedCount === 0)}
          onClick={onContinue}
        >
          {canSkip ? <T>Skip for now</T> : <T>Open workspace</T>}
        </Button>
      </div>
    </div>
  );
}
