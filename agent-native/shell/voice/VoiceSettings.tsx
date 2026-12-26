import { useId, useState } from "react";
import "./voice.css";

export const voiceModels = [
  "unified-en",
  "parakeet-v3",
  "nemotron-streaming",
  "moonshine-medium",
  "cohere",
  "granite",
  "whisper-turbo",
  "apple",
] as const;
export type VoiceModel = (typeof voiceModels)[number];
export type VoiceDictionaryEntry = { spoken: string; replacement: string; appId?: string };
export type VoicePreferences = {
  version: 1;
  mode: "local" | "cloud";
  modelId: VoiceModel;
  allowCloudFallback: boolean;
  cleanupEnabled: boolean;
  dictionary: VoiceDictionaryEntry[];
  language: string;
  holdShortcut?: "fn" | "control+space" | "option+space";
  microphoneId?: string;
};
export type VoiceSettingsProps = {
  preferences: VoicePreferences;
  onChange(preferences: VoicePreferences): void;
  localError?: string | null;
  supportedModelIds?: readonly VoiceModel[];
  apps?: readonly { id: string; name: string }[];
  microphones?: readonly { id: string; name: string }[];
  onRefreshMicrophones?: () => void;
  launchAtLogin?: boolean;
  onLaunchAtLoginChange?: (enabled: boolean) => void;
};

const defaultSupportedModels: readonly VoiceModel[] = [
  "unified-en",
  "parakeet-v3",
  "nemotron-streaming",
  "moonshine-medium",
  "cohere",
  "granite",
  "whisper-turbo",
];
const modelLabels: Record<VoiceModel, string> = {
  "unified-en": "Unified English",
  "parakeet-v3": "Parakeet v3",
  "nemotron-streaming": "Nemotron Streaming",
  "moonshine-medium": "Moonshine Medium",
  cohere: "Cohere",
  granite: "Granite",
  "whisper-turbo": "Whisper Turbo",
  apple: "Apple Speech",
};

export function VoiceSettings({
  preferences,
  onChange,
  localError,
  supportedModelIds = defaultSupportedModels,
  apps = [],
  microphones = [],
  onRefreshMicrophones,
  launchAtLogin = false,
  onLaunchAtLoginChange,
}: VoiceSettingsProps) {
  const id = useId();
  const [spoken, setSpoken] = useState("");
  const [replacement, setReplacement] = useState("");
  const [appId, setAppId] = useState("");
  const scope = appId.trim();
  const duplicate = preferences.dictionary.some(
    (entry) =>
      entry.spoken.toLocaleLowerCase() === spoken.trim().toLocaleLowerCase() &&
      (entry.appId ?? "") === scope,
  );
  const groups = new Map<string, VoiceDictionaryEntry[]>();
  for (const entry of preferences.dictionary) {
    const key = JSON.stringify([entry.spoken.toLocaleLowerCase(), entry.appId ?? ""]);
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  const update = (patch: Partial<VoicePreferences>) => onChange({ ...preferences, ...patch });
  const addEntry = () => {
    const phrase = spoken.trim();
    if (!phrase || duplicate || preferences.dictionary.length >= 500) return;
    update({
      dictionary: [
        ...preferences.dictionary,
        { spoken: phrase, replacement, ...(scope ? { appId: scope } : {}) },
      ],
    });
    setSpoken("");
    setReplacement("");
    setAppId("");
  };
  return (
    <section className="voice-settings" aria-labelledby={`${id}-title`}>
      <header className="voice-settings__header">
        <h2 id={`${id}-title`}>Voice settings</h2>
        <p>Choose how your speech is transcribed and how words are written.</p>
      </header>
      <fieldset className="voice-settings__section">
        <legend>Recording</legend>
        <div className="voice-field">
          <label htmlFor={`${id}-shortcut`}>Hold-to-talk shortcut</label>
          <select
            id={`${id}-shortcut`}
            value={preferences.holdShortcut ?? "fn"}
            onChange={(event) =>
              update({
                holdShortcut: event.target.value as NonNullable<VoicePreferences["holdShortcut"]>,
              })
            }
          >
            <option value="fn">Fn</option>
            <option value="control+space">Control + Space</option>
            <option value="option+space">Option + Space</option>
          </select>
        </div>
        {onLaunchAtLoginChange && (
          <label className="voice-choice">
            <input
              type="checkbox"
              checked={launchAtLogin}
              onChange={(event) => onLaunchAtLoginChange(event.target.checked)}
            />
            <span>
              <strong>Launch at login</strong>
              <small>The dictation shortcut only works while Agent-Native is running.</small>
            </span>
          </label>
        )}
        <div className="voice-field">
          <label htmlFor={`${id}-microphone`}>Microphone</label>
          <select
            id={`${id}-microphone`}
            value={preferences.microphoneId ?? "default"}
            onChange={(event) => {
              const { microphoneId: _previous, ...rest } = preferences;
              onChange(
                event.target.value === "default"
                  ? rest
                  : { ...rest, microphoneId: event.target.value },
              );
            }}
          >
            <option value="default">System default</option>
            {preferences.microphoneId &&
              !microphones.some((device) => device.id === preferences.microphoneId) && (
                <option value={preferences.microphoneId}>
                  Selected microphone (not connected)
                </option>
              )}
            {microphones.map((device) => (
              <option key={device.id} value={device.id}>
                {device.name}
              </option>
            ))}
          </select>
        </div>
        {onRefreshMicrophones && (
          <button type="button" onClick={onRefreshMicrophones}>
            Refresh microphones
          </button>
        )}
      </fieldset>
      <fieldset className="voice-settings__section">
        <legend>Transcription</legend>
        <label className="voice-choice">
          <input
            type="radio"
            name={`${id}-mode`}
            checked={preferences.mode === "local"}
            onChange={() => update({ mode: "local" })}
          />
          <span>
            <strong>On this device</strong>
            <small>Use the selected local model.</small>
          </span>
        </label>
        <label className="voice-choice">
          <input
            type="radio"
            name={`${id}-mode`}
            checked={preferences.mode === "cloud"}
            onChange={() => update({ mode: "cloud" })}
          />
          <span>
            <strong>Cloud</strong>
            <small>Send audio to the configured transcription service.</small>
          </span>
        </label>
        <div className="voice-field">
          <label htmlFor={`${id}-model`}>Model</label>
          <select
            id={`${id}-model`}
            value={preferences.modelId}
            onChange={(event) => update({ modelId: event.target.value as VoiceModel })}
          >
            {voiceModels.map((model) => (
              <option key={model} value={model} disabled={!supportedModelIds.includes(model)}>
                {modelLabels[model]}
                {!supportedModelIds.includes(model) ? " (unavailable)" : ""}
              </option>
            ))}
          </select>
        </div>
        <label className="voice-field" htmlFor={`${id}-language`}>
          Speech language hint{" "}
          <input
            id={`${id}-language`}
            value={preferences.language}
            maxLength={200}
            onChange={(event) => update({ language: event.target.value })}
          />
        </label>
        {localError && (
          <p className="voice-error" role="alert">
            Local transcription failed: {localError}
          </p>
        )}
        <div className="voice-consent">
          <label className="voice-choice">
            <input
              type="checkbox"
              checked={preferences.allowCloudFallback}
              onChange={(event) => update({ allowCloudFallback: event.target.checked })}
            />
            <span>
              <strong>Allow cloud fallback</strong>
              <small>
                If local transcription fails, audio will be uploaded to the configured cloud
                service. Leave off to prevent automatic cloud upload.
              </small>
            </span>
          </label>
        </div>
        <label className="voice-choice">
          <input
            type="checkbox"
            checked={preferences.cleanupEnabled}
            onChange={(event) => update({ cleanupEnabled: event.target.checked })}
          />
          <span>
            <strong>Clean up transcript</strong>
            <small>
              Use the configured chat agent to clean up text after transcription. This may send the
              transcript to that agent’s provider.
            </small>
          </span>
        </label>
      </fieldset>
      <section className="voice-settings__section" aria-labelledby={`${id}-dictionary`}>
        <h3 id={`${id}-dictionary`}>Dictionary</h3>
        <p>Replace spoken phrases with your preferred spelling.</p>
        {groups.size > 0 && (
          <ul className="voice-dictionary">
            {Array.from(groups, ([key, entries]) => {
              const entry = entries[0]!;
              return (
                <li key={key}>
                  <span>
                    <strong>{entry.spoken}</strong>
                    <span aria-hidden="true"> → </span>
                    {entry.replacement || "(remove)"}
                    {entry.appId && (
                      <small>
                        {" "}
                        · {apps.find((app) => app.id === entry.appId)?.name ?? "Selected app"}
                      </small>
                    )}
                    {entries.length > 1 && <small> · {entries.length} duplicate entries</small>}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      update({
                        dictionary: preferences.dictionary.filter(
                          (item) =>
                            JSON.stringify([item.spoken.toLocaleLowerCase(), item.appId ?? ""]) !==
                            key,
                        ),
                      })
                    }
                    aria-label={`Remove ${entry.spoken}${entry.appId ? ` for ${apps.find((app) => app.id === entry.appId)?.name ?? "selected app"}` : ""}`}
                  >
                    {entries.length > 1 ? "Remove all" : "Remove"}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <div className="voice-dictionary__add">
          <label className="voice-field" htmlFor={`${id}-spoken`}>
            Spoken phrase
            <input
              id={`${id}-spoken`}
              value={spoken}
              maxLength={200}
              onChange={(event) => setSpoken(event.target.value)}
            />
          </label>
          <label className="voice-field" htmlFor={`${id}-replacement`}>
            Write as
            <input
              id={`${id}-replacement`}
              value={replacement}
              maxLength={2000}
              onChange={(event) => setReplacement(event.target.value)}
            />
          </label>
          {apps.length > 0 && (
            <div className="voice-field">
              <label htmlFor={`${id}-app`}>Only in app</label>
              <select
                id={`${id}-app`}
                value={appId}
                onChange={(event) => setAppId(event.target.value)}
              >
                <option value="">All apps</option>
                {apps.map((app) => (
                  <option key={app.id} value={app.id}>
                    {app.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <button
            type="button"
            disabled={!spoken.trim() || duplicate || preferences.dictionary.length >= 500}
            onClick={addEntry}
          >
            Add
          </button>
        </div>
        {duplicate && <p role="status">This phrase already exists for the selected app.</p>}
        {preferences.dictionary.length >= 500 && (
          <p>Dictionary limit reached. Remove an entry to add another.</p>
        )}
      </section>
    </section>
  );
}
