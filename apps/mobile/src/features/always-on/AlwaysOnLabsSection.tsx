import { DateTimePicker } from "@expo/ui/community/datetime-picker";
import {
  AuthSettingsWriteScope,
  isManagedSettingPath,
  type AlwaysOnFrequency,
} from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Platform, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { AppText as Text } from "../../components/ui/AppText";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentsWithScope } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";

function formatTime(value: string): string {
  return timePickerValue(value).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function timePickerValue(value: string): Date {
  const [hours, minutes] = value.split(":").map(Number);
  const time = new Date();
  time.setHours(
    Number.isInteger(hours) ? (hours ?? 0) : 0,
    Number.isInteger(minutes) ? (minutes ?? 0) : 0,
    0,
    0,
  );
  return time;
}

function QuietHoursTimeRow(props: {
  readonly label: string;
  readonly value: string;
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${props.label}, ${formatTime(props.value)}`}
        disabled={props.disabled}
        onPress={() => setOpen((current) => !current)}
        className="min-h-14 flex-row items-center gap-3 border-t border-border-subtle px-4 py-3 active:opacity-70"
      >
        <Text textRole="body" className="text-foreground">
          {props.label}
        </Text>
        <Text textRole="footnote" className="min-w-0 flex-1 text-right text-foreground-muted">
          {formatTime(props.value)}
        </Text>
        <SymbolView
          name="chevron.right"
          size={14}
          tintColorClassName="accent-chevron"
          type="monochrome"
        />
      </Pressable>
      {open ? (
        <DateTimePicker
          value={timePickerValue(props.value)}
          mode="time"
          display={Platform.OS === "ios" ? "spinner" : "default"}
          onDismiss={() => setOpen(false)}
          onValueChange={(_, selected) => {
            if (Platform.OS === "android") setOpen(false);
            props.onChange(
              `${String(selected.getHours()).padStart(2, "0")}:${String(selected.getMinutes()).padStart(2, "0")}`,
            );
          }}
        />
      ) : null}
    </>
  );
}

function FrequencyRow(props: {
  readonly label: string;
  readonly selected: boolean;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected: props.selected, disabled: props.disabled }}
      disabled={props.disabled}
      onPress={props.onPress}
      className="border-t border-border-subtle active:opacity-70"
    >
      <ListRowLayout
        label={props.label}
        disabled={props.disabled}
        accessory={
          props.selected ? (
            <SymbolView
              name="checkmark"
              size={16}
              tintColorClassName="accent-icon"
              type="monochrome"
            />
          ) : null
        }
      />
    </Pressable>
  );
}

/** Labs controls for the always-on assistant, one group per connected machine that runs it. */
export function AlwaysOnLabsSection() {
  const gt = useGT();
  const { environments } = useEnvironments();
  const supported = environments.filter(
    (environment) =>
      environment.connection.phase === "connected" &&
      environment.serverConfig?.environment.capabilities.alwaysOn === true,
  );
  const writable = useEnvironmentsWithScope(supported, AuthSettingsWriteScope);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "always-on settings update",
    reportFailure: true,
  });
  if (supported.length === 0) return null;
  return (
    <View className="gap-6">
      {supported.map((environment) => {
        const settings = environment.serverConfig?.settings;
        if (settings === undefined) return null;
        const policy = environment.serverConfig?.managedPolicy;
        const managed = isManagedSettingPath(policy, "alwaysOnAgentEnabled");
        const disabled = managed || !writable.has(environment.environmentId);
        const { quietHours, frequency, stayAwake, breakThrough } = settings.alwaysOn;
        const write = (patch: Parameters<typeof updateSettings>[0]["input"]["patch"]) =>
          void updateSettings({ environmentId: environment.environmentId, input: { patch } });
        const frequencies: ReadonlyArray<readonly [AlwaysOnFrequency, string]> = [
          ["more", gt("More")],
          ["balanced", gt("Normal")],
          ["fewer", gt("Fewer")],
          ["none", gt("None")],
        ];
        return (
          <View key={environment.environmentId} className="gap-6">
            <SettingsSection
              title={
                supported.length === 1
                  ? gt("Always-on assistant")
                  : gt("Always-on assistant · {label}", { label: environment.label })
              }
              {...(managed
                ? {
                    footer: gt("Managed by {organization}.", {
                      organization: policy?.organization,
                    }),
                  }
                : {})}
            >
              <SettingsSwitchRow
                icon="robot"
                label={gt("Agent")}
                value={settings.alwaysOnAgentEnabled}
                disabled={disabled}
                onValueChange={(value) => write({ alwaysOnAgentEnabled: value })}
              />
              {settings.alwaysOnAgentEnabled ? (
                <>
                  <SettingsSwitchRow
                    icon="bolt.circle"
                    label={gt("Proactive updates")}
                    value={settings.alwaysOnProactiveEnabled}
                    disabled={disabled}
                    onValueChange={(value) => write({ alwaysOnProactiveEnabled: value })}
                  />
                  <SettingsSwitchRow
                    icon="square.grid.2x2"
                    label={gt("App cards")}
                    value={settings.alwaysOnAppCardsEnabled}
                    disabled={disabled}
                    onValueChange={(value) => write({ alwaysOnAppCardsEnabled: value })}
                  />
                  <SettingsSwitchRow
                    icon="sun.max"
                    label={gt("Stay awake on power")}
                    value={stayAwake}
                    disabled={disabled}
                    onValueChange={(value) => write({ alwaysOn: { stayAwake: value } })}
                  />
                  <SettingsSwitchRow
                    icon="moon"
                    label={gt("Quiet hours")}
                    value={quietHours.enabled}
                    disabled={disabled}
                    onValueChange={(value) =>
                      write({ alwaysOn: { quietHours: { enabled: value } } })
                    }
                  />
                  {quietHours.enabled ? (
                    <>
                      <QuietHoursTimeRow
                        label={gt("From")}
                        value={quietHours.start}
                        disabled={disabled}
                        onChange={(start) => write({ alwaysOn: { quietHours: { start } } })}
                      />
                      <QuietHoursTimeRow
                        label={gt("Until")}
                        value={quietHours.end}
                        disabled={disabled}
                        onChange={(end) => write({ alwaysOn: { quietHours: { end } } })}
                      />
                      <SettingsSwitchRow
                        icon="alarm"
                        label={gt("Allow time-sensitive cards")}
                        value={breakThrough}
                        disabled={disabled}
                        onValueChange={(value) => write({ alwaysOn: { breakThrough: value } })}
                      />
                    </>
                  ) : null}
                </>
              ) : null}
            </SettingsSection>
            {settings.alwaysOnAgentEnabled ? (
              <SettingsSection title={gt("Check-ins")}>
                {frequencies.map(([value, label]) => (
                  <FrequencyRow
                    key={value}
                    label={label}
                    selected={frequency === value}
                    disabled={disabled}
                    onPress={() => write({ alwaysOn: { frequency: value } })}
                  />
                ))}
              </SettingsSection>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}
