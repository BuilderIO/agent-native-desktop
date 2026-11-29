import { useEnvironments } from "../../../state/environments";

/**
 * The Labs flags of the connected machines. A flag counts as on until a machine reports it off,
 * and while no machine has reported anything, so the browser never disappears because the phone
 * is offline.
 */
export function useAiBrowserFlags() {
  const { environments } = useEnvironments();
  const settings = environments.flatMap((environment) =>
    environment.serverConfig === null ? [] : [environment.serverConfig.settings],
  );
  const on = (values: ReadonlyArray<boolean>) => values.length === 0 || values.some(Boolean);
  return {
    enabled: on(settings.map((entry) => entry.aiBrowserEnabled)),
    pageContext: on(settings.map((entry) => entry.aiBrowserPageContext)),
  };
}
