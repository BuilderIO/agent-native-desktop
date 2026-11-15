import { Switch } from "../components/ui/switch.tsx";
import {
  SettingsActionButton,
  SettingsChoicePopover,
  SettingsGroup,
  SettingsKeycap,
  SettingsRow,
  SettingsSelect,
} from "./settings-ui.tsx";
import { ShortcutRecorder, compactShortcutLabel } from "./shortcut-recorder.tsx";
export type DictationShortcut = "fn" | "cmd-shift-space" | "ctrl-shift-space" | "custom" | "both";
export type DictationMode = "push-to-talk" | "toggle";
export interface DictationSettingsProps {
  isMac: boolean;
  enabled: boolean;
  onEnabledChange: (value: boolean) => void;
  shortcut: DictationShortcut;
  onShortcutChange: (value: DictationShortcut) => void;
  customShortcut: string;
  onCustomShortcutChange: (value: string) => Promise<void>;
  mode: DictationMode;
  onModeChange: (value: DictationMode) => void;
  onGrantInputMonitoring: () => void;
  shortcutRegistrationError?: string | null;
}
export function DictationSettings(p: DictationSettingsProps) {
  const fnSelected = p.shortcut === "fn" || p.shortcut === "both";
  const shortcutLabel =
    p.shortcut === "fn"
      ? "Fn"
      : p.shortcut === "cmd-shift-space"
        ? compactShortcutLabel("Cmd+Shift+Space", p.isMac)
        : p.shortcut === "ctrl-shift-space"
          ? compactShortcutLabel("Ctrl+Shift+Space", p.isMac)
          : p.shortcut === "custom"
            ? p.customShortcut
              ? compactShortcutLabel(p.customShortcut, p.isMac)
              : "Custom"
            : `Fn / ${compactShortcutLabel("Cmd+Shift+Space", p.isMac)}`;
  return (
    <div className="mx-auto grid w-full max-w-[620px] gap-7 pb-4">
      <SettingsGroup>
        <SettingsRow
          label="Voice dictation"
          description="Turns speech into polished text in any app"
          control={
            <Switch
              checked={p.enabled}
              onCheckedChange={p.onEnabledChange}
              aria-label="Voice dictation"
            />
          }
        />
        {p.enabled ? (
          <>
            <SettingsRow
              label="Shortcut"
              description="Shortcut to start dictation"
              control={
                <SettingsChoicePopover
                  title="Dictation shortcut"
                  trigger={<SettingsKeycap aria-haspopup="listbox">{shortcutLabel}</SettingsKeycap>}
                  value={p.shortcut}
                  options={[
                    { value: "fn", label: "Fn (globe)" },
                    { value: "cmd-shift-space", label: "Cmd Shift Space" },
                    { value: "ctrl-shift-space", label: "Ctrl Shift Space" },
                    { value: "custom", label: "Custom shortcut" },
                    { value: "both", label: "Any of them" },
                  ]}
                  keepOpenValues={["custom", "fn", "both"]}
                  onChange={(value) => p.onShortcutChange(value as DictationShortcut)}
                >
                  {p.shortcut === "custom" ? (
                    <ShortcutRecorder
                      isMac={p.isMac}
                      value={p.customShortcut}
                      placeholder="Record shortcut"
                      onChange={p.onCustomShortcutChange}
                    />
                  ) : null}
                  {p.isMac && fnSelected ? (
                    <SettingsActionButton className="w-full" onClick={p.onGrantInputMonitoring}>
                      Grant Input Monitoring
                    </SettingsActionButton>
                  ) : null}
                  {p.shortcutRegistrationError ? (
                    <p className="text-xs text-destructive">{p.shortcutRegistrationError}</p>
                  ) : null}
                </SettingsChoicePopover>
              }
            />
            <SettingsRow
              label="Mode"
              description="Choose how the shortcut starts and stops dictation"
              control={
                <SettingsSelect
                  ariaLabel="Dictation mode"
                  value={p.mode}
                  onValueChange={(value) => p.onModeChange(value as DictationMode)}
                  options={[
                    { value: "push-to-talk", label: "Hold to dictate" },
                    { value: "toggle", label: "Press to start and stop" },
                  ]}
                />
              }
            />
          </>
        ) : null}
      </SettingsGroup>
    </div>
  );
}
