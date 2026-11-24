import {
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { useState } from "react";
import { Linking, Pressable, ScrollView, View } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { connectionTone } from "../connection/connectionTone";
import { NativeStackScreenOptions } from "../../native/StackHeader";
import {
  clearComposerDraftContent,
  getComposerDraftSnapshot,
  setComposerDraftText,
} from "../../state/use-composer-drafts";
import { draftThreadShell } from "../threads/draft-thread-shell";
import { ThreadDetailScreen } from "../threads/ThreadDetailScreen";
import {
  AGENT_NATIVE_DRAFT_KEY,
  useBottomRowEnabled,
  useBottomRowHeight,
  useBottomRowMetrics,
} from "../bottom-row/bottomRow";
import { useWorkspaceTabs } from "../layout/workspace/WorkspaceTabsContext";
import { PagerChatOverlay } from "../workspace-apps/appPager";
import { CompanionWorkspace, useCompanionSplit } from "../workspace-apps/CompanionWorkspace";
import { FloatingIconButton, WorkspaceRail } from "../bottom-row/ShellControls";
import { WorkspaceAppCompanion } from "../workspace-apps/WorkspaceAppCompanion";
import { companionKey, useCompanion } from "../workspace-apps/companionStore";
import {
  AGENT_NATIVE_ENVIRONMENT_ID,
  setChatBackend,
  useActiveAgentNativeThread,
} from "./chatBackend";
import { NewChatScreen } from "./NewChatScreen";
import { AI_SETUP_URL, listThreads, type ChatThreadSummary } from "./session";
import { useAgentNativeChat } from "./useAgentNativeChat";
import { useEmptyChat } from "./useEmptyChat";
import { msg, T, useGT } from "gt-react-native";
import { m } from "../../i18n/messages";

// Agent Native is a built-in backend, so the chat runs under its own fixed environment and project.
const ENVIRONMENT_ID = EnvironmentId.make(AGENT_NATIVE_ENVIRONMENT_ID);
const PROJECT_ID = ProjectId.make("agent-native");
const DRAFT_KEY = AGENT_NATIVE_DRAFT_KEY;
// The shell only needs some timestamp; the feed carries each message's real one.
const CREATED_AT = "2026-01-01T00:00:00.000Z";

const noop = () => {};

/** Switches the Chats tab to your own servers. */
function YourServersChip() {
  const gt = useGT();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt("Use your own servers")}
      onPress={() => setChatBackend("servers")}
      className="h-9 flex-row items-center self-start rounded-full border border-border bg-sheet px-3.5"
    >
      <Text className="text-xs font-t3-bold text-foreground">
        <T>Your servers ›</T>
      </Text>
    </Pressable>
  );
}

/**
 * The chat's floating top controls, over the conversation: the chat list on the left, a new chat
 * on the right. Beside a full-height app the workspace rail joins them, since the bottom of the
 * chat column holds only the chat bar.
 */
function ChatTopBar(props: {
  readonly top: number;
  readonly onNewChat: () => void;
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
        <FloatingIconButton
          label={props.threadsOpen ? gt("Hide chats") : gt("Show chats")}
          symbol="sidebar.left"
          expanded={props.threadsOpen}
          onPress={props.onToggleThreads}
        />
        {split ? <WorkspaceRail /> : null}
        <View pointerEvents="none" className="flex-1" />
        <FloatingIconButton
          label={gt("New chat")}
          symbol="square.and.pencil"
          onPress={props.onNewChat}
        />
      </View>
      {props.onConnectAi ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt("Connect Builder.io")}
          onPress={props.onConnectAi}
          className="absolute right-3 z-20 h-9 flex-row items-center rounded-full bg-primary px-3.5"
          style={{ top: props.top + 52 }}
        >
          <Text className="text-xs font-t3-bold text-white">
            <T>Connect Builder.io</T>
          </Text>
        </Pressable>
      ) : null}
    </>
  );
}
const noopAsync = async () => {};

/** The native chat on Agent Native's hosted backend: the same thread screen, no server needed. */
export function AgentNativeChatScreen() {
  const threadId = useActiveAgentNativeThread();
  return (
    <CompanionWorkspace companionKey={companionKey(ENVIRONMENT_ID, threadId)}>
      <AgentNativeChatContent />
    </CompanionWorkspace>
  );
}

function AgentNativeChatContent() {
  const gt = useGT();
  const chat = useAgentNativeChat();
  const [threadsOpen, setThreadsOpen] = useState(false);
  const [threads, setThreads] = useState<ChatThreadSummary[]>([]);
  const [loadingThreads, setLoadingThreads] = useState(false);
  const [threadsError, setThreadsError] = useState<string | null>(null);
  const refreshThreads = async () => {
    setLoadingThreads(true);
    setThreadsError(null);
    try {
      setThreads(await listThreads());
    } catch {
      setThreadsError(m(msg("Could not load chats. Try again.")));
    }
    setLoadingThreads(false);
  };
  const insets = useSafeAreaInsets();
  // The tab bar's clearance already grows with the keyboard, and the composer lifts by it too,
  // so it only applies while the keyboard is closed.
  const keyboardVisible = useKeyboardState((keyboard) => keyboard.isVisible);
  const tabClearance = useWorkspaceTabs()?.bottomClearance ?? 0;
  // With the one-row bottom bar the thread reserves the bar's room itself.
  const bottomRow = useBottomRowEnabled();
  const bottomRowHeight = useBottomRowHeight();
  const { keyboardOffset } = useBottomRowMetrics();
  const bottomClearance = keyboardVisible ? 0 : bottomRow ? bottomRowHeight : tabClearance;
  // An empty chat shows the big centered prompt in place of the bottom bar's chat slot.
  const emptyChat = useEmptyChat(chat);
  const newChatScreen = bottomRow && emptyChat;
  const activeCompanionKey = companionKey(ENVIRONMENT_ID, chat.threadId);
  const activeCompanion = useCompanion(activeCompanionKey);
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

  if (chat.auth !== "signed-in") {
    return (
      <>
        <NativeStackScreenOptions options={{ headerShown: false }} />
        <View
          className="flex-1 items-center justify-center gap-4 px-8"
          style={{ paddingTop: insets.top, paddingBottom: bottomClearance }}
        >
          <View className="absolute left-3 z-20" style={{ top: insets.top + 8 }}>
            <YourServersChip />
          </View>
          <Text
            className="text-center font-t3-medium text-foreground"
            style={{ fontSize: 28, lineHeight: 34 }}
          >
            <T>Chat with Agent Native</T>
          </Text>
          <Text className="text-center text-foreground-muted">
            <T>Sign in once and start chatting. No server to set up.</T>
          </Text>
          {chat.error ? (
            <Text className="text-center text-xs text-foreground">{chat.error}</Text>
          ) : null}
          <Pressable
            accessibilityRole="button"
            disabled={chat.auth === "checking" || chat.signingIn}
            onPress={() => void chat.signIn()}
            className="h-12 items-center justify-center rounded-full bg-primary px-8"
          >
            <Text className="font-t3-bold text-white">
              {chat.signingIn ? gt("Signing in…") : gt("Sign in with Google")}
            </Text>
          </Pressable>
        </View>
      </>
    );
  }

  return (
    <>
      <NativeStackScreenOptions options={{ headerShown: false }} />
      <View className="flex-1" style={{ paddingBottom: bottomRow ? 0 : bottomClearance }}>
        <PagerChatOverlay companionKey={companionKey(ENVIRONMENT_ID, chat.threadId)}>
          <ChatTopBar
            top={insets.top + 8}
            onNewChat={chat.newChat}
            onConnectAi={chat.needsAiSetup ? () => void Linking.openURL(AI_SETUP_URL) : undefined}
            threadsOpen={threadsOpen}
            onToggleThreads={() => {
              setThreadsOpen(!threadsOpen);
              if (!threadsOpen) void refreshThreads();
            }}
          />
          {threadsOpen ? (
            <View
              className="absolute inset-x-3 z-30 rounded-2xl border border-border bg-sheet-solid"
              style={{ top: insets.top + 60, maxHeight: "60%" }}
            >
              <ScrollView>
                <View className="border-b border-border p-3">
                  <YourServersChip />
                </View>
                {loadingThreads ? (
                  <Text className="p-4 text-foreground-muted">
                    <T>Loading chats…</T>
                  </Text>
                ) : null}
                {threadsError ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => void refreshThreads()}
                    className="min-h-11 justify-center p-4"
                  >
                    <Text className="text-foreground">{threadsError}</Text>
                  </Pressable>
                ) : null}
                {!loadingThreads && !threadsError && threads.length === 0 ? (
                  <Text className="p-4 text-foreground-muted">
                    <T>No chats yet</T>
                  </Text>
                ) : null}
                {threads.map((thread) => (
                  <Pressable
                    key={thread.id}
                    accessibilityRole="button"
                    accessibilityState={{ selected: thread.id === chat.threadId }}
                    onPress={() => {
                      chat.openThread(thread.id);
                      setThreadsOpen(false);
                    }}
                    className="min-h-11 justify-center border-b border-border px-4 py-3"
                  >
                    <Text className="text-foreground" numberOfLines={2}>
                      {thread.title}
                    </Text>
                  </Pressable>
                ))}
              </ScrollView>
            </View>
          ) : null}
        </PagerChatOverlay>
        {newChatScreen ? (
          <>
            <NewChatScreen
              bottomInset={keyboardVisible ? 0 : bottomRowHeight + 40}
              onSend={(text) => {
                clearComposerDraftContent(DRAFT_KEY);
                void chat.send(text);
              }}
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
            activePendingApproval={null}
            activePendingApprovals={[]}
            respondingApprovalId={null}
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
            onSendMessage={async () => {
              const text = getComposerDraftSnapshot(DRAFT_KEY).text.trim();
              if (text.length === 0) return null;
              clearComposerDraftContent(DRAFT_KEY);
              void chat.send(text);
              return MessageId.make(`local-${Date.now()}`);
            }}
            onReconnectEnvironment={noop}
            canSwitchThreadProvider={false}
            onRespondToApproval={async () => undefined}
            onSelectUserInputOption={noop}
            onChangeUserInputCustomAnswer={noop}
            onSubmitUserInput={noopAsync}
            onDismissUserInput={noopAsync}
          />
        )}
      </View>
    </>
  );
}
