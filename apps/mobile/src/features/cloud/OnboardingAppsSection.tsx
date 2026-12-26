import type { AlwaysOnConnectionsResult } from "@t3tools/contracts/alwaysOn";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { AppGlyph } from "../workspace-apps/AppGlyph";
import { useReadyApps } from "../workspace-apps/mobileApps";
import { useOpenWorkspaceApp } from "../workspace-apps/useOpenWorkspaceApp";

const APPS = [
  { key: "mail", catalogId: "mail-2" },
  { key: "calendar", catalogId: "calendar-2" },
  { key: "content", catalogId: "content-2" },
  { key: "slack", catalogId: "slack-2" },
  { key: "github", catalogId: "merge-2" },
] as const satisfies ReadonlyArray<{ key: keyof AlwaysOnConnectionsResult; catalogId: string }>;

/** Workspace app connections for first-run setup, read from the first always-on environment. */
export function OnboardingAppsSection() {
  const { environments } = useEnvironments();
  const environment = environments.find(
    (candidate) =>
      candidate.connection.phase === "connected" &&
      candidate.serverConfig?.environment.capabilities.alwaysOn === true,
  );
  return environment ? <OnboardingAppsRows environmentId={environment.environmentId} /> : null;
}

function OnboardingAppsRows({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const navigation = useNavigation();
  const openApp = useOpenWorkspaceApp();
  const readyApps = useReadyApps();
  const query = useEnvironmentQuery(
    serverEnvironment.alwaysOnConnections({
      environmentId,
      input: { includeOnboardingApps: true },
    }),
  );
  const names = {
    mail: gt`Gmail`,
    calendar: gt`Google Calendar`,
    content: gt`Notion`,
    slack: gt`Slack`,
    github: gt`GitHub`,
  };

  // A row needs its app in this workspace's catalog; Merge is absent until Dispatch lists it.
  const rows = APPS.flatMap((row) => {
    const app = readyApps.find((candidate) => candidate.catalogId === row.catalogId);
    if (!app) return [];
    const status = query.error
      ? "unknown"
      : (query.data?.[row.key] ?? (query.isPending ? "checking" : "unknown"));
    return [{ ...row, app, status }];
  });
  if (rows.length === 0) return null;

  return (
    <ListSection title={gt`Connect your apps`}>
      {rows.map(({ key, app, status }, index) => {
        const canRetry = status === "unknown" || status === "reconnect";
        const description =
          status === "reconnect"
            ? gt`Connection expired`
            : status === "unknown"
              ? gt`Could not check connection`
              : key === "slack"
                ? gt`Alpha, your Slack admin may need to approve`
                : undefined;
        return (
          <View key={key} className={index > 0 ? "border-t border-border-subtle" : undefined}>
            <ListRowLayout
              leading={<AppGlyph icon={app.icon} size={13} variant="badge" badgeSize={24} />}
              label={names[key]}
              description={description}
              accessory={
                status === "connected" ? (
                  <SymbolView
                    name="checkmark"
                    size={16}
                    tintColorClassName="accent-icon"
                    type="monochrome"
                    accessibilityLabel={gt`Connected`}
                  />
                ) : status === "syncing" || status === "checking" ? (
                  <AppActivityIndicator />
                ) : (
                  <View className="flex-row items-center gap-2">
                    {canRetry ? (
                      <Button
                        label={gt`Retry`}
                        tone="secondary"
                        size="compact"
                        onPress={query.refresh}
                      />
                    ) : null}
                    <Button
                      label={gt`Connect`}
                      tone="primary"
                      size="compact"
                      onPress={() => {
                        navigation.goBack();
                        openApp(app);
                      }}
                    />
                  </View>
                )
              }
            />
          </View>
        );
      })}
    </ListSection>
  );
}
