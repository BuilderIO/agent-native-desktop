import { createContext } from "react";
import type { SharedValue } from "react-native-reanimated";

export interface ChatDrawerGestureState {
  readonly scrollOffsetY: SharedValue<number>;
  readonly isScrollable: SharedValue<boolean>;
}

export const ChatDrawerGestureContext = createContext<ChatDrawerGestureState | null>(null);
