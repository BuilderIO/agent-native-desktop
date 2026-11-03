import { useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { ScreenIcon, ScreenCamIcon, CamIcon } from "./Icons.tsx";
import { Tooltip, TooltipTrigger, TooltipContent } from "./Tooltip.tsx";
export type CaptureMode = "screen" | "screen-camera" | "camera";

export function Header({
  mode,
  onModeChange,
  disabled = false,
}: {
  mode: CaptureMode;
  disabled?: boolean;
  onModeChange: (m: CaptureMode) => void;
}) {
  const modeOrder: CaptureMode[] = ["screen", "screen-camera", "camera"];
  const modeButtonRefs = useRef<Partial<Record<CaptureMode, HTMLButtonElement | null>>>({});

  function moveMode(event: ReactKeyboardEvent<HTMLButtonElement>, currentMode: CaptureMode) {
    const currentIndex = modeOrder.indexOf(currentMode);
    let nextIndex = currentIndex;

    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      nextIndex = (currentIndex + 1) % modeOrder.length;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      nextIndex = (currentIndex - 1 + modeOrder.length) % modeOrder.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = modeOrder.length - 1;
    } else {
      return;
    }

    event.preventDefault();
    const nextMode = modeOrder[nextIndex];
    if (!nextMode) return;
    onModeChange(nextMode);
    requestAnimationFrame(() => modeButtonRefs.current[nextMode]?.focus());
  }

  return (
    <div className="header header-centered" inert={disabled}>
      <div className="mode-toggle" role="radiogroup" aria-label="Recording mode">
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              className={mode === "screen" ? "active" : ""}
              role="radio"
              aria-checked={mode === "screen"}
              tabIndex={mode === "screen" ? 0 : -1}
              aria-label="Screen"
              ref={(button) => {
                modeButtonRefs.current.screen = button;
              }}
              onKeyDown={(event) => moveMode(event, "screen")}
              onClick={() => onModeChange("screen")}
            >
              <ScreenIcon />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">Screen</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              className={mode === "screen-camera" ? "active" : ""}
              role="radio"
              aria-checked={mode === "screen-camera"}
              tabIndex={mode === "screen-camera" ? 0 : -1}
              aria-label="Screen and camera"
              ref={(button) => {
                modeButtonRefs.current["screen-camera"] = button;
              }}
              onKeyDown={(event) => moveMode(event, "screen-camera")}
              onClick={() => onModeChange("screen-camera")}
            >
              <ScreenCamIcon />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">Screen and camera</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              className={mode === "camera" ? "active" : ""}
              role="radio"
              aria-checked={mode === "camera"}
              tabIndex={mode === "camera" ? 0 : -1}
              aria-label="Camera"
              ref={(button) => {
                modeButtonRefs.current.camera = button;
              }}
              onKeyDown={(event) => moveMode(event, "camera")}
              onClick={() => onModeChange("camera")}
            >
              <CamIcon />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">Camera</TooltipContent>
        </Tooltip>
      </div>
    </div>
  );
}
