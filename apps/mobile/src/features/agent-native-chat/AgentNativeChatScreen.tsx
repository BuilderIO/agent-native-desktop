import { usePhoneEditor } from "../workspace-apps/phoneEditor";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { WORKFLOW_DISCOVERY_WAKE_ID } from "@t3tools/shared/workflowDiscovery";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { useCallback, useState } from "react";
import { Linking, Pressable, View } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { msg, T, useGT } from "gt-react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { Menu } from "../../components/ui/Menu";
import { m } from "../../i18n/messages";
import { NativeStackScreenOptions } from "../../native/StackHeader";
import {
  clearComposerDraftContent,
  getComposerDraftSnapshot,
  setComposerDraftText,
} from "../../state/use-composer-drafts";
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
import { companionKey, showCompanion, useCompanion } from "../workspace-apps/companionStore";
import type { CatalogApp } from "../workspace-apps/mobileApps";
import { appViewPool } from "../workspace-apps/warmRuntime";
import { WorkspaceAppCompanion } from "../workspace-apps/WorkspaceAppCompanion";
import { AlwaysOnDrawerEntry } from "../always-on/AlwaysOnDrawerEntry";
import { AlwaysOnControlsSheet } from "../always-on/AlwaysOnControlsSheet";
import { defaultAlwaysOnBot, useAlwaysOn, useAlwaysOnCommands } from "../../state/alwaysOn";
import { AgentNativeDrawerContent } from "./AgentNativeDrawerContent";
import { ChatSidebar } from "./ChatSidebar";
import { openServerChats } from "./openServerChats";
import { AGENT_NATIVE_ENVIRONMENT_ID, useActiveAgentNativeThread } from "./chatBackend";
import { NewChatScreen } from "./NewChatScreen";
import { AI_SETUP_URL, listThreads, type ChatThreadSummary } from "./session";
import { useAgentNativeChat } from "./useAgentNativeChat";
import { useEmptyChat } from "./useEmptyChat";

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
  const { wakeNow } = useAlwaysOnCommands();
  const assistantEnvironmentId = alwaysOn.environmentId;
  const discoverWorkflows =
    alwaysOnBot?.isDefault === true &&
    assistantEnvironmentId !== null &&
    alwaysOnBot.wakes.some(({ id }) => id === WORKFLOW_DISCOVERY_WAKE_ID)
      ? async () => {
          const result = await wakeNow({
            environmentId: assistantEnvironmentId,
            input: { botId: alwaysOnBot.id, wakeId: WORKFLOW_DISCOVERY_WAKE_ID },
          });
          if (result._tag !== "Success") return;
          const { threadId } = result.value;
          if (assistantEnvironmentId === ENVIRONMENT_ID) chat.openThread(String(threadId));
          else
            selectDetail({
              name: "Thread",
              params: { environmentId: String(assistantEnvironmentId), threadId: String(threadId) },
            });
        }
      : undefined;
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
  const editor = usePhoneEditor(activeCompanion?.baseUrl);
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

  const openAppFromStart = (app: CatalogApp) => {
    appViewPool.prepare(app.baseUrl);
    showCompanion(activeCompanionKey, { ...app, url: app.baseUrl });
  };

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

  if (editor && activeCompanion) {
    return (
      <>
        <NativeStackScreenOptions options={{ headerShown: false }} />
        <View className="flex-1">
          <View className="flex-1 items-center gap-2 px-8 pt-10">
            <Text className="text-xl font-t3-bold text-foreground">{gt`What would you change?`}</Text>
            <Text className="text-center text-sm text-foreground-muted">
              {editor.ready
                ? gt`Your agent on ${{ mac: editor.mac }} will edit and save ${{ app: activeCompanion.name }}.`
                : gt`Reopen with latest changes`}
            </Text>
          </View>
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
  if (chat.auth !== "signed-in") {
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
          <>
            <NewChatScreen
              onDiscoverWorkflows={discoverWorkflows}
              bottomInset={keyboardVisible ? 0 : bottomRowHeight + 24}
              onSend={(text) => {
                clearComposerDraftContent(DRAFT_KEY);
                void chat.send(text);
              }}
              onOpenApp={openAppFromStart}
              onOpenAllApps={() => selectTab("apps")}
            />
            {activeCompanion ? (
              <WorkspaceAppCompanion
                environmentId={ENVIRONMENT_ID}
                threadId={ThreadId.make(chat.threadId)}
                top={insets.top}
                bottomReserve={bottomClearance}
                latestReply={null}
              />
            ) : null}
          </>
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
