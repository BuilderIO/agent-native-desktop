import { useState } from "react";
import { Pressable, View, type LayoutChangeEvent } from "react-native";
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
const MAX_LINES = 5;
const EXPAND_MS = 240;

/**
 * One row along the bottom of every tab: the tab pill on the left and the chat bar filling the
 * rest. Focusing the chat bar lifts the row with the keyboard and widens the bar over the tabs.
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

  const expand = useDerivedValue(() =>
    withTiming(focused ? 1 : 0, { duration: EXPAND_MS, easing: Easing.out(Easing.cubic) }),
  );
  // The empty Chats screen has its own big prompt, so the bar steps aside there and the tabs stay.
  const emptyChat = useEmptyChat(chat);
  const barHidden =
    !workspace.settingsOpen && workspace.state.selectedTab === "threads" && emptyChat;
  const barVisible = useDerivedValue(() =>
    withTiming(barHidden ? 0 : 1, { duration: EXPAND_MS, easing: Easing.out(Easing.cubic) }),
  );
  const barStyle = useAnimatedStyle(() => ({
    opacity: barVisible.value,
    transform: [{ translateY: 24 * (1 - barVisible.value) }],
    marginLeft: interpolate(expand.value, [0, 1], [BOTTOM_ROW_TABS_WIDTH + BOTTOM_ROW_ITEM_GAP, 0]),
  }));
  const tabsStyle = useAnimatedStyle(() => ({
    opacity: 1 - expand.value,
    transform: [{ translateX: -24 * expand.value }],
  }));

  const signedIn = chat.auth === "signed-in";
  const hasText = text.trim().length > 0;
  const inset = Math.round((CONTROL_SIZE - bodyText.lineHeight) / 2);
  const editorHeight = Math.max(
    CONTROL_SIZE,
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
      style={{ position: "absolute", left: 0, right: 0, bottom: 0 }}
    >
      <Animated.View
        pointerEvents={focused ? "none" : "box-none"}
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
          omitSettings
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
              borderRadius: BOTTOM_ROW_HEIGHT / 2,
              borderCurve: "continuous",
              minHeight: BOTTOM_ROW_HEIGHT,
              justifyContent: "center",
              paddingVertical: (BOTTOM_ROW_HEIGHT - CONTROL_SIZE) / 2,
            }}
          >
            <View className="flex-row items-end">
              {focused ? (
                // Same as the thread composer today: Agent Native has no attachments yet.
                <Pressable
                  accessibilityLabel="Add attachment"
                  accessibilityRole="button"
                  className="size-[44px] items-center justify-center rounded-full active:opacity-70"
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
