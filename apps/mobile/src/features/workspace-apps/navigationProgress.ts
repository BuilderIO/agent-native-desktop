import { MOBILE_MOTION } from "../../lib/designTokens";

const SHOW_DELAY_MS = 175;
const MIN_VISIBLE_MS = 300;
const NAVIGATION_SETTLE_MS = 180;

export const FILL_MS = MOBILE_MOTION.adjust;
export const FADE_MS = MOBILE_MOTION.exit;

export type NavigationProgressPhase = "hidden" | "loading" | "finishing";

export function createNavigationProgress(render: (phase: NavigationProgressPhase) => void) {
  let phase: NavigationProgressPhase = "hidden";
  let loading = false;
  let shownAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const showPhase = (next: NavigationProgressPhase) => {
    phase = next;
    render(next);
  };

  return {
    setLoading(next: boolean) {
      if (next === loading) return;
      loading = next;
      clearTimeout(timer);

      if (loading) {
        if (phase === "hidden") {
          timer = setTimeout(() => {
            shownAt = performance.now();
            showPhase("loading");
          }, SHOW_DELAY_MS);
        } else if (phase === "finishing") {
          showPhase("loading");
        }
      } else if (phase === "loading") {
        // A document can finish immediately before a redirect or a host remount starts the next.
        const remainingVisible = MIN_VISIBLE_MS - (performance.now() - shownAt);
        timer = setTimeout(
          () => {
            showPhase("finishing");
            timer = setTimeout(() => showPhase("hidden"), FILL_MS + FADE_MS);
          },
          Math.max(NAVIGATION_SETTLE_MS, remainingVisible),
        );
      }
    },
    reset() {
      clearTimeout(timer);
      loading = false;
      if (phase !== "hidden") showPhase("hidden");
    },
  };
}
