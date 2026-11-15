import { useCallback, useEffect, useState } from "react";
import { CompletionRoot, type CompletionState } from "./CompletionRoot.tsx";
import { bridge } from "./controller.ts";
import { RecordingPill } from "./overlays/record-pill.tsx";
import { Countdown } from "./overlays/countdown.tsx";
import { Preparing } from "./overlays/preparing.tsx";
import {
  RegionGuideEditor,
  RegionGuides,
  type RegionGuideRect,
} from "./overlays/region-guides.tsx";
import { RegionRecordBorder, type BorderRect } from "./overlays/region-record-border.tsx";
import type { RecordingPlayheadIntent } from "./overlays/recording-playhead.tsx";
export type RecorderOverlayMode =
  | "guides-editor"
  | "controls"
  | "countdown"
  | "region"
  | "guides"
  | "border"
  | "preparing";
type OverlayState = CompletionState & {
  visible: boolean;
  phase: string;
  elapsedMs: number;
  micLevel: number;
  rect: BorderRect | null;
  rects: RegionGuideRect[];
};
function useOverlayState(onError: () => void, mode: RecorderOverlayMode) {
  const [state, setState] = useState<OverlayState>({
    visible: false,
    phase: "recording",
    elapsedMs: 0,
    micLevel: 0,
    rect: null,
    rects: [],
  });
  useEffect(() => {
    let current = true;
    let visibilityPoll: number | undefined;
    const receive = (value: unknown) => {
      if (!current || !value || typeof value !== "object") return;
      const data = value as Partial<OverlayState>;
      if (data.visible) window.clearInterval(visibilityPoll);
      setState((previous) => ({ ...previous, ...data }));
    };
    const unsubscribe = bridge().onCommand((command) => {
      try {
        receive(JSON.parse(command));
      } catch {
        /* Native control intents are handled by the control subscription. */
      }
    });
    const read = () =>
      void bridge()
        .request("overlayState")
        .then(receive, () => {
          window.clearInterval(visibilityPoll);
          if (current) onError();
        });
    if (mode === "countdown") visibilityPoll = window.setInterval(read, 50);
    read();
    return () => {
      current = false;
      window.clearInterval(visibilityPoll);
      unsubscribe();
    };
  }, [onError, mode]);
  return state;
}
/** Source overlays/region-guides.tsx RegionGuideEditor in its non-capture mode: edit the saved guides. */
function GuidesEditorRoot() {
  const [rects, setRects] = useState<RegionGuideRect[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    void bridge()
      .request("regionGuides")
      .then((value) => {
        if (!alive) return;
        const list = (value as { rects?: unknown })?.rects;
        setRects(Array.isArray(list) ? (list as RegionGuideRect[]) : []);
      })
      .catch(() => {
        if (alive) setRects([]);
      });
    return () => {
      alive = false;
    };
  }, []);
  const close = () => {
    void bridge()
      .request("closeRegionGuideEditor")
      .catch(() => {});
  };
  if (!rects)
    return (
      <div className="region-guides-editor" aria-busy="true">
        <p role="status">Loading region guides…</p>
      </div>
    );
  return (
    <>
      <RegionGuideEditor
        mode="preset"
        initialRects={rects}
        onSelect={(rect) =>
          setRects((current) => [
            ...(current ?? []),
            { id: `guide-${(current ?? []).length + 1}`, ...rect },
          ])
        }
        onCancel={close}
        onSave={async (next) => {
          try {
            await bridge().request("saveRegionGuides", { rects: next });
            setRects(next);
            setFailed(false);
            void bridge()
              .request("closeRegionGuideEditor")
              .catch(() => {});
          } catch {
            setFailed(true);
            throw new Error("The guides could not be saved.");
          }
        }}
      />
      {failed ? (
        <div className="error-banner" role="alert">
          The guides could not be saved. Try again.
        </div>
      ) : null}
    </>
  );
}
export function OverlayRoot({ mode }: { mode: RecorderOverlayMode }) {
  const [error, setError] = useState(false);
  const failed = useCallback(() => setError(true), []);
  const state = useOverlayState(failed, mode);
  const request = useCallback(
    (command: string, payload?: unknown) => {
      void bridge().request(command, payload).catch(failed);
    },
    [failed],
  );
  const control = (action: string) => request("control", { action });
  const subscribeConfirmation = useCallback(
    (listener: (intent: RecordingPlayheadIntent) => void) =>
      bridge().onCommand((command) => {
        if (command === "confirm-restart") listener("restart");
        if (command === "confirm-delete") listener("delete");
      }),
    [],
  );
  // Source shortcuts.rs record_start_stop_shortcuts: the start/stop accelerator stops a live
  // recording, which the host delivers as this command (the Stop button's own action).
  useEffect(() => {
    if (mode !== "controls") return;
    return bridge().onCommand((command) => {
      if (command === "stop") void bridge().request("control", { action: "stop" }).catch(failed);
    });
  }, [mode, failed]);
  if (mode === "countdown")
    return (
      <Countdown
        visible={state.visible}
        onDone={() => request("completeOverlay", { result: true })}
        onCancel={() => request("completeOverlay", { result: false })}
      />
    );
  if (mode === "region")
    return (
      <RegionGuideEditor
        mode="capture"
        initialRects={[]}
        onSelect={(rect) => request("completeOverlay", { result: rect })}
        onCancel={() => request("completeOverlay", { result: false })}
      />
    );
  if (mode === "guides-editor") return <GuidesEditorRoot />;
  if (mode === "preparing") return <Preparing />;
  if (mode === "guides") return <RegionGuides rects={state.rects} />;
  if (mode === "border") return <RegionRecordBorder rect={state.rect} />;
  if (mode === "controls" && state.doneStage) return <CompletionRoot state={state} />;
  const paused = state.phase === "paused";
  return (
    <div data-tw-surface className="record-pill-scope flex h-screen w-screen select-none items-end">
      <div aria-live="polite" className="sr-only">
        {paused ? "Paused" : "Recording"}
      </div>
      <RecordingPill
        elapsedMs={state.elapsedMs}
        paused={paused}
        micLevel={state.micLevel}
        subscribeConfirmation={subscribeConfirmation}
        onStop={() => control("stop")}
        onTogglePause={() => control(paused ? "resume" : "pause")}
        onConfirmAction={(intent) => control(intent === "delete" ? "discard" : "restart")}
        onConfirmChange={(change) => {
          if (change.type === "open" && !change.enteredPaused) control("pause");
          if (change.type === "close" && (change.resume || !change.enteredPaused))
            control("resume");
        }}
        onLayoutChange={(size) => request("overlayLayout", size)}
      />
      {error ? (
        <div className="error-banner" role="alert">
          The recording control didn’t respond. Try again.
        </div>
      ) : null}
    </div>
  );
}
