import { isElectron } from "~/env";
import {
  DESKTOP_ORIGIN_ALLOWLIST,
  DESKTOP_WORKSPACES,
  resolveWorkspaceApps,
  setWorkspaceAppUrlOverrides,
  setWorkspaceAppEnvironment,
} from "@agent-native/shell";
import type { EnvironmentId } from "@t3tools/contracts";
import { useLayoutEffect } from "react";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentHttpBaseUrl, usePrimaryEnvironmentId } from "~/state/environments";
import { customAppUrl, localPreviewAvailable } from "./customApp.logic";
import { customAppsState } from "./customAppsState";

const apps = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries;

export function useCustomWorkspaceApps(environmentId: EnvironmentId | null): void {
  const primaryId = usePrimaryEnvironmentId();
  const localConnection = localPreviewAvailable(useEnvironmentHttpBaseUrl(environmentId));
  const allowLocal = isElectron && environmentId === primaryId && localConnection;
  const state = useEnvironmentQuery(
    environmentId ? customAppsState({ environmentId, input: {} }) : null,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- selects the destination before updating its cached app URLs
  useLayoutEffect(() => {
    setWorkspaceAppEnvironment(environmentId);
  }, [environmentId]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- applies environment updates to the shell's external app catalog and mounted guests
  useLayoutEffect(() => {
    const urls = new Map<string, string>();
    for (const app of apps) {
      if (app.catalogId)
        urls.set(app.profileId, customAppUrl(app.url, state.data?.apps[app.catalogId], allowLocal));
    }
    setWorkspaceAppUrlOverrides(urls);
  }, [state.data, allowLocal]);
}
