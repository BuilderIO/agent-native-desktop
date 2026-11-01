import { useState } from "react";
import { Atom } from "effect/reactivity";
import * as Effect from "effect/Effect";
import { useEnvironmentQuery } from "../../../state/query";
import type { NativePermission, NativePermissionList } from "@t3tools/contracts";
import { Button } from "../../ui/button";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "../settingsLayout";

const permissionsQuery = Atom.make(
  Effect.tryPromise(() => {
    const api = window.desktopBridge?.native;
    if (!api) throw new Error("Desktop bridge unavailable");
    return api.listPermissions();
  }),
).pipe(Atom.withLabel("agent-native:permissions"));

export function NativeSettings() {
  const api = window.desktopBridge?.native;
  const [actionError, setError] = useState<string | null>(null);
  const query = useEnvironmentQuery(api ? permissionsQuery : null);
  const result: NativePermissionList | null = query.data;
  const error = actionError ?? query.error;
  const refresh = query.refresh;
  const help = (permission: NativePermission) => {
    void api
      ?.openPermissionHelp(permission)
      .then(refresh)
      .catch(() => setError("Could not open permission settings."));
  };
  return (
    <SettingsPageContainer>
      <SettingsSection
        title="Native permissions"
        id="native-permissions"
        headerAction={
          <Button size="xs" variant="ghost" disabled={!api} onClick={() => void refresh()}>
            Refresh
          </Button>
        }
      >
        {!api && <SettingsRow title="Available in the desktop app" />}
        {error && <SettingsRow title={error} role="alert" />}
        {result?.status === "unavailable" && <SettingsRow title="Native apps are not connected." />}
        {result?.status === "unreadable" && (
          <SettingsRow title="Could not read app manifests." role="alert" />
        )}
        {result?.status === "ok" && result.rows.length === 0 && (
          <SettingsRow title="No apps need system permissions." />
        )}
        {result?.status === "ok" &&
          result.rows.map((row) => (
            <SettingsRow
              key={`${row.appId}:${row.permission}`}
              title={`${row.appName} · ${row.permission.replaceAll("-", " ")}`}
              control={
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">
                    {row.state.replaceAll("-", " ")}
                  </span>
                  {row.state !== "granted" && row.state !== "unavailable" ? (
                    <Button size="xs" variant="outline" onClick={() => help(row.permission)}>
                      Open settings
                    </Button>
                  ) : null}
                </div>
              }
            />
          ))}
      </SettingsSection>
      <SettingsSection title="Clips">
        <SettingsRow
          title="Clips companion"
          control={
            <Button
              size="xs"
              variant="outline"
              disabled={!api}
              onClick={() => {
                void api
                  ?.openClips()
                  .catch(() => setError("Could not open Clips. Make sure it is installed."));
              }}
            >
              Open Clips
            </Button>
          }
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}
