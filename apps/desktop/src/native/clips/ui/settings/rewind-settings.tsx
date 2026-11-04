import { useState } from "react";
import { Switch as UiSwitch } from "../components/ui/switch.tsx";
import { Alert, AlertDescription } from "../components/ui/alert.tsx";
import {
  AlertDialog as UiAlertDialog,
  AlertDialogAction as UiAlertDialogAction,
  AlertDialogCancel as UiAlertDialogCancel,
  AlertDialogContent as UiAlertDialogContent,
  AlertDialogDescription as UiAlertDialogDescription,
  AlertDialogFooter as UiAlertDialogFooter,
  AlertDialogHeader as UiAlertDialogHeader,
  AlertDialogTitle as UiAlertDialogTitle,
} from "./alert-dialog.tsx";
import {
  SettingsActionButton,
  SettingsGroup,
  SettingsRow,
  SettingsSelect,
} from "./settings-ui.tsx";
export type RewindCaptureMode = "visuals" | "visuals-audio";
export type AgentClipRetention = "forever" | "24-hours" | "7-days" | "30-days";
export interface RewindConfig {
  enabled: boolean;
  paused: boolean;
  captureMode: RewindCaptureMode;
  retentionHours: number;
  maxBytes: number;
  reviewBeforeSending: boolean;
  autoPreviewBeforeSending: boolean;
  agentClipRetention: AgentClipRetention;
}
export interface RewindStatusPresentation {
  kind: string;
  isLive: boolean;
  title: string;
  hasError: boolean;
  detail: string;
}
export interface RewindSettingsProps {
  available: boolean;
  screenMemory: RewindConfig;
  screenMemoryConfigBusy: boolean;
  captureControlsLocked: boolean;
  screenMemoryMessage: { kind: "ok" | "error"; text: string } | null;
  screenMemoryStatus: object | null;
  rewindStatusPresentation: RewindStatusPresentation;
  excludedAppsBusy: boolean;
  excludedAppGroups: Array<{ name: string; bundleIds: string[] }>;
  formatEventTime: (occurredAt: string | number) => string;
  rewindEgressEvents: Array<{
    requestId: string;
    state: string;
    occurredAt: string | number;
    evidenceCount: number;
  }>;
  rewindAgentPromptCopied: boolean;
  agentConnectionBusy: string | null;
  agentConnectionMessage: { kind: "ok" | "error"; text: string } | null;
  screenMemoryBusy: boolean;
  screenMemorySegments: Array<{ id: string }>;
  screenMemoryTotalBytes: number;
  onConfigChange: (patch: Partial<RewindConfig>) => Promise<void>;
  chooseExcludedApplications: () => Promise<void>;
  removeExcludedApplications: (bundleIds: string[]) => void;
  onOpenRewindDocs: () => void;
  onCopyRewindAgentPrompt: () => void;
  installRewindAgentConnection: (client: "codex" | "claude-code") => Promise<void>;
  onOpenMemory: () => void;
  exportScreenMemoryRecent: () => Promise<void>;
  openScreenMemoryFolder: () => void;
  clearScreenMemory: () => Promise<void>;
}
function SettingsSwitch({
  checked,
  onCheckedChange,
  label,
  disabled = false,
}: {
  checked: boolean;
  onCheckedChange: (value: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <UiSwitch
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      aria-label={label}
    />
  );
}
function RewindCaptureStatus({
  status,
  presentation,
}: {
  status: object | null;
  presentation: RewindStatusPresentation;
}) {
  if (!status || presentation.kind === "off") return null;
  return (
    <>
      <p className="flex items-center gap-2" role="status">
        {presentation.isLive ? <span className="rec-dot" aria-hidden="true" /> : null}
        {presentation.title}
      </p>
      {presentation.hasError ? (
        <p className="text-xs text-destructive">{presentation.detail}</p>
      ) : null}
    </>
  );
}
function formatStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(gb >= 10 ? 0 : 1)} GB`;
  const mb = bytes / (1024 * 1024);
  return `${Math.max(1, Math.round(mb))} MB`;
}

function RewindConsentDialog({
  open,
  onOpenChange,
  busy,
  disabled = false,
  error,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  busy: boolean;
  disabled?: boolean;
  error?: string | null;
  onConfirm: () => void;
}) {
  return (
    <UiAlertDialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (busy && !nextOpen) return;
        onOpenChange(nextOpen);
      }}
    >
      <UiAlertDialogContent className="max-w-md">
        <UiAlertDialogHeader>
          <UiAlertDialogTitle>{"Turn on Rewind?"}</UiAlertDialogTitle>
          <UiAlertDialogDescription>
            {
              "While Rewind is on, Clips continuously records your screen and keeps recent history on this device until it reaches your time or storage limit. Choose Screen + audio to also capture your microphone and system audio. Connected agents can access screen images directly, without a Clips approval; what happens to those images next depends on the agent. When you set an earlier-screen-time length, Clips adds that much history to each new Clip, using the Clip's sharing settings. Requests to share a selected time range as a Clip are reviewed before sending by default. Turn off review before sending in Rewind settings to send those requests automatically. A Clip may include captured microphone and system audio. Turning Rewind off stops new recording but keeps saved history. While Rewind is off, history can remain past your time and storage limits until recording starts again. Choose Delete all to erase saved history now."
            }
          </UiAlertDialogDescription>
        </UiAlertDialogHeader>
        {error ? (
          <Alert variant="destructive" className="p-2 text-xs">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <UiAlertDialogFooter>
          <UiAlertDialogCancel disabled={busy}>{"Not now"}</UiAlertDialogCancel>
          <UiAlertDialogAction
            disabled={busy || disabled}
            onClick={(event) => {
              event.preventDefault();
              onConfirm();
            }}
          >
            {busy ? "Turning on…" : "Turn on Rewind"}
          </UiAlertDialogAction>
        </UiAlertDialogFooter>
      </UiAlertDialogContent>
    </UiAlertDialog>
  );
}

export function RewindSettings(p: RewindSettingsProps) {
  const {
    screenMemory,
    screenMemoryConfigBusy,
    captureControlsLocked,
    screenMemoryMessage,
    screenMemoryStatus,
    rewindStatusPresentation,
    excludedAppsBusy,
    excludedAppGroups,
    rewindEgressEvents,
    rewindAgentPromptCopied,
    agentConnectionBusy,
    agentConnectionMessage,
    screenMemoryBusy,
    screenMemorySegments,
    screenMemoryTotalBytes,
    onOpenRewindDocs,
    onCopyRewindAgentPrompt,
    onOpenMemory,
    openScreenMemoryFolder,
    chooseExcludedApplications,
    removeExcludedApplications,
    installRewindAgentConnection,
    exportScreenMemoryRecent,
    clearScreenMemory,
  } = p;
  const [rewindConsentOpen, setRewindConsentOpen] = useState(false);
  const [consentError, setConsentError] = useState<string | null>(null);
  const featureConfig = p.available;
  const setScreenMemoryConfig = p.onConfigChange;
  const rewindOn = screenMemory.enabled === true;
  return (
    <div className="mx-auto grid w-full max-w-[620px] gap-7 pb-4">
      <SettingsGroup>
        {/* Consent precedes configuration; agent handoff can upload an approved range. */}
        <RewindConsentDialog
          open={rewindConsentOpen}
          onOpenChange={setRewindConsentOpen}
          busy={screenMemoryConfigBusy}
          disabled={!featureConfig}
          error={consentError}
          onConfirm={() => {
            setConsentError(null);
            void setScreenMemoryConfig({ enabled: true, paused: false }).then(
              () => setRewindConsentOpen(false),
              (error: unknown) =>
                setConsentError(
                  error instanceof Error ? error.message : "Could not turn on Rewind.",
                ),
            );
          }}
        />
        <SettingsRow
          label="Rewind"
          description="Keeps a rolling record of your recent screen on this device"
          control={
            <SettingsSwitch
              checked={rewindOn}
              onCheckedChange={(next) => {
                if (next) {
                  setRewindConsentOpen(true);
                  return;
                }
                void setScreenMemoryConfig({ enabled: false });
              }}
              disabled={screenMemoryConfigBusy || captureControlsLocked}
              label="Rewind"
            />
          }
        >
          {screenMemoryMessage ? (
            <p
              className={
                screenMemoryMessage.kind === "ok"
                  ? "text-xs text-success"
                  : "text-xs text-destructive"
              }
            >
              {screenMemoryMessage.text}
            </p>
          ) : null}
          {rewindOn ? (
            <RewindCaptureStatus
              status={screenMemoryStatus}
              presentation={rewindStatusPresentation}
            />
          ) : null}
        </SettingsRow>
        {rewindOn ? (
          <>
            <SettingsRow
              label="Remember"
              description="Choose what Rewind captures"
              control={
                <SettingsSelect
                  ariaLabel="What Rewind remembers"
                  value={screenMemory.captureMode ?? "visuals"}
                  onValueChange={(value) => {
                    void setScreenMemoryConfig({
                      captureMode: value as RewindCaptureMode,
                    });
                  }}
                  disabled={screenMemoryConfigBusy || captureControlsLocked}
                  options={[
                    { value: "visuals", label: "Screen only" },
                    { value: "visuals-audio", label: "Screen + audio" },
                  ]}
                />
              }
            />
            <SettingsRow
              label="Time limit"
              description="Choose how long Rewind keeps your screen history"
              control={
                <SettingsSelect
                  ariaLabel="Rewind time limit"
                  placeholder={`${screenMemory.retentionHours} hours`}
                  value={String(screenMemory.retentionHours)}
                  onValueChange={(value) => {
                    void setScreenMemoryConfig({
                      retentionHours: Number(value),
                    });
                  }}
                  disabled={screenMemoryConfigBusy}
                  options={[
                    { value: "8", label: "8 hours" },
                    { value: "24", label: "24 hours" },
                  ]}
                />
              }
            />
            <SettingsRow
              label="Storage limit"
              description="Choose how much space Rewind can use on this device"
              control={
                <SettingsSelect
                  ariaLabel="Rewind storage limit"
                  placeholder={formatStorageBytes(screenMemory.maxBytes)}
                  value={String(screenMemory.maxBytes)}
                  onValueChange={(value) => {
                    void setScreenMemoryConfig({ maxBytes: Number(value) });
                  }}
                  disabled={screenMemoryConfigBusy}
                  options={[
                    { value: String(5 * 1024 * 1024 * 1024), label: "5 GB" },
                    {
                      value: String(20 * 1024 * 1024 * 1024),
                      label: "20 GB",
                    },
                    {
                      value: String(50 * 1024 * 1024 * 1024),
                      label: "50 GB",
                    },
                  ]}
                />
              }
            />
          </>
        ) : null}
      </SettingsGroup>

      {rewindOn ? (
        <>
          <SettingsGroup label="Privacy">
            <SettingsRow
              label="Excluded apps"
              description={"Apps Rewind never captures"}
              control={
                <SettingsActionButton
                  onClick={() => void chooseExcludedApplications()}
                  disabled={excludedAppsBusy}
                >
                  Choose apps
                </SettingsActionButton>
              }
            >
              {excludedAppGroups.length > 0 ? (
                <div className="grid gap-1">
                  {excludedAppGroups.map((app) => (
                    <div
                      key={app.bundleIds.join(",")}
                      className="flex items-center justify-between gap-2"
                    >
                      <span className="truncate">{app.name}</span>
                      <SettingsActionButton
                        emphasis="quiet"
                        onClick={() => removeExcludedApplications(app.bundleIds)}
                      >
                        Remove
                      </SettingsActionButton>
                    </div>
                  ))}
                </div>
              ) : null}
            </SettingsRow>
            <SettingsRow
              label="Review before sending"
              description="Approve each visual or audio range before an agent receives it"
              control={
                <SettingsSwitch
                  checked={screenMemory.reviewBeforeSending !== false}
                  onCheckedChange={(next) => {
                    void setScreenMemoryConfig({
                      reviewBeforeSending: next,
                    });
                  }}
                  disabled={screenMemoryConfigBusy}
                  label="Review before sending"
                />
              }
            />
            <SettingsRow
              label="Preview before sending"
              description="Open the range locally so you see exactly what is sent"
              control={
                <SettingsSwitch
                  checked={screenMemory.autoPreviewBeforeSending === true}
                  onCheckedChange={(next) => {
                    void setScreenMemoryConfig({
                      autoPreviewBeforeSending: next,
                    });
                  }}
                  disabled={screenMemoryConfigBusy}
                  label="Preview before sending"
                />
              }
            />
            <SettingsRow
              label="Keep agent Clips"
              description="Choose how long Clips made for agents stay in your library"
              control={
                <SettingsSelect
                  ariaLabel="How long agent-created Clips are kept"
                  value={screenMemory.agentClipRetention}
                  onValueChange={(value) => {
                    void setScreenMemoryConfig({
                      agentClipRetention: value as AgentClipRetention,
                    });
                  }}
                  disabled={screenMemoryConfigBusy}
                  options={[
                    { value: "forever", label: "Forever" },
                    { value: "24-hours", label: "24 hours" },
                    { value: "7-days", label: "7 days" },
                    { value: "30-days", label: "30 days" },
                  ]}
                />
              }
            />
            <SettingsRow
              label="Agent activity"
              description="Each time an agent searched this device's memory, newest first"
            >
              {rewindEgressEvents.length === 0 ? (
                <p>No agent has searched it yet.</p>
              ) : (
                <div className="grid gap-1">
                  {rewindEgressEvents.slice(0, 10).map((event) => (
                    <div
                      key={`${event.requestId}-${event.state}`}
                      className="flex items-center justify-between gap-2"
                    >
                      <span className="truncate">{p.formatEventTime(event.occurredAt)}</span>
                      <span className="shrink-0">
                        {event.state} ·{" "}
                        {`${event.evidenceCount} item${event.evidenceCount === 1 ? "" : "s"}`}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </SettingsRow>
          </SettingsGroup>

          <SettingsGroup label="Agents">
            <SettingsRow
              label="Setup prompt"
              description="Paste it into an agent once to install Rewind's instructions"
              control={
                <>
                  <SettingsActionButton emphasis="quiet" onClick={onOpenRewindDocs}>
                    Learn more
                  </SettingsActionButton>
                  <SettingsActionButton onClick={onCopyRewindAgentPrompt}>
                    {rewindAgentPromptCopied ? "Copied" : "Copy"}
                  </SettingsActionButton>
                </>
              }
            />
            <SettingsRow
              label="Connect an agent"
              description="Gives a local agent access to this device's Rewind memory"
              control={
                <>
                  <SettingsActionButton
                    onClick={() => void installRewindAgentConnection("codex")}
                    disabled={agentConnectionBusy !== null}
                  >
                    Codex
                  </SettingsActionButton>
                  <SettingsActionButton
                    onClick={() => void installRewindAgentConnection("claude-code")}
                    disabled={agentConnectionBusy !== null}
                  >
                    Claude Code
                  </SettingsActionButton>
                </>
              }
            >
              {agentConnectionMessage ? (
                <p
                  className={
                    agentConnectionMessage.kind === "ok"
                      ? "text-xs text-success"
                      : "text-xs text-destructive"
                  }
                >
                  {agentConnectionMessage.text}
                </p>
              ) : null}
            </SettingsRow>
          </SettingsGroup>
        </>
      ) : null}
      <SettingsGroup label="Storage">
        {rewindOn ? (
          <>
            <SettingsRow
              label="Search memory"
              description="Find and replay a recent moment yourself"
              control={<SettingsActionButton onClick={onOpenMemory}>Search</SettingsActionButton>}
            />
            <SettingsRow
              label="Save last 5 minutes"
              description="Exports recent memory as video files on this device. Nothing is uploaded."
              control={
                <SettingsActionButton
                  onClick={() => void exportScreenMemoryRecent()}
                  disabled={screenMemoryBusy}
                >
                  Save
                </SettingsActionButton>
              }
            />
          </>
        ) : null}
        <SettingsRow
          label="On this device"
          description={`${screenMemorySegments.length} ${screenMemorySegments.length === 1 ? "segment" : "segments"} · ${formatStorageBytes(screenMemoryTotalBytes)}`}
          control={
            <>
              <SettingsActionButton onClick={openScreenMemoryFolder}>
                Open folder
              </SettingsActionButton>
              <SettingsActionButton
                emphasis="destructive"
                onClick={() => void clearScreenMemory()}
                disabled={screenMemoryBusy}
              >
                Delete all
              </SettingsActionButton>
            </>
          }
        />
      </SettingsGroup>
    </div>
  );
}
