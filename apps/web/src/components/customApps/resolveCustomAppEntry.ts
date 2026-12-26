import { isElectron } from "~/env";
import { readPrimaryEnvironmentId } from "~/state/environments";
import {
  DESKTOP_ORIGIN_ALLOWLIST,
  desktopWorkspaces,
  resolveWorkspaceApps,
  shellAppKey,
  type ShellAppEntry,
} from "@agent-native/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readPreparedConnection } from "~/state/session";
import { primaryServerSettingsAtom } from "~/state/server";
import { customAppRecordId, customAppUrl, localPreviewAvailable } from "./customApp.logic";
import { listCustomApps } from "./customAppsState";

export async function resolveCustomAppEntry(environmentId: EnvironmentId, entry: ShellAppEntry) {
  const apps = resolveWorkspaceApps(desktopWorkspaces(), DESKTOP_ORIGIN_ALLOWLIST).entries;
  const prod = apps.find((app) => shellAppKey(app) === shellAppKey(entry)) ?? entry;
  const appId = customAppRecordId(prod);
  if (!appId) return entry;
  if (!appAtomRegistry.get(primaryServerSettingsAtom).localAppEditingEnabled) {
    return { ...entry, url: prod.url };
  }
  const result = await runAtomCommand(appAtomRegistry, listCustomApps, {
    environmentId,
    input: { appId },
  });
  const record = result._tag === "Success" ? result.value.apps[appId] : undefined;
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
