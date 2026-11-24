import { createContext, use, useRef, useState, type ReactNode } from "react";
import { View, useWindowDimensions, type ViewInstance } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import { runOnJS, useSharedValue } from "react-native-reanimated";

import { useNativeLayoutMetrics } from "../../native/native-layout-metrics";
import { companionLayout, COMPANION_CHAT_MIN_WIDTH } from "./companionLayout";
import { useCompanion } from "./companionStore";
import { useGT } from "gt-react-native";

type CompanionSplit = NonNullable<ReturnType<typeof companionLayout>> & {
  /** The chat column's left edge in the window. */
  readonly originX: number;
};
const SplitContext = createContext<CompanionSplit | null>(null);
export const useCompanionSplit = () => use(SplitContext);

export function CompanionWorkspace(props: {
  readonly companionKey: string;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const window = useWindowDimensions();
  const metrics = useNativeLayoutMetrics();
  const companion = useCompanion(props.companionKey);
  const body = useRef<ViewInstance>(null);
  const [bounds, setBounds] = useState({ width: 0, x: 0 });
  const [preferredWidth, setPreferredWidth] = useState(380);
  const startWidth = useSharedValue(preferredWidth);
  const layout = companion
    ? companionLayout({
        width: bounds.width,
        height: window.height,
        preferredWidth,
        originX: bounds.x,
        reservedRegions: metrics?.reservedRegions ?? [],
      })
    : null;
  const split = layout ? { ...layout, originX: bounds.x } : null;
  const resize = (width: number) =>
    setPreferredWidth(Math.max(COMPANION_CHAT_MIN_WIDTH, Math.min(width, bounds.width - 332)));
  const gesture = usePanGesture({
    activeOffsetX: [-2, 2],
    onActivate: () => {
      startWidth.set(split?.chatWidth ?? preferredWidth);
    },
    onUpdate: (event) => runOnJS(resize)(startWidth.value + event.translationX),
  });
  return (
    <View style={{ flex: 1 }}>
      <View
        ref={body}
        className="flex-1"
        onLayout={() =>
          body.current?.measureInWindow((x, _y, width) => {
            setBounds((previous) =>
              previous.width === width && previous.x === x ? previous : { width, x },
            );
          })
        }
      >
        <SplitContext value={split}>
          <View style={{ flex: 1, width: split?.chatWidth }}>{props.children}</View>
          {split && !split.fixed ? (
            <GestureDetector gesture={gesture}>
              <View
                accessible
                accessibilityRole="adjustable"
                accessibilityLabel={gt("Chat width")}
                accessibilityHint={gt("Drag to resize the chat and app panes")}
                accessibilityValue={{
                  min: COMPANION_CHAT_MIN_WIDTH,
                  max: bounds.width - 332,
                  now: Math.round(split.chatWidth),
                }}
                accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
                onAccessibilityAction={(event) =>
                  resize(
                    split.chatWidth + (event.nativeEvent.actionName === "increment" ? 32 : -32),
                  )
                }
                hitSlop={{ left: 16, right: 16 }}
                className="absolute bottom-0 top-0 z-30 items-center justify-center bg-screen"
                style={{ left: split.chatWidth, width: split.dividerWidth }}
              >
                <View className="h-10 w-1 rounded-full bg-border" />
              </View>
            </GestureDetector>
          ) : null}
        </SplitContext>
      </View>
    </View>
  );
}
