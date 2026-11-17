import { IconPlayerSkipForwardFilled, IconX } from "@tabler/icons-react";
import { useCallback, useEffect, useRef, useState } from "react";

export interface CountdownProps {
  visible?: boolean;
  onPresented?: () => void;
  onDone: (cause: "return" | "button" | "timer") => void;
  onCancel: (cause: "escape" | "button") => void;
}
export function Countdown({ visible = true, onPresented, onDone, onCancel }: CountdownProps) {
  const [n, setN] = useState(3);
  const [started, setStarted] = useState(false);
  const closingRef = useRef(false);
  const finish = useCallback(
    (event: "done" | "cancel", cause: "escape" | "return" | "button" | "timer") => {
      if (closingRef.current) return;
      closingRef.current = true;
      if (event === "cancel") onCancel(cause as "escape" | "button");
      else onDone(cause as "return" | "button" | "timer");
    },
    [onCancel, onDone],
  );
  useEffect(() => {
    if (!visible) return;
    let second = 0;
    let third = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        setStarted(true);
        third = requestAnimationFrame(() => onPresented?.());
      });
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
      cancelAnimationFrame(third);
    };
  }, [visible, onPresented]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        finish("cancel", "escape");
      } else if (event.key === "Enter") {
        event.preventDefault();
        finish("done", "return");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [finish]);
  useEffect(() => {
    if (!started) return;
    if (n <= 0) {
      finish("done", "timer");
      return;
    }
    const timer = window.setTimeout(() => setN((value) => value - 1), 1000);
    return () => clearTimeout(timer);
  }, [finish, n, started]);
  return (
    <div className="countdown-root">
      <div className="countdown-controls">
        <button
          type="button"
          className="countdown-control countdown-control-cancel"
          aria-label="Cancel recording"
          onClick={() => finish("cancel", "button")}
        >
          <IconX size={30} stroke={2.4} />
        </button>
        <div className="countdown-number-wrap" aria-hidden="true">
          <div className={`countdown-numbers${started ? " is-running" : ""}`}>
            {[3, 2, 1].map((number) => (
              <span className={`countdown-number countdown-number-${number}`} key={number}>
                {number}
              </span>
            ))}
          </div>
        </div>
        <span className="countdown-sr-only" aria-live="polite" aria-atomic="true">
          {started && n > 0 ? n : ""}
        </span>
        <button
          type="button"
          className="countdown-control countdown-control-skip"
          aria-label="Skip countdown and start recording now"
          onClick={() => finish("done", "button")}
        >
          <IconPlayerSkipForwardFilled size={28} />
        </button>
      </div>
    </div>
  );
}
