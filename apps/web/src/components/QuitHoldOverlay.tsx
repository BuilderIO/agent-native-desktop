import { useGT } from "gt-react";
import { useSyncExternalStore } from "react";

import { isMacPlatform } from "../lib/utils";

const HOLD_HINT_LINGER_MS = 1200;

type QuitHintMode = "hold" | "double-click" | "saving";

let visibleMode: QuitHintMode | null = null;
let pressedMode: QuitHintMode = "hold";
let hideTimer: number | undefined;
const listeners = new Set<() => void>();
let stopBridge: (() => void) | null = null;

function setVisibleMode(next: QuitHintMode | null) {
  if (next === visibleMode) return;
  visibleMode = next;
  for (const listener of listeners) listener();
}

function subscribeQuitHint(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    stopBridge =
      window.desktopBridge?.onQuitShortcut((hint) => {
        window.clearTimeout(hideTimer);
        if (hint.state === "down") {
          pressedMode = hint.mode;
          setVisibleMode(hint.mode);
          return;
        }
        if (hint.state === "saving") {
          pressedMode = "saving";
          setVisibleMode("saving");
          return;
        }
        if (pressedMode === "double-click" || pressedMode === "saving") {
          setVisibleMode(null);
          return;
        }
        hideTimer = window.setTimeout(() => setVisibleMode(null), HOLD_HINT_LINGER_MS);
      }) ?? null;
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    window.clearTimeout(hideTimer);
    stopBridge?.();
    stopBridge = null;
    visibleMode = null;
  };
}

const readQuitHint = () => visibleMode;

export function QuitHoldOverlay() {
  const visibleMode = useSyncExternalStore(subscribeQuitHint, readQuitHint, readQuitHint);
  const gt = useGT();

  if (!visibleMode) return null;
  const shortcut = isMacPlatform(navigator.platform) ? "⌘Q" : "Ctrl+Q";
  const message =
    visibleMode === "saving"
      ? gt`Saving…`
      : visibleMode === "hold"
        ? gt`Hold ${{ shortcut }} or press twice to quit`
        : gt`Press ${{ shortcut }} again to quit`;
  return (
    <div
      role="status"
      data-quit-overlay=""
      className="pointer-events-none fixed inset-x-0 top-[22%] z-[150] flex justify-center"
    >
      <div className="rounded-full bg-foreground/95 px-8 py-4 text-2xl font-bold text-background shadow-xl">
        {message}
      </div>
    </div>
  );
}
