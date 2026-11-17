import {
  DESKTOP_ORIGIN_ALLOWLIST,
  DESKTOP_WORKSPACES,
  resolveWorkspaceApps,
  type ShellAppEntry,
} from "@agent-native/shell";
import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useEffectEvent } from "react";
import { toastManager } from "~/components/ui/toast";
import { useEnvironmentQuery } from "~/state/query";
import { CustomAppMenu } from "./CustomAppMenu";
import { customAppUrl } from "./customApp.logic";
import { customAppsState } from "./customAppsState";

const apps = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries;
interface Props {
  environmentId: EnvironmentId;
  profileId: string;
  sessionKey: string | null;
  url: string;
  enabled: boolean;
  navigate: (url: string) => Promise<unknown>;
}

export function CustomAppPreviewMenu(props: Props) {
  const app = apps.find((entry) => entry.profileId === props.profileId);
  return app?.catalogId ? <AppPreviewMenu {...props} app={app} appId={app.catalogId} /> : null;
}

function AppPreviewMenu({ app, appId, ...props }: Props & { app: ShellAppEntry; appId: string }) {
  const state = useEnvironmentQuery(
    customAppsState({ environmentId: props.environmentId, input: {} }),
  );
  const target = state.isSuccess ? customAppUrl(app.url, state.data?.apps[appId]) : null;
  const navigate = useEffectEvent((url: string) => {
    if (URL.canParse(props.url) && new URL(props.url).origin === new URL(url).origin) return;
    void props.navigate(url).catch((error: unknown) => {
      toastManager.add({
        type: "error",
        title: "Could not load app version",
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
