import { useSyncExternalStore } from "react";
import { Platform } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useDeviceType } from "../../native/native-layout-metrics";
import { useChatBackend } from "../agent-native-chat/chatBackend";
import { useFloatingWorkspaceTabs } from "../layout/workspace/useSystemWorkspaceTabBar";

/** Height of the tab pill and of the chat bar beside it when it holds one line. */
export const BOTTOM_ROW_HEIGHT = 62;
/** The tab pill's width (its two icons); UIKit insets the pill inside its host. */
export const BOTTOM_ROW_TABS_WIDTH = 120;
export const BOTTOM_ROW_SIDE_GAP = 16;
export const BOTTOM_ROW_ITEM_GAP = 8;
/** Space between the row and the keyboard while the chat bar is focused. */
const KEYBOARD_GAP = 8;

export const AGENT_NATIVE_DRAFT_KEY = "agent-native:chat";

/** The one-row bottom bar replaces the tab pill's floating layout on phones using the hosted chat. */
export function useBottomRowEnabled() {
  const deviceType = useDeviceType();
  const floatingTabs = useFloatingWorkspaceTabs();
  const chatBackend = useChatBackend();
  return (
    Platform.OS === "ios" &&
    deviceType === "phone" &&
    floatingTabs &&
    chatBackend === "agent-native"
  );
}

/** Distance from the screen bottom to the row, and how far the keyboard may overlap it. */
export function useBottomRowMetrics() {
  const insets = useSafeAreaInsets();
  const gap = Math.max(insets.bottom - 15, 8);
  return { gap, keyboardOffset: gap - KEYBOARD_GAP };
}

// The bar's measured height (its row plus the gap under it), shared with the screens it covers.
let measuredHeight = 0;
const listeners = new Set<() => void>();

export function setBottomRowHeight(height: number) {
  if (height === measuredHeight) return;
  measuredHeight = height;
  for (const listener of listeners) listener();
}

/** Height the screens above must leave for the bar, wherever it has grown to. */
export function useBottomRowHeight() {
  const { gap } = useBottomRowMetrics();
  const measured = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => measuredHeight,
  );
  return measured > 0 ? measured : BOTTOM_ROW_HEIGHT + gap;
}
