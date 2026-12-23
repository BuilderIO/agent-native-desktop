import { usePhoneEditor } from "../workspace-apps/phoneEditor";
import { Sheet } from "../../components/ui/Sheet";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { useCallback, useState } from "react";
import { Linking, Pressable, ScrollView, View } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { msg, T, useGT } from "gt-react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { Menu } from "../../components/ui/Menu";
import { Notice } from "../../components/ui/Notice";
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
  const edit = usePhoneEditor(activeCompanion?.baseUrl);
  const { target: macTarget, record: editSession } = edit;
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

  if (edit.editable && activeCompanion && macTarget) {
    const macName = macTarget.mac;
    const isSaved = macTarget.updateReady;
    const isSending = edit.sending;
    const isWorking = edit.working;
    const isWaitingInput = editSession?.state === "question";
    const isNoSave = editSession?.state === "not_saved";
    const setup = editSession?.state === "needs_setup" ? editSession.setup : undefined;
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
            {edit.prompt ? (
              <View className="self-end max-w-[85%] rounded-2xl bg-card px-4 py-2.5">
                <Text className="text-sm leading-relaxed text-foreground">{edit.prompt}</Text>
              </View>
            ) : null}
            {setup ? (
              <Sheet
                title={gt`Set up ${{ app: macTarget.appName }} on ${{ mac: macName }}?`}
                onClose={() => void edit.cancel()}
                dismissDisabled={isSending}
              >
                <View className="gap-4 px-5 pb-12 pt-4">
                  <Text className="text-sm text-foreground">
                    {setup.tools.length
                      ? gt`Download ${{ tools: setup.tools.join(", ") }} (${{ size: Math.ceil(setup.downloadBytes / 1e6) }} MB).`
                      : gt`Install the tools for editing.`}
                  </Text>
                  <Button
                    tone="primary"
                    label={gt`Set up`}
                    disabled={!macTarget.online || isSending}
                    onPress={() => void edit.confirm()}
                  />
                  <Button tone="secondary" label={gt`Cancel`} onPress={() => void edit.cancel()} />
                </View>
              </Sheet>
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
                {macTarget.online ? (
                  <Button size="compact" tone="secondary" label={gt`Stop`} onPress={edit.stop} />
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
                    {editSession?.state === "saved" ? gt`Saved` : gt`Update ready`}
                  </Text>
                </View>
                <Button size="compact" tone="primary" label={gt`Reopen`} onPress={handleReopen} />
              </View>
            ) : null}

            {editSession?.state === "stopped" ? (
              <Text className="text-sm text-foreground-muted">{gt`Stopped`}</Text>
            ) : null}
            {edit.error ? (
              <View className="gap-2">
                <Notice tone="danger" icon="exclamationmark.triangle" message={edit.error} />
                <Button
                  size="compact"
                  tone="secondary"
                  disabled={!macTarget.online || isSending}
                  label={gt`Try again`}
                  onPress={() => void edit.send()}
                />
              </View>
            ) : null}
            {editSession?.threadId && !isWorking && !isSending ? (
              <Button size="compact" tone="text" label={gt`Open in chat`} onPress={openMacThread} />
            ) : null}
          </ScrollView>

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
          <NewChatScreen key={threadId} top={insets.top + 60} />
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
