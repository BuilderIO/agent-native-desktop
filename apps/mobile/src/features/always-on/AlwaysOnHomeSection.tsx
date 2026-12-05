import { AuthSettingsWriteScope, type ScopedThreadRef } from "@t3tools/contracts";
import { alwaysOnBotDisplayName } from "@t3tools/shared/alwaysOnPolicy";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { cn } from "../../lib/cn";
import { defaultAlwaysOnBot, type AlwaysOnView } from "../../state/alwaysOn";
import { useEnvironmentsWithScope } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOpenAlwaysOnChat } from "./useAlwaysOnChat";

function AgentRow(props: {
  readonly title: string;
  readonly note?: string;
  readonly actionLabel?: string | undefined;
  readonly unread?: number;
  readonly selected?: boolean;
  readonly onPress?: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[props.title, props.note, props.actionLabel].filter(Boolean).join(", ")}
      accessibilityState={{
        selected: props.selected === true,
        disabled: props.onPress === undefined,
      }}
      disabled={props.onPress === undefined}
      onPress={() => {
        void Haptics.selectionAsync().catch(() => {});
        props.onPress?.();
      }}
      className={cn(
        "mx-2 min-h-11 flex-row items-center gap-2.5 rounded-lg px-2 py-1.5 active:bg-subtle",
        props.selected && "bg-subtle",
      )}
    >
      <SymbolView
        name="star.fill"
        size={17}
        tintColorClassName={
          props.note === undefined ? "accent-warning-foreground" : "accent-icon-muted"
        }
        type="monochrome"
      />
      <View className="min-w-0 flex-1">
        <Text className="font-t3-medium text-base text-foreground" numberOfLines={1}>
          {props.title}
        </Text>
        {props.note === undefined ? null : (
          <Text className="text-xs text-foreground-muted" numberOfLines={2}>
            {props.note}
          </Text>
        )}
      </View>
      {props.actionLabel === undefined ? null : (
        <Text className="shrink font-t3-medium text-sm text-primary-text">{props.actionLabel}</Text>
      )}
      {(props.unread ?? 0) > 0 ? (
        <View accessible={false} className="mr-2 size-2 rounded-full bg-primary" />
      ) : null}
    </Pressable>
  );
}

export function AlwaysOnHomeSection(props: {
  readonly alwaysOn: AlwaysOnView;
  readonly selected: boolean;
  readonly onConnect?: () => void;
  readonly onOpenThread?: (thread: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const { alwaysOn } = props;
  const { environmentId, state, status } = alwaysOn;
  const { openBot } = useOpenAlwaysOnChat(environmentId, props.onOpenThread);
  const writable = useEnvironmentsWithScope(
    status.kind === "off" ? [{ environmentId: status.environmentId }] : [],
    AuthSettingsWriteScope,
  );
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "always-on settings update",
    reportFailure: true,
  });
  const defaultBot = state === null ? null : defaultAlwaysOnBot(state);
  const title =
    defaultBot === null
      ? gt("Assistant")
      : alwaysOnBotDisplayName(defaultBot, state?.bots.length ?? 1, {
          assistant: gt("Assistant"),
          mainAssistant: gt("Main assistant"),
        });

  if (status.kind === "none") {
    return props.onConnect === undefined ? null : (
      <AgentRow title={title} note={gt("Connect an environment")} onPress={props.onConnect} />
    );
  }
  if (status.kind === "unsupported") {
    return (
      <AgentRow
        title={title}
        note={gt("Update {label} to use it.", { label: status.label })}
        actionLabel={gt("Update")}
        onPress={() =>
          Dialog.alert(
            gt("Update {label}", { label: status.label }),
            gt(
              "{label} runs an older Agent-Native that cannot run the Agent. Update Agent-Native on that computer, then reopen this screen.",
              { label: status.label },
            ),
          )
        }
      />
    );
  }
  if (status.kind === "off") {
    const canTurnOn = writable.has(status.environmentId);
    return (
      <AgentRow
        title={title}
        note={
          canTurnOn
            ? gt("Off on {label}", { label: status.label })
            : gt("Off on {label}. Turn it on in Settings, General.", { label: status.label })
        }
        actionLabel={canTurnOn ? gt("Turn on") : undefined}
        onPress={() =>
          canTurnOn
            ? void updateSettings({
                environmentId: status.environmentId,
                input: { patch: { alwaysOnAgentEnabled: true } },
              })
            : Dialog.alert(
                gt("Agent is off"),
                gt("Turn it on in Settings, General, on {label}.", { label: status.label }),
              )
        }
      />
    );
  }
  if (alwaysOn.error !== null) {
    return (
      <AgentRow
        title={title}
        note={gt("Could not load. Tap to try again.")}
        onPress={alwaysOn.refresh}
      />
    );
  }
  if (defaultBot === null || state === null) return <AgentRow title={title} />;
  return (
    <AgentRow
      title={title}
      selected={props.selected}
      unread={state.unreadCount}
      onPress={() => void openBot(defaultBot)}
    />
  );
}
