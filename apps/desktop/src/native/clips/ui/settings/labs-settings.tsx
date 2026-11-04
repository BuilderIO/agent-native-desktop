import { Switch } from "../components/ui/switch.tsx";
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
      <SettingsGroup label="Labs">
        {labs.map((lab) => (
          <SettingsRow
            key={lab.key}
            label={lab.displayName ?? lab.key}
            description={lab.description}
            control={
              <Switch
                checked={lab.enabled}
                onCheckedChange={(enabled) => onLabEnabledChange(lab.key, enabled)}
                disabled={!signedIn}
                aria-label={lab.displayName ?? lab.key}
              />
            }
          />
        ))}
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
