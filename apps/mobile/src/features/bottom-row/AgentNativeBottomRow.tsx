import { useState } from "react";
import { Pressable, View, useWindowDimensions, type LayoutChangeEvent } from "react-native";
import { KeyboardStickyView, useKeyboardState } from "react-native-keyboard-controller";
import Animated, {
  Easing,
  interpolate,
  useAnimatedStyle,
  useDerivedValue,
  withTiming,
} from "react-native-reanimated";

import { ComposerEditor } from "../../native/T3ComposerEditor";
import { ComposerActionButton } from "../../components/ComposerToolbar";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import {
  clearComposerDraftContent,
  getComposerDraftSnapshot,
  setComposerDraftText,
  useComposerDraft,
} from "../../state/use-composer-drafts";
import { useAgentNativeChat } from "../agent-native-chat/useAgentNativeChat";
import { useEmptyChat } from "../agent-native-chat/useEmptyChat";
import { useAdaptiveWorkspaceLayout } from "../layout/AdaptiveWorkspaceLayout";
import { useScaledTextRole } from "../settings/appearance/useScaledTextRole";
import { useWorkspaceTabs } from "../layout/workspace/WorkspaceTabsContext";
import { WorkspaceSidebarTabs } from "../layout/workspace/WorkspaceSidebarTabs";
import { useAppNavigation } from "../workspace-apps/useAppNavigation";
import { useAppSurface } from "../workspace-apps/appViewSurface";
import { APP_CONTROLS_WIDTH, AppControls } from "./ShellControls";
import {
  AGENT_NATIVE_DRAFT_KEY,
  BOTTOM_ROW_HEIGHT,
  BOTTOM_ROW_ITEM_GAP,
  BOTTOM_ROW_SIDE_GAP,
  BOTTOM_ROW_TABS_WIDTH,
  setBottomRowHeight,
  useBottomRowMetrics,
} from "./bottomRow";

// UIKit insets its floating pill inside the native host by this much on each side.
const TABS_HOST_INSET = 21;
// WorkspaceSidebarTabs keeps 8 and 12 points between its compact host and its own edges.
const TABS_HOST_LEFT = 8;
const TABS_HOST_RIGHT = 12;
const CONTROL_SIZE = 44;
/** The chat bar's height under an open app: the app's own bottom nav sits right above it. */
const COMPACT_ROW_HEIGHT = 48;
const MAX_LINES = 5;
const EXPAND_MS = 240;

/**
 * One bottom row: the tab pill, then the chat bar, which lifts and widens when focused. Over an
 * open app the app's own controls replace the tabs in a compact row; beside a full-height app the
 * row spans only the chat column and the tabs move to its top rail.
 */
export function AgentNativeBottomRow() {
  const chat = useAgentNativeChat();
  const { gap, keyboardOffset } = useBottomRowMetrics();
  const workspace = useWorkspaceTabs()!;
  const navigation = useAppNavigation();
  const { openWorkspaceTab } = useAdaptiveWorkspaceLayout();
  const bodyText = useScaledTextRole("body");
  const foreground = useUniwindTheme()["--color-foreground"];
  const { text } = useComposerDraft(AGENT_NATIVE_DRAFT_KEY);
  const keyboardVisible = useKeyboardState((keyboard) => keyboard.isVisible);
  const [focused, setFocused] = useState(false);
  // The row follows the keyboard only while the bar owns it, through the keyboard's closing too,
  // so a search field elsewhere never lifts it.
  const [liftsWithKeyboard, setLiftsWithKeyboard] = useState(false);
  if (focused && !liftsWithKeyboard) setLiftsWithKeyboard(true);
  if (!focused && !keyboardVisible && liftsWithKeyboard) setLiftsWithKeyboard(false);
  const [contentHeight, setContentHeight] = useState(0);
  const { width: windowWidth } = useWindowDimensions();
  const surface = useAppSurface();
  const onChatTab = !workspace.settingsOpen && workspace.state.selectedTab === "threads";
  const splitRight =
    onChatTab && surface?.split && surface.chatRight !== undefined ? surface.chatRight : null;
  const appSurface = onChatTab && surface && !surface.split && surface.interactive ? surface : null;
  const leading = splitRight !== null ? "none" : appSurface ? "app" : "tabs";
  const rowHeight = appSurface ? COMPACT_ROW_HEIGHT : BOTTOM_ROW_HEIGHT;
  const leadingWidth =
    leading === "none"
      ? 0
      : (leading === "app" ? APP_CONTROLS_WIDTH : BOTTOM_ROW_TABS_WIDTH) + BOTTOM_ROW_ITEM_GAP;

  const expand = useDerivedValue(() =>
    withTiming(focused ? 1 : 0, { duration: EXPAND_MS, easing: Easing.out(Easing.cubic) }),
  );
  // The empty Chats screen has its own big prompt, so the bar steps aside there and the tabs stay.
  const emptyChat = useEmptyChat(chat);
  const barHidden = onChatTab && emptyChat && appSurface === null;
  const barVisible = useDerivedValue(() =>
    withTiming(barHidden ? 0 : 1, { duration: EXPAND_MS, easing: Easing.out(Easing.cubic) }),
  );
  const barStyle = useAnimatedStyle(() => ({
    opacity: barVisible.value,
    transform: [{ translateY: 24 * (1 - barVisible.value) }],
    marginLeft: interpolate(expand.value, [0, 1], [leadingWidth, 0]),
  }));
  const tabsShown = leading === "tabs" ? 1 : 0;
  const leadingStyle = useAnimatedStyle(() => ({
    opacity: 1 - expand.value,
    transform: [{ translateX: -24 * expand.value }],
  }));
  const tabsStyle = useAnimatedStyle(() => ({
    opacity: tabsShown * (1 - expand.value),
    transform: [{ translateX: -24 * expand.value }],
  }));

  const signedIn = chat.auth === "signed-in";
  const hasText = text.trim().length > 0;
  const controlSize = Math.min(CONTROL_SIZE, rowHeight - 4);
  const inset = Math.round((controlSize - bodyText.lineHeight) / 2);
  const editorHeight = Math.max(
    controlSize,
    Math.min(bodyText.lineHeight * MAX_LINES + 2 * inset, contentHeight + 2 * inset),
  );

  const showChats = () => {
    workspace.dispatch({ type: "select", tab: "threads" });
    openWorkspaceTab("threads");
  };
  const send = () => {
    const draft = getComposerDraftSnapshot(AGENT_NATIVE_DRAFT_KEY).text.trim();
    if (draft.length === 0 || !signedIn) return;
    clearComposerDraftContent(AGENT_NATIVE_DRAFT_KEY);
    void chat.send(draft);
    // The conversation lives on Chats; from anywhere else, show it.
    if (workspace.settingsOpen || workspace.state.selectedTab !== "threads") showChats();
    // Sending from the app slides to the chat so the reply shows.
    else navigation.dispatch({ type: "send" });
  };

  return (
    <KeyboardStickyView
      enabled={liftsWithKeyboard}
      offset={{ closed: 0, opened: keyboardOffset }}
      pointerEvents="box-none"
      style={{
        position: "absolute",
        left: 0,
        right: splitRight === null ? 0 : Math.max(0, windowWidth - splitRight),
        bottom: 0,
      }}
    >
      {appSurface ? (
        <Animated.View
          pointerEvents={focused ? "none" : "box-none"}
          style={[
            { position: "absolute", bottom: gap, left: BOTTOM_ROW_SIDE_GAP, zIndex: 1 },
            leadingStyle,
          ]}
        >
          <AppControls surface={appSurface} height={rowHeight} />
        </Animated.View>
      ) : null}
      {/* The native pill stays mounted while hidden, so coming back to it is instant. */}
      <Animated.View
        pointerEvents={focused || leading !== "tabs" ? "none" : "box-none"}
        accessibilityElementsHidden={leading !== "tabs"}
        importantForAccessibility={leading !== "tabs" ? "no-hide-descendants" : "auto"}
        style={[
          {
            position: "absolute",
            bottom: 0,
            left: BOTTOM_ROW_SIDE_GAP - TABS_HOST_INSET - TABS_HOST_LEFT,
            width: BOTTOM_ROW_TABS_WIDTH + 2 * TABS_HOST_INSET + TABS_HOST_LEFT + TABS_HOST_RIGHT,
            height: 128,
          },
          tabsStyle,
        ]}
      >
        <WorkspaceSidebarTabs
          compact
          reserveComposeSpace={false}
          selectedTab={workspace.settingsOpen ? undefined : navigation.selectedTab}
          onSelectTab={(tab) =>
            navigation.dispatch({ type: "tab", tab: tab === "threads" ? "chats" : "apps" })
          }
        />
      </Animated.View>
      <View
        pointerEvents="box-none"
        onLayout={(event: LayoutChangeEvent) => setBottomRowHeight(event.nativeEvent.layout.height)}
        style={{ paddingHorizontal: BOTTOM_ROW_SIDE_GAP, paddingBottom: gap }}
      >
        <Animated.View
          style={barStyle}
          pointerEvents={barHidden ? "none" : "auto"}
          accessibilityElementsHidden={barHidden}
        >
          <GlassSurface
            chrome="none"
            className="border border-composer-border"
            glassEffectStyle="regular"
            tintColor="transparent"
            fallbackClassName="border border-composer-border bg-composer-surface"
            style={{
              borderRadius: rowHeight / 2,
              borderCurve: "continuous",
              minHeight: rowHeight,
              justifyContent: "center",
              paddingVertical: (rowHeight - controlSize) / 2,
            }}
          >
            <View className="flex-row items-end">
              {focused ? (
                // Same as the thread composer today: Agent Native has no attachments yet.
                <Pressable
                  accessibilityLabel="Add attachment"
                  accessibilityRole="button"
                  className="items-center justify-center rounded-full active:opacity-70"
                  style={{ width: controlSize, height: controlSize }}
                >
                  <SymbolView
                    name="plus"
                    size={20}
                    tintColorClassName="accent-icon"
                    type="monochrome"
                  />
                </Pressable>
              ) : null}
              <View
                className="min-w-0 flex-1"
                style={{ height: editorHeight, marginLeft: focused ? 0 : 14 }}
              >
                <ComposerEditor
                  multiline
                  value={text}
                  readOnly={!signedIn}
                  placeholder={signedIn ? "Ask anything" : "Sign in to chat"}
                  onChangeText={(value) => setComposerDraftText(AGENT_NATIVE_DRAFT_KEY, value)}
                  onFocus={() => setFocused(true)}
                  onBlur={() => setFocused(false)}
                  onSubmit={() => send()}
                  submitTitle="Send"
                  contentInsetVertical={inset}
                  scrollEnabled={contentHeight >= bodyText.lineHeight * MAX_LINES}
                  onContentSizeChange={(size) => setContentHeight(size.height)}
                  style={{ flex: 1 }}
                  textStyle={{ ...bodyText, color: foreground }}
                />
                {signedIn ? null : (
                  <Pressable
                    accessibilityLabel="Sign in to chat"
                    accessibilityRole="button"
                    onPress={showChats}
                    style={{ position: "absolute", inset: 0 }}
                  />
                )}
              </View>
              {chat.running ? (
                <ComposerActionButton
                  accessibilityLabel="Stop agent"
                  icon="stop.fill"
                  variant="danger"
                  onPress={chat.stop}
                />
              ) : (
                <ComposerActionButton
                  accessibilityLabel="Send"
                  icon="arrow.up"
                  variant="primary"
                  disabled={!hasText || !signedIn}
                  onPress={send}
                />
              )}
            </View>
          </GlassSurface>
        </Animated.View>
      </View>
    </KeyboardStickyView>
  );
}
