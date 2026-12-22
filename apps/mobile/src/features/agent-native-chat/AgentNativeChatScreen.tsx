import {
  beginPhoneEditSend,
  dismissPhoneEditSetup,
  editSessionKey,
  ensurePhoneEditRequestId,
  failPhoneEditSend,
  isMacAppEditable,
  markPhoneEditWorking,
  notePhoneEditRunOutcome,
  notePhoneEditStopped,
  recordPhoneEditAttempt,
  requirePhoneEditSetup,
  usePhoneEditSession,
  usePhoneEditorTarget,
} from "../workspace-apps/phoneEditor";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/shell";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import * as Schema from "effect/Schema";
import {
  DesktopHandoffError,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useState } from "react";
import { Linking, Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { msg, T, useGT } from "gt-react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { Menu } from "../../components/ui/Menu";
import { Notice } from "../../components/ui/Notice";
import { Sheet } from "../../components/ui/Sheet";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { m } from "../../i18n/messages";
import { NativeStackScreenOptions } from "../../native/StackHeader";
import { useThreadDetail, useThreadShell } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  clearComposerDraftContent,
  getComposerDraftSnapshot,
  setComposerDraftText,
} from "../../state/use-composer-drafts";
import { useEditPhoneApp, useRequestDesktopHandoff } from "../mac-handoff/macHandoffState";
import {
  AGENT_NATIVE_DRAFT_KEY,
  useBottomRowEnabled,
  useBottomRowHeight,
  useBottomRowMetrics,
} from "../bottom-row/bottomRow";
import { FloatingIconButton, WorkspaceRail } from "../bottom-row/ShellControls";
import { connectionTone } from "../connection/connectionTone";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { openSettings } from "../settings/settings-navigation";
import { useWorkspaceTabs } from "../layout/workspace/WorkspaceTabsContext";
import { draftThreadShell } from "../threads/draft-thread-shell";
import { ThreadDetailScreen } from "../threads/ThreadDetailScreen";
import { PagerChatOverlay } from "../workspace-apps/appPager";
import { useCompanionSplit } from "../workspace-apps/CompanionWorkspace";
import { companionKey, setCompanionMode, useCompanion } from "../workspace-apps/companionStore";
import { WorkspaceAppCompanion } from "../workspace-apps/WorkspaceAppCompanion";
import { AlwaysOnDrawerEntry } from "../always-on/AlwaysOnDrawerEntry";
import { AlwaysOnControlsSheet } from "../always-on/AlwaysOnControlsSheet";
import { defaultAlwaysOnBot, useAlwaysOn } from "../../state/alwaysOn";
import { AgentNativeDrawerContent } from "./AgentNativeDrawerContent";
import { ChatSidebar } from "./ChatSidebar";
import { openServerChats } from "./openServerChats";
import { AGENT_NATIVE_ENVIRONMENT_ID, useActiveAgentNativeThread } from "./chatBackend";
import { NewChatScreen } from "./NewChatScreen";
import { AI_SETUP_URL, listThreads, type ChatThreadSummary } from "./session";
import { useAgentNativeChat } from "./useAgentNativeChat";
import { useEmptyChat } from "./useEmptyChat";

const isDesktopHandoffError = Schema.is(DesktopHandoffError);
const ENVIRONMENT_ID = EnvironmentId.make(AGENT_NATIVE_ENVIRONMENT_ID);
const PROJECT_ID = ProjectId.make("agent-native");
const DRAFT_KEY = AGENT_NATIVE_DRAFT_KEY;
const CREATED_AT = "2026-01-01T00:00:00.000Z";

const noop = () => {};
const noopAsync = async () => {};

/** Liquid Glass environment pill with native UIMenu to switch between Agent Native and own servers. */
function EnvironmentPillMenu() {
  const gt = useGT();
  return (
    <Menu
      shouldOpenOnLongPress={false}
      actions={[
        {
          id: "agent-native",
          title: gt`Agent Native`,
          state: "on",
          image: "cloud",
        },
        {
          id: "servers",
          title: gt`Your servers`,
          image: "server.rack",
        },
      ]}
      onPressAction={({ nativeEvent }) => {
        if (nativeEvent.event === "servers") {
          void Haptics.selectionAsync().catch(() => {});
          openServerChats();
        }
      }}
    >
      <Pressable accessibilityRole="button" accessibilityLabel={gt`Switch backend`} onPress={noop}>
        <GlassSurface
          chrome="none"
          className="border border-composer-border"
          glassEffectStyle="regular"
          tintColor="transparent"
          fallbackClassName="border border-composer-border bg-composer-surface"
          style={{
            height: 40,
            borderRadius: 20,
            borderCurve: "continuous",
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 14,
          }}
        >
          <View className="size-2 rounded-full bg-primary" />
          <Text className="text-xs font-t3-bold text-foreground">
            <T>Agent Native</T>
          </Text>
          <SymbolView
            name="chevron.down"
            size={11}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
        </GlassSurface>
      </Pressable>
    </Menu>
  );
}

/**
 * Floating Liquid Glass top bar: Threads (with live pulse) on the left, Environment switcher in
 * the middle, and 1-tap Settings on the right (avoiding duplicate New Chat with the bottom row).
 */
function ChatTopBar(props: {
  readonly top: number;
  readonly bottomRow: boolean;
  readonly running: boolean;
  readonly hasCompanionPill: boolean;
  readonly onNewChat: () => void;
  readonly onOpenSettings: () => void;
  readonly onAssistantSettings?: () => void;
  readonly onConnectAi?: () => void;
  readonly onToggleThreads: () => void;
  readonly threadsOpen: boolean;
}) {
  const gt = useGT();
  const split = useCompanionSplit();
  return (
    <>
      <View
        pointerEvents="box-none"
        className="absolute inset-x-3 z-20 flex-row items-center gap-2"
        style={{ top: props.top }}
      >
        <View>
          <FloatingIconButton
            label={props.threadsOpen ? gt`Hide chats` : gt`Show chats`}
            symbol={split ? "line.3.horizontal" : "sidebar.left"}
            expanded={props.threadsOpen}
            onPress={props.onToggleThreads}
          />
          {props.running ? (
            <View
              pointerEvents="none"
              className="absolute right-1.5 top-1.5 size-2 rounded-full bg-primary"
            />
          ) : null}
        </View>
        {split ? <WorkspaceRail /> : null}
        <View pointerEvents="box-none" className="flex-1 items-center">
          {!split && !props.hasCompanionPill ? <EnvironmentPillMenu /> : null}
        </View>
        {split ? null : props.onAssistantSettings ? (
          <FloatingIconButton
            label={gt`Assistant options`}
            symbol="gearshape"
            onPress={props.onAssistantSettings}
          />
        ) : props.bottomRow ? (
          <FloatingIconButton
            label={gt`Settings`}
            symbol="gearshape"
            onPress={props.onOpenSettings}
          />
        ) : (
          <FloatingIconButton
            label={gt`New chat`}
            symbol="square.and.pencil"
            onPress={props.onNewChat}
          />
        )}
      </View>
      {props.onConnectAi ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Connect Builder.io`}
          onPress={props.onConnectAi}
          className="absolute right-3 z-20 h-9 flex-row items-center rounded-full bg-primary px-3.5 active:opacity-70"
          style={{ top: props.top + 52 }}
        >
          <Text className="text-xs font-t3-bold text-primary-foreground">
            <T>Connect Builder.io</T>
          </Text>
        </Pressable>
      ) : null}
    </>
  );
}

/** The native chat on Agent Native's hosted backend: the same thread screen, no server needed. */
export function AgentNativeChatScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  const chat = useAgentNativeChat();
  const alwaysOn = useAlwaysOn();
  const alwaysOnBot = alwaysOn.state === null ? null : defaultAlwaysOnBot(alwaysOn.state);
  const isAlwaysOnThread =
    alwaysOn.environmentId === ENVIRONMENT_ID && alwaysOnBot?.threadId === chat.threadId;
  const [assistantControlsOpen, setAssistantControlsOpen] = useState(false);
  const selectTab = useSelectWorkspaceTab();
  const threadId = useActiveAgentNativeThread();
  const [threadsOpen, setThreadsOpen] = useState(false);
  useFocusEffect(useCallback(() => () => setThreadsOpen(false), []));
  const [threads, setThreads] = useState<ChatThreadSummary[]>([]);
  const [loadingThreads, setLoadingThreads] = useState(true);
  const [threadsError, setThreadsError] = useState<string | null>(null);
  const refreshThreads = async () => {
    if (threads.length === 0) setLoadingThreads(true);
    setThreadsError(null);
    try {
      setThreads(await listThreads());
    } catch {
      setThreadsError(m(msg("Could not load chats. Try again.")));
    }
    setLoadingThreads(false);
  };
  const changeThreadsOpen = (open: boolean) => {
    setThreadsOpen(open);
    if (open && chat.auth === "signed-in") {
      requestAnimationFrame(() => {
        void refreshThreads();
      });
    }
  };
  const insets = useSafeAreaInsets();
  const keyboardVisible = useKeyboardState((keyboard) => keyboard.isVisible);
  const tabClearance = useWorkspaceTabs()?.bottomClearance ?? 0;
  const bottomRow = useBottomRowEnabled();
  const bottomRowHeight = useBottomRowHeight();
  const { keyboardOffset } = useBottomRowMetrics();
  const bottomClearance = keyboardVisible ? 0 : bottomRow ? bottomRowHeight : tabClearance;
  const emptyChat = useEmptyChat(chat);
  const newChatScreen = bottomRow && emptyChat;
  const activeCompanionKey = companionKey(ENVIRONMENT_ID, threadId);
  const activeCompanion = useCompanion(activeCompanionKey);
  const macTarget = usePhoneEditorTarget(activeCompanion?.baseUrl);
  const macSessionKey = macTarget
    ? editSessionKey(macTarget.environmentId, macTarget.appId)
    : activeCompanion?.editor
      ? editSessionKey(activeCompanion.editor.macId ?? "mac", activeCompanion.editor.id)
      : undefined;
  const editSession = usePhoneEditSession(macSessionKey);
  const macThreadRef =
    macTarget && editSession?.threadId
      ? { environmentId: macTarget.environmentId, threadId: ThreadId.make(editSession.threadId) }
      : null;
  const macThreadShell = useThreadShell(macThreadRef);
  const macThreadDetail = useThreadDetail(macThreadRef);
  const macThreadRunning = Boolean(macThreadShell && threadRuntimeIsActive(macThreadShell.runtime));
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
  // Reconcile this phone edit's exact message/run outcome without comparing Mac and phone clocks.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Syncs the phone message's own run outcome into the edit drawer state.
  useEffect(() => {
    if (
      !macSessionKey ||
      !editSession?.messageId ||
      (editSession.phase !== "working" && editSession.phase !== "waiting_input")
    ) {
      return;
    }
    if (macTarget?.savedByMessageId === editSession.messageId) return;
    if (phoneRun) {
      if (
        phoneRun.status === "waiting" ||
        (phoneRunActive && macThreadShell?.hasPendingUserInput)
      ) {
        notePhoneEditRunOutcome(macSessionKey, { kind: "waiting_input" });
        return;
      }
      if (phoneRunActive) return;
      if (phoneRun.status === "failed") {
        notePhoneEditRunOutcome(macSessionKey, {
          kind: "failed",
          error: {
            reason: "failed",
            message: gt`Couldn't finish this change on ${{ mac: macTarget?.mac ?? gt`Mac` }}. Open in chat for details.`,
            nextStep: "open_chat",
          },
        });
        return;
      }
      if (phoneRun.status === "cancelled") {
        notePhoneEditRunOutcome(macSessionKey, { kind: "stopped" });
        return;
      }
      if (phoneRun.status === "completed") {
        const reply = macThreadDetail?.projection.messages
          .findLast((message) => message.runId === phoneRun.id && message.role === "assistant")
          ?.text?.trim();
        const summary =
          reply && reply.length > 200 ? `${reply.slice(0, 199).trimEnd()}…` : reply || undefined;
        notePhoneEditRunOutcome(macSessionKey, {
          kind: "no_save",
          ...(summary ? { summary } : {}),
        });
        return;
      }
    }
    // If the thread detail loaded while online and the thread is idle with no run for this message
    // (for example, the Mac quit before the turn could run), stop spinning and offer retry.
    if (macThreadDetail && macTarget?.online && !macThreadRunning && !phoneRun) {
      const hasMessage = macThreadDetail.projection.messages.some(
        (message) => message.id === editSession.messageId,
      );
      if (hasMessage) {
        notePhoneEditRunOutcome(macSessionKey, {
          kind: "failed",
          error: {
            reason: "unavailable",
            message: gt`This change was interrupted on ${{ mac: macTarget.mac }}. Try again or open in chat.`,
            nextStep: "retry",
          },
        });
      }
    }
  }, [
    editSession?.messageId,
    editSession?.phase,
    gt,
    macSessionKey,
    macTarget?.mac,
    macTarget?.online,
    macTarget?.savedByMessageId,
    macThreadDetail,
    macThreadRunning,
    macThreadShell?.hasPendingUserInput,
    phoneRun,
    phoneRunActive,
  ]);
  const interruptMacTurn = useAtomCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const sendEditCommand = useEditPhoneApp();
  const sendHandoffRequest = useRequestDesktopHandoff();
  const { colorScheme } = useControlTheme();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const split = useCompanionSplit();
  const hasCompanionPill = !split && activeCompanion?.mode === "chat";
  const thread = draftThreadShell({
    environmentId: ENVIRONMENT_ID,
    projectId: PROJECT_ID,
    threadId: ThreadId.make(chat.threadId),
    modelSelection: { instanceId: ProviderInstanceId.make("agent-native"), model: "default" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdAt: CREATED_AT,
  });

  const sidebar = (
    <ChatSidebar open={threadsOpen} onOpenChange={changeThreadsOpen}>
      <AgentNativeDrawerContent
        pinnedEntry={
          <AlwaysOnDrawerEntry
            onDismissDrawer={() => setThreadsOpen(false)}
            onOpenThread={(thread) => {
              setThreadsOpen(false);
              if (thread.environmentId === ENVIRONMENT_ID) chat.openThread(String(thread.threadId));
              else
                selectDetail({
                  name: "Thread",
                  params: {
                    environmentId: String(thread.environmentId),
                    threadId: String(thread.threadId),
                  },
                });
            }}
            onConnect={() => {
              setThreadsOpen(false);
              openSettings(navigation, "SettingsEnvironments");
            }}
          />
        }
        signedIn={chat.auth === "signed-in"}
        activeThreadId={chat.threadId}
        activeRunning={chat.running}
        threads={threads}
        loading={loadingThreads}
        error={threadsError}
        onRefresh={() => void refreshThreads()}
        onSelectThread={chat.openThread}
        onNewChat={chat.newChat}
        onClose={() => setThreadsOpen(false)}
      />
    </ChatSidebar>
  );

  const isMacEditable = Boolean(
    activeCompanion && isMacAppEditable(macTarget, activeCompanion.editor?.macApp?.canEdit),
  );
  if (isMacEditable && activeCompanion) {
    const appName = macTarget?.appName ?? activeCompanion.name;
    const macName = macTarget?.mac ?? gt`Mac`;
    const isSending = editSession?.phase === "sending";
    const isWaitingInput = editSession?.phase === "waiting_input";
    const isNoSave = editSession?.phase === "no_save";
    const isWorking =
      editSession?.phase === "working" ||
      (phoneRunActive && editSession?.phase !== "saved" && !isWaitingInput);
    const updateReady =
      macTarget !== undefined && macTarget.latestVersion !== macTarget.openedVersion;
    const isSaved = editSession?.phase === "saved" || updateReady;
    const editDraftKey = "edit:" + activeCompanion.baseUrl;
    const setupPlan =
      editSession?.phase === "setup_required" ? (editSession.setupPlan ?? null) : null;
    const canRetryOnline = Boolean(macTarget?.online);

    const retryEdit = async (approvalId?: string) => {
      if (!macSessionKey) return;
      const composerText = getComposerDraftSnapshot(editDraftKey).text.trim();
      const prompt = composerText || (editSession?.prompt ?? "").trim();
      if (!prompt) return;
      const requestId = ensurePhoneEditRequestId(macSessionKey, prompt);
      recordPhoneEditAttempt(macSessionKey, {
        requestId,
        prompt,
        ...(macTarget ? { baseVersion: macTarget.openedVersion } : {}),
      });
      if (!macTarget || !macTarget.online) {
        failPhoneEditSend(macSessionKey, {
          reason: "unavailable",
          message: macTarget
            ? gt`${{ mac: macTarget.mac }} is offline. Reconnect to edit.`
            : gt`Your Mac is not connected right now. Try again once connected.`,
          nextStep: "retry",
        });
        return;
      }
      if (!macTarget.canEdit) {
        failPhoneEditSend(macSessionKey, {
          reason: "unsupported",
          message: gt`${{ app: macTarget.appName }} cannot be edited from your phone.`,
          nextStep: "none",
        });
        return;
      }
      if (macTarget.phoneApprovalAllowed === false) {
        failPhoneEditSend(macSessionKey, {
          reason: "insufficient_scope",
          message: gt`This phone has limited access. Full access is required to edit ${{ app: macTarget.appName }} from your phone.`,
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
      if (macTarget.latestVersion !== macTarget.openedVersion) {
        failPhoneEditSend(macSessionKey, {
          reason: "version_changed",
          message: gt`A newer version was saved on ${{ mac: macTarget.mac }}. Reopen it first.`,
          nextStep: "reopen",
        });
        return;
      }
      beginPhoneEditSend(macSessionKey, {
        requestId,
        prompt,
        baseVersion: macTarget.openedVersion,
      });
      const result = await sendEditCommand({
        environmentId: macTarget.environmentId,
        input: {
          id: macTarget.appId,
          version: macTarget.openedVersion,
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
          if (getComposerDraftSnapshot(editDraftKey).text.trim() === prompt) {
            clearComposerDraftContent(editDraftKey);
          }
          markPhoneEditWorking(macSessionKey, {
            threadId: result.value.threadId,
            ...(result.value.messageId ? { messageId: result.value.messageId } : {}),
            baseVersion: macTarget.openedVersion,
          });
          return;
        }
      }
      const failure = result._tag === "Failure" ? squashAtomCommandFailure(result) : null;
      const reason = isDesktopHandoffError(failure) ? failure.reason : undefined;
      failPhoneEditSend(macSessionKey, {
        ...(reason ? { reason } : {}),
        message:
          failure instanceof Error && failure.message.trim().length > 0
            ? failure.message.trim()
            : gt`Couldn't start editing on ${{ mac: macName }}. Try again.`,
        nextStep: reason === "version_changed" ? "reopen" : "retry",
      });
    };

    const stopEdit = () => {
      if (!macTarget || !editSession?.threadId || !macSessionKey || !phoneRunActive || !phoneRun) {
        return;
      }
      const targetRunId = phoneRun.id;
      Dialog.confirm({
        title: gt`Stop agent?`,
        message: gt`Unsaved changes stay in the chat on ${{ mac: macName }}.`,
        confirmText: gt`Stop`,
        cancelText: gt`Cancel`,
        destructive: true,
        onConfirm: () => {
          void interruptMacTurn({
            environmentId: macTarget.environmentId,
            input: { threadId: ThreadId.make(editSession.threadId!), runId: targetRunId },
          }).then((res) => {
            if (res._tag === "Success") notePhoneEditStopped(macSessionKey);
          });
        },
      });
    };

    const handleReopen = () => {
      macTarget?.reopen();
      setCompanionMode(activeCompanionKey, "app");
    };

    const openMacThread = () => {
      if (!macTarget || !editSession?.threadId) return;
      setCompanionMode(activeCompanionKey, "app");
      selectDetail({
        name: "Thread",
        params: { environmentId: macTarget.environmentId, threadId: editSession.threadId },
      });
    };

    const downloadMB = setupPlan ? Math.max(1, Math.ceil(setupPlan.downloadBytes / 1_000_000)) : 0;

    return (
      <>
        <NativeStackScreenOptions options={{ headerShown: false }} />
        <View className="flex-1">
          <ScrollView
            className="flex-1"
            contentContainerClassName="gap-4 px-5 pt-4"
            contentContainerStyle={{ paddingBottom: bottomClearance + 24 }}
            keyboardShouldPersistTaps="handled"
          >
            {editSession?.prompt ? (
              <View className="self-end max-w-[85%] rounded-2xl border border-border bg-card px-4 py-2.5">
                <Text className="text-sm leading-relaxed text-foreground">
                  {editSession.prompt}
                </Text>
              </View>
            ) : !isSaved && !editSession?.error ? (
              <View
                className={keyboardVisible ? "items-center gap-1 pt-2" : "items-center gap-2 pt-8"}
              >
                <Text className="text-center text-lg font-t3-bold text-foreground">
                  {gt`Edit ${{ app: appName }}`}
                </Text>
                <Text className="text-center text-sm text-foreground-muted">
                  {gt`Runs on ${{ mac: macName }} in the background.`}
                </Text>
              </View>
            ) : null}

            {isSending ? (
              <View className="flex-row items-center gap-3 rounded-2xl border border-border bg-card px-4 py-3">
                <AppActivityIndicator size="small" colorClassName="accent-primary" />
                <Text className="flex-1 text-sm font-t3-medium text-foreground">
                  {gt`Sending…`}
                </Text>
              </View>
            ) : null}

            {isWorking ? (
              <View className="flex-row items-center justify-between gap-3 rounded-2xl border border-border bg-card px-4 py-3">
                <View className="min-w-0 flex-1 flex-row items-center gap-2.5">
                  <AppActivityIndicator size="small" colorClassName="accent-primary" />
                  <Text
                    className="min-w-0 flex-1 text-sm font-t3-medium text-foreground"
                    numberOfLines={1}
                  >
                    {gt`Working on ${{ mac: macName }}`}
                  </Text>
                </View>
                {phoneRunActive ? (
                  <Button size="compact" tone="secondary" label={gt`Stop`} onPress={stopEdit} />
                ) : null}
              </View>
            ) : null}

            {isWaitingInput ? (
              <View className="gap-2.5 rounded-2xl border border-border bg-card px-4 py-3">
                <Text className="text-sm font-t3-medium text-foreground">
                  {gt`Agent has a question on ${{ mac: macName }}.`}
                </Text>
                {editSession?.threadId ? (
                  <View className="flex-row">
                    <Button
                      size="compact"
                      tone="primary"
                      label={gt`Open in chat`}
                      onPress={openMacThread}
                    />
                  </View>
                ) : null}
              </View>
            ) : null}

            {isNoSave ? (
              <View className="gap-2 rounded-2xl border border-border bg-card px-4 py-3">
                <Text className="text-sm font-t3-medium text-foreground">
                  {gt`No changes saved`}
                </Text>
                {editSession?.summary ? (
                  <Text className="text-sm leading-relaxed text-foreground-muted">
                    {editSession.summary}
                  </Text>
                ) : null}
              </View>
            ) : null}

            {isSaved ? (
              <View className="flex-row items-center justify-between gap-3 rounded-2xl border border-border bg-card px-4 py-3">
                <View className="min-w-0 flex-1 flex-row items-center gap-2">
                  <SymbolView
                    name="checkmark"
                    size={16}
                    tintColorClassName="accent-success-foreground"
                    type="monochrome"
                  />
                  <Text className="text-sm font-t3-bold text-foreground">
                    {editSession?.phase === "saved" ? gt`Saved` : gt`Update ready`}
                  </Text>
                </View>
                <Button size="compact" tone="primary" label={gt`Reopen`} onPress={handleReopen} />
              </View>
            ) : null}

            {editSession?.error ? (
              <View className="gap-2.5">
                <Notice
                  tone="danger"
                  icon="exclamationmark.triangle"
                  message={editSession.error.message}
                />
                {editSession.error.nextStep === "retry" && !canRetryOnline ? (
                  <Text className="text-xs text-foreground-muted">
                    {gt`Reconnect ${{ mac: macName }} to try again.`}
                  </Text>
                ) : null}
                <View className="flex-row flex-wrap gap-2">
                  {editSession.error.nextStep === "retry" ? (
                    <Button
                      size="compact"
                      tone="primary"
                      disabled={!canRetryOnline}
                      label={gt`Try again`}
                      onPress={() => void retryEdit()}
                    />
                  ) : null}
                  {editSession.error.nextStep === "reopen" ? (
                    <Button
                      size="compact"
                      tone="primary"
                      label={gt`Reopen`}
                      onPress={handleReopen}
                    />
                  ) : null}
                  {editSession.error.nextStep === "open_chat" && editSession.threadId ? (
                    <Button
                      size="compact"
                      tone="secondary"
                      label={gt`Open in chat`}
                      onPress={openMacThread}
                    />
                  ) : null}
                </View>
              </View>
            ) : null}

            {editSession?.threadId &&
            !isSending &&
            !isWaitingInput &&
            editSession.error?.nextStep !== "open_chat" ? (
              <View className="flex-row justify-start">
                <Button
                  size="compact"
                  tone="text"
                  label={gt`Open in chat`}
                  onPress={openMacThread}
                />
              </View>
            ) : null}
          </ScrollView>

          {setupPlan ? (
            <Sheet
              title={gt`Set up ${{ app: setupPlan.appName }} on ${{ mac: macName }}?`}
              onClose={() => {
                if (macSessionKey) dismissPhoneEditSetup(macSessionKey);
              }}
            >
              <View className="gap-4 px-5 pb-10 pt-4">
                {setupPlan.requiresMacApproval ? (
                  <Text className="text-sm leading-relaxed text-foreground-muted">
                    {gt`This phone has limited access. Request setup below to open a confirmation dialog on ${{ mac: macName }}.`}
                  </Text>
                ) : (
                  <View className="gap-2">
                    {setupPlan.tools.length > 0 ? (
                      <Text className="text-sm leading-relaxed text-foreground">
                        {gt`Download ${{ tools: setupPlan.tools.join(", ") }} (${{ size: String(downloadMB) }} MB) on ${{ mac: macName }}.`}
                      </Text>
                    ) : null}
                    {setupPlan.diskGB > 0 ? (
                      <Text className="text-sm leading-relaxed text-foreground-muted">
                        {gt`Setup needs about ${{ size: String(setupPlan.diskGB) }} GB free on ${{ mac: macName }}. Your current version stays available.`}
                      </Text>
                    ) : (
                      <Text className="text-sm leading-relaxed text-foreground-muted">
                        {gt`Your current version stays available if setup fails.`}
                      </Text>
                    )}
                  </View>
                )}
                <View className="flex-row justify-end gap-2 pt-2">
                  <Button
                    size="compact"
                    tone="secondary"
                    label={gt`Cancel`}
                    onPress={() => {
                      if (macSessionKey) dismissPhoneEditSetup(macSessionKey);
                    }}
                  />
                  {setupPlan.requiresMacApproval && macTarget ? (
                    <Button
                      size="compact"
                      tone="primary"
                      label={gt`Set up on ${{ mac: macName }}`}
                      onPress={() => {
                        void sendHandoffRequest({
                          environmentId: macTarget.environmentId,
                          input: {
                            targetKind: setupPlan.appId === "t3" ? "t3_mod" : "editor_source",
                            targetId: setupPlan.appId,
                            action: "setup",
                          },
                        }).then((res) => {
                          if (!macSessionKey) return;
                          if (res._tag === "Success") {
                            dismissPhoneEditSetup(macSessionKey);
                            return;
                          }
                          const failure = squashAtomCommandFailure(res);
                          failPhoneEditSend(macSessionKey, {
                            reason: "unavailable",
                            message:
                              failure instanceof Error && failure.message.trim().length > 0
                                ? failure.message.trim()
                                : gt`Could not open setup confirmation on ${{ mac: macName }}.`,
                            nextStep: "retry",
                          });
                        });
                      }}
                    />
                  ) : !setupPlan.requiresMacApproval && setupPlan.approvalId ? (
                    <Button
                      size="compact"
                      tone="primary"
                      label={gt`Set up`}
                      onPress={() => void retryEdit(setupPlan.approvalId)}
                    />
                  ) : null}
                </View>
              </View>
            </Sheet>
          ) : null}

          <WorkspaceAppCompanion
            environmentId={ENVIRONMENT_ID}
            threadId={ThreadId.make(chat.threadId)}
            top={insets.top}
            bottomReserve={bottomClearance}
            latestReply={null}
          />
        </View>
      </>
    );
  }
  if (!newChatScreen && chat.auth !== "signed-in") {
    return (
      <>
        <NativeStackScreenOptions options={{ headerShown: false }} />
        <View
          className="flex-1 items-center justify-center gap-4 px-8"
          style={{ paddingTop: insets.top, paddingBottom: bottomClearance }}
        >
          <ChatTopBar
            top={insets.top + 8}
            bottomRow={bottomRow}
            running={false}
            hasCompanionPill={false}
            onNewChat={chat.newChat}
            onOpenSettings={() => selectTab("settings")}
            onAssistantSettings={
              isAlwaysOnThread ? () => setAssistantControlsOpen(true) : undefined
            }
            threadsOpen={threadsOpen}
            onToggleThreads={() => changeThreadsOpen(!threadsOpen)}
          />
          <Text
            className="text-center font-t3-medium text-foreground"
            style={{ fontSize: 28, lineHeight: 34 }}
          >
            <T>Chat with Agent Native</T>
          </Text>
          <Text className="text-center text-sm text-foreground-muted">
            <T>Sign in once and start chatting. No server to set up.</T>
          </Text>
          {chat.error ? (
            <Text className="text-center text-xs text-danger-foreground">{chat.error}</Text>
          ) : null}
          <View className="pt-2">
            <Button
              label={chat.signingIn ? gt`Signing in…` : gt`Sign in with Google`}
              tone="primary"
              loading={chat.signingIn}
              disabled={chat.auth === "checking"}
              onPress={() => void chat.signIn()}
            />
          </View>
          {activeCompanion ? (
            <WorkspaceAppCompanion
              environmentId={ENVIRONMENT_ID}
              threadId={ThreadId.make(chat.threadId)}
              top={insets.top}
              bottomReserve={bottomClearance}
              latestReply={null}
            />
          ) : null}
          {sidebar}
        </View>
      </>
    );
  }

  return (
    <>
      <NativeStackScreenOptions options={{ headerShown: false }} />
      <View className="flex-1" style={{ paddingBottom: bottomRow ? 0 : bottomClearance }}>
        <PagerChatOverlay companionKey={activeCompanionKey}>
          <ChatTopBar
            top={insets.top + 8}
            bottomRow={bottomRow}
            running={chat.running}
            hasCompanionPill={hasCompanionPill}
            onNewChat={chat.newChat}
            onOpenSettings={() => selectTab("settings")}
            onConnectAi={chat.needsAiSetup ? () => void Linking.openURL(AI_SETUP_URL) : undefined}
            onAssistantSettings={
              isAlwaysOnThread ? () => setAssistantControlsOpen(true) : undefined
            }
            threadsOpen={threadsOpen}
            onToggleThreads={() => changeThreadsOpen(!threadsOpen)}
          />
        </PagerChatOverlay>

        {newChatScreen ? (
          <NewChatScreen top={insets.top + 60} />
        ) : (
          <ThreadDetailScreen
            canOperateThread
            hideEmptyPlaceholder
            selectedThread={thread}
            selectedThreadDetailRef={null}
            contentPresentation={{ kind: "ready" }}
            screenTone={connectionTone("connected")}
            connectionError={chat.error}
            // oxlint-disable-next-line t3code/no-untranslated-copy -- brand name stays literal
            environmentLabel="Agent Native"
            feedbackSubmissions={[]}
            onDismissFeedback={noop}
            selectedThreadFeed={chat.feed}
            activityRun={null}
            activeWorkStartedAt={null}
            isCompacting={false}
            creationState={null}
            activePendingApproval={chat.activePendingApproval}
            activePendingApprovals={chat.pendingApprovals}
            respondingApprovalId={chat.respondingApprovalId}
            activePendingUserInput={null}
            activePendingUserInputDrafts={{}}
            activePendingUserInputAnswers={null}
            respondingUserInputId={null}
            connectionStateLabel="connected"
            activeThreadBusy={chat.running}
            canStopThread={chat.running}
            queuedRunEdit={null}
            composerDraftKey={DRAFT_KEY}
            followUpBehavior="queue"
            canSteerActiveTurn={false}
            isSavingQueuedEdit={false}
            onCancelQueuedRunEdit={noop}
            onRemoveQueuedEditAttachment={noop}
            environmentId={ENVIRONMENT_ID}
            projectWorkspaceRoot={null}
            threadCwd={null}
            selectedThreadQueueCount={0}
            queuedMessages={[]}
            dispatchingMessageId={null}
            serverConfig={null}
            usesAutomaticContentInsets
            composerSpacer={bottomRow ? { height: bottomRowHeight, keyboardOffset } : undefined}
            onOpenConnectionEditor={noop}
            onChangeDraftMessage={(value) => setComposerDraftText(DRAFT_KEY, value)}
            onPickDraftMedia={noopAsync}
            onPickDraftFiles={noopAsync}
            onNativePasteImages={async () => false}
            onNativePasteText={noopAsync}
            onRemoveDraftImage={noop}
            onStopThread={chat.stop}
            onResumeQueue={null}
            offersSideChat={false}
            onSendCommand={async () => null}
            onSendMessage={async (_followUp, beforeDispatch) => {
              const text = getComposerDraftSnapshot(DRAFT_KEY).text.trim();
              if (text.length === 0) return null;
              if (beforeDispatch !== undefined) {
                const response = await beforeDispatch(text, false);
                if (!response) return null;
                if (getComposerDraftSnapshot(DRAFT_KEY).text.trim() !== text) return null;
                if (response === "responded") {
                  clearComposerDraftContent(DRAFT_KEY);
                  return null;
                }
              }
              clearComposerDraftContent(DRAFT_KEY);
              void chat.send(text);
              return MessageId.make(`local-${Date.now()}`);
            }}
            onReconnectEnvironment={noop}
            canSwitchThreadProvider={false}
            onRespondToApproval={chat.respondToApproval}
            onSelectUserInputOption={noop}
            onChangeUserInputCustomAnswer={noop}
            onSubmitUserInput={noopAsync}
            onDismissUserInput={noopAsync}
          />
        )}
        {sidebar}
        {isAlwaysOnThread && assistantControlsOpen ? (
          <AlwaysOnControlsSheet
            key={String(ENVIRONMENT_ID)}
            environmentId={ENVIRONMENT_ID}
            onClose={() => setAssistantControlsOpen(false)}
          />
        ) : null}
      </View>
    </>
  );
}
