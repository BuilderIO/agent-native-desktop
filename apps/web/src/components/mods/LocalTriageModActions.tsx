import { useWorkspaceAppEntries } from "@agent-native/shell";
import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";

import { useHandleNewThread } from "~/hooks/useHandleNewThread";
import { useEnvironmentQuery } from "~/state/query";
import { useWorkspaceAppLauncher } from "../chat/workspaceAppLauncher";
import { customAppRecordId, isCustomAppActive } from "../customApps/customApp.logic";
import { CustomAppMenu } from "../customApps/CustomAppMenu";
import { customAppsState } from "../customApps/customAppsState";
import { useNavigateToMainApp } from "../sidebar/mainAppLocation";
import { Button } from "../ui/button";

const appId = "mail-2";
export const LOCAL_TRIAGE_MOD_ID = "mail-triage-lanes";

export function LocalTriageModActions({
  environmentId,
  onOpen,
}: {
  environmentId: EnvironmentId;
  onOpen: () => void;
}) {
  const gt = useGT();
  const { handleNewThread, defaultProjectRef } = useHandleNewThread();
  const projectRef = defaultProjectRef?.environmentId === environmentId ? defaultProjectRef : null;
  const state = useEnvironmentQuery(customAppsState({ environmentId, input: {} }));
  const record = state.data?.apps[appId];
  const installed = record?.installedMods?.some(
    (mod) => mod.id.split("@", 1)[0] === LOCAL_TRIAGE_MOD_ID,
  );
  const navigateToMainApp = useNavigateToMainApp();
  const launcher = useWorkspaceAppLauncher();
  const entries = useWorkspaceAppEntries();
  const entry = entries.find((app) => customAppRecordId(app) === appId);

  return (
    <section className="space-y-2">
      <div className="flex items-center gap-2">
        <h3 className="text-sm font-semibold">
          <T>Local version</T>
        </h3>
        <CustomAppMenu appId={appId} appName={gt("Mail")} environmentId={environmentId} />
      </div>
      {state.error ? (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      ) : installed ? (
        <p role="status" className="text-sm text-muted-foreground">
          <T>Installed locally</T>
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">
          {projectRef ? (
            <T>Use an agent to apply the recipe in a local copy of Mail.</T>
          ) : (
            <T>Open a project in this environment to install the recipe.</T>
          )}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {!installed ? (
          <Button
            variant="outline"
            disabled={!state.isSuccess || !projectRef}
            onClick={() => {
              if (!projectRef) return;
              onOpen();
              void handleNewThread(projectRef, {
                fresh: true,
                prompt: [
                  `Install the curated ${LOCAL_TRIAGE_MOD_ID} recipe for ${appId} on this desktop.`,
                  `Call custom_app_install_mod with appId "${appId}" and modId "${LOCAL_TRIAGE_MOD_ID}".`,
                  "Apply the returned recipe under appPath and verify it with fixture data. Preview server actions and migrations in local-server mode.",
                  "Save the verified local changes with custom_app_publish, using the exact modTrailer from the install tool.",
                ].join("\n"),
              });
            }}
          >
            <T>Install locally with AI</T>
          </Button>
        ) : null}
        {isCustomAppActive(record) && entry && launcher ? (
          <Button
            variant="outline"
            onClick={async () => {
              onOpen();
              await navigateToMainApp();
              launcher.openApp(entry);
            }}
          >
            <T>Open local preview</T>
          </Button>
        ) : null}
      </div>
    </section>
  );
}
