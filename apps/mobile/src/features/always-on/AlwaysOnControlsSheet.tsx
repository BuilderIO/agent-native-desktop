import { useNavigation } from "@react-navigation/native";
import { AuthSettingsWriteScope, type EnvironmentId } from "@t3tools/contracts";
import { alwaysOnBotDisplayName } from "@t3tools/shared/alwaysOnPolicy";
import { nextAssistantName } from "@t3tools/shared/assistantName";
import { useGT } from "gt-react-native";
import { useState } from "react";

import { ListRow } from "../../components/ui/ListRow";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { Sheet } from "../../components/ui/Sheet";
import { defaultAlwaysOnBot, useAlwaysOn } from "../../state/alwaysOn";
import { useEnvironmentsWithScope } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { ALWAYS_ON_BOT_SYMBOLS } from "./alwaysOnSymbols";
import { useOpenAlwaysOnChat } from "./useAlwaysOnChat";
import { AlwaysOnMemoryPanel } from "./AlwaysOnMemoryPanel";
import { useAlwaysOnMemory } from "./useAlwaysOnMemory";

export function AlwaysOnControlsSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly onClose: () => void;
  readonly initialView?: "new" | "memory";
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { environmentId } = props;
  const writable = useEnvironmentsWithScope([{ environmentId }], AuthSettingsWriteScope);
  const alwaysOn = useAlwaysOn();
  const state = environmentId === alwaysOn.environmentId ? alwaysOn.state : null;
  const bot = state === null ? null : defaultAlwaysOnBot(state);
  const name =
    bot === null
      ? gt("Assistant")
      : alwaysOnBotDisplayName(bot, state?.bots.length ?? 1, {
          assistant: gt("Assistant"),
          mainAssistant: gt("Main assistant"),
        });
  const [view, setView] = useState<"list" | "memory">(
    props.initialView === "memory" ? "memory" : "list",
  );
  const back = props.initialView === undefined ? () => setView("list") : props.onClose;
  const title = view === "memory" ? gt("Memory & skills") : name;
  const { openBot } = useOpenAlwaysOnChat(environmentId);
  const create = useAtomCommand(serverEnvironment.upsertAlwaysOnBot, {
    label: "create always-on agent",
    reportFailure: true,
  });
  const createAssistant = async () => {
    const result = await create({
      environmentId,
      input: {
        name: nextAssistantName(state?.bots ?? []),
        instructions: "",
        icon: "bot",
        proactive: false,
        wakes: [],
      },
    });
    if (result._tag === "Success") {
      props.onClose();
      void openBot(result.value.bot);
    }
  };
  return (
    <Sheet title={title} onClose={props.onClose}>
      <ScreenScrollView
        className="flex-1"
        contentContainerClassName="gap-4 px-4 py-3 pb-6"
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
      >
        {view === "memory" ? (
          <ConnectedMemoryPanel environmentId={environmentId} onBack={back} />
        ) : (
          <>
            <SettingsSection>
              <ListRow
                icon="archivebox"
                label={gt("Updates")}
                onPress={() => {
                  props.onClose();
                  navigation.navigate("AlwaysOnFeed");
                }}
              />
              <ListRow
                icon="plus"
                label={gt("New assistant")}
                disabled={!writable.has(environmentId)}
                onPress={() => void createAssistant()}
              />
              <ListRow
                icon="brain"
                label={gt("Memory & skills")}
                onPress={() => setView("memory")}
              />
            </SettingsSection>
            {state?.bots.some((candidate) => candidate.id !== bot?.id) ? (
              <SettingsSection>
                {state.bots
                  .filter((candidate) => candidate.id !== bot?.id)
                  .map((candidate) => (
                    <ListRow
                      key={candidate.id}
                      icon={ALWAYS_ON_BOT_SYMBOLS[candidate.icon]}
                      label={alwaysOnBotDisplayName(candidate, state?.bots.length ?? 1, {
                        assistant: gt("Assistant"),
                        mainAssistant: gt("Main assistant"),
                      })}
                      onPress={() => {
                        props.onClose();
                        void openBot(candidate);
                      }}
                    />
                  ))}
              </SettingsSection>
            ) : null}
          </>
        )}
      </ScreenScrollView>
    </Sheet>
  );
}

function ConnectedMemoryPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly onBack: () => void;
}) {
  const source = useAlwaysOnMemory(props.environmentId);
  return <AlwaysOnMemoryPanel {...source} onBack={props.onBack} />;
}
