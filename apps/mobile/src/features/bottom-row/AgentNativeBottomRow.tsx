import { editorApp } from "../workspace-apps/editorCompanion";
import { phoneEditor, usePhoneEditor } from "../workspace-apps/phoneEditor";
import * as Dialog from "../../components/ui/Dialog";
import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";
import * as Haptics from "expo-haptics";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Pressable, View, useWindowDimensions, type LayoutChangeEvent } from "react-native";
import { KeyboardStickyView, useKeyboardState } from "react-native-keyboard-controller";
import Animated, {
  Easing,
  ReduceMotion,
  interpolate,
  makeMutable,
  useAnimatedStyle,
  useDerivedValue,
  withTiming,
} from "react-native-reanimated";
import { useGT, useMessages } from "gt-react-native";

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
import {
  ComposerDictationCancelAction,
  ComposerDictationDraftContent,
  ComposerDictationError,
  ComposerDictationPrimaryAction,
  ComposerDictationStartAction,
  ComposerDictationStatus,
  ComposerDictationToolbar,
} from "../voice-input/ComposerDictationControl";
import { useVoiceInputController } from "../voice-input/useVoiceInputController";
import { resolveVoiceComposerPresentation } from "../voice-input/voiceInputPresentation";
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
const IDLE_VOICE_STATE: VoiceInputState = { phase: "idle", error: null, errorAction: null };
const EMPTY_AUDIO_LEVELS = makeMutable<ReadonlyArray<number>>([]);
const ZERO_SELECTION: ComposerEditorSelection = { start: 0, end: 0 };

function AppsGridButton(props: {
  readonly expanded: boolean;
  readonly size: number;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.expanded ? gt`Hide all apps` : gt`Show all apps`}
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
  const resolveMessage = useMessages();
  const chat = useAgentNativeChat();
  const { gap, keyboardOffset } = useBottomRowMetrics();
  const workspace = useWorkspaceTabs()!;
  const selectTab = useSelectWorkspaceTab();
  const navigation = useAppNavigation();
  const { openWorkspaceTab, selectDetail } = useAdaptiveWorkspaceLayout();
  const bodyText = useScaledTextRole("body");
  const foreground = useUniwindTheme()["--color-foreground"];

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
  const sendOnCommitRef = useRef(false);
  const sendVoiceMessageRef = useRef<(spoken: string) => void>(() => {});
  const bottomRowHeight = useBottomRowHeight();

  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const controlInsets = deriveFullWidthBottomBarInsets(useNativeLayoutMetrics());

  const surface = useAppSurface();
  const surfaceOverlayOpen = useAppSurfaceOverlayOpen();
  const chromeCollapsed = useAppSurfaceChromeCollapsed();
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

  const editorUrl =
    onChatTab && companion?.editor && surface?.baseUrl === companion.baseUrl
      ? companion.baseUrl
      : undefined;
  const editor = usePhoneEditor(editorUrl);
  const editTarget = editorUrl && companion?.editor?.macApp?.canEdit ? editorUrl : undefined;
  const draftKey = editTarget || editor ? "edit:" + editorUrl : AGENT_NATIVE_DRAFT_KEY;
  const { text } = useComposerDraft(draftKey);
  const signedIn = editTarget || editor ? !!editor : chat.auth === "signed-in";
  const running = !editTarget && !editor && chat.running;
  const [submitting, setSubmitting] = useState(false);
  const submitEdit = async (prompt: string) => {
    if (!editor || submitting || phoneEditor(editorUrl) !== editor) return;
    if (!editor.ready) {
      setCompanionMode(cKey, "app");
      return;
    }
    if (prompt.length > 8000) {
      Dialog.alert(gt`Please shorten your request.`);
      return;
    }
    setSubmitting(true);
    const id = await editor.send(prompt).catch(() => null);
    setSubmitting(false);
    if (!id) {
      Dialog.alert(
        gt`Couldn’t start editing`,
        gt`Check that Agent Native is open on ${{ mac: editor.mac }} and set to Auto. Your message is still here.`,
      );
      return;
    }
    if (getComposerDraftSnapshot(draftKey).text.trim() === prompt)
      clearComposerDraftContent(draftKey);
    if (phoneEditor(editorUrl)?.environmentId !== editor.environmentId) return;
    setCompanionMode(cKey, "app");
    selectDetail?.({
      name: "Thread",
      params: { environmentId: editor.environmentId, threadId: id },
    });
  };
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps async collapsed-bar voice commits bound to the latest signed-in chat sender
  useLayoutEffect(() => {
    sendVoiceMessageRef.current = (spoken: string) => {
      if (!signedIn) return;
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      if (editor) {
        setComposerDraftText(draftKey, spoken);
        void submitEdit(spoken);
      } else void chat.send(spoken);
    };
  });

  const portraitCollapsed = portraitDrawerActive && !portraitDrawerOpen;
  const voiceInput = useVoiceInputController({
    ownerKey: signedIn ? draftKey : null,
    label: activeAppName ? gt`Ask about ${{ name: activeAppName }}` : gt`Ask anything`,
    readDraftMessage: () =>
      sendOnCommitRef.current ? "" : getComposerDraftSnapshot(draftKey).text,
    selection: portraitCollapsed ? ZERO_SELECTION : selection,
    disabled: !signedIn || running,
    hidden: false,
    onChangeDraftMessage: (value) => {
      if (sendOnCommitRef.current) {
        sendOnCommitRef.current = false;
        const spoken = value.trim();
        if (spoken.length > 0) sendVoiceMessageRef.current(spoken);
        return;
      }
      setComposerDraftText(draftKey, value);
    },
    onChangeSelection: setSelection,
  });
  const voiceState = voiceInput.state ?? IDLE_VOICE_STATE;
  const voiceAudioLevels = voiceInput.audioLevels ?? EMPTY_AUDIO_LEVELS;
  const voiceElapsedSeconds = voiceInput.elapsedSeconds ?? 0;
  const voicePresentation = resolveVoiceComposerPresentation(
    voiceState,
    voiceElapsedSeconds,
    resolveMessage,
  );
  const voiceActive = voicePresentation.statusKind === "active";
  const voiceError = voiceState.phase === "error" ? voiceState.error : null;
  const tucked = chromeCollapsed && !focused && !voiceInput.isBusy;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears collapsed-bar auto-send flag when dictation ends via cancel, error, or backgrounding
  useEffect(() => {
    if (voiceState.phase === "idle" || voiceState.phase === "error") {
      sendOnCommitRef.current = false;
    }
  }, [voiceState.phase]);

  const startCollapsedVoice = () => {
    if (!signedIn || running || !voiceInput.isAvailable) return;
    setAppsPopoverOpen(false);
    sendOnCommitRef.current = true;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    voiceInput.start();
  };

  const startComposerVoice = () => {
    if (!signedIn || running || !voiceInput.isAvailable) return;
    setAppsPopoverOpen(false);
    sendOnCommitRef.current = false;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    voiceInput.start();
  };

  const confirmVoice = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    void voiceInput.stop();
  };

  const cancelVoice = () => {
    sendOnCommitRef.current = false;
    void Haptics.selectionAsync().catch(() => {});
    voiceInput.cancel?.();
  };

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
    const draft = getComposerDraftSnapshot(draftKey).text.trim();
    if (draft.length === 0 || !signedIn || voiceInput.blocksSubmission) return;
    if (editor) {
      void submitEdit(draft);
      return;
    }
    clearComposerDraftContent(draftKey);
    void chat.send(draft);
    if (workspace.settingsOpen || workspace.state.selectedTab !== "threads") showChats();
    else navigation.dispatch({ type: "send" });
  };

  const placeholder =
    editor || editTarget
      ? gt`Edit ${{ app: activeAppName ?? gt`App` }} on Mac…`
      : !signedIn
        ? gt`Sign in to chat`
        : activeAppName && (legacyAppSurface || portraitDrawerActive)
          ? gt`Ask about ${{ name: activeAppName }}…`
          : gt`Ask anything`;

  const composerMenu = (
    <Menu
      shouldOpenOnLongPress={false}
      actions={[
        ...(companion?.editor?.id === "t3" && companion.editor.macId
          ? [{ id: "website", title: gt`Use website`, image: "globe" }]
          : []),
        { id: "new-chat", title: gt`New chat`, image: "square.and.pencil" },
        { id: "apps", title: gt`Apps`, image: "square.grid.2x2" },
        { id: "servers", title: gt`Your servers`, image: "server.rack" },
        { id: "settings", title: gt`Settings`, image: "gearshape" },
      ]}
      onPressAction={({ nativeEvent }) => {
        void Haptics.selectionAsync().catch(() => {});
        if (nativeEvent.event === "new-chat") startNewChat();
        else if (nativeEvent.event === "website") selectApp(editorApp({ id: "t3" }));
        else if (nativeEvent.event === "apps") selectTab("apps");
        else if (nativeEvent.event === "servers") openServerChats();
        else if (nativeEvent.event === "settings") selectTab("settings");
      }}
    >
      <Pressable
        accessibilityLabel={gt`More actions`}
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
        overflow: "hidden",
        paddingVertical: innerPad,
      }}
    >
      <ComposerDictationError error={voiceError} onDismiss={cancelVoice} />
      <ComposerDictationDraftContent className="flex-row items-end" compact hidden={voiceActive}>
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
            onChangeText={(value) => setComposerDraftText(draftKey, value)}
            onSelectionChange={(next) => setSelection(next)}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onSubmit={() => send()}
            submitTitle={gt`Send`}
            contentInsetVertical={inset}
            scrollEnabled={contentHeight >= bodyText.lineHeight * MAX_LINES}
            onContentSizeChange={(size) => setContentHeight(size.height)}
            style={{ flex: 1 }}
            textStyle={{ ...bodyText, color: foreground }}
          />
          {signedIn ? null : (
            <Pressable
              accessibilityLabel={gt`Sign in to chat`}
              accessibilityRole="button"
              onPress={showChats}
              style={{ position: "absolute", inset: 0 }}
            />
          )}
        </View>
        {!running ? (
          <ComposerDictationStartAction
            state={voiceState}
            isAvailable={voiceInput.isAvailable}
            disabled={!signedIn || voiceInput.blocksSubmission}
            onStart={startComposerVoice}
            onCancel={cancelVoice}
          />
        ) : null}
        {running ? (
          <ComposerActionButton
            accessibilityLabel={gt`Stop agent`}
            icon="stop.fill"
            variant="danger"
            onPress={chat.stop}
          />
        ) : (
          <ComposerActionButton
            accessibilityLabel={gt`Send`}
            icon="arrow.up"
            variant="primary"
            disabled={
              submitting ||
              editor?.ready === false ||
              !hasText ||
              !signedIn ||
              voiceInput.blocksSubmission
            }
            onPress={send}
          />
        )}
      </ComposerDictationDraftContent>
      <View
        accessibilityElementsHidden={!voiceActive}
        collapsable={false}
        importantForAccessibility={voiceActive ? "auto" : "no-hide-descendants"}
        pointerEvents={voiceActive ? "auto" : "none"}
        style={{ position: "absolute", bottom: innerPad, left: 4, right: 4 }}
      >
        <ComposerDictationToolbar showsDictation={voiceActive} visible={voiceActive}>
          <View className="h-[44px] flex-row items-center">
            <ComposerDictationCancelAction
              presentation={voicePresentation}
              onCancel={cancelVoice}
            />
            <ComposerDictationStatus
              audioLevels={voiceAudioLevels}
              elapsedSeconds={voiceElapsedSeconds}
              phase={voiceState.phase}
              presentation={voicePresentation}
            />
            <ComposerDictationPrimaryAction
              state={voiceState}
              presentation={voicePresentation}
              isAvailable={voiceInput.isAvailable}
              disabled={!signedIn || running}
              onStart={startComposerVoice}
              onConfirm={confirmVoice}
              onCancel={cancelVoice}
            />
          </View>
        </ComposerDictationToolbar>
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
    tucked ||
    voiceInput.isBusy;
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
              className="flex-row items-end gap-2"
              style={closedDrawerBarStyle}
            >
              <PortraitBottomChatBar
                companionKey={cKey}
                appName={surface.name}
                editOnMac={!!editor || !!editTarget}
                height={PORTRAIT_DRAWER_BAR_HEIGHT}
                running={running}
                stopAction={
                  <ComposerActionButton
                    accessibilityLabel={gt`Stop agent`}
                    icon="stop.fill"
                    variant="danger"
                    onPress={chat.stop}
                  />
                }
                voice={{
                  isAvailable: voiceInput.isAvailable,
                  disabled: !signedIn || running,
                  state: voiceState,
                  audioLevels: voiceAudioLevels,
                  elapsedSeconds: voiceElapsedSeconds,
                  onStart: startCollapsedVoice,
                  onConfirm: confirmVoice,
                  onCancel: cancelVoice,
                }}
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
                      accessibilityLabel={gt`New chat`}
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
                onOpenSettings={() => {
                  setAppsPopoverOpen(false);
                  selectTab("settings");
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
