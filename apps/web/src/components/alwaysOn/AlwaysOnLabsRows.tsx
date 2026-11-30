import type { AlwaysOnSlackWatchChannel } from "@t3tools/contracts";
import { useGT } from "gt-react";
import type { ReactNode } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useAlwaysOn, useAlwaysOnCommands } from "../../state/alwaysOn";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Switch } from "../ui/switch";
import { ScopedSwitch } from "../settings/ScopedSwitch";
import { SettingsRow } from "../settings/settingsLayout";
import { useSearchableSetting } from "../settings/settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "../settings/useScopedSettings";

const HERMES_INSTALL_COMMAND =
  "curl -fsSL https://raw.githubusercontent.com/NousResearch/hermes-agent/main/scripts/install.sh | bash";

const Nested = ({ children }: { readonly children: ReactNode }) => (
  <div className="mt-2 mb-2 border-l-2 border-border/60 ps-3">{children}</div>
);

/** Labs controls for the always-on assistant: the switch, what it may do, and how loud it is. */
export function AlwaysOnLabsRows() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const { quietHours, frequency, stayAwake, breakThrough, slackWatch } = settings.alwaysOn;
  const slackChannelIds = slackWatch.channels.map((channel) => channel.channelId).join(", ");
  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("always-on-agent")}
      settingKeys={["alwaysOnAgentEnabled"]}
      description={gt(
        "Keep a long-running Agent chat, plus your own bots, that check in on their own and share cards in the sidebar and on your phone.",
      )}
      control={
        <ScopedSwitch
          settingKeys={["alwaysOnAgentEnabled"]}
          checked={settings.alwaysOnAgentEnabled}
          onCheckedChange={(checked) => updateSettings({ alwaysOnAgentEnabled: Boolean(checked) })}
          aria-label={gt("Always-on assistant")}
        />
      }
    >
      {settings.alwaysOnAgentEnabled ? (
        <Nested>
          <SettingsRow
            {...searchableSetting("always-on-proactive")}
            className="px-0 py-2 sm:px-0"
            description={gt("Let bots start on their own at the times you set.")}
            control={
              <Switch
                checked={settings.alwaysOnProactiveEnabled}
                onCheckedChange={(checked) =>
                  updateSettings({ alwaysOnProactiveEnabled: Boolean(checked) })
                }
                aria-label={gt("Proactive updates")}
              />
            }
          />
          <SettingsRow
            {...searchableSetting("always-on-app-cards")}
            className="px-0 py-2 sm:px-0"
            description={gt(
              "Open Calendar, Mail, and other apps beside the chat from a card. Sending or deleting still asks you first.",
            )}
            control={
              <Switch
                checked={settings.alwaysOnAppCardsEnabled}
                onCheckedChange={(checked) =>
                  updateSettings({ alwaysOnAppCardsEnabled: Boolean(checked) })
                }
                aria-label={gt("App cards")}
              />
            }
          />
          <SettingsRow
            {...searchableSetting("always-on-quiet-hours")}
            className="px-0 py-2 sm:px-0"
            description={gt("Hold phone alerts overnight. Cards still appear in the feed.")}
            control={
              <div className="flex items-center gap-2">
                {quietHours.enabled ? (
                  <>
                    <Input
                      type="time"
                      size="sm"
                      className="w-28"
                      aria-label={gt("Quiet hours start")}
                      value={quietHours.start}
                      onChange={(event) =>
                        event.target.value !== "" &&
                        updateSettings({ alwaysOn: { quietHours: { start: event.target.value } } })
                      }
                    />
                    <Input
                      type="time"
                      size="sm"
                      className="w-28"
                      aria-label={gt("Quiet hours end")}
                      value={quietHours.end}
                      onChange={(event) =>
                        event.target.value !== "" &&
                        updateSettings({ alwaysOn: { quietHours: { end: event.target.value } } })
                      }
                    />
                  </>
                ) : null}
                <Switch
                  checked={quietHours.enabled}
                  onCheckedChange={(checked) =>
                    updateSettings({ alwaysOn: { quietHours: { enabled: Boolean(checked) } } })
                  }
                  aria-label={gt("Quiet hours")}
                />
              </div>
            }
          />
          {quietHours.enabled ? (
            <SettingsRow
              {...searchableSetting("always-on-quiet-hours-break-through")}
              className="px-0 py-2 sm:px-0"
              description={gt("Time-sensitive cards may alert during quiet hours.")}
              control={
                <Switch
                  checked={breakThrough}
                  onCheckedChange={(checked) =>
                    updateSettings({ alwaysOn: { breakThrough: Boolean(checked) } })
                  }
                  aria-label={gt("Allow time-sensitive cards")}
                />
              }
            />
          ) : null}
          <SettingsRow
            {...searchableSetting("always-on-frequency")}
            className="px-0 py-2 sm:px-0"
            description={gt("How often the agent may reach you. Pause it to stop every check-in.")}
            control={
              <ToggleGroup
                aria-label={gt("Check-in frequency")}
                value={[frequency]}
                onValueChange={(next) => {
                  const value = next[0];
                  if (
                    value === "more" ||
                    value === "balanced" ||
                    value === "fewer" ||
                    value === "none"
                  ) {
                    updateSettings({ alwaysOn: { frequency: value } });
                  }
                }}
              >
                <Toggle value="more">{gt("More")}</Toggle>
                <Toggle value="balanced">{gt("Normal")}</Toggle>
                <Toggle value="fewer">{gt("Fewer")}</Toggle>
                <Toggle value="none">{gt("None")}</Toggle>
              </ToggleGroup>
            }
          />
          <SettingsRow
            {...searchableSetting("always-on-stay-awake")}
            className="px-0 py-2 sm:px-0"
            description={gt(
              "Keep this machine awake while it is on power so wake times fire overnight. A closed laptop lid still sleeps.",
            )}
            control={
              <Switch
                checked={stayAwake}
                onCheckedChange={(checked) =>
                  updateSettings({ alwaysOn: { stayAwake: Boolean(checked) } })
                }
                aria-label={gt("Stay awake on power")}
              />
            }
          />
          <SettingsRow
            {...searchableSetting("always-on-slack-watch")}
            className="px-0 py-2 sm:px-0"
            description={gt(
              "Trust ladder rung 1: the Agent reads these Slack channel ids on wake and drafts cards only. It never posts.",
            )}
            control={
              <Input
                size="sm"
                className="max-w-xs"
                aria-label={gt("Slack channel ids")}
                placeholder="C0123456789"
                value={slackChannelIds}
                onChange={(event) => {
                  const channels: AlwaysOnSlackWatchChannel[] = event.target.value
                    .split(",")
                    .map((part) => part.trim())
                    .filter((part) => /^C[A-Z0-9]+$/.test(part))
                    .map((channelId) => ({ channelId }));
                  updateSettings({ alwaysOn: { slackWatch: { channels } } });
                }}
              />
            }
          />
          <HermesRow />
        </Nested>
      ) : null}
    </SettingsRow>
  );
}

function HermesRow() {
  const gt = useGT();
  const alwaysOn = useAlwaysOn();
  const commands = useAlwaysOnCommands();
  const searchableSetting = useSearchableSetting();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const hermes = alwaysOn.state?.hermes ?? null;
  const { environmentId } = alwaysOn;
  if (hermes === null || environmentId === null) return null;
  return (
    <SettingsRow
      {...searchableSetting("always-on-hermes")}
      className="px-0 py-2 sm:px-0"
      description={
        hermes.installed
          ? hermes.version === null
            ? gt("Hermes is installed and runs the always-on bots.")
            : gt("Hermes {version} is installed and runs the always-on bots.", {
                version: hermes.version,
              })
          : gt(
              "Bots run on Hermes, which is not installed on this machine. Install it, then check again.",
            )
      }
      status={hermes.installError}
      control={
        <div className="flex items-center gap-2">
          {hermes.installed ? null : (
            <Button
              size="sm"
              variant="outline"
              onClick={() => copyToClipboard(HERMES_INSTALL_COMMAND, undefined)}
            >
              {isCopied ? gt("Copied") : gt("Copy install command")}
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={hermes.installing}
            onClick={() => void commands.setupHermes({ environmentId, input: {} })}
          >
            {gt("Check again")}
          </Button>
        </div>
      }
    />
  );
}
