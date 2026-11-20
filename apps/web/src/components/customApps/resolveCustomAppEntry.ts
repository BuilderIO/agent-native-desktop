import { isElectron } from "~/env";
import { readPrimaryEnvironmentId } from "~/state/environments";
import {
  DESKTOP_ORIGIN_ALLOWLIST,
  DESKTOP_WORKSPACES,
  resolveWorkspaceApps,
  type ShellAppEntry,
} from "@agent-native/shell";
import type { EnvironmentId } from "@t3tools/contracts";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readPreparedConnection } from "~/state/session";
import { customAppUrl, localPreviewAvailable } from "./customApp.logic";
import { listCustomApps } from "./customAppsState";

const apps = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries;

export async function resolveCustomAppEntry(environmentId: EnvironmentId, entry: ShellAppEntry) {
  const prod = apps.find((app) => app.profileId === entry.profileId);
  if (!prod?.catalogId) return entry;
  const result = await listCustomApps.run(appAtomRegistry, {
    environmentId,
    input: { appId: prod.catalogId },
  });
  const record = result._tag === "Success" ? result.value.apps[prod.catalogId] : undefined;
  return {
    ...entry,
    url: customAppUrl(
      prod.url,
      record,
      isElectron &&
        environmentId === readPrimaryEnvironmentId() &&
        localPreviewAvailable(readPreparedConnection(environmentId)?.httpBaseUrl),
    ),
  };
}
