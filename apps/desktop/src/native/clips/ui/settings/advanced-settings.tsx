import { IconAlertTriangle, IconPencil, IconTrash } from "@tabler/icons-react";
import { useState, type ReactNode } from "react";
import { Switch } from "../components/ui/switch.tsx";
import { Input } from "./input.tsx";
import { Textarea } from "./textarea.tsx";
import {
  SettingsActionButton,
  SettingsGroup,
  SettingsRow,
  SettingsSelect,
  SettingsPopover,
  SettingsValueTrigger,
} from "./settings-ui.tsx";
import { ShortcutRecorder } from "./shortcut-recorder.tsx";

export type TranscriptionMode = "native" | "whisper" | "builder" | "byok";
export type KeyProvider = "gemini" | "groq";
/** Source labelForByokProvider (app.tsx 6719) and its key-saved copy (`${label} key saved`, 7652). */
export function byokProviderLabel(provider: KeyProvider): string {
  return provider === "gemini" ? "Google Gemini" : "Groq";
}
export function byokKeySavedMessage(provider: KeyProvider): string {
  return `${byokProviderLabel(provider)} key saved`;
}
export interface ModelStatus {
  state: string;
  downloadedMb: number;
  totalMb: number;
}
export interface AdvancedSettingsProps {
  isMac: boolean;
  serverUrl: string;
  onConnect: (url: string) => Promise<void>;
  transcriptionMode: TranscriptionMode;
  onTranscriptionModeChange: (value: TranscriptionMode) => void;
  providerWarning?: string | null;
  builderConnected: boolean;
  builderConnecting: boolean;
  builderConnectControl: ReactNode;
  builderMessage?: { kind: "ok" | "error"; text: string } | null;
  keyProvider: KeyProvider;
  onKeyProviderChange: (provider: KeyProvider) => void;
  providerKeySet: boolean;
  onSaveKey: (provider: KeyProvider, key: string) => Promise<void>;
  voiceInstructions: string;
  onVoiceInstructionsChange: (value: string) => void;
  whisperEnabled: boolean;
  onWhisperEnabledChange: (value: boolean) => void;
  whisperModelId: string;
  onWhisperModelChange: (id: string) => void;
  whisperModels: Array<{ id: string; label: string }>;
  whisperStatus: ModelStatus | null;
  deletableModels: Array<{ id: string; title: string; sizeMb: number }>;
  onWhisperDownload: () => void;
  onWhisperDelete: (id: string) => void;
  regionGuidesEnabled: boolean;
  onRegionGuidesEnabledChange: (value: boolean) => void;
  regionGuidesAlwaysVisible: boolean;
  onRegionGuidesAlwaysVisibleChange: (value: boolean) => void;
  regionGuideCount: number;
  onEditRegionGuides: () => void;
  onClearRegionGuides: () => void;
  showInScreenCapture: boolean;
  onShowInScreenCaptureChange: (value: boolean) => void;
  popoverShortcut: string;
  onPopoverShortcutChange: (value: string) => Promise<void>;
  shortcutRegistrationError?: string | null;
  onOpenDraftsFolder: () => void;
  clipDraftsError?: string | null;
  onOpenLogs: () => void;
  signedInAs?: string | null;
  onSignOut: () => void;
}
function ModelStatusRow({
  status,
  enabled,
  onDownload,
}: {
  status: ModelStatus | null;
  enabled: boolean;
  onDownload: () => void;
}) {
  if (!enabled)
    return (
      <p className="flex items-start gap-1.5">
        <IconAlertTriangle
          className="mt-px size-3.5 shrink-0 text-muted-foreground"
          stroke={1.9}
          aria-hidden="true"
        />
        <span>Without it, only your mic is transcribed</span>
      </p>
    );
  if (!status || status.state === "ready") return null;
  if (status.state === "downloading") {
    const pct = status.totalMb > 0 ? Math.round((status.downloadedMb / status.totalMb) * 100) : 0;
    return (
      <div className="grid gap-1.5">
        <span>
          Downloading… {status.downloadedMb} / {status.totalMb} MB ({pct}%)
        </span>
        <div
          className="h-1 overflow-hidden rounded-full bg-muted"
          role="progressbar"
          aria-valuenow={pct}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={`Whisper model download ${pct}% complete`}
        >
          <div
            className="h-full rounded-full bg-foreground transition-[width] duration-200"
            style={{ width: `${pct}%` }}
          />
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="flex items-center gap-1.5">
        <IconAlertTriangle
          className="size-3.5 shrink-0 text-muted-foreground"
          stroke={1.9}
          aria-hidden="true"
        />
        Not downloaded yet
      </span>
      <SettingsActionButton onClick={onDownload}>Download now</SettingsActionButton>
    </div>
  );
}
export function AdvancedSettings(p: AdvancedSettingsProps) {
  const [urlOpen, setUrlOpen] = useState(false);
  const [url, setUrl] = useState(p.serverUrl);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [key, setKey] = useState("");
  const [keySaving, setKeySaving] = useState(false);
  const [keyMessage, setKeyMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  async function connect() {
    const trimmed = url.trim();
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error();
    } catch {
      setUrlError("Enter a URL like http://localhost:8080");
      return;
    }
    try {
      await p.onConnect(trimmed);
      setUrlError(null);
      setUrlOpen(false);
    } catch (err) {
      setUrlError(err instanceof Error ? err.message : "Could not connect.");
    }
  }
  async function saveKey() {
    if (!key.trim() || keySaving) return;
    setKeySaving(true);
    setKeyMessage(null);
    try {
      await p.onSaveKey(p.keyProvider, key.trim());
      setKey("");
      setKeyMessage({ kind: "ok", text: byokKeySavedMessage(p.keyProvider) });
    } catch (err) {
      setKeyMessage({
        kind: "error",
        text: err instanceof Error ? err.message : "Couldn’t save the key. Try again.",
      });
    } finally {
      setKeySaving(false);
    }
  }
  const host = p.serverUrl.replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const providerName = byokProviderLabel(p.keyProvider);
  return (
    <div className="mx-auto grid w-full max-w-[620px] gap-7 pb-4">
      <SettingsGroup label="Connection">
        <SettingsRow
          label="Clips server URL"
          description="The server Clips signs in and uploads to"
          control={
            <SettingsPopover
              title="Clips server URL"
              open={urlOpen}
              onOpenChange={setUrlOpen}
              trigger={<SettingsValueTrigger mono value={host} />}
            >
              <div className="grid gap-1.5">
                <div className="flex items-center gap-2">
                  <Input
                    id="clips-url"
                    type="url"
                    value={url}
                    aria-invalid={urlError ? true : undefined}
                    onChange={(event) => {
                      setUrl(event.target.value);
                      setUrlError(null);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void connect();
                      }
                    }}
                    placeholder="http://localhost:8080"
                    className="h-8 text-sm"
                  />
                  <SettingsActionButton
                    className="shrink-0"
                    onClick={() => void connect()}
                    disabled={!url.trim()}
                  >
                    Connect
                  </SettingsActionButton>
                </div>
                {urlError ? <p className="text-xs text-destructive">{urlError}</p> : null}
              </div>
            </SettingsPopover>
          }
        />
      </SettingsGroup>
      <SettingsGroup label="Transcription">
        <SettingsRow
          label="Transcription engine"
          description="Choose what transcribes dictation and meetings"
          control={
            <SettingsSelect
              ariaLabel="Transcription engine"
              value={p.transcriptionMode}
              onValueChange={(value) => p.onTranscriptionModeChange(value as TranscriptionMode)}
              options={[
                { value: "native", label: p.isMac ? "macOS on-device" : "Browser built-in" },
                { value: "whisper", label: "Local Whisper" },
                { value: "builder", label: "Builder.io" },
                { value: "byok", label: "Your own key" },
              ]}
            />
          }
        >
          {p.providerWarning ||
          p.builderMessage ||
          (p.transcriptionMode === "builder" && !p.builderConnected) ? (
            <>
              {p.providerWarning ? (
                <p className="text-xs text-destructive">{p.providerWarning}</p>
              ) : null}
              {p.builderMessage ? (
                <p
                  className={
                    p.builderMessage.kind === "ok"
                      ? "text-xs text-success"
                      : "text-xs text-destructive"
                  }
                >
                  {p.builderMessage.text}
                </p>
              ) : null}
              {p.transcriptionMode === "builder" && !p.builderConnected
                ? p.builderConnectControl
                : null}
            </>
          ) : null}
        </SettingsRow>
        {p.transcriptionMode === "byok" ? (
          <>
            <SettingsRow
              label="Key provider"
              description="Choose whose model cleans up dictated text"
              control={
                <SettingsSelect
                  ariaLabel="Key provider"
                  value={p.keyProvider}
                  onValueChange={(value) => {
                    setKeyMessage(null);
                    p.onKeyProviderChange(value as KeyProvider);
                  }}
                  options={[
                    { value: "gemini", label: "Google Gemini" },
                    { value: "groq", label: "Groq" },
                  ]}
                />
              }
            />
            <SettingsRow
              label={`${providerName} key${p.providerKeySet ? " (set)" : ""}`}
              description="Saved to your Clips account"
              stacked
              control={
                <div className="flex w-full items-center gap-2">
                  <Input
                    type="password"
                    value={key}
                    onChange={(event) => setKey(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void saveKey();
                      }
                    }}
                    placeholder={
                      p.providerKeySet ? "Paste to rotate" : `Paste ${providerName} API key`
                    }
                    className="h-8 text-sm"
                  />
                  <SettingsActionButton
                    className="shrink-0"
                    onClick={() => void saveKey()}
                    disabled={!key.trim() || keySaving}
                  >
                    {keySaving ? "Saving…" : p.providerKeySet ? "Rotate" : "Save"}
                  </SettingsActionButton>
                </div>
              }
            >
              {keyMessage ? (
                <p
                  className={
                    keyMessage.kind === "ok" ? "text-xs text-success" : "text-xs text-destructive"
                  }
                >
                  {keyMessage.text}
                </p>
              ) : null}
            </SettingsRow>
          </>
        ) : null}
        {p.transcriptionMode !== "native" && p.transcriptionMode !== "whisper" ? (
          <SettingsRow
            label="Cleanup instructions"
            description="Names, jargon, and casing to keep exactly as you say them"
            stacked
            control={
              <Textarea
                id="voice-instructions"
                rows={3}
                value={p.voiceInstructions}
                onChange={(event) => p.onVoiceInstructionsChange(event.target.value)}
                placeholder="Example: keep it casual and preserve technical terms exactly."
                className="min-h-16 text-sm"
              />
            }
          />
        ) : null}
        <SettingsRow
          label="Local Whisper model"
          description="Transcribes everyone else in a meeting, offline on this device"
          control={
            <Switch
              checked={p.whisperEnabled}
              onCheckedChange={p.onWhisperEnabledChange}
              aria-label="Local Whisper model"
            />
          }
        >
          {!p.whisperEnabled ? (
            <ModelStatusRow
              status={p.whisperStatus}
              enabled={false}
              onDownload={p.onWhisperDownload}
            />
          ) : null}
        </SettingsRow>
        {p.whisperEnabled ? (
          <SettingsRow
            label="Model"
            description="Choose the model used for offline transcription"
            control={
              <SettingsSelect
                ariaLabel="Whisper model"
                value={p.whisperModelId}
                onValueChange={p.onWhisperModelChange}
                placeholder={p.whisperModels.length ? "Choose a model" : "No models available"}
                options={p.whisperModels.map((model) => ({ value: model.id, label: model.label }))}
                disabled={!p.whisperModels.length || p.whisperStatus?.state === "downloading"}
              />
            }
          >
            {(p.whisperStatus && p.whisperStatus.state !== "ready") || p.deletableModels.length ? (
              <>
                <ModelStatusRow status={p.whisperStatus} enabled onDownload={p.onWhisperDownload} />
                {p.deletableModels.length ? (
                  <div className="grid gap-1">
                    {p.deletableModels.map((model) => (
                      <div key={model.id} className="flex items-center justify-between gap-2">
                        <span className="truncate">
                          {model.title} &middot; {model.sizeMb} MB
                        </span>
                        <SettingsActionButton
                          emphasis="quiet"
                          onClick={() => p.onWhisperDelete(model.id)}
                        >
                          <IconTrash className="size-3.5" stroke={1.9} />
                          Delete
                        </SettingsActionButton>
                      </div>
                    ))}
                  </div>
                ) : null}
              </>
            ) : null}
          </SettingsRow>
        ) : null}
      </SettingsGroup>
      <SettingsGroup label="Capture">
        <SettingsRow
          label="Screen region guides"
          description="Outlines to frame a shot that never appear in the Clip"
          control={
            <>
              <Switch
                checked={p.regionGuidesEnabled}
                onCheckedChange={p.onRegionGuidesEnabledChange}
                aria-label="Show screen region guides while recording"
              />
              <SettingsActionButton onClick={p.onEditRegionGuides}>
                <IconPencil className="size-3.5" stroke={1.9} />
                Edit
              </SettingsActionButton>
            </>
          }
        >
          {p.regionGuidesEnabled ? (
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="flex-1">Keep guides visible when not recording</span>
              <Switch
                checked={p.regionGuidesAlwaysVisible}
                onCheckedChange={p.onRegionGuidesAlwaysVisibleChange}
                aria-label="Keep region guides on screen even when not recording"
              />
              {p.regionGuideCount > 0 ? (
                <SettingsActionButton emphasis="quiet" onClick={p.onClearRegionGuides}>
                  Clear preset
                </SettingsActionButton>
              ) : null}
            </div>
          ) : null}
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup label="Window">
        <SettingsRow
          label="Show Clips in screen captures"
          description="The Clips window will appear in your recordings"
          control={
            <Switch
              checked={p.showInScreenCapture}
              onCheckedChange={p.onShowInScreenCaptureChange}
              aria-label="Show Clips in screen captures"
            />
          }
        />
        <SettingsRow
          label="Open Clips shortcut"
          description="Shortcut to open Clips from any app"
          control={
            <ShortcutRecorder
              isMac={p.isMac}
              value={p.popoverShortcut}
              placeholder="Set"
              onChange={p.onPopoverShortcutChange}
            />
          }
        >
          {p.shortcutRegistrationError ? (
            <p className="text-xs text-destructive">{p.shortcutRegistrationError}</p>
          ) : null}
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup label="Troubleshooting">
        <SettingsRow
          label="Clip drafts"
          description="Local copies kept when an upload doesn't finish"
          control={
            <SettingsActionButton onClick={p.onOpenDraftsFolder}>Open folder</SettingsActionButton>
          }
        >
          {p.clipDraftsError ? (
            <p className="text-xs text-destructive">{p.clipDraftsError}</p>
          ) : null}
        </SettingsRow>
        <SettingsRow
          label="Diagnostic logs"
          description="Attach these when you report a problem"
          control={<SettingsActionButton onClick={p.onOpenLogs}>Open folder</SettingsActionButton>}
        />
      </SettingsGroup>
      {p.signedInAs ? (
        <SettingsGroup label="Account">
          <SettingsRow
            label={`Signed in as ${p.signedInAs}`}
            description="Recordings from this device land in this library"
            control={<SettingsActionButton onClick={p.onSignOut}>Sign out</SettingsActionButton>}
          />
        </SettingsGroup>
      ) : null}
    </div>
  );
}
