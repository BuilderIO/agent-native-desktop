// oxlint-disable effecttsgo/global-timers -- Poll TCC only while the recorder permission banner is up.
import { SettingsRoot } from "./settings/SettingsRoot.tsx";
import { SignInRoot } from "./settings/SignInRoot.tsx";
import { Bubble } from "./overlays/bubble.tsx";
import { RecoveryRoot } from "./RecoveryRoot.tsx";
import { OverlayRoot, type RecorderOverlayMode } from "./OverlayRoot.tsx";
import { useState, useLayoutEffect, useRef, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { SourceRow, type CaptureSource } from "./components/SourceRow.tsx";
import { MediaDeviceRow } from "./components/MediaDeviceRow.tsx";
import { Header, type CaptureMode } from "./components/Header.tsx";
import { BottomButton } from "./components/BottomButton.tsx";
import { BottomHint } from "./components/BottomHint.tsx";
import { LocalRecordingModeBanner } from "./components/LocalRecordingModeBanner.tsx";
import { StorageConnectionBanner } from "./components/StorageConnectionBanner.tsx";
import { PermissionRecoveryBanner } from "./components/PermissionRecoveryBanner.tsx";
import { RetryErrorBanner } from "./components/RetryErrorBanner.tsx";
import { SessionExpiredBanner } from "./components/SessionExpiredBanner.tsx";
import { ServerUnavailableBanner } from "./components/ServerUnavailableBanner.tsx";
import { UpdateBanner } from "./components/UpdateBanner.tsx";
import {
  loadCaptureSetup,
  normalizeCaptureSource,
  saveCaptureSetup,
} from "./lib/capture-preferences.ts";
import { UpdateRestartBanner } from "./components/UpdateRestartBanner.tsx";
import {
  desktopUpdateRestartMessage,
  isPermissionFailure,
  isScreenOnlyPermissionFailure,
  desktopRecorderError,
  recordingPermissionPanes,
} from "./lib/recorder-error.ts";
import {
  recorderFinalizing,
  recorderReadinessPending,
  recorderRecordingInFlight,
  recorderStartLabel,
  recorderStartPending,
} from "./lib/recorder-copy.ts";
import {
  permissionStatusForPane,
  readPermissionStatuses,
  requestOrOpenPermission,
  type MacosPrivacyPane,
} from "./lib/permission-status.ts";
import {
  screenAllowedButBlocked,
  screenAllowedButBlockedMessage,
} from "./lib/permission-banner.ts";
import {
  getPopoverAutoSizeOptions,
  POPOVER_RESIZE_SETTLE_MS,
  shouldResizePopover,
} from "./lib/popover-sizing.ts";
import { retryTarget } from "./lib/retry-action.ts";
import { MicOffConfirmation } from "./components/MicOffConfirmation.tsx";
import {
  bridge,
  change,
  click,
  element,
  installController,
  refreshHostState,
  useRecorder,
} from "./controller.ts";
import "./tailwind.css";
import "./adapter.css";

function devices(kind: MediaDeviceKind, items: { id: string; label: string }[]): MediaDeviceInfo[] {
  return items.map(({ id, label }) => ({
    deviceId: id,
    groupId: "",
    kind,
    label,
    toJSON: () => ({ deviceId: id, kind, label }),
  }));
}
function Recorder({ recoveryEntry }: { recoveryEntry: React.ReactNode }) {
  const state = useRecorder();
  const lastPermissionPane = useRef<MacosPrivacyPane>("screen");
  // Source app.tsx:1087-1100: the popover reopens with the mode and camera state you last used, and a
  // fresh profile starts on screen + camera. The port always reopened on screen-only.
  const [restoredSetup] = useState(() => loadCaptureSetup(window.localStorage));
  const [captureMode, setCaptureState] = useState<CaptureMode>(restoredSetup.mode);
  // Source app.tsx:3758 saves the source too, so the region/window a person picked survives a reopen.
  const savedSource = () =>
    normalizeCaptureSource(
      state.capture === "region" ? "region" : state.capture === "window" ? "window" : "full-screen",
    );
  const setCaptureMode = (mode: CaptureMode) => {
    setCaptureState(mode);
    saveCaptureSetup(window.localStorage, {
      cameraOn: mode !== "screen",
      micOn: state.mic,
      mode,
      source: savedSource(),
      systemAudio,
    });
  };
  const [systemAudio, setSystemAudio] = useState(restoredSetup.systemAudio);
  const [screenAccess, setScreenAccess] = useState<{
    error: string;
    granted: boolean | null;
  } | null>(null);
  // Re-read host-owned state and restore torn-down camera/mic previews each time the popover reopens.
  useEffect(
    () =>
      bridge().onCommand?.((command) => {
        if (command === "refreshState") {
          refreshHostState(false);
          const phase =
            element("popover").getAttribute("data-recorder-phase") ||
            element("start").getAttribute("data-recorder-phase") ||
            "idle";
          if (phase !== "idle") return;
          const setup = loadCaptureSetup(window.localStorage);
          setCaptureState(setup.mode);
          setSystemAudio(setup.systemAudio);
          const targetMode =
            setup.mode === "camera"
              ? "camera"
              : setup.source === "full-screen"
                ? "screen"
                : setup.source;
          if (element<HTMLSelectElement>("mode").value !== targetMode) change("mode", targetMode);
          if (setup.cameraOn && setup.mode !== "screen") {
            const cameraButton = element("camera");
            if (
              cameraButton.getAttribute("aria-pressed") !== "true" &&
              cameraButton.getAttribute("data-pending") !== "true"
            )
              click("camera");
          }
          if (setup.micOn) {
            const micButton = element("mic");
            if (
              micButton.getAttribute("aria-pressed") !== "true" &&
              micButton.getAttribute("data-pending") !== "true"
            )
              click("mic");
          }
          return;
        }
        if (command === "camera-off") {
          setCaptureState("screen");
          const current = loadCaptureSetup(window.localStorage);
          saveCaptureSetup(window.localStorage, {
            ...current,
            cameraOn: false,
            mode: "screen",
          });
        }
      }) ?? (() => {}),
    [],
  );
  const appRef = useRef<HTMLDivElement>(null);
  // The host creates this window hidden and shows it afterwards, so visibility has to be tracked as state: reading
  // `document.visibilityState` during render would leave auto-size disabled for ever when the page mounted hidden.
  const [popoverVisible, setPopoverVisible] = useState(
    () => typeof document === "undefined" || document.visibilityState === "visible",
  );
  useEffect(() => {
    const onVisibility = () => setPopoverVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);
  // Source app.tsx usePopoverAutoSize (987-1030) + lib/popover-sizing.ts: the recorder view sizes to 320 and stops asking
  // for a resize while the popover is hidden or a start is pending, where the host would move a window nobody is looking at.
  const popoverAutoSize = getPopoverAutoSizeOptions(
    "recorder",
    popoverVisible,
    recorderStartPending(state.phase),
  );
  useLayoutEffect(() => {
    const node = appRef.current;
    if (!node || popoverAutoSize.disabled) return;
    const content = node.querySelector(".recorder-home-content");
    let frame = 0;
    let settle = 0;
    let last = { height: 0, width: 0 };
    const push = () => {
      frame = 0;
      const rect = node.getBoundingClientRect();
      const overflow = content ? Math.max(0, content.scrollHeight - content.clientHeight) : 0;
      const next = { height: Math.ceil(rect.height + overflow), width: Math.ceil(rect.width) };
      if (!shouldResizePopover(next, last)) return;
      last = next;
      void bridge()
        .request("resize", { height: next.height, width: popoverAutoSize.width })
        .catch(() => {});
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(push);
      window.clearTimeout(settle);
      settle = window.setTimeout(push, POPOVER_RESIZE_SETTLE_MS);
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(node);
    if (content) observer.observe(content);
    schedule();
    return () => {
      observer.disconnect();
      window.cancelAnimationFrame(frame);
      window.clearTimeout(settle);
    };
  }, [popoverAutoSize.disabled, popoverAutoSize.width]);
  // Source app.tsx:3084-3095: Escape dismisses the popover when nothing else is open.
  // The HTML popover (RecorderPage.ts:686) already does this; the React build needs the
  // same listener so the account menu and the popover close on Escape either way.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector('[role="menu"], [role="alertdialog"]')) return;
      if (state.phase !== "idle") return;
      click("close");
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [state.phase]);
  // Source lib/recording-title.ts: the title input opens with the foreground window's name, and a title the
  // person typed is never overwritten. A null answer (no accessibility access, no foreground window) leaves
  // the page's own default in place.
  const titleTouched = useRef(false);
  useEffect(() => {
    const input = element<HTMLInputElement>("title");
    if (!input) return;
    const touched = () => {
      titleTouched.current = true;
    };
    input.addEventListener("input", touched);
    return () => input.removeEventListener("input", touched);
  }, []);
  useEffect(() => {
    let cancelled = false;
    void bridge()
      .request("suggestedTitle", { mode: captureMode, source: savedSource() })
      .then((suggested) => {
        if (cancelled || !suggested || typeof suggested !== "object") return;
        const { title, titleSource, sourceAppName, sourceWindowTitle } = suggested as {
          title?: unknown;
          titleSource?: unknown;
          sourceAppName?: unknown;
          sourceWindowTitle?: unknown;
        };
        if (typeof title !== "string" || !title.trim()) return;
        const input = element<HTMLInputElement>("title");
        if (!input) return;
        // The engine reads these off the input when it builds the create-recording request, and they describe the
        // suggestion itself, so they are recorded even when the person typed their own title.
        const dataset = input.dataset as Record<string, string | undefined>;
        if (typeof titleSource === "string") dataset.titleSource = titleSource;
        if (typeof sourceAppName === "string") dataset.sourceAppName = sourceAppName;
        if (typeof sourceWindowTitle === "string") dataset.sourceWindowTitle = sourceWindowTitle;
        if (!titleTouched.current) input.value = title;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // One request per recorder window; the mode/source at open are what the source uses to name the clip.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, []);

  const chooseMode = (mode: CaptureMode) => {
    setCaptureMode(mode);
    change("mode", mode === "camera" ? "camera" : "screen");
    const cameraActiveOrPending =
      state.camera || element("camera").getAttribute("data-pending") === "true";
    if (cameraActiveOrPending !== (mode !== "screen")) click("camera");
  };
  // The hidden checkbox is what the recorder reads at start, and the page markup ships it checked, so it is
  // synced from state on mount and on every change - that is what makes a stored "off" take effect.
  useEffect(() => {
    element<HTMLInputElement>("system-audio").checked = captureMode !== "camera" && systemAudio;
  }, [captureMode, systemAudio]);
  // A restored camera mode has to reach the engine too (the source seeds the mode and cameraOn together).
  // The ref keeps this to one pass, so it needs no state and no effect churn.
  const restoredSetupApplied = useRef(false);
  useEffect(() => {
    if (restoredSetupApplied.current || state.phase !== "idle") return;
    restoredSetupApplied.current = true;
    if (restoredSetup.cameraOn && restoredSetup.mode !== "screen") {
      change("mode", restoredSetup.mode === "camera" ? "camera" : "screen");
      if (!state.camera) click("camera");
    }
    // Source app.tsx:1105 restores the saved source as well; a camera-only setup has no source row.
    if (restoredSetup.mode !== "camera" && restoredSetup.source !== "full-screen")
      change("mode", restoredSetup.source);
    // One pass on mount: the restore must not re-fire when the engine state changes (the ref guards repeats),
    // so the extra dependencies the rule sees here are deliberate.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [click, change, restoredSetup, state.camera, state.phase]);
  const source: CaptureSource =
    state.capture === "region" ? "region" : state.capture === "window" ? "window" : "full-screen";
  const request = (command: string) => {
    void bridge()
      .request(command)
      .catch(() => {
        element("error").textContent = "That didn’t work. Please try again.";
        element("error").hidden = false;
      });
  };
  const failure = desktopRecorderError(state.error);
  // Source app.tsx:5509-5555: the permission banner always renders for a capture-permission
  // message, and its pane buttons come from the capture config, not from the error text. A
  // camera-preview failure is the source's separate cameraError case (kind camera, pane camera).
  const permissionRecording = failure.kind === "recording" && isPermissionFailure(state.error);
  const bannerKind: "recording" | "speech" | "camera" =
    state.retry === "camera" && permissionRecording
      ? "camera"
      : failure.kind === "speech"
        ? "speech"
        : "recording";
  const bannerPanes: MacosPrivacyPane[] = permissionRecording
    ? state.retry === "camera"
      ? ["camera"]
      : isScreenOnlyPermissionFailure(state.error)
        ? ["screen"]
        : recordingPermissionPanes(captureMode, state.camera, state.mic)
    : failure.panes;
  const screenPaneBlocked = permissionRecording && bannerPanes.includes("screen");
  // The source's static pane list cannot tell "permission missing" from "allowed but blocked", so
  // read the host's real status. Poll while the banner is up (the host's own helper polls TCC too)
  // so granting in System Settings flips this banner to the relaunch step without another click.
  useEffect(() => {
    if (!screenPaneBlocked) return;
    let alive = true;
    const read = () => {
      void readPermissionStatuses().then((statuses) => {
        if (!alive) return;
        const granted = permissionStatusForPane("screen", statuses);
        setScreenAccess((previous) =>
          previous && previous.error === state.error && previous.granted === granted
            ? previous
            : { error: state.error, granted },
        );
      });
    };
    read();
    const timer = setInterval(read, 1000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [screenPaneBlocked, state.error]);
  const screenStatus =
    screenPaneBlocked && screenAccess?.error === state.error ? screenAccess.granted : null;
  const grantedButBlocked = screenAllowedButBlocked(permissionRecording, bannerPanes, screenStatus);
  const bannerMessage = grantedButBlocked ? screenAllowedButBlockedMessage : failure.message;
  // Source app.tsx:4473/5485: a hard capture-permission failure while an update is waiting for a
  // restart shows UpdateRestartBanner instead of the permission banner.
  const pendingUpdateVersion =
    state.update.state === "downloaded" ? state.update.version : undefined;
  const startPending = recorderStartPending(state.phase);
  const recordingInFlight = recorderRecordingInFlight(state.phase);
  const finalizing = recorderFinalizing(state.phase);
  // Source app.tsx 4857/4860: readiness blocks the start button and shows its shimmer.
  const readinessPending = recorderReadinessPending(state.localRecordingMode, state.authed);
  const startButtonLoading = (readinessPending || startPending) && !finalizing;
  const startLabel = recorderStartLabel(
    state.label,
    captureMode,
    state.phase,
    state.localRecordingMode,
  );
  const retryFailure = () => {
    // macOS already reports screen access allowed: retrying the capture is the only useful action.
    if (grantedButBlocked) {
      click("start");
      return;
    }
    const target = retryTarget({
      retry: state.retry,
      permissionRecording,
      failureKind: failure.kind,
      bannerPanes,
      lastPane: lastPermissionPane.current,
    });
    if (target.action === "open-permission") {
      openPermission(target.pane);
      return;
    }
    click(target.id);
  };
  // Source lib/updater.ts retryUpdateCheck / installAndRestart, over the recorder bridge.
  const retryUpdate = () => {
    void bridge()
      .updates?.check()
      .catch(() => {});
  };
  const installUpdate = (version?: string) => {
    void bridge()
      .updates?.install(version)
      .catch(() => {});
  };
  const openPermission = (pane: MacosPrivacyPane) => {
    lastPermissionPane.current = pane;
    // Source lib/permission-status.ts requestOrOpenPermission: on macOS the screen pane asks the
    // OS for access first and only opens System Settings when the request is denied or unavailable.
    void requestOrOpenPermission(pane, {
      onOpenSettings: (next) => {
        lastPermissionPane.current = next;
        void bridge()
          .request("openPermission", { pane: next })
          .catch(() => {
            element("error").setAttribute("data-retry", "settings");
            element("error").textContent = "System Settings could not open. Try again.";
            element("error").hidden = false;
          });
      },
      onRecheck: () => click("refresh"),
    });
  };
  return (
    <div className="app app-recorder" ref={appRef}>
      {state.confirm ? (
        <MicOffConfirmation
          onBack={() => click("mic-off-cancel")}
          onContinue={() => click("mic-off-confirm")}
        />
      ) : null}
      <div className="recorder-home-content">
        <Header mode={captureMode} onModeChange={chooseMode} />
        {/* Source app.tsx:5342: the update banner sits directly under the header. */}
        <UpdateBanner status={state.update} onRetry={retryUpdate} onInstall={installUpdate} />
        {state.localRecordingMode !== "off" ? (
          <LocalRecordingModeBanner
            mode={state.localRecordingMode === "separate" ? "separate" : "composed"}
          />
        ) : null}
        <div className="panel" inert={startPending}>
          {captureMode !== "camera" ? (
            <SourceRow
              value={state.capture === "window" && state.sourceId ? state.sourceId : source}
              onChange={(next) => {
                change("mode", next === "full-screen" ? "screen" : next);
                saveCaptureSetup(window.localStorage, {
                  cameraOn: captureMode !== "screen",
                  micOn: state.mic,
                  mode: captureMode,
                  source: normalizeCaptureSource(next),
                  systemAudio,
                });
              }}
              includeRegion
              recentWindows={state.capture === "window" ? state.sources : []}
              onWindowSelect={(id) => {
                change("source", id);
                saveCaptureSetup(window.localStorage, {
                  cameraOn: captureMode !== "screen",
                  micOn: state.mic,
                  mode: captureMode,
                  source: "window",
                  systemAudio,
                });
              }}
            />
          ) : null}
          <MediaDeviceRow
            kind="camera"
            devices={devices("videoinput", state.cameras)}
            selectedId={state.cameraId}
            onSelect={(id) => change("camera-device", id)}
            onRefresh={() => {
              if (!state.camera) click("camera");
              else change("camera-device", state.cameraId);
            }}
            on={state.camera}
            onToggle={() => {
              chooseMode(
                state.camera ? "screen" : captureMode === "camera" ? "camera" : "screen-camera",
              );
            }}
          />
          <MediaDeviceRow
            kind="mic"
            devices={devices("audioinput", state.mics)}
            selectedId={state.micId}
            onSelect={(id) => change("mic-device", id)}
            onRefresh={() => {
              if (!state.mic) click("mic");
              else change("mic-device", state.micId);
            }}
            on={state.mic}
            onToggle={() => {
              saveCaptureSetup(window.localStorage, {
                cameraOn: captureMode !== "screen",
                micOn: !state.mic,
                mode: captureMode,
                source: savedSource(),
                systemAudio,
              });
              click("mic");
            }}
            systemAudio={captureMode !== "camera" && systemAudio}
            onSystemAudioToggle={(enabled) => {
              if (enabled && captureMode === "camera") chooseMode("screen-camera");
              setSystemAudio(enabled);
              element<HTMLInputElement>("system-audio").checked = enabled;
              saveCaptureSetup(window.localStorage, {
                cameraOn: captureMode !== "screen",
                micOn: state.mic,
                mode: captureMode,
                source: savedSource(),
                systemAudio: enabled,
              });
            }}
            meterActive={!recordingInFlight}
          />
        </div>
        <button
          data-recovery-focus-fallback
          className={startButtonLoading ? "primary start start-loading" : "primary start"}
          disabled={state.disabled || finalizing || readinessPending || startPending}
          aria-busy={state.disabled || finalizing || readinessPending || startPending}
          aria-label={finalizing || readinessPending ? startLabel : undefined}
          onClick={() => click("start")}
        >
          <span className="rec-dot" aria-hidden="true" />
          <span className="start-label">{startLabel}</span>
          {startButtonLoading ? (
            <span aria-hidden="true" className="start-loading-shimmer skeleton-shimmer" />
          ) : null}
        </button>
        {state.error && (!state.recovery || !state.recoveryRetained) ? (
          <>
            {failure.kind === "storage" ? (
              <StorageConnectionBanner onConnect={() => request("openStorageSetup")} />
            ) : failure.kind === "session-expired" ? (
              <SessionExpiredBanner onReconnect={() => request("reconnectSession")} />
            ) : failure.kind === "server-unavailable" ? (
              <ServerUnavailableBanner onRetry={() => click("start")} />
            ) : permissionRecording || failure.kind === "speech" ? (
              pendingUpdateVersion !== undefined && permissionRecording ? (
                <UpdateRestartBanner
                  message={desktopUpdateRestartMessage}
                  onRestart={() => installUpdate(pendingUpdateVersion)}
                />
              ) : (
                <PermissionRecoveryBanner
                  kind={bannerKind}
                  message={bannerMessage}
                  panes={bannerPanes}
                  grantAlreadyAllowed={grantedButBlocked}
                  onRetry={retryFailure}
                  onOpenPermission={openPermission}
                  onRelaunch={() => request("relaunchRecorderApp")}
                />
              )
            ) : (
              <RetryErrorBanner
                message={failure.message}
                onRetry={retryFailure}
                retryLabel="Try again"
              />
            )}
          </>
        ) : null}
        {/* Source app.tsx:5537-5542: the standalone storage banner is the LAST child of the scrollable content region
            (it ends at 5555), not a sibling of it - so it scrolls with the rows and sits above the bottom bar. */}
        {!state.error && state.authed && state.storageMissing ? (
          <StorageConnectionBanner onConnect={() => request("openStorageSetup")} />
        ) : null}
      </div>
      {recoveryEntry}
      <div className="bottom-row">
        {state.voiceDictationEnabled ? (
          <BottomHint label="Dictate" shortcut={state.voiceShortcutLabel} />
        ) : null}
        <BottomButton icon="library" label="Library" external onClick={() => request("library")} />
        <BottomButton icon="settings" label="Settings" onClick={() => request("settings")} />
      </div>
    </div>
  );
}
const route = location.hash.slice(1).split("?")[0];
if (route === "popover") {
  document.documentElement.dataset.clipsRoute = "popover";
  document.body.dataset.clipsRoute = "popover";
  installController();
  createRoot(element("recorder-root")).render(
    <RecoveryRoot>{(entry) => <Recorder recoveryEntry={entry} />}</RecoveryRoot>,
  );
} else if (route === "settings" || route === "sign-in") {
  document.documentElement.dataset.clipsRoute = route;
  document.body.dataset.clipsRoute = route;
  const navigate = (destination: string) => {
    void bridge()
      .request("settingsNavigate", { destination })
      .catch(() => {});
  };
  // These windows are frameless, so Escape is their close button.
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (
      document.querySelector(
        '[role="menu"], [role="dialog"], [role="alertdialog"], [role="listbox"]',
      )
    )
      return;
    navigate("close");
  });
  createRoot(element("recorder-root")).render(
    route === "settings" ? (
      <SettingsRoot
        initialTab={
          new URLSearchParams(location.hash.split("?")[1]).get("tab") === "advanced"
            ? "advanced"
            : "general"
        }
        onBack={() => navigate("popover")}
        onSignedOut={() => navigate("sign-in")}
      />
    ) : (
      <SignInRoot
        onSignedIn={() => navigate("popover")}
        onChangeServer={() => navigate("settings-server")}
      />
    ),
  );
} else if (route === "bubble") {
  document.documentElement.dataset.clipsRoute = "bubble";
  document.body.dataset.clipsRoute = "bubble";
  createRoot(element("recorder-root")).render(<Bubble />);
} else if (
  ["controls", "countdown", "region", "guides", "border", "preparing", "guides-editor"].includes(
    route || "",
  )
) {
  const routeNames: Record<string, string> = {
    controls: "toolbar",
    preparing: "preparing",
    region: "region-capture-selector",
    guides: "region-guides",
    border: "region-record-border",
    "guides-editor": "region-guides-editor",
  };
  document.documentElement.dataset.clipsRoute = routeNames[route!] || route!;
  document.body.dataset.clipsRoute = routeNames[route!] || route!;
  createRoot(element("recorder-root")).render(<OverlayRoot mode={route as RecorderOverlayMode} />);
}
