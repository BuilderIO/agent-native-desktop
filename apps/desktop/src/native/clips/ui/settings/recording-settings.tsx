import { Switch } from "../components/ui/switch.tsx";
import { SettingsGroup, SettingsRow, SettingsSelect } from "./settings-ui.tsx";
import { ShortcutRecorder, compactShortcutLabel } from "./shortcut-recorder.tsx";
export type LocalRecordingMode = "off" | "composed" | "separate";
export interface RecordingSettingsProps {
  isMac: boolean;
  voiceCleanupEnabled: boolean;
  captureControlsLocked: boolean;
  onVoiceCleanupChange: (value: boolean) => void;
  cameraCutout: boolean;
  onCameraCutoutChange: (value: boolean) => void;
  recordShortcut: string;
  onRecordShortcutChange: (value: string) => Promise<void>;
  cancelShortcut: string;
  onCancelShortcutChange: (value: string) => Promise<void>;
  pauseShortcut: string;
  onPauseShortcutChange: (value: string) => Promise<void>;
  localRecordingMode: LocalRecordingMode;
  onLocalRecordingModeChange: (value: LocalRecordingMode) => void;
}
export function RecordingSettings(p: RecordingSettingsProps) {
  return (
    <div className="mx-auto grid w-full max-w-[620px] gap-7 pb-4">
      <SettingsGroup>
        <SettingsRow
          label="Voice cleanup"
          description="Reduces background noise and echo from your microphone"
          control={
            <Switch
              checked={p.voiceCleanupEnabled}
              onCheckedChange={p.onVoiceCleanupChange}
              disabled={p.captureControlsLocked}
              aria-label="Voice cleanup"
            />
          }
        />
        <SettingsRow
          label="Remove background"
          description="Shows only you in the camera bubble"
          control={
            <Switch
              checked={p.cameraCutout}
              onCheckedChange={p.onCameraCutoutChange}
              aria-label="Remove background"
            />
          }
        />
        <SettingsRow
          label="Start / stop recording"
          description="Start and stop a recording from any app"
          control={
            <ShortcutRecorder
              isMac={p.isMac}
              value={p.recordShortcut}
              placeholder={compactShortcutLabel(p.isMac ? "Cmd+Shift+L" : "Ctrl+Shift+L", p.isMac)}
              onChange={p.onRecordShortcutChange}
            />
          }
        />
        <SettingsRow
          label="Cancel recording"
          description="Cancel a recording without saving it"
          control={
            <ShortcutRecorder
              isMac={p.isMac}
              value={p.cancelShortcut}
              placeholder={compactShortcutLabel("Alt+Shift+C", p.isMac)}
              onChange={p.onCancelShortcutChange}
            />
          }
        />
        <SettingsRow
          label="Pause / resume recording"
          description="Pause and resume an active recording"
          control={
            <ShortcutRecorder
              isMac={p.isMac}
              value={p.pauseShortcut}
              placeholder={p.isMac ? compactShortcutLabel("Alt+Shift+P", true) : "Alt Shift P / S"}
              onChange={p.onPauseShortcutChange}
            />
          }
        />
        <SettingsRow
          label="Save to"
          description="Uploads recordings to your cloud library, or saves locally on device"
          control={
            <SettingsSelect
              ariaLabel="Save recordings to"
              value={p.localRecordingMode}
              onValueChange={(value) => p.onLocalRecordingModeChange(value as LocalRecordingMode)}
              options={[
                { value: "off", label: "Cloud Clips" },
                { value: "composed", label: "This device, one video" },
                { value: "separate", label: "This device, screen + camera" },
              ]}
            />
          }
        />
      </SettingsGroup>
    </div>
  );
}
