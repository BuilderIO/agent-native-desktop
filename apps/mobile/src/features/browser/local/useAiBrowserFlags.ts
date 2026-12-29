import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { useEnvironments } from "../../../state/environments";
import { mobilePreferencesAtom } from "../../../state/preferences";

/**
 * The browser Labs flags. Connected machines govern when present; while offline or using
 * Agent Native without a connected server, the device's own Labs preferences govern (default on).
 */
export function useAiBrowserFlags() {
  const { environments } = useEnvironments();
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const preferences = AsyncResult.isSuccess(preferencesResult)
    ? preferencesResult.value
    : undefined;
  const settings = environments.flatMap((environment) =>
    environment.connection.phase === "connected" && environment.serverConfig !== null
      ? [environment.serverConfig.settings]
      : [],
  );
  if (settings.length > 0) {
    return {
      enabled: settings.some((entry) => entry.aiBrowserEnabled),
      pageContext: settings.some((entry) => entry.aiBrowserPageContext),
    };
  }
  return {
    enabled: preferences?.localBrowserEnabled !== false,
    pageContext: preferences?.localBrowserPageContext !== false,
  };
}
