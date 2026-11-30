import { AuthSettingsWriteScope, type ScopedThreadRef } from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";
import { alwaysOnBotDisplayName } from "@t3tools/shared/alwaysOnPolicy";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { defaultAlwaysOnBot, useAlwaysOn } from "../../state/alwaysOn";
import { useEnvironmentsWithScope } from "../../state/session";
import { AlwaysOnControlsSheet } from "./AlwaysOnControlsSheet";
import { AlwaysOnHomeSection } from "./AlwaysOnHomeSection";

export function AlwaysOnDrawerEntry(props: {
  readonly onOpenThread: (thread: ScopedThreadRef) => void;
  readonly onConnect: () => void;
  readonly onDismissDrawer?: () => void;
  readonly selectedThread?: ScopedThreadRef | null;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const alwaysOn = useAlwaysOn();
  const { environmentId, state } = alwaysOn;
  const writable = useEnvironmentsWithScope(
    environmentId === null ? [] : [{ environmentId }],
    AuthSettingsWriteScope,
  );
  const bot = state === null ? null : defaultAlwaysOnBot(state);
  const selected =
    props.selectedThread != null &&
    props.selectedThread.environmentId === environmentId &&
    props.selectedThread.threadId === bot?.threadId;
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const showActions = expanded ?? selected;
  const [panel, setPanel] = useState<"new" | "memory" | null>(null);

  return (
    <View>
      <View className="flex-row items-center">
        <View className="min-w-0 flex-1">
          <AlwaysOnHomeSection
            alwaysOn={alwaysOn}
            selected={selected}
            onOpenThread={props.onOpenThread}
            onConnect={props.onConnect}
          />
        </View>
        {bot === null ? null : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt("{name} options", {
              name: alwaysOnBotDisplayName(bot, state?.bots.length ?? 1, {
                assistant: gt("Assistant"),
                mainAssistant: gt("Main assistant"),
              }),
            })}
            accessibilityState={{ expanded: showActions }}
            onPress={() => setExpanded(!showActions)}
            className="mr-2 size-11 items-center justify-center rounded-lg active:bg-subtle"
          >
            <SymbolView
              name={showActions ? "chevron.down" : "chevron.right"}
              size={12}
              tintColorClassName="accent-icon-muted"
            />
          </Pressable>
        )}
      </View>
      {bot === null || environmentId === null || !showActions ? null : (
        <View className="ml-7 mr-2">
          <DrawerAction
            icon="archivebox"
            label={gt("Updates")}
            unread={(state?.unreadCount ?? 0) > 0}
            onPress={() => {
              props.onDismissDrawer?.();
              navigation.navigate("AlwaysOnFeed");
            }}
          />
          <DrawerAction
            icon="plus"
            label={gt("New assistant")}
            disabled={!writable.has(environmentId)}
            onPress={() => setPanel("new")}
          />
          <DrawerAction
            icon="brain"
            label={gt("Memory & skills")}
            onPress={() => setPanel("memory")}
          />
        </View>
      )}
      {panel === null || environmentId === null ? null : (
        <AlwaysOnControlsSheet
          environmentId={environmentId}
          initialView={panel}
          onClose={() => setPanel(null)}
        />
      )}
    </View>
  );
}

function DrawerAction(props: {
  readonly icon: AppSymbolName;
  readonly label: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly unread?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ disabled: props.disabled }}
      disabled={props.disabled}
      onPress={props.onPress}
      className="min-h-11 flex-row items-center gap-2.5 rounded-lg px-2 active:bg-subtle disabled:opacity-50"
    >
      <SymbolView name={props.icon} size={14} tintColorClassName="accent-icon-muted" />
      <Text className="min-w-0 flex-1 text-sm text-foreground">{props.label}</Text>
      {props.unread ? (
        <View accessible={false} className="size-1.5 rounded-full bg-primary" />
      ) : null}
    </Pressable>
  );
}
