import { useState, useLayoutEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { SourceRow, type CaptureSource } from "./components/SourceRow.tsx";
import { MediaDeviceRow } from "./components/MediaDeviceRow.tsx";
import { Header, type CaptureMode } from "./components/Header.tsx";
import { BottomButton } from "./components/BottomButton.tsx";
import { MicOffConfirmation } from "./components/MicOffConfirmation.tsx";
import { bridge, change, click, element, installController, useRecorder } from "./controller.ts";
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
function Recorder() {
  const state = useRecorder();
  const [captureMode, setCaptureMode] = useState<CaptureMode>("screen");
  const [systemAudio, setSystemAudio] = useState(true);
  const appRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = appRef.current;
    if (!node) return;
    const resize = () => {
      void bridge()
        .request("resize", { height: Math.ceil(node.getBoundingClientRect().height) })
        .catch(() => {});
    };
    const observer = new ResizeObserver(resize);
    observer.observe(node);
    resize();
    return () => observer.disconnect();
  }, []);
  const regionRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (regionRef.current) regionRef.current.append(element("region"));
  }, []);
  const chooseMode = (mode: CaptureMode) => {
    setCaptureMode(mode);
    element<HTMLInputElement>("system-audio").checked = mode !== "camera" && systemAudio;
    change("mode", mode === "camera" ? "camera" : "screen");
    if (state.camera !== (mode !== "screen")) click("camera");
  };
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
  return (
    <div className="app app-recorder" ref={appRef}>
      {state.confirm ? (
        <MicOffConfirmation
          onBack={() => click("mic-off-cancel")}
          onContinue={() => click("mic-off-confirm")}
        />
      ) : null}
      <div className="recorder-home-content">
        <Header mode={captureMode} onModeChange={chooseMode} disabled={state.disabled} />
        <div className="panel" inert={state.disabled}>
          {captureMode !== "camera" ? (
            <SourceRow
              value={state.capture === "window" && state.sourceId ? state.sourceId : source}
              onChange={(next) => change("mode", next === "full-screen" ? "screen" : next)}
              includeRegion
              recentWindows={state.capture === "window" ? state.sources : []}
              onWindowSelect={(id) => change("source", id)}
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
            onToggle={() => click("mic")}
            systemAudio={captureMode !== "camera" && systemAudio}
            onSystemAudioToggle={(enabled) => {
              if (enabled && captureMode === "camera") chooseMode("screen-camera");
              setSystemAudio(enabled);
              element<HTMLInputElement>("system-audio").checked = enabled;
            }}
            meterActive={!state.disabled}
          />
        </div>
        <div ref={regionRef} hidden={!state.region} />
        <button
          className="primary start"
          disabled={state.disabled}
          aria-busy={state.disabled}
          onClick={() => click("start")}
        >
          <span className="rec-dot" aria-hidden="true" />
          <span className="start-label">
            {state.label === "Start Recording" ? "Start recording" : state.label}
          </span>
        </button>
        {state.error ? (
          <div className="error-banner" role="alert">
            {state.error.includes("permission") || state.error.includes("Permission")
              ? "Allow recording access in System Settings, then try again."
              : "That didn’t work. Please try again."}
          </div>
        ) : null}
        {state.message ? (
          <p className="setup-warning" role="status">
            {state.message}
          </p>
        ) : null}
        {state.recovery ? (
          <div className="permission-actions">
            {state.retry ? <button onClick={() => click("retry")}>Retry upload</button> : null}
            <button onClick={() => click("discard-saved")}>Discard recording</button>
          </div>
        ) : null}
        {state.copy ? (
          <button className="secondary" onClick={() => click("copy-link")}>
            Copy link
          </button>
        ) : null}
        {state.save ? (
          <button className="secondary" onClick={() => click("save-copy")}>
            Save copy…
          </button>
        ) : null}
      </div>
      <div className="bottom-row">
        <BottomButton icon="library" label="Library" external onClick={() => request("library")} />
        <BottomButton icon="settings" label="Settings" onClick={() => request("settings")} />
      </div>
    </div>
  );
}
if (location.hash === "#popover") {
  document.documentElement.dataset.clipsRoute = "popover";
  document.body.dataset.clipsRoute = "popover";
  installController();
  createRoot(element("recorder-root")).render(<Recorder />);
}
