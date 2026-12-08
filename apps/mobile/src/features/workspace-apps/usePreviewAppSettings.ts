import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";

import { useEnvironments } from "../../state/environments";
import { mobilePreferencesAtom } from "../../state/preferences";

export function usePreviewAppSettings() {
  const { environments } = useEnvironments();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const connected = environments.filter(
    (environment) =>
      environment.connection.phase === "connected" && environment.serverConfig !== null,
  );
  const showPreviewApps =
    connected.length > 0
      ? connected.some((environment) => environment.serverConfig?.settings.showLabsApps === true)
      : AsyncResult.isSuccess(preferences) && preferences.value.showPreviewApps === true;
  return { connected, showPreviewApps };
}
