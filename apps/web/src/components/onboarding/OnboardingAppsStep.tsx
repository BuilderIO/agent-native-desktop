import {
  AppIconBadge,
  DESKTOP_ORIGIN_ALLOWLIST,
  desktopWorkspaces,
  resolveWorkspaceApps,
  type ShellAppEntry,
} from "@agent-native/shell";
import {
  resolveWorkspaceAppPath,
  type AlwaysOnConnectionsResult,
  type EnvironmentId,
} from "@t3tools/contracts";
import { alwaysOnConnectionDestination } from "@t3tools/shared/alwaysOnPolicy";
import { T, useGT } from "gt-react";
import { ArrowLeftIcon, CheckIcon } from "lucide-react";
import { useState } from "react";

import { ensureLocalApi } from "../../localApi";
import { trackDesktopEvent } from "../../lib/analytics";
import { useAssistantConnectionQuery } from "../alwaysOn/useAlwaysOnConnections";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { OnboardingAppPane } from "./OnboardingAppPane";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

const APPS = [
  { key: "mail", catalogId: "mail-2" },
  { key: "calendar", catalogId: "calendar-2" },
  { key: "content", catalogId: "content-2" },
  { key: "slack", catalogId: "slack-2" },
  { key: "github", catalogId: "merge-2" },
] as const satisfies ReadonlyArray<{ key: keyof AlwaysOnConnectionsResult; catalogId: string }>;

export function OnboardingAppsStep({
  environmentId,
  busy,
  onBack,
  onContinue,
}: {
  readonly environmentId: EnvironmentId;
  readonly busy: boolean;
  readonly onBack: () => void;
  readonly onContinue: () => void;
}) {
  const gt = useGT();
  const query = useAssistantConnectionQuery(environmentId, true);
  const [activeApp, setActiveApp] = useState<{
    entry: ShellAppEntry;
    path: string | undefined;
  } | null>(null);
  const [openError, setOpenError] = useState(false);
  const entries = resolveWorkspaceApps(desktopWorkspaces(), DESKTOP_ORIGIN_ALLOWLIST).entries;
  const names = {
    mail: gt("Gmail"),
    calendar: gt("Google Calendar"),
    content: gt("Notion"),
    slack: gt("Slack"),
    github: gt("GitHub"),
  };

  function connect(entry: ShellAppEntry) {
    setOpenError(false);
    const appId = entry.catalogId ?? entry.appId;
    trackDesktopEvent("onboarding.app_connect_clicked", { appId }, environmentId);
    const path = alwaysOnConnectionDestination(entry.appId)?.path;
    if (window.desktopBridge?.preview) {
      setActiveApp({ entry, path });
    } else {
      void ensureLocalApi()
        .shell.openExternal(resolveWorkspaceAppPath(entry.url, path))
        .catch(() => {
          trackDesktopEvent(
            "onboarding.app_connect_failed",
            { appId, errorCategory: "open_failed" },
            environmentId,
          );
          setOpenError(true);
        });
    }
  }

  if (activeApp) {
    return (
      <OnboardingAppPane
        entry={activeApp.entry}
        setupPath={activeApp.path}
        environmentId={environmentId}
        onBack={() => {
          setActiveApp(null);
          query.refresh();
        }}
      />
    );
  }

  // A row needs its app in this workspace's catalog; Merge is absent until Dispatch lists it.
  const appStatuses = APPS.flatMap((app) => {
    const entry = entries.find((candidate) => candidate.catalogId === app.catalogId);
    if (!entry) return [];
    const status = query.error
      ? "unknown"
      : (query.data?.[app.key] ?? (query.isPending ? "checking" : "unknown"));
    return [{ ...app, entry, status }];
  });
  const connectedCount = appStatuses.filter(
    ({ status }) => status === "connected" || status === "syncing",
  ).length;

  return (
    <div className="mt-6 flex flex-col gap-4">
      <ul className="divide-y divide-border rounded-xl border border-border bg-card">
        {appStatuses.map(({ key, entry, status }) => {
          const canRetry = status === "unknown" || status === "reconnect";
          const connectedLabel = status === "connected" ? gt("Connected") : gt("Connecting");
          return (
            <li key={key} className="flex min-h-16 items-center gap-3 px-3 py-2.5">
              <AppIconBadge entry={entry} size="md" />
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
                {status === "not_connected" || canRetry ? (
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
          disabled={busy}
          onClick={() => {
            if (connectedCount === 0) {
              trackDesktopEvent("onboarding.skipped", { stage: "apps" }, environmentId);
            } else {
              trackDesktopEvent(
                "onboarding.completed",
                { stage: "apps", connectedAppsCount: connectedCount },
                environmentId,
              );
            }
            onContinue();
          }}
        >
          {connectedCount === 0 ? <T>Skip for now</T> : <T>Open workspace</T>}
        </Button>
      </div>
    </div>
  );
}
