import { isElectron } from "~/env";
import { usePrimarySettings } from "~/hooks/useSettings";
import {
  useWorkspaceAppEntries,
  setWorkspaceAppUrlOverrides,
  setWorkspaceAppEnvironment,
} from "@agent-native/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useLayoutEffect } from "react";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentHttpBaseUrl, usePrimaryEnvironmentId } from "~/state/environments";
import { customAppRecordId, localPreviewAvailable } from "./customApp.logic";
import { customAppsState } from "./customAppsState";

export function useCustomWorkspaceApps(environmentId: EnvironmentId | null): void {
  const apps = useWorkspaceAppEntries();
  const primaryId = usePrimaryEnvironmentId();
  const localConnection = localPreviewAvailable(useEnvironmentHttpBaseUrl(environmentId));
  const enabled = usePrimarySettings((settings) => settings.localAppEditingEnabled);
  const allowLocal = enabled && isElectron && environmentId === primaryId && localConnection;
  const state = useEnvironmentQuery(
    allowLocal && environmentId ? customAppsState({ environmentId, input: {} }) : null,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- selects the destination before updating its cached app URLs
  useLayoutEffect(() => {
    setWorkspaceAppEnvironment(environmentId);
  }, [environmentId]);
  const overrides = JSON.stringify(
    apps.flatMap((app) => {
      const id = customAppRecordId(app);
      const record = id ? state.data?.apps[id] : undefined;
      if (record?.mode !== "custom") return [];
      const url = allowLocal ? record.localPreview?.url : undefined;
      return url ? [[app.profileId, url]] : [];
    }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- applies environment updates to the shell's external app catalog and mounted guests
  useLayoutEffect(() => {
    setWorkspaceAppUrlOverrides(new Map(JSON.parse(overrides) as [string, string][]));
  }, [overrides]);
}
