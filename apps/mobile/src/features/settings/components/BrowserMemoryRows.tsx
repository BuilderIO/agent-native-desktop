import { useGT } from "gt-react-native";
import type { EnvironmentId } from "@t3tools/contracts";
import { createBrowserMemoryEnvironmentAtoms } from "@t3tools/client-runtime/state/browserMemory";
import { Alert } from "react-native";

import { connectionAtomRuntime } from "../../../connection/runtime";
import { useEnvironmentQuery } from "../../../state/query";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { SettingsRow } from "./SettingsRow";
import { SettingsSwitchRow } from "./SettingsSwitchRow";

const browserMemory = createBrowserMemoryEnvironmentAtoms(connectionAtomRuntime);

/** Off by default: the machine keeps the title and address of pages visited only while this is on. */
export function BrowserMemoryRows({
  environmentId,
  enabled,
  writable,
}: {
  readonly environmentId: EnvironmentId;
  readonly enabled: boolean;
  readonly writable: boolean;
}) {
  const gt = useGT();
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "browser memory setting update",
    reportFailure: true,
  });
  const memory = useEnvironmentQuery(browserMemory.list({ environmentId, input: { limit: 1 } }));
  const clearMemory = useAtomCommand(browserMemory.clear, { label: "browser memory clear" });
  const total = memory.data?.total ?? 0;
  return (
    <>
      <SettingsSwitchRow
        icon="clock"
        label={gt("Remember pages I visit")}
        subtitle={gt("Lets the agent find pages you have seen. Never the page itself.")}
        value={enabled}
        disabled={!writable}
        onValueChange={(value) =>
          void updateSettings({
            environmentId,
            input: { patch: { aiBrowserMemoryEnabled: value } },
          })
        }
      />
      {total > 0 ? (
        <SettingsRow
          icon="trash"
          label={gt("Forget browsing memory")}
          value={gt("{count} pages", { count: total })}
          disabled={!writable}
          onPress={() =>
            Alert.alert(gt("Forget every page the browser kept?"), undefined, [
              { text: gt("Cancel"), style: "cancel" },
              {
                text: gt("Forget all"),
                style: "destructive",
                onPress: () => {
                  void clearMemory({ environmentId, input: {} }).then(() => memory.refresh());
                },
              },
            ])
          }
        />
      ) : null}
    </>
  );
}
