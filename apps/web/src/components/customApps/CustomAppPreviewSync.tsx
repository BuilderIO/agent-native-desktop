import { isElectron } from "~/env";
import { LABS_WORKSPACE_ID, type ShellAppEntry } from "@agent-native/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent } from "react";
import { toastManager } from "~/components/ui/toast";
import { useEnvironmentQuery } from "~/state/query";
import { usePrimarySettings } from "~/hooks/useSettings";
import { useEnvironmentHttpBaseUrl, usePrimaryEnvironmentId } from "~/state/environments";
import { customAppUrl, localPreviewAvailable } from "./customApp.logic";
import { customAppsState } from "./customAppsState";

interface Props {
  environmentId: EnvironmentId;
  entry: ShellAppEntry | undefined;
  sessionKey: string | null;
  url: string;
  enabled: boolean;
  navigate: (url: string) => Promise<unknown>;
}

export function CustomAppPreviewSync(props: Props) {
  const app = props.entry;
  return app?.workspaceId === LABS_WORKSPACE_ID && app.catalogId ? (
    <AppPreviewSync {...props} app={app} appId={app.catalogId} />
  ) : null;
}

function AppPreviewSync({ app, appId, ...props }: Props & { app: ShellAppEntry; appId: string }) {
  const gt = useGT();
  const primaryId = usePrimaryEnvironmentId();
  const localConnection = localPreviewAvailable(useEnvironmentHttpBaseUrl(props.environmentId));
  const editingEnabled = usePrimarySettings((settings) => settings.localAppEditingEnabled);
  const allowLocal =
    editingEnabled && isElectron && props.environmentId === primaryId && localConnection;
  const state = useEnvironmentQuery(
    allowLocal ? customAppsState({ environmentId: props.environmentId, input: {} }) : null,
  );
  const target =
    allowLocal && !state.isSuccess
      ? null
      : customAppUrl(app.url, state.data?.apps[appId], allowLocal);
  const navigate = useEffectEvent((url: string) => {
    if (URL.canParse(props.url) && new URL(props.url).origin === new URL(url).origin) return;
    void props.navigate(url).catch((error: unknown) => {
      toastManager.add({
        type: "error",
        title: gt`Could not load app version`,
        description: error instanceof Error ? error.message : String(error),
      });
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- navigates the existing preview guest when its selected deployment changes
  useEffect(() => {
    if (props.enabled && props.sessionKey && target) navigate(target);
  }, [props.enabled, props.sessionKey, target]);
  return null;
}
