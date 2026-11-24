import * as Haptics from "expo-haptics";
import { useState } from "react";
import { Pressable, View, useWindowDimensions, type LayoutChangeEvent } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import { KeyboardStickyView, useKeyboardState } from "react-native-keyboard-controller";
import Animated, {
  Easing,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useDerivedValue,
  withTiming,
} from "react-native-reanimated";

import { ComposerEditor } from "../../native/T3ComposerEditor";
import { ComposerActionButton } from "../../components/ComposerToolbar";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { useDeviceType } from "../../native/native-layout-metrics";
import {
  clearComposerDraftContent,
  getComposerDraftSnapshot,
  setComposerDraftText,
  useComposerDraft,
} from "../../state/use-composer-drafts";
import {
  AGENT_NATIVE_ENVIRONMENT_ID,
  startNewAgentNativeChat,
  useActiveAgentNativeThread,
} from "../agent-native-chat/chatBackend";
import { useAgentNativeChat } from "../agent-native-chat/useAgentNativeChat";
import { useAdaptiveWorkspaceLayout } from "../layout/AdaptiveWorkspaceLayout";
import { useScaledTextRole } from "../settings/appearance/useScaledTextRole";
import { useWorkspaceTabs } from "../layout/workspace/WorkspaceTabsContext";
import { useAppNavigation } from "../workspace-apps/useAppNavigation";
import { useAppSurface } from "../workspace-apps/appViewSurface";
import {
  closeCompanion,
  companionKey,
  showCompanion,
  useCompanion,
} from "../workspace-apps/companionStore";
import type { CatalogApp } from "../workspace-apps/mobileApps";
import { openAppsStore, useOpenAppIds } from "../workspace-apps/pinnedAppsStore";
import { appViewPool } from "../workspace-apps/warmRuntime";
import { ExpandAppsArrow, PhonePinnedAppsTray, WideAppsDock } from "./AppsDock";
import {
  AGENT_NATIVE_DRAFT_KEY,
  BOTTOM_ROW_HEIGHT,
  BOTTOM_ROW_ITEM_GAP,
  BOTTOM_ROW_SIDE_GAP,
  setBottomRowHeight,
  useBottomRowMetrics,
} from "./bottomRow";
import { useGT } from "gt-react-native";

const CONTROL_SIZE = 44;
/** The chat bar's height under an open app: the app's own bottom nav sits right above it. */
const COMPACT_ROW_HEIGHT = 48;
const NEW_CHAT_BUTTON_SIZE = 48;
const MAX_LINES = 5;
const EXPAND_MS = 240;

/**
 * One bottom row: on phones, New chat stays bottom-left beside the prompt bar (with an expand
 * arrow for pinned apps and side-swipe); on wide/Duo, pinned apps sit beside the prompt bar and
 * expand into a horizontally scrollable grid while collapsing the prompt bar.
 */
export function AgentNativeBottomRow() {
  const gt = useGT();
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
  const [phoneAppsOpen, setPhoneAppsOpen] = useState(false);
  const [wideAppsExpanded, setWideAppsExpanded] = useState(false);

  const { width: windowWidth } = useWindowDimensions();
  const deviceType = useDeviceType();
  const isWide = deviceType === "duo-unfolded" || deviceType === "pad" || windowWidth >= 600;

  const surface = useAppSurface();
  const onChatTab = !workspace.settingsOpen && workspace.state.selectedTab === "threads";
  const splitRight =
    onChatTab && surface?.split && surface.chatRight !== undefined ? surface.chatRight : null;
  const appSurface = onChatTab && surface && !surface.split && surface.interactive ? surface : null;
  const rowHeight = appSurface ? COMPACT_ROW_HEIGHT : BOTTOM_ROW_HEIGHT;
  const newChatWidth = NEW_CHAT_BUTTON_SIZE + BOTTOM_ROW_ITEM_GAP;

  const threadId = useActiveAgentNativeThread();
  const cKey = companionKey(AGENT_NATIVE_ENVIRONMENT_ID, threadId);
  const companion = useCompanion(cKey);
  const openIds = useOpenAppIds();
  const activeAppId =
    companion && (companion.mode === "app" || splitRight !== null) ? companion.app : null;

  const expand = useDerivedValue(() =>
    withTiming(focused ? 1 : 0, { duration: EXPAND_MS, easing: Easing.out(Easing.cubic) }),
  );
  const barStyle = useAnimatedStyle(() => ({
    marginLeft: isWide ? 0 : interpolate(expand.value, [0, 1], [newChatWidth, 0]),
  }));
  const newChatStyle = useAnimatedStyle(() => ({
    opacity: 1 - expand.value,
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

  const selectApp = (app: CatalogApp) => {
    appViewPool.prepare(app.baseUrl);
    showCompanion(cKey, { ...app, url: app.baseUrl });
    if (workspace.settingsOpen || workspace.state.selectedTab !== "threads") {
      showChats();
    }
  };

  const cycleOpenApp = (delta: -1 | 1) => {
    const currentId = companion?.app ?? openIds[0];
    if (!currentId) return;
    const next = openAppsStore.adjacentApp(currentId, delta);
    if (!next) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    selectApp(next);
  };

  const startNewChat = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    closeCompanion(cKey);
    startNewAgentNativeChat();
    setPhoneAppsOpen(false);
    if (workspace.settingsOpen || workspace.state.selectedTab !== "threads") showChats();
  };

  const send = () => {
    const draft = getComposerDraftSnapshot(AGENT_NATIVE_DRAFT_KEY).text.trim();
    if (draft.length === 0 || !signedIn) return;
    clearComposerDraftContent(AGENT_NATIVE_DRAFT_KEY);
    void chat.send(draft);
    if (workspace.settingsOpen || workspace.state.selectedTab !== "threads") showChats();
    else navigation.dispatch({ type: "send" });
  };

  const bottomSwipe = usePanGesture({
    enabled: !isWide && !focused && openIds.length > 1,
    activeOffsetX: [-16, 16],
    failOffsetY: [-12, 12],
    onDeactivate: (event) => {
      if (event.canceled) return;
      if (event.translationX < -36 || event.velocityX < -400) {
        runOnJS(cycleOpenApp)(1);
      } else if (event.translationX > 36 || event.velocityX > 400) {
        runOnJS(cycleOpenApp)(-1);
      }
    },
  });

  const promptBar = (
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
          <Pressable
            accessibilityLabel={gt("Add attachment")}
            accessibilityRole="button"
            className="items-center justify-center rounded-full active:opacity-70"
            style={{ width: controlSize, height: controlSize }}
          >
            <SymbolView name="plus" size={20} tintColorClassName="accent-icon" type="monochrome" />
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
            placeholder={signedIn ? gt("Ask anything") : gt("Sign in to chat")}
            onChangeText={(value) => setComposerDraftText(AGENT_NATIVE_DRAFT_KEY, value)}
            onFocus={() => {
              setFocused(true);
              setPhoneAppsOpen(false);
            }}
            onBlur={() => setFocused(false)}
            onSubmit={() => send()}
            submitTitle={gt("Send")}
            contentInsetVertical={inset}
            scrollEnabled={contentHeight >= bodyText.lineHeight * MAX_LINES}
            onContentSizeChange={(size) => setContentHeight(size.height)}
            style={{ flex: 1 }}
            textStyle={{ ...bodyText, color: foreground }}
          />
          {signedIn ? null : (
            <Pressable
              accessibilityLabel={gt("Sign in to chat")}
              accessibilityRole="button"
              onPress={showChats}
              style={{ position: "absolute", inset: 0 }}
            />
          )}
        </View>
        {!isWide && !focused ? (
          <ExpandAppsArrow
            expanded={phoneAppsOpen}
            size={controlSize}
            onPress={() => setPhoneAppsOpen((value) => !value)}
          />
        ) : null}
        {chat.running ? (
          <ComposerActionButton
            accessibilityLabel={gt("Stop agent")}
            icon="stop.fill"
            variant="danger"
            onPress={chat.stop}
          />
        ) : (
          <ComposerActionButton
            accessibilityLabel={gt("Send")}
            icon="arrow.up"
            variant="primary"
            disabled={!hasText || !signedIn}
            onPress={send}
          />
        )}
      </View>
    </GlassSurface>
  );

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
      <View
        pointerEvents="box-none"
        onLayout={(event: LayoutChangeEvent) => setBottomRowHeight(event.nativeEvent.layout.height)}
        style={{ paddingHorizontal: BOTTOM_ROW_SIDE_GAP, paddingBottom: gap }}
      >
        {!isWide ? (
          <PhonePinnedAppsTray
            visible={phoneAppsOpen && !focused}
            activeAppId={activeAppId}
            onSelectApp={(app) => {
              selectApp(app);
              setPhoneAppsOpen(false);
            }}
            onOpenAllApps={() => {
              setPhoneAppsOpen(false);
              navigation.dispatch({ type: "tab", tab: "apps" });
            }}
            onCycleOpenApp={cycleOpenApp}
          />
        ) : null}

        {isWide ? (
          <View pointerEvents="box-none" className="flex-row items-end gap-2">
            {wideAppsExpanded ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt("Expand prompt bar")}
                onPress={() => {
                  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                  setWideAppsExpanded(false);
                }}
              >
                <GlassSurface
                  chrome="none"
                  className="items-center justify-center border border-composer-border"
                  glassEffectStyle="regular"
                  tintColor="transparent"
                  fallbackClassName="border border-composer-border bg-composer-surface"
                  style={{
                    width: rowHeight,
                    height: rowHeight,
                    borderRadius: rowHeight / 2,
                    borderCurve: "continuous",
                  }}
                >
                  <SymbolView
                    name="text.bubble"
                    size={20}
                    tintColorClassName="accent-icon"
                    type="monochrome"
                  />
                </GlassSurface>
              </Pressable>
            ) : (
              <View className="min-w-0 flex-1">{promptBar}</View>
            )}
            {!focused ? (
              <WideAppsDock
                expanded={wideAppsExpanded}
                activeAppId={activeAppId}
                height={rowHeight}
                onToggleExpand={() => setWideAppsExpanded((value) => !value)}
                onSelectApp={(app) => {
                  selectApp(app);
                  setWideAppsExpanded(false);
                }}
              />
            ) : null}
          </View>
        ) : (
          <View pointerEvents="box-none">
            <Animated.View
              pointerEvents={focused ? "none" : "box-none"}
              style={[
                {
                  position: "absolute",
                  bottom: 0,
                  left: 0,
                  zIndex: 1,
                },
                newChatStyle,
              ]}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt("New chat")}
                hitSlop={4}
                onPress={startNewChat}
              >
                <GlassSurface
                  chrome="none"
                  className="items-center justify-center border border-composer-border"
                  glassEffectStyle="regular"
                  tintColor="transparent"
                  fallbackClassName="border border-composer-border bg-composer-surface"
                  style={{
                    width: NEW_CHAT_BUTTON_SIZE,
                    height: rowHeight,
                    borderRadius: rowHeight / 2,
                    borderCurve: "continuous",
                  }}
                >
                  <SymbolView
                    name="square.and.pencil"
                    size={19}
                    tintColorClassName="accent-icon"
                    type="monochrome"
                  />
                </GlassSurface>
              </Pressable>
            </Animated.View>
            <GestureDetector gesture={bottomSwipe}>
              <Animated.View style={barStyle}>{promptBar}</Animated.View>
            </GestureDetector>
          </View>
        )}
      </View>
    </KeyboardStickyView>
  );
}
