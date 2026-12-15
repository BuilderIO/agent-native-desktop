import { useEffect } from "react";
import { create } from "zustand";

import { useStableCallback } from "~/hooks/useStableCallback";

export type SideToolId = "browser" | "terminal" | "side-chat" | "device";

const ORDER: readonly SideToolId[] = ["browser", "terminal", "side-chat", "device"];

interface SideToolsState {
  readonly offered: readonly SideToolId[];
  readonly requested: SideToolId | null;
}

const useSideToolsStore = create<SideToolsState>(() => ({ offered: [], requested: null }));

/** The side tools the shown thread can open right now, in menu order. */
export const useOfferedSideTools = () => useSideToolsStore((state) => state.offered);

/** Ask the shown thread's chat to open a side tool once its right panel is live. */
export const requestSideTool = (tool: SideToolId) =>
  useSideToolsStore.setState({ requested: tool });

/**
 * Mounted by the chat that owns the right panel. `offered` says which tools it supports, `ready`
 * says its right panel takes them now (the chat is not beside an app), and `open` runs them.
 */
export function useSideToolBridge(input: {
  readonly enabled?: boolean;
  readonly offered: Readonly<Record<SideToolId, boolean>>;
  readonly ready: boolean;
  readonly open: Readonly<Record<SideToolId, () => void>>;
}) {
  const enabled = input.enabled ?? true;
  const offered = ORDER.filter((tool) => input.offered[tool]);
  const key = offered.join();
  const requested = useSideToolsStore((state) => state.requested);
  const run = useStableCallback((tool: SideToolId) => input.open[tool]());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes this chat's tools to the picker in another pane, and withdraws them on unmount
  useEffect(() => {
    if (!enabled) return;
    useSideToolsStore.setState({ offered: key === "" ? [] : (key.split(",") as SideToolId[]) });
    return () => useSideToolsStore.setState({ offered: [], requested: null });
  }, [enabled, key]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs a request made in the picker once the right panel can take it
  useEffect(() => {
    if (!enabled || requested === null || !input.ready) return;
    useSideToolsStore.setState({ requested: null });
    if (input.offered[requested]) run(requested);
  }, [enabled, requested, input.ready, input.offered, run]);
}
