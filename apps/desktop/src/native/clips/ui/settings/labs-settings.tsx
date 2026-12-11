import { Switch } from "../components/ui/switch.tsx";
import { resolveLabRow } from "./lab-definitions.ts";
import { SettingsGroup, SettingsRow } from "./settings-ui.tsx";
export interface LabOption {
  key: string;
  displayName?: string;
  description: string;
  enabled: boolean;
}
export interface LabsSettingsProps {
  signedIn: boolean;
  labs: LabOption[];
  error?: string | null;
  onLabEnabledChange: (key: string, enabled: boolean) => void;
}
export function LabsSettings({ signedIn, labs, error, onLabEnabledChange }: LabsSettingsProps) {
  return (
    <div className="mx-auto grid w-full max-w-[620px] gap-7 pb-4">
      <SettingsGroup label="Preview features">
        {labs.map((lab) => {
          // The backend only returns enabled state per key; resolve the source's own
          // display names locally rather than rendering raw keys like "clips.video-editing".
          const { displayName, description } = resolveLabRow(lab);
          return (
            <SettingsRow
              key={lab.key}
              label={displayName}
              description={description}
              control={
                <Switch
                  checked={lab.enabled}
                  onCheckedChange={(enabled) => onLabEnabledChange(lab.key, enabled)}
                  disabled={!signedIn}
                  aria-label={displayName}
                />
              }
            />
          );
        })}
      </SettingsGroup>
      {signedIn ? null : <p className="text-xs text-muted-foreground">Sign in to change labs.</p>}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
