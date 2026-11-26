import { T, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { DesktopVoiceResult } from "@t3tools/contracts";
import { DesktopVoiceSetupEventSchema } from "@t3tools/contracts";
import { Button } from "../../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../../ui/dialog";
import { SettingsRow } from "../settingsLayout";
import { useStableCallback } from "../../../hooks/useStableCallback";
import {
  VoiceSettings,
  VoiceOnboarding,
  VoiceOnboardingController,
  createVoiceSetupClient,
} from "@agent-native/shell/voice";

const decodeVoiceSetupEvent = Schema.decodeUnknownOption(DesktopVoiceSetupEventSchema);

/**
 * Per-app native settings for Voice (dictation, launch at login, guided setup). Self-contained so
 * the same surface renders both in Desktop Settings and in the Voice app's own settings, per the
 * per-app settings placement decision (orchestrator 11/4 06:50).
 */
export function VoiceNativeSettings() {
  const gt = useGT();
  const api = window.desktopBridge?.native;
  const [voice, setVoice] = useState<DesktopVoiceResult | null>(null);
  const [voiceUpdating, setVoiceUpdating] = useState(false);
  const [voiceTogglePending, setVoiceTogglePending] = useState(false);
  const voiceMutationPending = useRef(false);
  const voiceReadGeneration = useRef(0);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [setupClient] = useState(() =>
    typeof api?.voiceSetup === "function" && typeof api.onVoiceSetupEvent === "function"
      ? createVoiceSetupClient({
          ...api,
          onVoiceSetupEvent: (listener) =>
            api.onVoiceSetupEvent((event) => {
              const decoded = decodeVoiceSetupEvent(event);
              if (Option.isSome(decoded)) listener(decoded.value);
            }),
        })
      : null,
  );
  const [setupController, setSetupController] = useState<VoiceOnboardingController | null>(null);
  const [setupAppBundlePath, setSetupAppBundlePath] = useState<string | undefined>();
  const [setupPending, setSetupPending] = useState(false);
  const setupGeneration = useRef(0);
  const setupOpening = useRef(false);
  const autoSetupStarted = useRef(false);
  const [microphones, setMicrophones] = useState<readonly { id: string; name: string }[]>([]);
  const openVoiceSetup = useStableCallback(async () => {
    if (!setupClient || setupOpening.current) return;
    const generation = ++setupGeneration.current;
    setupOpening.current = true;
    setSetupPending(true);
    setVoiceError(null);
    try {
      const result = await setupClient.open();
      if (generation === setupGeneration.current) {
        setSetupAppBundlePath(result.appBundlePath);
        setSetupController(
          new VoiceOnboardingController(setupClient.host, undefined, result.progress),
        );
      }
    } catch (failure) {
      if (generation === setupGeneration.current)
        setVoiceError(
          failure instanceof Error ? failure.message : gt("Voice setup could not open."),
        );
    }
    if (generation === setupGeneration.current) {
      setupOpening.current = false;
      setSetupPending(false);
    }
  });
  const closeVoiceSetup = () => {
    setupController?.disconnect();
    setupGeneration.current++;
    setupOpening.current = false;
    setSetupPending(false);
    setSetupController(null);
    setSetupAppBundlePath(undefined);
    void setupClient
      ?.close()
      .catch(() => setVoiceError(gt("Voice setup cleanup could not be confirmed.")));
  };
  const setVoiceEnabled = useStableCallback(async (enabled: boolean) => {
    if (!api?.setVoiceEnabled || voiceMutationPending.current) return;
    voiceMutationPending.current = true;
    voiceReadGeneration.current++;
    setVoiceTogglePending(true);
    setVoiceError(null);
    try {
      const result = await api.setVoiceEnabled(enabled);
      if (result.status !== "ok") {
        setVoiceError(gt("Voice dictation is unavailable. Check your workspace sign-in."));
      } else {
        setVoice(result);
        if (result.setupRequired) await openVoiceSetup();
        else if (result.error) setVoiceError(result.error);
      }
    } catch {
      setVoiceError(gt("Could not update voice dictation. Try again."));
    }
    voiceReadGeneration.current++;
    voiceMutationPending.current = false;
    setVoiceTogglePending(false);
  });
  const refreshMicrophones = useStableCallback(async () => {
    if (!api?.voiceMicrophones) return;
    try {
      const result = await api.voiceMicrophones();
      if (result.status === "ok") setMicrophones(result.microphones);
    } catch {
      setMicrophones([]);
    }
  });
  const setLaunchAtLogin = useStableCallback(async (enabled: boolean) => {
    if (!api?.setLaunchAtLogin || voiceMutationPending.current) return;
    voiceMutationPending.current = true;
    voiceReadGeneration.current++;
    setVoiceError(null);
    try {
      const result = await api.setLaunchAtLogin(enabled);
      if (result.status === "ok") setVoice(result);
      else setVoiceError(gt("Could not change launch at login. Try again."));
    } catch {
      setVoiceError(gt("Could not change launch at login. Try again."));
    }
    voiceReadGeneration.current++;
    voiceMutationPending.current = false;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Releases the native setup owner when its settings surface unmounts.
  useEffect(
    () => () => {
      setupGeneration.current++;
      void setupClient?.close().catch(() => {});
    },
    [setupClient],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Opens the local native first-run owner only after authenticated settings report setup is required.
  useEffect(() => {
    if (voice?.status === "ok" && voice.setupRequired && setupClient && !autoSetupStarted.current) {
      autoSetupStarted.current = true;
      void openVoiceSetup();
    }
  }, [voice, setupClient, openVoiceSetup]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads the helper's microphone list for the settings chooser while Voice is available.
  useEffect(() => {
    if (voice?.status === "ok") void refreshMicrophones();
  }, [voice?.status, refreshMicrophones]);
  const voiceReading = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Polls the external authenticated native owner while settings is mounted.
  useEffect(() => {
    let active = true;
    const refreshVoice = () => {
      if (
        !api?.voicePreferences ||
        voiceUpdating ||
        voiceMutationPending.current ||
        voiceReading.current
      )
        return;
      const generation = voiceReadGeneration.current;
      voiceReading.current = true;
      void api
        .voicePreferences()
        .then((result) => {
          if (active && generation === voiceReadGeneration.current && !voiceMutationPending.current)
            setVoice(result);
        })
        .catch(() => {
          if (active && generation === voiceReadGeneration.current && !voiceMutationPending.current)
            setVoice({ status: "unavailable" });
        })
        .finally(() => {
          voiceReading.current = false;
        });
    };
    refreshVoice();
    const timer = window.setInterval(refreshVoice, 5000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [api, voiceUpdating]);

  return (
    <>
      {voice?.status === "ok" && (
        <SettingsRow
          title={gt("Voice dictation")}
          control={
            <Button
              size="xs"
              variant={voice.enabled ? "outline" : "default"}
              disabled={
                voiceTogglePending ||
                setupPending ||
                setupController !== null ||
                !api?.setVoiceEnabled
              }
              onClick={() => void setVoiceEnabled(!voice.enabled)}
            >
              {voiceTogglePending
                ? gt("Updating voice dictation")
                : voice.enabled
                  ? gt("Disable voice dictation")
                  : gt("Enable voice dictation")}
            </Button>
          }
        />
      )}
      {setupClient && (
        <div className="px-3 py-2 sm:px-4">
          <Button
            size="xs"
            variant="outline"
            disabled={setupPending || setupController !== null}
            onClick={() => {
              void openVoiceSetup();
            }}
          >
            {setupPending ? gt("Opening voice setup…") : gt("Run guided voice setup")}
          </Button>
        </div>
      )}
      <Dialog
        open={setupController !== null}
        onOpenChange={(open) => {
          if (!open) closeVoiceSetup();
        }}
      >
        <DialogPopup
          className="max-w-[1040px] overflow-auto"
          style={{ colorScheme: "light" }}
          showCloseButton={false}
          bottomStickOnMobile={false}
        >
          <div data-voice-setup-dialog>
            <DialogTitle className="sr-only">
              <T>Voice setup</T>
            </DialogTitle>
            {setupController && (
              <VoiceOnboarding
                controller={setupController}
                onClose={closeVoiceSetup}
                {...(setupAppBundlePath ? { appBundlePath: setupAppBundlePath } : {})}
              />
            )}
          </div>
        </DialogPopup>
      </Dialog>

      {voice?.status === "ok" ? (
        <fieldset
          disabled={voiceUpdating || setupPending || setupController !== null}
          className="px-3 py-2 sm:px-4"
        >
          <VoiceSettings
            preferences={{
              ...voice.preferences,
              dictionary: voice.preferences.dictionary.map(({ spoken, replacement, appId }) => ({
                spoken,
                replacement,
                ...(appId === undefined ? {} : { appId }),
              })),
            }}
            {...(voice.error ? { localError: voice.error } : {})}
            microphones={microphones}
            onRefreshMicrophones={() => void refreshMicrophones()}
            launchAtLogin={voice.launchAtLogin ?? false}
            onLaunchAtLoginChange={(enabled) => void setLaunchAtLogin(enabled)}
            onChange={(preferences) => {
              setVoiceUpdating(true);
              setVoiceError(null);
              void api
                ?.updateVoicePreferences(preferences)
                .then((result) => {
                  if (result.status === "ok") setVoice(result);
                  else
                    setVoiceError(
                      gt("Voice settings are unavailable. Check your workspace sign-in."),
                    );
                })
                .catch(() => setVoiceError(gt("Could not update voice settings.")))
                .finally(() => setVoiceUpdating(false));
            }}
          />
          <p role="status" className="mt-2 text-xs text-muted-foreground">
            {voice.state}
          </p>
        </fieldset>
      ) : (
        <p className="px-3 py-3 text-xs text-muted-foreground sm:px-4">
          {voice == null && api?.voicePreferences
            ? gt("Loading voice settings…")
            : gt("Sign in to a Voice workspace to change settings.")}
        </p>
      )}
      {voiceError && (
        <p role="alert" className="px-3 pb-3 text-xs text-destructive-foreground sm:px-4">
          {voiceError}
        </p>
      )}
    </>
  );
}
