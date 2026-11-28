import { useRef, useState, type ReactNode } from "react";
import { View, useWindowDimensions, type ViewInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useNativeLayoutMetrics } from "../../native/native-layout-metrics";
import { ChatDrawerOverlay } from "./ChatDrawerOverlay";
import {
  CompanionHostContext,
  SplitContext,
  useCompanionHost,
  useCompanionSplit,
  type CompanionSplit,
} from "./companionHostContext";
import {
  COMPANION_CHAT_MIN_WIDTH,
  companionLayout,
  deriveCompanionPresentationMode,
} from "./companionLayout";
import { useCompanion, useLandscapeChatCollapsed } from "./companionStore";
import { LandscapeSplitLayout } from "./LandscapeSplitLayout";

export { useCompanionHost, useCompanionSplit, type CompanionSplit };

export function CompanionWorkspace(props: {
  readonly companionKey: string;
  readonly children: ReactNode;
}) {
  const window = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const metrics = useNativeLayoutMetrics();
  const companion = useCompanion(props.companionKey);
  const landscapeCollapsed = useLandscapeChatCollapsed();
  const body = useRef<ViewInstance>(null);
  const [bounds, setBounds] = useState<{ readonly width: number; readonly x: number } | null>(null);
  const [preferredWidth, setPreferredWidth] = useState(380);

  const effectiveWidth = bounds && bounds.width > 0 ? bounds.width : window.width;
  const originX = bounds?.x ?? 0;

  // Presentation mode is strictly orientation-keyed: ANY portrait (`height >= width`),
  // including Duo unfolded portrait, uses the live app + flick-up 85% Chat Drawer.
  const presentationMode = companion
    ? deriveCompanionPresentationMode({ width: effectiveWidth, height: window.height })
    : null;

  const layout =
    companion && presentationMode === "landscape-split"
      ? companionLayout({
          width: effectiveWidth,
          height: window.height,
          preferredWidth,
          originX,
          reservedRegions: metrics?.reservedRegions ?? [],
          collapsed: landscapeCollapsed,
        })
      : null;

  const split: CompanionSplit | null = layout
    ? { ...layout, originX, totalWidth: effectiveWidth }
    : null;

  const portraitDrawerActive = companion !== null && split === null;
  const hostState = {
    mode: presentationMode,
    portraitDrawerActive,
    screenTopInset: insets.top,
  };

  const resizeChat = (width: number) =>
    setPreferredWidth(Math.max(COMPANION_CHAT_MIN_WIDTH, Math.min(width, effectiveWidth - 332)));

  return (
    <View style={{ flex: 1 }}>
      <View
        ref={body}
        className="flex-1"
        onLayout={() =>
          body.current?.measureInWindow((x, _y, width) => {
            if (width <= 0) return;
            setBounds((previous) =>
              previous !== null && previous.width === width && previous.x === x
                ? previous
                : { width, x },
            );
          })
        }
      >
        <CompanionHostContext value={hostState}>
          <SplitContext value={split}>
            {split && companion ? (
              <LandscapeSplitLayout
                companionKey={props.companionKey}
                companion={companion}
                split={split}
                onResizeChat={resizeChat}
              >
                {props.children}
              </LandscapeSplitLayout>
            ) : portraitDrawerActive ? (
              <ChatDrawerOverlay
                companionKey={props.companionKey}
                companion={companion}
                screenTopInset={insets.top}
              >
                {props.children}
              </ChatDrawerOverlay>
            ) : (
              props.children
            )}
          </SplitContext>
        </CompanionHostContext>
      </View>
    </View>
  );
}
