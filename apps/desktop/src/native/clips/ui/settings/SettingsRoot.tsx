import { IconRefresh } from "@tabler/icons-react";
import { useCallback, useEffect, useState, useRef, type ReactNode } from "react";
import { Settings, type SettingsTab } from "./settings.tsx";
import { SettingsActionButton } from "./settings-ui.tsx";
import { updateButtonEmphasis, updateButtonLabel } from "./settings-copy.ts";
import { settingsTabAvailable } from "./settings-tabs.ts";
import { useUpdateStore } from "../lib/update-store.ts";
import { updateRowCopy } from "../lib/update-status.ts";
import { RecordingSettings } from "./recording-settings.tsx";
import { AdvancedSettings, type KeyProvider } from "./advanced-settings.tsx";
import { DictationSettings } from "./dictation-settings.tsx";
import { MeetingsSettings, type MeetingTranscriptionMode } from "./meetings-settings.tsx";
import { LabsSettings } from "./labs-settings.tsx";
import { RewindSettings } from "./rewind-settings.tsx";
import {
  invoke,
  SettingsRequestError,
  settingsErrorMessage,
  settingsBridge,
  type SettingsBridge,
  type SettingsOperation,
  type SettingsSnapshot,
} from "./bridge-protocol.ts";
import type { PreferenceKey } from "../../SettingsBackend.ts";

// The keys whose refusal the source shows as "<row> needs a different shortcut." under the Open Clips and
// dictation rows instead of the page banner.
const shortcutKeys = new Set<string>([
  "recordShortcut",
  "cancelShortcut",
  "pauseShortcut",
  "popoverShortcut",
  "voiceCustomShortcut",
]);

export interface SettingsRootProps {
  bridge?: SettingsBridge;
  onBack: () => void;
  onSignedOut: () => void;
  initialTab?: SettingsTab;
}
export function SettingsRoot({
  bridge = settingsBridge(),
  onBack,
  onSignedOut,
  initialTab = "general",
}: SettingsRootProps) {
  const [state, setState] = useState<SettingsSnapshot | null>(null);
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [provider, setProvider] = useState<KeyProvider | null>(null);
  const [instructionsDraft, setInstructionsDraft] = useState<string | null>(null);
  const updateStore = useUpdateStore();
  const alive = useRef(true);
  const sequence = useRef(0);
  const epoch = useRef(0);
  const inFlight = useRef<object | null>(null);
  const pendingInstructions = useRef<string | null>(null);
  const instructionsJob = useRef<object | null>(null);
  const load = useCallback(async () => {
    const request = ++sequence.current;
    const account = epoch.current;
    try {
      const snapshot = await invoke<SettingsSnapshot>(bridge, { operation: "snapshot" });
      if (!alive.current || request !== sequence.current || account !== epoch.current) return;
      setState(snapshot);
      setInstructionsDraft(snapshot.advanced.voiceInstructions);
      setProvider(snapshot.advanced.keyProvider);
      setError(null);
    } catch (error) {
      if (alive.current && request === sequence.current && account === epoch.current)
        setError(settingsErrorMessage(error, "Couldn’t load settings. Please try again."));
    }
  }, [bridge]);
  useEffect(() => {
    alive.current = true;
    void Promise.resolve().then(load);
    return () => {
      alive.current = false;
      epoch.current++;
      sequence.current++;
      inFlight.current = null;
      pendingInstructions.current = null;
      instructionsJob.current = null;
    };
  }, [load]);
  // Source app.tsx 1257/8885: a refused shortcut is shown by its own sentence under the Open Clips row
  // (and the dictation row), not as the page's error banner.
  const [shortcutRegistrationError, setShortcutRegistrationError] = useState<string | null>(null);
  const perform = useCallback(
    async (payload: SettingsOperation) => {
      if (inFlight.current) throw new SettingsRequestError("operation_failed");
      const operation = {};
      const account = epoch.current;
      inFlight.current = operation;
      sequence.current++;
      const current = () => alive.current && epoch.current === account;
      setPending(true);
      setError(null);
      let committed = false;
      try {
        await invoke(bridge, payload);
        committed = true;
        if (payload.operation === "preference.set" && shortcutKeys.has(String(payload.key)))
          setShortcutRegistrationError(null);
        const request = ++sequence.current;
        const next = await invoke<SettingsSnapshot>(bridge, { operation: "snapshot" });
        if (current() && request === sequence.current) setState(next);
      } catch (error) {
        const message = committed
          ? "The change may have been saved, but settings could not be refreshed. Reload to check."
          : settingsErrorMessage(error, "That didn’t work. Please try again.");
        const shortcutSave =
          payload.operation === "preference.set" && shortcutKeys.has(String(payload.key));
        if (current()) {
          if (shortcutSave) setShortcutRegistrationError(message);
          else setError(message);
        }
        throw error instanceof SettingsRequestError ? error : new Error(message);
      } finally {
        if (inFlight.current === operation) {
          inFlight.current = null;
          if (current()) setPending(false);
        }
      }
    },
    [bridge],
  );
  const flushInstructions = useCallback(async () => {
    if (instructionsJob.current || inFlight.current || pendingInstructions.current === null) return;
    const job = {};
    const account = epoch.current;
    instructionsJob.current = job;
    try {
      while (alive.current && account === epoch.current && pendingInstructions.current !== null) {
        const value = pendingInstructions.current;
        pendingInstructions.current = null;
        try {
          await perform({ operation: "preference.set", key: "voiceInstructions", value });
        } catch {
          if (account === epoch.current) pendingInstructions.current = null;
          break;
        }
      }
    } finally {
      if (instructionsJob.current === job) instructionsJob.current = null;
    }
  }, []);
  useEffect(() => {
    if (!pending) void Promise.resolve().then(flushInstructions);
  }, [pending, flushInstructions]);
  const run = (payload: SettingsOperation) => {
    void perform(payload).catch(() => {});
  };
  const pref = (key: PreferenceKey, value: string | boolean) =>
    perform({ operation: "preference.set", key, value });
  const shortcutPref = (key: PreferenceKey, value: string) => pref(key, value).catch(() => {});
  const feature = (patch: Record<string, unknown>) =>
    perform({ operation: "feature.patch", patch });
  const cmd = (
    command: Extract<SettingsOperation, { operation: "native" }>["command"],
    payload?: unknown,
  ) =>
    perform(
      payload === undefined
        ? { operation: "native", command }
        : { operation: "native", command, payload },
    );
  const viewError = error ? (
    <div className="error-banner" role="alert">
      {error}{" "}
      <button type="button" onClick={() => void load()}>
        Retry
      </button>
    </div>
  ) : null;
  if (!state) return <div className="app">{viewError ?? <p role="status">Loading…</p>}</div>;
  const snapshot = state;
  // Source app.tsx:7772-7783 resets a tab its settingsTabIsAvailable omits (the current Clips
  // app omits "labs") to General. Derive that here so the nav highlight and the pane agree.
  const activeSettingsTab: SettingsTab = settingsTabAvailable(tab, {
    meetingsEnabled: snapshot.meetingsEnabled,
    dictationEnabled: snapshot.dictationEnabled,
  })
    ? tab
    : "general";
  const general = snapshot.general,
    r = snapshot.recording,
    a = snapshot.advanced,
    d = snapshot.dictation,
    w = snapshot.rewind;
  // Source app.tsx:7736-7766: the same updater status also drives the General tab's Updates row.
  const updateRow = updateRowCopy(updateStore.status, updateStore.supported, general.update.label);
  const checkForUpdate = () => {
    void bridge.updates?.check().catch(() => {});
  };
  const installUpdate = () => {
    void bridge.updates?.install(updateRow.version ?? undefined).catch(() => {});
  };
  function renderTab(selected: Exclude<SettingsTab, "general">): ReactNode {
    if (selected === "recording")
      return (
        <RecordingSettings
          {...r}
          captureControlsLocked={r.captureControlsLocked || pending}
          onVoiceCleanupChange={(value) => {
            void feature({ voiceCleanupEnabled: value }).catch(() => {});
          }}
          onCameraCutoutChange={(value) => {
            void pref("cameraCutout", value).catch(() => {});
          }}
          onRecordShortcutChange={(value) => shortcutPref("recordShortcut", value)}
          onCancelShortcutChange={(value) => shortcutPref("cancelShortcut", value)}
          onPauseShortcutChange={(value) => shortcutPref("pauseShortcut", value)}
          onLocalRecordingModeChange={(value) => {
            void feature({ localRecordingMode: value }).catch(() => {});
          }}
        />
      );
    if (selected === "dictation")
      return (
        <DictationSettings
          {...d}
          onEnabledChange={(value) => {
            void feature({ voiceEnabled: value }).catch(() => {});
          }}
          onShortcutChange={(value) => {
            void pref("voiceShortcut", value).catch(() => {});
          }}
          onCustomShortcutChange={(value) => shortcutPref("voiceCustomShortcut", value)}
          shortcutRegistrationError={shortcutRegistrationError}
          onModeChange={(value) => {
            void pref("voiceMode", value).catch(() => {});
          }}
          onGrantInputMonitoring={() =>
            run({ operation: "permission.open", key: "input-monitoring" })
          }
        />
      );
    if (selected === "meetings") {
      const meetings = snapshot.meetings ?? {
        enabled: snapshot.meetingsEnabled,
        transcriptionMode: "ask" as const,
        notificationsEnabled: true,
      };
      return (
        <MeetingsSettings
          enabled={meetings.enabled}
          transcriptionMode={meetings.transcriptionMode}
          notificationsEnabled={meetings.notificationsEnabled}
          disabled={pending}
          onEnabledChange={(value) => {
            void feature({ meetingsEnabled: value }).catch(() => {});
          }}
          onTranscriptionModeChange={(mode: MeetingTranscriptionMode) => {
            void feature({ meetingTranscriptionMode: mode }).catch(() => {});
          }}
          onNotificationsChange={(value) => {
            void feature({ showMeetingWidgetEnabled: value }).catch(() => {});
          }}
        />
      );
    }
    if (selected === "labs")
      return (
        <LabsSettings
          signedIn={snapshot.labs.signedIn}
          labs={snapshot.labs.values}
          error={snapshot.labs.error}
          onLabEnabledChange={(key, enabled) => run({ operation: "labs.set", key, enabled })}
        />
      );
    if (selected === "rewind")
      return w ? (
        <RewindSettings
          {...w}
          screenMemoryConfigBusy={w.screenMemoryConfigBusy || pending}
          onConfigChange={(patch) => feature({ screenMemory: patch })}
          chooseExcludedApplications={() => cmd("choose_rewind_excluded_apps")}
          removeExcludedApplications={(bundleIds) =>
            run({ operation: "rewind.excluded.remove", bundleIds })
          }
          onOpenRewindDocs={() => run({ operation: "rewind.docs" })}
          onCopyRewindAgentPrompt={() => run({ operation: "rewind.prompt.copy" })}
          installRewindAgentConnection={(client) =>
            cmd("screen_memory_install_agent_connection", { client })
          }
          onOpenMemory={() => run({ operation: "rewind.open" })}
          exportScreenMemoryRecent={() => cmd("screen_memory_export_recent", { minutes: 5 })}
          openScreenMemoryFolder={() => {
            void cmd("screen_memory_open_folder").catch(() => {});
          }}
          clearScreenMemory={() => cmd("screen_memory_delete_all")}
          formatEventTime={(value) =>
            w.rewindEgressEvents.find((event) => event.occurredAt === value)?.displayTime ?? ""
          }
        />
      ) : (
        <p role="status">Rewind settings are unavailable.</p>
      );
    if (selected === "advanced")
      return (
        <AdvancedSettings
          {...a}
          keyProvider={provider ?? a.keyProvider}
          builderConnectControl={
            <SettingsActionButton
              onClick={() => run({ operation: "provider.connect" })}
              disabled={a.builderConnecting || pending}
            >
              {a.builderConnecting ? "Setting up…" : "Use Builder.io"}
            </SettingsActionButton>
          }
          onConnect={(url) => perform({ operation: "origin.request", url })}
          onTranscriptionModeChange={(mode) => {
            const mapped =
              mode === "native"
                ? a.isMac
                  ? "macos-native"
                  : "browser"
                : mode === "builder"
                  ? "builder-gemini"
                  : mode === "byok"
                    ? (provider ?? a.keyProvider)
                    : mode;
            void pref("voiceProvider", mapped).catch(() => {});
          }}
          onKeyProviderChange={(value) => {
            void pref("voiceProvider", value).then(
              () => setProvider(value),
              () => {},
            );
          }}
          onSaveKey={(key, value) => perform({ operation: "provider.key", provider: key, value })}
          voiceInstructions={instructionsDraft ?? a.voiceInstructions}
          onVoiceInstructionsChange={(value) => {
            setInstructionsDraft(value);
            pendingInstructions.current = value;
            void flushInstructions();
          }}
          onWhisperEnabledChange={(value) => {
            void feature({ whisperModelEnabled: value }).catch(() => {});
          }}
          onWhisperModelChange={(value) => {
            void feature({ whisperModelId: value }).catch(() => {});
          }}
          onWhisperDownload={() => {
            void cmd("whisper_model_download").catch(() => {});
          }}
          onWhisperDelete={(modelId) => {
            void cmd("whisper_model_delete", { modelId }).catch(() => {});
          }}
          onRegionGuidesEnabledChange={(enabled) => {
            void feature({ regionGuides: { enabled } }).catch(() => {});
          }}
          onRegionGuidesAlwaysVisibleChange={(alwaysVisible) => {
            void feature({ regionGuides: { alwaysVisible } }).catch(() => {});
          }}
          onEditRegionGuides={() => {
            void cmd("show_region_guide_editor").catch(() => {});
          }}
          onClearRegionGuides={() => {
            void feature({
              regionGuides: { enabled: false, rects: [], alwaysVisible: false },
            }).catch(() => {});
          }}
          onShowInScreenCaptureChange={(value) => {
            void feature({ showInScreenCapture: value }).catch(() => {});
          }}
          onPopoverShortcutChange={(value) => shortcutPref("popoverShortcut", value)}
          shortcutRegistrationError={shortcutRegistrationError}
          onOpenDraftsFolder={() => run({ operation: "drafts.open" })}
          onOpenLogs={() => run({ operation: "logs.open" })}
          onSignOut={() => {
            void invoke(bridge, { operation: "auth.signout" }).then(onSignedOut, () =>
              setError("Couldn’t sign out. Please try again."),
            );
          }}
        />
      );
    return <p role="status">This settings section is unavailable.</p>;
  }
  return (
    <div className="app app-settings">
      {viewError}
      <Settings
        tab={activeSettingsTab}
        onTabChange={setTab}
        onBack={onBack}
        meetingsEnabled={snapshot.meetingsEnabled}
        dictationEnabled={snapshot.dictationEnabled}
        launchAtLogin={general.launchAtLogin}
        onLaunchAtLoginChange={(enabled) => run({ operation: "login.set", enabled })}
        hideWhenInactive={general.hideWhenInactive}
        onHideWhenInactiveChange={(value) => {
          void pref("hideWhenInactive", value).catch(() => {});
        }}
        canOpenPrivacySettings={general.canOpenPrivacySettings}
        accessRows={general.accessRows.map((row) => ({
          ...row,
          onGrant: () => run({ operation: "permission.open", key: row.key }),
        }))}
        update={{
          label: updateRow.label,
          description: updateRow.description,
          control: updateRow.action ? (
            <SettingsActionButton
              emphasis={updateButtonEmphasis(updateRow.action)}
              disabled={pending}
              onClick={updateRow.action === "install" ? installUpdate : checkForUpdate}
            >
              {updateButtonLabel(updateRow.action)}
            </SettingsActionButton>
          ) : updateRow.busy ? (
            // Source renderUpdateControl: a checking/downloading row shows the spinner, no button.
            <IconRefresh
              size={15}
              stroke={1.9}
              className="update-spinner text-muted-foreground"
              aria-hidden="true"
            />
          ) : null,
          ...(updateRow.error ? { error: updateRow.error } : {}),
        }}
        renderTab={renderTab}
      />
    </div>
  );
}
