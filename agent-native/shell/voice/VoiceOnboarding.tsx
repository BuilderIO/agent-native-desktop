import { useEffect, useId, useState, useSyncExternalStore, type ReactNode } from "react";
import { IconMicrophone, IconKeyboard, IconCheck, IconArrowRight } from "@tabler/icons-react";
import { VoiceOverlay } from "./VoiceOverlay";
import { VoicePracticeResult } from "./VoicePracticeResult";
import type {
  VoiceOnboardingController,
  VoiceSetupPermission,
  VoiceSetupShortcut,
} from "./onboarding";
import "./voice.css";

const shortcutLabels: Record<VoiceSetupShortcut, string> = {
  fn: "Fn",
  "control+space": "Control + Space",
  "option+space": "Option + Space",
};
const headings = {
  welcome: "Speak your next sentence.",
  microphone: "Allow Voice to use your microphone",
  accessibility: "Allow Voice to insert spoken words",
  shortcut: "Make it a habit.",
  practice: "Try your first dictation.",
  complete: "Your voice is ready.",
};
export function VoiceOnboarding({
  controller,
  onClose,
  personalization,
  appBundlePath,
}: {
  controller: VoiceOnboardingController;
  onClose(): void;
  appBundlePath?: string;
  /** Host-supplied VoiceSettings with actual preference reads and writes. */
  personalization?: ReactNode;
}) {
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  const id = useId();
  const [personalizing, setPersonalizing] = useState(false);
  const showPersonalization = personalizing && state.step === "complete" && !!personalization;
  useEffect(() => {
    controller.connect();
    const refresh = () => {
      void controller.refreshPermissions();
    };
    refresh();
    window.addEventListener("focus", refresh);
    const timer = window.setInterval(() => {
      if (["microphone", "accessibility"].includes(controller.getSnapshot().step)) refresh();
    }, 2000);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      controller.disconnect();
    };
  }, [controller]);
  const activeStage = showPersonalization
    ? 4
    : state.step === "welcome"
      ? 0
      : ["microphone", "accessibility"].includes(state.step)
        ? 1
        : state.step === "shortcut"
          ? 2
          : 3;
  const successMessages: Record<VoiceSetupPermission, string> = {
    microphone: "Voice can now use your microphone",
    accessibility: "Voice can now paste text anywhere",
    inputMonitoring: "Voice can now detect your shortcut",
  };
  const permission = (key: VoiceSetupPermission, label: string, explanation: string) => (
    <div className="voice-setup__permission">
      <div>
        <strong>{label}</strong>
        <p>{explanation}</p>
        <span role="status" aria-live="polite">
          {state.permissions[key] === "granted"
            ? successMessages[key]
            : state.permissions[key] === "unknown"
              ? "Permission status is not available. Check again."
              : state.permissions[key] === "unavailable"
                ? "Unavailable on this device"
                : "Not allowed. Select Allow to enable access in System Settings."}
        </span>
        {state.permissionWaiting === key && state.permissions[key] !== "unavailable" && (
          <p role="status" aria-live="polite">
            {key === "microphone"
              ? "Complete the macOS permission prompt or enable access in System Settings, then return here."
              : "Waiting for you in System Settings. Enable access, then return here."}
          </p>
        )}
      </div>
      {state.permissions[key] === "granted" ? (
        <IconCheck aria-label={`${label} allowed`} size={24} />
      ) : (
        <button
          type="button"
          disabled={state.busy || state.permissions[key] === "unavailable"}
          onClick={() => {
            void controller.requestPermission(key);
          }}
        >
          Allow {label.toLowerCase()}
        </button>
      )}
    </div>
  );
  const canContinue =
    state.step === "welcome" ||
    (state.step === "microphone" && state.permissions.microphone === "granted") ||
    (state.step === "accessibility" &&
      state.permissions.accessibility === "granted" &&
      state.permissions.inputMonitoring === "granted") ||
    (state.step === "shortcut" && state.shortcutTested && state.registered);
  return (
    <section
      className={`voice-setup ${state.step === "complete" && !showPersonalization ? "voice-setup--result" : ""}`}
      aria-label="Dictation setup"
    >
      <header className="voice-setup__steps">
        <span className="voice-setup__brand">
          <IconMicrophone size={20} aria-label="Voice" />
        </span>
        <ol aria-label="Dictation setup progress">
          {["Get started", "Permissions", "Set up", "Learn", "Personalize"].map(
            (label, position) => {
              return (
                <li
                  key={label}
                  aria-current={position === activeStage ? "step" : undefined}
                  data-complete={position < activeStage || undefined}
                >
                  <span>{label}</span>
                  <IconArrowRight size={14} aria-hidden="true" />
                </li>
              );
            },
          )}
        </ol>
        {/* Original progress tracker: 2px track (#eeebe3) with a brand-700 (#a26ec1) fill. */}
        <span className="voice-setup__progress" aria-hidden="true">
          <span style={{ width: `${((activeStage + 1) / 5) * 100}%` }} />
        </span>
      </header>
      <div className="voice-setup__main">
        <div className="voice-setup__top">
          {state.step === "complete" ? (
            <button
              type="button"
              onClick={() => {
                if (showPersonalization) setPersonalizing(false);
                else controller.back();
              }}
              disabled={state.busy}
            >
              ← Back
            </button>
          ) : (
            <span>Dictation setup · {activeStage + 1} of 5</span>
          )}
          {state.step !== "complete" && (
            <button type="button" onClick={onClose}>
              Set up later
            </button>
          )}
        </div>
        <div className="voice-setup__content">
          {state.step !== "complete" && <h1 id={`${id}-heading`}>{headings[state.step]}</h1>}
          {state.step === "welcome" && (
            <>
              <p>
                Turn a thought into text without reaching for the keyboard. Let’s set up your
                microphone, choose a shortcut, and write a sentence together.
              </p>
              <div className="voice-setup__demo">
                <IconMicrophone size={32} aria-hidden="true" />
                <p>“Let’s meet tomorrow to share our ideas.”</p>
                <span>Hold your shortcut to speak. Release to write.</span>
              </div>
              <p className="voice-setup__fine">
                Local mode keeps audio on this Mac. Cloud transcription and cleanup are separate
                choices in Voice settings.
              </p>
            </>
          )}
          {state.step === "microphone" && (
            <>
              <p>Voice will only access the mic when you are actively using it</p>
              {permission(
                "microphone",
                "Microphone",
                "Voice will play a sound and show an animation when the mic is active",
              )}
              <p className="voice-setup__fine">
                Return here after allowing access. We check the actual permission automatically.
              </p>
            </>
          )}
          {state.step === "accessibility" && (
            <>
              <p>This lets Voice put your spoken words in the right textbox</p>
              {permission(
                "accessibility",
                "Accessibility",
                "Voice uses this to gather context based on the application you're using, and to access your clipboard temporarily to paste text.",
              )}
              {permission(
                "inputMonitoring",
                "Input Monitoring",
                "Lets the desktop helper detect your shortcut, including Fn.",
              )}
              <p className="voice-setup__fine">
                Enable the isolated desktop app and its helper if macOS lists both. Screen Recording
                is not needed for dictation.
              </p>
            </>
          )}
          {["microphone", "accessibility"].includes(state.step) && appBundlePath && (
            <p className="voice-setup__bundle">
              Enable access for this app: <code>{appBundlePath}</code>. Enable its helper too if
              macOS lists both. A grant for another installed copy may not apply here.
            </p>
          )}
          {state.step === "shortcut" && (
            <>
              <p>
                Choose a shortcut, then hold and release it once. This checks the global shortcut,
                even outside this window.
              </p>
              <label className="voice-field" htmlFor={`${id}-shortcut`}>
                Hold-to-talk shortcut
                <select
                  id={`${id}-shortcut`}
                  value={state.shortcut}
                  disabled={state.busy}
                  onChange={(event) => {
                    void controller.chooseShortcut(event.target.value as VoiceSetupShortcut);
                  }}
                >
                  {Object.entries(shortcutLabels).map(([key, label]) => (
                    <option value={key} key={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                disabled={state.busy}
                onClick={() => {
                  void controller.chooseShortcut(state.shortcut);
                }}
              >
                {state.registered ? "Register again" : "Register shortcut"}
              </button>
              <div
                className={`voice-setup__key ${state.keyHeld ? "voice-setup__key--held" : ""}`}
                role="status"
              >
                <IconKeyboard size={28} aria-hidden="true" />
                <kbd>{shortcutLabels[state.shortcut]}</kbd>
                <span>
                  {state.shortcutTested
                    ? "Shortcut checked. You’re ready to try it."
                    : state.keyHeld
                      ? "Key detected. Now release it."
                      : state.registered
                        ? "Hold and release your shortcut."
                        : "Register your shortcut to test it."}
                </span>
              </div>
            </>
          )}
          {state.step === "practice" && (
            <>
              <p>
                Hold <kbd>{shortcutLabels[state.shortcut]}</kbd> and say a sentence. Release the key
                to see your words below.
              </p>
              <blockquote>
                Try saying: “A quick note: the next step is ready for review.”
              </blockquote>
              <label className="voice-field" htmlFor={`${id}-sample`}>
                Your first dictation
                <textarea
                  id={`${id}-sample`}
                  readOnly
                  value={state.transcript}
                  placeholder="Your dictated words will appear here…"
                  rows={5}
                />
              </label>
              <p className="voice-setup__fine">
                This practice stays in this window. It won’t paste into another app.
              </p>
              {state.phase !== "ready" && (
                <div className="voice-setup__floating">
                  <VoiceOverlay
                    phase={state.phase}
                    error={state.error}
                    onCancel={controller.cancel}
                  />
                </div>
              )}
              {state.transcript && (
                <p className="voice-setup__success" role="status">
                  <IconCheck size={18} aria-hidden="true" /> You wrote that with your voice.
                </p>
              )}
            </>
          )}
          {state.step === "complete" &&
            (showPersonalization ? (
              personalization
            ) : (
              <VoicePracticeResult wordsPerMinute={state.speakingWordsPerMinute} />
            ))}
          {state.preparing && (
            <div role="status" aria-live="polite">
              <p>
                {state.modelProgress?.state === "downloading"
                  ? "Downloading your speech model…"
                  : state.modelProgress?.state === "verifying"
                    ? "Verifying your speech model…"
                    : "Preparing your speech engine…"}
              </p>
              <progress
                aria-label="Speech model download"
                max={state.modelProgress?.totalBytes ?? 1}
                value={
                  state.modelProgress?.state === "downloading"
                    ? state.modelProgress.downloadedBytes
                    : undefined
                }
              />
              {state.modelProgress?.state === "downloading" && state.modelProgress.totalBytes && (
                <p>
                  {Math.floor(
                    (100 * (state.modelProgress.downloadedBytes ?? 0)) /
                      state.modelProgress.totalBytes,
                  )}
                  % downloaded
                </p>
              )}
              <p>Keep this window open, or choose Set up later to cancel.</p>
            </div>
          )}
          {state.error && (
            <p className="voice-error" role="alert">
              {state.error}
            </p>
          )}
        </div>
        <footer className="voice-setup__footer">
          {state.step !== "welcome" && state.step !== "complete" && (
            <button type="button" disabled={state.busy} onClick={controller.back}>
              Back
            </button>
          )}
          {["microphone", "accessibility"].includes(state.step) && (
            <button
              type="button"
              disabled={state.busy || state.checkingPermissions}
              onClick={() => {
                void controller.recheckPermissions();
              }}
            >
              {state.checkingPermissions ? "Checking permissions…" : "Check again"}
            </button>
          )}
          <button
            className="voice-setup__primary"
            type="button"
            disabled={
              state.busy ||
              (state.step === "practice"
                ? !state.transcript || (state.phase !== "ready" && state.phase !== "error")
                : state.step !== "complete" && !canContinue)
            }
            onClick={() => {
              if (state.step === "complete") {
                if (personalization && !showPersonalization) setPersonalizing(true);
                else onClose();
              } else if (state.step === "practice") {
                setPersonalizing(false);
                void controller.finish();
              } else void controller.next();
            }}
          >
            {state.preparing
              ? "Preparing speech…"
              : state.busy
                ? "Checking…"
                : state.step === "welcome"
                  ? "Set up dictation"
                  : state.step === "practice"
                    ? "Finish setup"
                    : state.step === "complete"
                      ? personalization && !showPersonalization
                        ? "Continue"
                        : "Start writing"
                      : "Continue"}
            <IconArrowRight size={18} aria-hidden="true" />
          </button>
        </footer>
      </div>
    </section>
  );
}
