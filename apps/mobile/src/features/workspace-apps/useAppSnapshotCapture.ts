import { useCallback, useEffect, useRef, type RefObject } from "react";
import { AppState, useWindowDimensions, type ViewInstance } from "react-native";

import { captureAppSnapshot } from "./snapshotCapture";
import { workspaceAppSnapshots } from "./warmRuntime";

const SETTLE_MS = 2000;
// A page that was just captured is not captured again for a short while.
const REUSE_MS = 5 * 60 * 1000;
// Collapsing never waits longer than this for the picture.
const LEAVE_WAIT_MS = 150;

/**
 * Keeps the app panel's last screen on disk: once after a page settles, when the app goes to the
 * background, and just before the person collapses or closes it.
 */
export function useAppSnapshotCapture(
  baseUrl: string,
  container: RefObject<ViewInstance | null>,
  /** False while the panel is tucked away: a hidden view would be captured blank. */
  visible: boolean,
) {
  const { width } = useWindowDimensions();
  const pageUrl = useRef<string | undefined>(undefined);
  const loaded = useRef(false);
  const shown = useRef(visible);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const capture = useCallback(
    () =>
      loaded.current && shown.current
        ? captureAppSnapshot(baseUrl, container, { width, pageUrl: pageUrl.current })
        : Promise.resolve(false),
    [baseUrl, container, width],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lets timers and listeners see whether the panel is showing
  useEffect(() => {
    shown.current = visible;
  }, [visible]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- takes a last picture when the app is backgrounded and drops the pending one on unmount
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") void capture();
    });
    return () => {
      subscription.remove();
      if (timer.current !== null) clearTimeout(timer.current);
    };
  }, [capture]);

  return {
    /** The page finished loading. */
    pageLoaded(url: string | undefined) {
      loaded.current = true;
      pageUrl.current = url;
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        const current = workspaceAppSnapshots.get(baseUrl);
        if (!current || Date.now() - current.capturedAt > REUSE_MS) void capture();
      }, SETTLE_MS);
    },
    /** Takes the picture, then runs `action` (collapse or close) without waiting on a slow capture. */
    leave(action: () => void) {
      if (!loaded.current) return action();
      void Promise.race([
        capture(),
        new Promise((resolve) => setTimeout(resolve, LEAVE_WAIT_MS)),
      ]).finally(action);
    },
  };
}
