import { webApps } from "../workspace-apps/launcherEditors";
import { editorApp } from "../workspace-apps/editorCompanion";
import {
  beginPhoneEditSend,
  editSessionKey,
  ensurePhoneEditRequestId,
  failPhoneEditSend,
  isMacAppEditable,
  markPhoneEditWorking,
  notePhoneEditStopped,
  phoneEditorTarget,
  recordPhoneEditAttempt,
  requirePhoneEditSetup,
  usePhoneEditSession,
  usePhoneEditorTarget,
} from "../workspace-apps/phoneEditor";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import * as Schema from "effect/Schema";
import { DesktopHandoffError, ThreadId, type DesktopHandoffErrorReason } from "@t3tools/contracts";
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
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { Menu } from "../../components/ui/Menu";
import { OverlayPortal } from "../../components/ui/OverlayPortal";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { deriveFullWidthBottomBarInsets } from "../../lib/reserved-regions";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { useNativeLayoutMetrics } from "../../native/native-layout-metrics";
import { ComposerEditor, type ComposerEditorHandle } from "../../native/T3ComposerEditor";
import { useThreadDetail } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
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
import { useEditPhoneApp } from "../mac-handoff/macHandoffState";
import { useScaledTextRole } from "../settings/appearance/useScaledTextRole";
import {
  ComposerDictationButton,
  ComposerDictationError,
  VoiceWaveform,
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
import { findCatalogApp, type CatalogApp } from "../workspace-apps/mobileApps";
import { openAppsStore, useOpenAppIds } from "../workspace-apps/pinnedAppsStore";
import { useAppNavigation } from "../workspace-apps/useAppNavigation";
import { appViewPool } from "../workspace-apps/warmRuntime";
import { AppScrubberPill, WideAppsDock } from "./AppsDock";
import {
  AGENT_NATIVE_DRAFT_KEY,
  BOTTOM_ROW_HEIGHT,
  BOTTOM_ROW_ITEM_GAP,
  BOTTOM_ROW_SIDE_GAP,
  setBottomRowHeight,
  useBottomRowHeight,
  useBottomRowMetrics,
} from "./bottomRow";

const isDesktopHandoffError = Schema.is(DesktopHandoffError);
const CONTROL_SIZE = 44;
const COMPACT_ROW_HEIGHT = 48;
const PORTRAIT_DRAWER_BAR_HEIGHT = 54;
const BORDER_TOTAL = 2;
const MAX_LINES = 5;
const EXPAND_MS = 220;
const IDLE_VOICE_STATE: VoiceInputState = { phase: "idle", error: null, errorAction: null };
const EMPTY_AUDIO_LEVELS = makeMutable<ReadonlyArray<number>>([]);
const ZERO_SELECTION: ComposerEditorSelection = { start: 0, end: 0 };

function AppsGridButton(props: { readonly size: number; readonly onPress: () => void }) {
  const gt = useGT();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Show all apps`}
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
          tintColorClassName="accent-icon"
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
  const { openWorkspaceTab } = useAdaptiveWorkspaceLayout();
  const bodyText = useScaledTextRole("body");
  const foreground = useUniwindTheme()["--color-foreground"];
  const { colorScheme } = useControlTheme();
  const sendEditCommand = useEditPhoneApp();
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn, { reportFailure: false });

  const keyboardVisible = useKeyboardState((keyboard) => keyboard.isVisible);
  const [focused, setFocused] = useState(false);
  const [liftsWithKeyboard, setLiftsWithKeyboard] = useState(false);
  if (focused && !liftsWithKeyboard) setLiftsWithKeyboard(true);
  if (!focused && !keyboardVisible && liftsWithKeyboard) setLiftsWithKeyboard(false);
  const [contentHeight, setContentHeight] = useState(0);
  const [selection, setSelection] = useState<ComposerEditorSelection>({ start: 0, end: 0 });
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
  const macTarget = usePhoneEditorTarget(editorUrl);
  const isMacEditSurface = Boolean(
    editorUrl && isMacAppEditable(macTarget, companion?.editor?.macApp?.canEdit),
  );
  const macSessionKey = macTarget
    ? editSessionKey(macTarget.environmentId, macTarget.appId)
    : companion?.editor
      ? editSessionKey(companion.editor.macId ?? "mac", companion.editor.id)
      : undefined;
  const editSession = usePhoneEditSession(macSessionKey);
  const macThreadRef =
    macTarget && editSession?.threadId
      ? { environmentId: macTarget.environmentId, threadId: ThreadId.make(editSession.threadId) }
      : null;
  const macThreadDetail = useThreadDetail(macThreadRef);
  const phoneRun =
    editSession?.messageId && macThreadDetail
      ? (macThreadDetail.projection.runs.findLast(
          (run) => run.userMessageId === editSession.messageId,
        ) ?? null)
      : null;
  const phoneRunActive = Boolean(
    phoneRun &&
    (phoneRun.status === "queued" ||
      phoneRun.status === "preparing" ||
      phoneRun.status === "starting" ||
      phoneRun.status === "running" ||
      phoneRun.status === "waiting"),
  );
  const draftKey = isMacEditSurface && editorUrl ? "edit:" + editorUrl : AGENT_NATIVE_DRAFT_KEY;
  const { text } = useComposerDraft(draftKey);
  const signedIn = isMacEditSurface ? true : chat.auth === "signed-in";
  const editSending = isMacEditSurface && editSession?.phase === "sending";
  const editWorking =
    isMacEditSurface &&
    (editSession?.phase === "working" ||
      (phoneRunActive && editSession?.phase !== "saved" && editSession?.phase !== "waiting_input"));
  const running = isMacEditSurface ? editWorking : chat.running;
  const canStopMacEdit = Boolean(macTarget && editSession?.threadId && phoneRunActive && phoneRun);

  const updateReady =
    macTarget !== undefined && macTarget.latestVersion !== macTarget.openedVersion;
  const savedBanner =
    isMacEditSurface && macTarget && (editSession?.phase === "saved" || updateReady)
      ? {
          label: editSession?.phase === "saved" ? gt`Saved` : gt`Update ready`,
          onReopen: () => {
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
            macTarget.reopen();
            setCompanionMode(cKey, "app");
          },
        }
      : undefined;

  const confirmStopMacEdit = () => {
    if (!macTarget || !editSession?.threadId || !macSessionKey || !phoneRunActive || !phoneRun) {
      return;
    }
    const targetRunId = phoneRun.id;
    Dialog.confirm({
      title: gt`Stop agent?`,
      message: gt`Unsaved changes stay in the chat on ${{ mac: macTarget.mac }}.`,
      confirmText: gt`Stop`,
      cancelText: gt`Cancel`,
      destructive: true,
      onConfirm: () => {
        void interruptTurn({
          environmentId: macTarget.environmentId,
          input: { threadId: ThreadId.make(editSession.threadId!), runId: targetRunId },
        }).then((result) => {
          if (result._tag === "Success") {
            notePhoneEditStopped(macSessionKey);
          }
        });
      },
    });
  };

  const submitEdit = async (prompt: string, approvalId?: string) => {
    const target = phoneEditorTarget(editorUrl) ?? macTarget;
    if (!macSessionKey) return;
    if (editSending) return;
    const requestId = ensurePhoneEditRequestId(macSessionKey, prompt);
    recordPhoneEditAttempt(macSessionKey, {
      requestId,
      prompt,
      ...(target ? { baseVersion: target.openedVersion } : {}),
    });
    // Open the edit drawer over the app immediately so every state is visible without switching screens.
    if (portraitDrawerActive && !portraitDrawerOpen) {
      setCompanionMode(cKey, "chat");
    }
    if (!target || !target.online) {
      failPhoneEditSend(macSessionKey, {
        reason: "unavailable",
        message: target
          ? gt`${{ mac: target.mac }} is offline. Reconnect to edit.`
          : gt`Your Mac is not connected right now. Try again once connected.`,
        nextStep: "retry",
      });
      return;
    }
    if (!target.canEdit) {
      failPhoneEditSend(macSessionKey, {
        reason: "unsupported",
        message: gt`${{ app: target.appName }} cannot be edited from your phone.`,
        nextStep: "none",
      });
      return;
    }
    if (target.phoneApprovalAllowed === false) {
      failPhoneEditSend(macSessionKey, {
        reason: "insufficient_scope",
        message: gt`This phone has limited access. Full access is required to edit ${{ app: target.appName }} from your phone.`,
        nextStep: "none",
      });
      return;
    }
    if (prompt.length > 8000) {
      failPhoneEditSend(macSessionKey, {
        reason: "failed",
        message: gt`Shorten your request to under 8,000 characters.`,
        nextStep: "none",
      });
      return;
    }
    if (target.latestVersion !== target.openedVersion) {
      failPhoneEditSend(macSessionKey, {
        reason: "version_changed",
        message: gt`A newer version was saved on ${{ mac: target.mac }}. Reopen it first.`,
        nextStep: "reopen",
      });
      return;
    }

    beginPhoneEditSend(macSessionKey, {
      requestId,
      prompt,
      baseVersion: target.openedVersion,
    });

    const result = await sendEditCommand({
      environmentId: target.environmentId,
      input: {
        id: target.appId,
        version: target.openedVersion,
        prompt,
        requestId,
        supportsSetupPlan: true,
        ...(editSession?.threadId ? { threadId: editSession.threadId } : {}),
        viewport: {
          theme: colorScheme,
          width: Math.max(1, Math.round(windowWidth)),
          height: Math.max(1, Math.round(windowHeight)),
        },
        ...(approvalId ? { approvalId } : {}),
      },
    });

    if (result._tag === "Success") {
      if (result.value.setupPlan) {
        requirePhoneEditSetup(macSessionKey, result.value.setupPlan);
        return;
      }
      if (result.value.threadId) {
        if (getComposerDraftSnapshot(draftKey).text.trim() === prompt) {
          clearComposerDraftContent(draftKey);
        }
        markPhoneEditWorking(macSessionKey, {
          threadId: result.value.threadId,
          ...(result.value.messageId ? { messageId: result.value.messageId } : {}),
          baseVersion: target.openedVersion,
        });
        return;
      }
      failPhoneEditSend(macSessionKey, {
        reason: "failed",
        message: gt`Couldn't start editing on ${{ mac: target.mac }}. Try again.`,
        nextStep: "retry",
      });
      return;
    }

    const failure = squashAtomCommandFailure(result);
    const reason: DesktopHandoffErrorReason | undefined = isDesktopHandoffError(failure)
      ? failure.reason
      : undefined;
    const message =
      reason === "version_changed"
        ? gt`A newer version was saved on ${{ mac: target.mac }}. Reopen it first.`
        : reason === "busy"
          ? gt`Another change to ${{ app: target.appName }} is in progress on ${{ mac: target.mac }}.`
          : reason === "needs_auto_mode"
            ? gt`Switch Agent Native to Auto mode on ${{ mac: target.mac }} to edit from your phone.`
            : reason === "timeout"
              ? gt`Checking your change on ${{ mac: target.mac }}… Try again if it didn't start.`
              : failure instanceof Error && failure.message.trim().length > 0
                ? failure.message.trim()
                : gt`Couldn't start editing on ${{ mac: target.mac }}. Try again.`;
    const nextStep =
      reason === "version_changed"
        ? "reopen"
        : reason === "busy" && editSession?.threadId
          ? "open_chat"
          : "retry";
    failPhoneEditSend(macSessionKey, {
      ...(reason ? { reason } : {}),
      message,
      nextStep,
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
  const home = onChatTab && emptyChat;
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
      if (isMacEditSurface) {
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
    disabled: !signedIn || running || editSending,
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
  const voicePresentation = resolveVoiceComposerPresentation(voiceState, resolveMessage);
  const voiceActive =
    voiceState.phase === "recording" ||
    voiceState.phase === "transcribing" ||
    voiceState.phase === "post-processing";
  const voiceError = voiceState.phase === "error" ? voiceState.error : null;
  const tucked = chromeCollapsed && !focused && !voiceInput.isBusy && !savedBanner;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears collapsed-bar auto-send flag when dictation ends via cancel, error, or backgrounding
  useEffect(() => {
    if (voiceState.phase === "idle" || voiceState.phase === "error") {
      sendOnCommitRef.current = false;
    }
  }, [voiceState.phase]);

  const startCollapsedVoice = () => {
    if (!signedIn || running || editSending || !voiceInput.isAvailable) return;
    sendOnCommitRef.current = true;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    voiceInput.start();
  };

  const startComposerVoice = () => {
    if (!signedIn || running || editSending || !voiceInput.isAvailable) return;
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
    if (isMacEditSurface) {
      void submitEdit(draft);
      return;
    }
    clearComposerDraftContent(draftKey);
    void chat.send(draft);
    if (workspace.settingsOpen || workspace.state.selectedTab !== "threads") showChats();
    else navigation.dispatch({ type: "send" });
  };

  const placeholder = isMacEditSurface
    ? portraitDrawerOpen && editSession?.threadId
      ? gt`Reply…`
      : macTarget && !macTarget.online
        ? gt`Needs ${{ mac: macTarget.mac }} to edit`
        : gt`Edit ${{ app: activeAppName ?? gt`App` }}…`
    : !signedIn
      ? gt`Sign in to chat`
      : activeAppName && (legacyAppSurface || portraitDrawerActive)
        ? gt`Ask about ${{ name: activeAppName }}…`
        : gt`Ask anything`;

  const website = companion?.editor?.macId
    ? webApps.find((app) => app.id === companion.editor?.id)
    : undefined;
  const composerMenu = (
    <Menu
      shouldOpenOnLongPress={false}
      actions={[
        ...(website ? [{ id: "website", title: gt`Open website`, image: "globe" }] : []),
        { id: "new-chat", title: gt`New chat`, image: "square.and.pencil" },
        { id: "apps", title: gt`Apps`, image: "square.grid.2x2" },
        { id: "servers", title: gt`Your servers`, image: "server.rack" },
        { id: "settings", title: gt`Settings`, image: "gearshape" },
      ]}
      onPressAction={({ nativeEvent }) => {
        void Haptics.selectionAsync().catch(() => {});
        if (nativeEvent.event === "new-chat") startNewChat();
        else if (nativeEvent.event === "website" && website)
          selectApp(editorApp({ id: website.id }));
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

  const stopPress = isMacEditSurface ? confirmStopMacEdit : chat.stop;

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
      <ComposerDictationError
        error={voiceError}
        code={voiceState.phase === "error" ? voiceState.errorCode : undefined}
        onDismiss={cancelVoice}
      />
      <View className="flex-row items-end">
        {legacyAppSurface === null ? composerMenu : null}
        <View
          className="min-w-0 flex-1"
          style={{ height: editorHeight, marginLeft: legacyAppSurface === null ? 0 : 12 }}
        >
          {voiceActive && !hasText ? (
            <View className="flex-1 justify-center px-2">
              <VoiceWaveform audioLevels={voiceAudioLevels} height={24} />
            </View>
          ) : (
            <>
              <ComposerEditor
                ref={editorRef}
                multiline
                value={text}
                readOnly={!signedIn || voiceInput.freezesEditor || editSending}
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
                  onPress={() => {
                    if (!isMacEditSurface) void chat.signIn();
                  }}
                  style={{ position: "absolute", inset: 0 }}
                />
              )}
            </>
          )}
        </View>
        {!running && !editSending ? (
          <ComposerDictationButton
            state={voiceState}
            statusLabel={voicePresentation.statusLabel}
            isAvailable={voiceInput.isAvailable}
            disabled={!signedIn || voiceInput.blocksSubmission}
            onStart={startComposerVoice}
            onStop={confirmVoice}
            onCancel={cancelVoice}
          />
        ) : null}
        {editSending ? (
          <ComposerActionButton
            accessibilityLabel={gt`Sending…`}
            iconNode={
              <AppActivityIndicator size="small" colorClassName="accent-primary-foreground" />
            }
            variant="primary"
            disabled
          />
        ) : running && !hasText && (!isMacEditSurface || canStopMacEdit) ? (
          <ComposerActionButton
            accessibilityLabel={gt`Stop agent`}
            icon="stop.fill"
            variant="danger"
            onPress={stopPress}
          />
        ) : (
          <ComposerActionButton
            accessibilityLabel={gt`Send`}
            icon="arrow.up"
            variant="primary"
            disabled={!hasText || !signedIn || voiceInput.blocksSubmission}
            onPress={send}
          />
        )}
      </View>
    </GlassSurface>
  );

  if (
    workspace.state.selectedTab === "apps" ||
    workspace.settingsOpen ||
    isLandscapeCollapsed ||
    surfaceOverlayOpen
  )
    return null;

  const appsControl = home ? null : isWideNoSplit ? (
    <WideAppsDock
      activeAppId={activeAppId}
      height={rowHeight}
      onOpenAllApps={() => selectTab("apps")}
      onSelectApp={selectApp}
    />
  ) : (
    <AppsGridButton size={rowHeight} onPress={() => selectTab("apps")} />
  );

  const savedBannerNode = savedBanner ? (
    <GlassSurface
      chrome="none"
      className="border border-composer-border"
      glassEffectStyle="regular"
      tintColor="transparent"
      fallbackClassName="border border-composer-border bg-composer-surface"
      style={{
        borderRadius: 24,
        borderCurve: "continuous",
        overflow: "hidden",
      }}
    >
      <View className="flex-row items-center justify-between gap-3 py-2 pl-4 pr-2">
        <View className="min-w-0 flex-1 flex-row items-center gap-2">
          <SymbolView
            name="checkmark"
            size={15}
            tintColorClassName="accent-success-foreground"
            type="monochrome"
          />
          <Text className="min-w-0 flex-1 text-sm font-t3-bold text-foreground" numberOfLines={1}>
            {savedBanner.label}
          </Text>
        </View>
        <Button size="compact" tone="primary" label={gt`Reopen`} onPress={savedBanner.onReopen} />
      </View>
    </GlassSurface>
  ) : null;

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
            <Animated.View pointerEvents="box-none" className="gap-2" style={closedDrawerBarStyle}>
              {savedBannerNode}
              <View pointerEvents="box-none" className="flex-row items-end gap-2">
                <PortraitBottomChatBar
                  companionKey={cKey}
                  appName={surface.name}
                  editOnMac={isMacEditSurface}
                  editPlaceholder={
                    isMacEditSurface && macTarget && !macTarget.online
                      ? gt`Needs ${{ mac: macTarget.mac }} to edit`
                      : undefined
                  }
                  statusLabel={
                    editSending
                      ? gt`Sending…`
                      : editWorking && macTarget
                        ? gt`Working on ${{ mac: macTarget.mac }}`
                        : undefined
                  }
                  height={PORTRAIT_DRAWER_BAR_HEIGHT}
                  running={running || editSending}
                  stopAction={
                    running && (!isMacEditSurface || canStopMacEdit) ? (
                      <ComposerActionButton
                        accessibilityLabel={gt`Stop agent`}
                        icon="stop.fill"
                        variant="danger"
                        onPress={stopPress}
                      />
                    ) : undefined
                  }
                  voice={{
                    isAvailable: voiceInput.isAvailable,
                    disabled: !signedIn || running || editSending,
                    state: voiceState,
                    audioLevels: voiceAudioLevels,
                    onStart: startCollapsedVoice,
                    onConfirm: confirmVoice,
                    onCancel: cancelVoice,
                  }}
                  onOpenDrawer={openPortraitDrawer}
                />
                {appsControl}
              </View>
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
                <AppsGridButton size={rowHeight} onPress={() => selectTab("apps")} />
              ) : null}
            </View>
          ) : isWideNoSplit ? (
            <View pointerEvents="box-none" className="gap-2">
              {savedBannerNode}
              <View pointerEvents="box-none" className="flex-row items-end gap-2">
                <View className="min-w-0 flex-1">{promptBar}</View>
                {!keyboardVisible ? appsControl : null}
              </View>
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
    </>
  );
}
