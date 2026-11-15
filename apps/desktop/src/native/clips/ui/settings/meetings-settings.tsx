// Ported from the current Clips app's renderMeetingSettings() in templates/clips/desktop/src/app.tsx.
import { Switch } from "../components/ui/switch.tsx";
import { SettingsGroup, SettingsRow, SettingsSelect } from "./settings-ui.tsx";

export type MeetingTranscriptionMode = "manual" | "ask" | "auto";

const TRANSCRIPTION_MODES: Array<{ value: MeetingTranscriptionMode; label: string }> = [
  { value: "ask", label: "Ask first" },
  { value: "auto", label: "Start notes" },
  { value: "manual", label: "Do nothing" },
];

export interface MeetingsSettingsProps {
  enabled: boolean;
  transcriptionMode: MeetingTranscriptionMode;
  notificationsEnabled: boolean;
  disabled?: boolean;
  onEnabledChange: (enabled: boolean) => void;
  onTranscriptionModeChange: (mode: MeetingTranscriptionMode) => void;
  onNotificationsChange: (enabled: boolean) => void;
}

export function MeetingsSettings({
  enabled,
  transcriptionMode,
  notificationsEnabled,
  disabled = false,
  onEnabledChange,
  onTranscriptionModeChange,
  onNotificationsChange,
}: MeetingsSettingsProps) {
  return (
    <div className="mx-auto grid w-full max-w-[620px] gap-7 pb-4">
      <SettingsGroup>
        <SettingsRow
          label="Meeting notes"
          description="Transcribes and summarizes meetings from your calendar"
          control={
            <Switch
              checked={enabled}
              onCheckedChange={onEnabledChange}
              disabled={disabled}
              aria-label="Meeting notes"
            />
          }
        />
        {enabled ? (
          <>
            <SettingsRow
              label="When a meeting starts"
              description="Choose how note taking begins"
              control={
                <SettingsSelect
                  ariaLabel="When a meeting starts"
                  value={transcriptionMode}
                  onValueChange={(value) =>
                    onTranscriptionModeChange(value as MeetingTranscriptionMode)
                  }
                  options={TRANSCRIPTION_MODES}
                  disabled={disabled}
                />
              }
            />
            <SettingsRow
              label="Meeting notifications"
              description="Show a notification before scheduled meetings and when a call is detected"
              control={
                <Switch
                  checked={notificationsEnabled}
                  onCheckedChange={onNotificationsChange}
                  disabled={disabled}
                  aria-label="Meeting notifications"
                />
              }
            />
          </>
        ) : null}
      </SettingsGroup>
    </div>
  );
}
