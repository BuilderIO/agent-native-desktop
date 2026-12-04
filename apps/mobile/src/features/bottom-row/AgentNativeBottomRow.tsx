import * as Haptics from "expo-haptics";
import { useEffect, useRef, useState } from "react";
import { Pressable, View, useWindowDimensions, type LayoutChangeEvent } from "react-native";
import { KeyboardStickyView, useKeyboardState } from "react-native-keyboard-controller";
import Animated, {
  Easing,
  ReduceMotion,
  interpolate,
  useAnimatedStyle,
  useDerivedValue,
  withTiming,
} from "react-native-reanimated";
import { useGT } from "gt-react-native";

import type { ComposerEditorSelection } from "../../components/ComposerEditor";
import { ComposerActionButton } from "../../components/ComposerToolbar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { Menu } from "../../components/ui/Menu";
import { OverlayPortal } from "../../components/ui/OverlayPortal";
import { deriveFullWidthBottomBarInsets } from "../../lib/reserved-regions";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { useNativeLayoutMetrics } from "../../native/native-layout-metrics";
import { ComposerEditor, type ComposerEditorHandle } from "../../native/T3ComposerEditor";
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
import { openServerChats } from "../agent-native-chat/openServerChats";
import { useAgentNativeChat } from "../agent-native-chat/useAgentNativeChat";
import { useEmptyChat } from "../agent-native-chat/useEmptyChat";
import { useAdaptiveWorkspaceLayout } from "../layout/AdaptiveWorkspaceLayout";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { useWorkspaceTabs } from "../layout/workspace/WorkspaceTabsContext";
import { useScaledTextRole } from "../settings/appearance/useScaledTextRole";
import { useVoiceInputController } from "../voice-input/useVoiceInputController";
import {
  useAppSurface,
  useAppSurfaceChromeCollapsed,
  useAppSurfaceOverlayOpen,
} from "../workspace-apps/appViewSurface";
import { chatDrawerProgress, PortraitBottomChatBar } from "../workspace-apps/ChatDrawerOverlay";
import {
  closeCompanion,
  companionKey,
  setCompanionMode,
  showCompanion,
  useCompanion,
} from "../workspace-apps/companionStore";
import { ConnectWorkspaceSheet } from "../workspace-apps/ConnectWorkspaceSheet";
import { findCatalogApp, getReadyApps, type CatalogApp } from "../workspace-apps/mobileApps";
import { openAppsStore, useOpenAppIds } from "../workspace-apps/pinnedAppsStore";
import { useAppNavigation } from "../workspace-apps/useAppNavigation";
import { appViewPool } from "../workspace-apps/warmRuntime";
import { AppScrubberPill, AppsPopoverBackdrop, WideAppsDock, WideAppsPopover } from "./AppsDock";
import {
  AGENT_NATIVE_DRAFT_KEY,
  BOTTOM_ROW_HEIGHT,
  BOTTOM_ROW_ITEM_GAP,
  BOTTOM_ROW_SIDE_GAP,
  setBottomRowHeight,
  useBottomRowHeight,
  useBottomRowMetrics,
} from "./bottomRow";

const CONTROL_SIZE = 44;
const COMPACT_ROW_HEIGHT = 48;
const PORTRAIT_DRAWER_BAR_HEIGHT = 54;
const BORDER_TOTAL = 2;
const MAX_LINES = 5;
const EXPAND_MS = 220;

function AppsGridButton(props: {
  readonly expanded: boolean;
  readonly size: number;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.expanded ? gt("Hide all apps") : gt("Show all apps")}
      accessibilityState={{ expanded: props.expanded, selected: props.expanded }}
      hitSlop={4}
      onPress={() => {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
        props.onPress();
      }}
      className="active:opacity-75"
    >
      <GlassSurface
        pointerEvents="none"
        chrome="none"
        className="items-center justify-center border border-composer-border"
        glassEffectStyle="regular"
        tintColor="transparent"
        fallbackClassName="border border-composer-border bg-composer-surface"
        style={{
          width: props.size,
          height: props.size,
          borderRadius: props.size / 2,
          borderCurve: "continuous",
        }}
      >
        <SymbolView
          name="square.grid.2x2"
          size={18}
          tintColorClassName={props.expanded ? "accent-primary" : "accent-icon"}
          type="monochrome"
        />
      </GlassSurface>
    </Pressable>
  );
}

/** Unified Liquid Glass bottom dock: flick-up chat bar on portrait apps, composer in drawer and landscape split. */
export function AgentNativeBottomRow() {
  const gt = useGT();
  const chat = useAgentNativeChat();
  const { gap, keyboardOffset } = useBottomRowMetrics();
  const workspace = useWorkspaceTabs()!;
  const selectTab = useSelectWorkspaceTab();
  const navigation = useAppNavigation();
  const { openWorkspaceTab } = useAdaptiveWorkspaceLayout();
  const bodyText = useScaledTextRole("body");
  const foreground = useUniwindTheme()["--color-foreground"];
  const { text } = useComposerDraft(AGENT_NATIVE_DRAFT_KEY);
  const keyboardVisible = useKeyboardState((keyboard) => keyboard.isVisible);
  const [focused, setFocused] = useState(false);
  const [liftsWithKeyboard, setLiftsWithKeyboard] = useState(false);
  if (focused && !liftsWithKeyboard) setLiftsWithKeyboard(true);
  if (!focused && !keyboardVisible && liftsWithKeyboard) setLiftsWithKeyboard(false);
  const [contentHeight, setContentHeight] = useState(0);
  const [selection, setSelection] = useState<ComposerEditorSelection>({ start: 0, end: 0 });
  const [appsPopoverOpen, setAppsPopoverOpen] = useState(false);
  const [connectWorkspaceOpen, setConnectWorkspaceOpen] = useState(false);
  const editorRef = useRef<ComposerEditorHandle>(null);
  const pendingDrawerFocusRef = useRef(false);
  const bottomRowHeight = useBottomRowHeight();

  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const controlInsets = deriveFullWidthBottomBarInsets(useNativeLayoutMetrics());

  const surface = useAppSurface();
  const surfaceOverlayOpen = useAppSurfaceOverlayOpen();
  const tucked = useAppSurfaceChromeCollapsed() && !focused;
  const onChatTab = !workspace.settingsOpen && workspace.state.selectedTab === "threads";
  const isLandscapeSplit = onChatTab && surface?.split === true;
  const isLandscapeCollapsed = isLandscapeSplit && surface?.splitCollapsed === true;
  const portraitDrawerActive = onChatTab && surface?.drawerMode === true;
  const portraitDrawerOpen = portraitDrawerActive && !surface.interactive;
  const splitRight =
    isLandscapeSplit && !isLandscapeCollapsed && surface.chatRight !== undefined
      ? surface.chatRight
      : null;
  const legacyAppSurface =
    onChatTab && surface && !surface.split && !surface.drawerMode && surface.interactive
      ? surface
      : null;
  const isWideNoSplit = !isLandscapeSplit && windowWidth >= 600;
  const rowHeight = legacyAppSurface
    ? COMPACT_ROW_HEIGHT
    : portraitDrawerActive && !portraitDrawerOpen
      ? PORTRAIT_DRAWER_BAR_HEIGHT
      : BOTTOM_ROW_HEIGHT;
  const newChatWidth = rowHeight + BOTTOM_ROW_ITEM_GAP;

  const threadId = useActiveAgentNativeThread();
  const cKey = companionKey(AGENT_NATIVE_ENVIRONMENT_ID, threadId);
  const companion = useCompanion(cKey);
  const openIds = useOpenAppIds();
  const activeAppId =
    companion && (companion.mode === "app" || splitRight !== null) ? companion.app : null;
  const activeCatalogApp = legacyAppSurface ? findCatalogApp(legacyAppSurface.baseUrl) : undefined;

  const signedIn = chat.auth === "signed-in";
  const hasText = text.trim().length > 0;
  const activeAppName = surface?.name ?? companion?.name ?? null;
  const emptyChat = useEmptyChat({
    threadId,
    feed: chat.feed ?? [],
    pendingApprovals: chat.pendingApprovals,
  });
  // Hide the portrait New chat button when already viewing an empty new chat.
  const showPortraitNewChat =
    !isWideNoSplit &&
    !isLandscapeSplit &&
    legacyAppSurface === null &&
    !portraitDrawerActive &&
    !(onChatTab && emptyChat);

  const voiceInput = useVoiceInputController({
    ownerKey: signedIn ? AGENT_NATIVE_DRAFT_KEY : null,
    label: activeAppName ? gt("Ask about {name}", { name: activeAppName }) : gt("Ask anything"),
    readDraftMessage: () => getComposerDraftSnapshot(AGENT_NATIVE_DRAFT_KEY).text,
    selection,
    disabled: !signedIn || chat.running,
    hidden: false,
    onChangeDraftMessage: (value) => setComposerDraftText(AGENT_NATIVE_DRAFT_KEY, value),
    onChangeSelection: setSelection,
  });

  const expand = useDerivedValue(() =>
    withTiming(focused ? 1 : 0, {
      duration: EXPAND_MS,
      easing: Easing.out(Easing.cubic),
      reduceMotion: ReduceMotion.System,
    }),
  );
  const drawerProgress = chatDrawerProgress(cKey);
  const barStyle = useAnimatedStyle(() => ({
    marginLeft: !showPortraitNewChat ? 0 : interpolate(expand.value, [0, 1], [newChatWidth, 0]),
  }));
  const newChatStyle = useAnimatedStyle(() => ({
    opacity: 1 - expand.value,
    transform: [{ translateX: -24 * expand.value }],
  }));
  const tuck = useDerivedValue(() =>
    withTiming(tucked ? 1 : 0, {
      duration: tucked ? 220 : 280,
      easing: Easing.out(Easing.cubic),
      reduceMotion: ReduceMotion.System,
    }),
  );
  const tuckDistance = bottomRowHeight + controlInsets.bottom + 16;
  const tuckStyle = useAnimatedStyle(() => ({
    opacity: 1 - tuck.value,
    transform: [{ translateY: tuck.value * tuckDistance }],
  }));
  const closedDrawerBarStyle = useAnimatedStyle(() => ({
    opacity: Math.max(0, Math.min(1, 1 - drawerProgress.value * 4)),
  }));

  const controlSize = Math.min(CONTROL_SIZE, rowHeight - BORDER_TOTAL);
  const innerPad = Math.max(0, Math.floor((rowHeight - BORDER_TOTAL - controlSize) / 2));
  const inset = Math.round((controlSize - bodyText.lineHeight) / 2);
  const isMultiLine = text.includes("\n") || contentHeight > bodyText.lineHeight + 6;
  const editorHeight = isMultiLine
    ? Math.min(bodyText.lineHeight * MAX_LINES + 2 * inset, contentHeight + 2 * inset)
    : controlSize;

  const showChats = () => {
    workspace.dispatch({ type: "select", tab: "threads" });
    openWorkspaceTab("threads", { columns: false });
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
    if (workspace.settingsOpen || workspace.state.selectedTab !== "threads") showChats();
  };

  const openPortraitDrawer = (options?: { readonly focusComposer?: boolean }) => {
    setAppsPopoverOpen(false);
    pendingDrawerFocusRef.current = options?.focusComposer === true;
    setCompanionMode(cKey, "chat");
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses the composer and opens the keyboard right when the user taps the collapsed chat bar
  useEffect(() => {
    if (!portraitDrawerOpen || !pendingDrawerFocusRef.current) return;
    pendingDrawerFocusRef.current = false;
    const frame = requestAnimationFrame(() => editorRef.current?.focus());
    const retry = setTimeout(() => editorRef.current?.focus(), 140);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(retry);
    };
  }, [portraitDrawerOpen]);

  const send = () => {
    const draft = getComposerDraftSnapshot(AGENT_NATIVE_DRAFT_KEY).text.trim();
    if (draft.length === 0 || !signedIn || voiceInput.blocksSubmission) return;
    clearComposerDraftContent(AGENT_NATIVE_DRAFT_KEY);
    void chat.send(draft);
    if (workspace.settingsOpen || workspace.state.selectedTab !== "threads") showChats();
    else navigation.dispatch({ type: "send" });
  };

  const placeholder = !signedIn
    ? gt("Sign in to chat")
    : activeAppName && (legacyAppSurface || portraitDrawerActive)
      ? gt("Ask about {name}…", { name: activeAppName })
      : gt("Ask anything");

  const composerMenu = (
    <Menu
      shouldOpenOnLongPress={false}
      actions={[
        { id: "new-chat", title: gt("New chat"), image: "square.and.pencil" },
        { id: "apps", title: gt("Apps"), image: "square.grid.2x2" },
        { id: "servers", title: gt("Your servers"), image: "server.rack" },
        { id: "settings", title: gt("Settings"), image: "gearshape" },
      ]}
      onPressAction={({ nativeEvent }) => {
        void Haptics.selectionAsync().catch(() => {});
        if (nativeEvent.event === "new-chat") startNewChat();
        else if (nativeEvent.event === "apps") selectTab("apps");
        else if (nativeEvent.event === "servers") openServerChats();
        else if (nativeEvent.event === "settings") selectTab("settings");
      }}
    >
      <Pressable
        accessibilityLabel={gt("More actions")}
        accessibilityRole="button"
        onPress={() => {}}
        className="items-center justify-center rounded-full active:opacity-70"
        style={{ width: controlSize, height: controlSize }}
      >
        <SymbolView name="plus" size={19} tintColorClassName="accent-icon" type="monochrome" />
      </Pressable>
    </Menu>
  );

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
        paddingVertical: innerPad,
      }}
    >
      <View className="flex-row items-end">
        {legacyAppSurface === null ? composerMenu : null}
        <View
          className="min-w-0 flex-1"
          style={{ height: editorHeight, marginLeft: legacyAppSurface === null ? 0 : 12 }}
        >
          <ComposerEditor
            ref={editorRef}
            multiline
            value={text}
            readOnly={!signedIn || voiceInput.freezesEditor}
            placeholder={placeholder}
            onChangeText={(value) => setComposerDraftText(AGENT_NATIVE_DRAFT_KEY, value)}
            onSelectionChange={(next) => setSelection(next)}
            onFocus={() => setFocused(true)}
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
        {voiceInput.isAvailable && !hasText && !chat.running ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              voiceInput.isBusy ? gt("Stop dictation") : gt("Start voice dictation")
            }
            onPress={() => {
              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
              if (voiceInput.isBusy) void voiceInput.stop();
              else voiceInput.start();
            }}
            className="items-center justify-center rounded-full active:opacity-70"
            style={{ width: controlSize, height: controlSize }}
          >
            <SymbolView
              name={voiceInput.isBusy ? "stop.fill" : "mic"}
              size={19}
              tintColorClassName={voiceInput.isBusy ? "accent-danger-foreground" : "accent-icon"}
              type="monochrome"
            />
          </Pressable>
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
            disabled={!hasText || !signedIn || voiceInput.blocksSubmission}
            onPress={send}
          />
        )}
      </View>
    </GlassSurface>
  );

  const availableWidth =
    windowWidth - controlInsets.left - controlInsets.right - BOTTOM_ROW_SIDE_GAP * 2;
  const showAppsPopover = appsPopoverOpen && !keyboardVisible && !connectWorkspaceOpen;

  const appsPopoverBlocked =
    keyboardVisible ||
    workspace.settingsOpen ||
    isLandscapeCollapsed ||
    surfaceOverlayOpen ||
    tucked;
  if (appsPopoverOpen && appsPopoverBlocked) setAppsPopoverOpen(false);

  if (workspace.settingsOpen || isLandscapeCollapsed || surfaceOverlayOpen) return null;

  const appsControl = isWideNoSplit ? (
    <WideAppsDock
      expanded={appsPopoverOpen}
      activeAppId={activeAppId}
      height={rowHeight}
      onToggleExpand={() => setAppsPopoverOpen((value) => !value)}
      onSelectApp={(app) => {
        selectApp(app);
        setAppsPopoverOpen(false);
      }}
    />
  ) : (
    <AppsGridButton
      expanded={appsPopoverOpen}
      size={rowHeight}
      onPress={() => setAppsPopoverOpen((value) => !value)}
    />
  );

  const dockContent = (
    <KeyboardStickyView
      enabled={liftsWithKeyboard}
      offset={{ closed: 0, opened: keyboardOffset }}
      pointerEvents="box-none"
      style={{
        position: "absolute",
        left: controlInsets.left,
        right:
          splitRight === null
            ? controlInsets.right
            : Math.max(controlInsets.right, windowWidth - splitRight),
        bottom: controlInsets.bottom,
      }}
    >
      <Animated.View
        pointerEvents={tucked ? "none" : "box-none"}
        style={[{ paddingHorizontal: BOTTOM_ROW_SIDE_GAP, paddingBottom: gap }, tuckStyle]}
      >
        <View
          pointerEvents="box-none"
          onLayout={(event: LayoutChangeEvent) =>
            setBottomRowHeight(event.nativeEvent.layout.height + gap)
          }
        >
          {portraitDrawerActive && !portraitDrawerOpen && surface ? (
            <Animated.View
              pointerEvents="box-none"
              className="flex-row items-center gap-2"
              style={closedDrawerBarStyle}
            >
              <PortraitBottomChatBar
                companionKey={cKey}
                appName={surface.name}
                height={PORTRAIT_DRAWER_BAR_HEIGHT}
                onOpenDrawer={openPortraitDrawer}
              />
              {appsControl}
            </Animated.View>
          ) : portraitDrawerActive && portraitDrawerOpen ? (
            <View pointerEvents="box-none" className="flex-row items-end gap-2">
              <View className="min-w-0 flex-1">{promptBar}</View>
              {!keyboardVisible ? appsControl : null}
            </View>
          ) : isLandscapeSplit ? (
            <View pointerEvents="box-none" className="flex-row items-end gap-2">
              <View className="min-w-0 flex-1">{promptBar}</View>
              {!keyboardVisible ? (
                <AppsGridButton
                  expanded={appsPopoverOpen}
                  size={rowHeight}
                  onPress={() => setAppsPopoverOpen((value) => !value)}
                />
              ) : null}
            </View>
          ) : isWideNoSplit ? (
            <View pointerEvents="box-none" className="flex-row items-end gap-2">
              <View className="min-w-0 flex-1">{promptBar}</View>
              {!keyboardVisible ? appsControl : null}
            </View>
          ) : legacyAppSurface !== null ? (
            <View pointerEvents="box-none" className="flex-row items-end gap-2">
              {!focused ? (
                <AppScrubberPill
                  appName={legacyAppSurface.name}
                  icon={activeCatalogApp?.icon}
                  height={rowHeight}
                  canCycle={openIds.length > 1}
                  onCycle={cycleOpenApp}
                  onOpenSwitcher={() => selectTab("apps")}
                />
              ) : null}
              <View className="min-w-0 flex-1">{promptBar}</View>
            </View>
          ) : (
            <View pointerEvents="box-none" className="flex-row items-end gap-2">
              <View pointerEvents="box-none" className="min-w-0 flex-1">
                {showPortraitNewChat ? (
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
                        pointerEvents="none"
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
                          name="square.and.pencil"
                          size={19}
                          tintColorClassName="accent-icon"
                          type="monochrome"
                        />
                      </GlassSurface>
                    </Pressable>
                  </Animated.View>
                ) : null}
                <Animated.View style={barStyle}>{promptBar}</Animated.View>
              </View>
              {!keyboardVisible ? appsControl : null}
            </View>
          )}
        </View>
      </Animated.View>
    </KeyboardStickyView>
  );

  return (
    <>
      {portraitDrawerActive ? (
        <OverlayPortal>
          <View
            pointerEvents="box-none"
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              zIndex: 20,
              elevation: 22,
            }}
          >
            {dockContent}
          </View>
        </OverlayPortal>
      ) : (
        dockContent
      )}
      {showAppsPopover ? (
        <OverlayPortal>
          <View
            pointerEvents="box-none"
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              zIndex: 100,
              elevation: 26,
            }}
          >
            <AppsPopoverBackdrop onDismiss={() => setAppsPopoverOpen(false)} />
            <View
              pointerEvents="box-none"
              style={{
                position: "absolute",
                ...(splitRight !== null
                  ? { left: controlInsets.left + BOTTOM_ROW_SIDE_GAP }
                  : { right: controlInsets.right + BOTTOM_ROW_SIDE_GAP }),
                bottom: controlInsets.bottom + bottomRowHeight + 4,
              }}
            >
              <WideAppsPopover
                activeAppId={activeAppId}
                maxWidth={availableWidth}
                maxHeight={Math.min(440, Math.round(windowHeight * 0.56))}
                onSelectApp={(app) => {
                  selectApp(app);
                  setAppsPopoverOpen(false);
                }}
                onConnectWorkspace={() => {
                  setAppsPopoverOpen(false);
                  setConnectWorkspaceOpen(true);
                }}
                onClose={() => setAppsPopoverOpen(false)}
              />
            </View>
          </View>
        </OverlayPortal>
      ) : null}
      {connectWorkspaceOpen ? (
        <ConnectWorkspaceSheet
          onConnected={(connected) => {
            const first =
              getReadyApps().find(
                (candidate) =>
                  candidate.workspaceId === connected.workspaceId &&
                  candidate.baseUrl.endsWith("/dispatch"),
              ) ??
              getReadyApps().find((candidate) => candidate.workspaceId === connected.workspaceId);
            if (first) selectApp(first);
          }}
          onClose={() => setConnectWorkspaceOpen(false)}
        />
      ) : null}
    </>
  );
}
