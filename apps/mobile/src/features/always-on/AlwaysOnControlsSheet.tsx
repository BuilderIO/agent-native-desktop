import { useNavigation } from "@react-navigation/native";
import {
  ALWAYS_ON_BOT_INSTRUCTIONS_MAX,
  ALWAYS_ON_BOT_NAME_MAX,
  AuthSettingsWriteScope,
  type AlwaysOnBot,
  type EnvironmentId,
} from "@t3tools/contracts";
import { alwaysOnBotDisplayName } from "@t3tools/shared/alwaysOnPolicy";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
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
  const [view, setView] = useState<"list" | "new" | "memory">(props.initialView ?? "list");
  const back = props.initialView === undefined ? () => setView("list") : props.onClose;
  const title =
    view === "new" ? gt("New assistant") : view === "memory" ? gt("Memory & skills") : name;
  const { openBot } = useOpenAlwaysOnChat(environmentId);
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
        ) : view === "new" ? (
          <NewAgentForm
            environmentId={environmentId}
            onBack={back}
            onCreate={(created) => {
              props.onClose();
              void openBot(created);
            }}
          />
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
                onPress={() => setView("new")}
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

function NewAgentForm(props: {
  readonly environmentId: EnvironmentId;
  readonly onBack: () => void;
  readonly onCreate: (bot: AlwaysOnBot) => void;
}) {
  const gt = useGT();
  const [name, setName] = useState("");
  const [instructions, setInstructions] = useState("");
  const [saving, setSaving] = useState(false);
  const create = useAtomCommand(serverEnvironment.upsertAlwaysOnBot, {
    label: "create always-on agent",
    reportFailure: true,
  });
  const submit = async () => {
    setSaving(true);
    const result = await create({
      environmentId: props.environmentId,
      input: {
        name: name.trim(),
        instructions: instructions.trim(),
        icon: "bot",
        proactive: false,
        wakes: [],
      },
    });
    setSaving(false);
    if (result._tag === "Success") props.onCreate(result.value.bot);
  };
  return (
    <View className="gap-3">
      <Text className="font-t3-medium text-sm text-foreground">{gt("Name")}</Text>
      <TextInput
        value={name}
        onChangeText={setName}
        maxLength={ALWAYS_ON_BOT_NAME_MAX}
        accessibilityLabel={gt("Name")}
        className="min-h-11 rounded-xl border border-border bg-card px-3 text-base text-foreground"
      />
      <Text className="font-t3-medium text-sm text-foreground">{gt("Instructions")}</Text>
      <TextInput
        value={instructions}
        onChangeText={setInstructions}
        maxLength={ALWAYS_ON_BOT_INSTRUCTIONS_MAX}
        accessibilityLabel={gt("Instructions")}
        multiline
        className="min-h-28 rounded-xl border border-border bg-card px-3 py-2.5 text-base text-foreground"
      />
      <View className="flex-row flex-wrap gap-2">
        <Button label={gt("Back")} disabled={saving} onPress={props.onBack} />
        <Button
          label={gt("Create")}
          tone="primary"
          loading={saving}
          onPress={() => void submit()}
        />
      </View>
    </View>
  );
}
