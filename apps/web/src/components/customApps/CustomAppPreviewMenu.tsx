import { isElectron } from "~/env";
import { LABS_WORKSPACE_ID, useWorkspaceAppEntries, type ShellAppEntry } from "@agent-native/shell";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent } from "react";
import { toastManager } from "~/components/ui/toast";
import { useEnvironmentQuery } from "~/state/query";
import { CustomAppMenu } from "./CustomAppMenu";
import { useEnvironmentHttpBaseUrl, usePrimaryEnvironmentId } from "~/state/environments";
import { customAppUrl, localPreviewAvailable } from "./customApp.logic";
import { customAppsState } from "./customAppsState";

interface Props {
  environmentId: EnvironmentId;
  profileId: string;
  sessionKey: string | null;
  url: string;
  enabled: boolean;
  navigate: (url: string) => Promise<unknown>;
}

export function CustomAppPreviewMenu(props: Props) {
  const app = useWorkspaceAppEntries().find((entry) => entry.profileId === props.profileId);
  return app?.workspaceId === LABS_WORKSPACE_ID && app.catalogId ? (
    <AppPreviewMenu {...props} app={app} appId={app.catalogId} />
  ) : null;
}

function AppPreviewMenu({ app, appId, ...props }: Props & { app: ShellAppEntry; appId: string }) {
  const gt = useGT();
  const state = useEnvironmentQuery(
    customAppsState({ environmentId: props.environmentId, input: {} }),
  );
  const primaryId = usePrimaryEnvironmentId();
  const localConnection = localPreviewAvailable(useEnvironmentHttpBaseUrl(props.environmentId));
  const allowLocal = isElectron && props.environmentId === primaryId && localConnection;
  const target = state.isSuccess
    ? customAppUrl(app.url, state.data?.apps[appId], allowLocal)
    : null;
  const navigate = useEffectEvent((url: string) => {
    if (URL.canParse(props.url) && new URL(props.url).origin === new URL(url).origin) return;
    void props.navigate(url).catch((error: unknown) => {
      toastManager.add({
        type: "error",
        title: gt("Could not load app version"),
        description: error instanceof Error ? error.message : String(error),
      });
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- navigates the existing preview guest when its selected deployment changes
  useEffect(() => {
    if (props.enabled && props.sessionKey && target) navigate(target);
  }, [props.enabled, props.sessionKey, target]);
  return (
    <CustomAppMenu environmentId={props.environmentId} appId={appId} appName={app.displayName} />
  );
}
