import type { AgentThreadState } from "@agent-native/agentkit";
import { declinePendingApprovals } from "@t3tools/client-runtime/state/thread-requests";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import type { ThreadDetailScreenProps } from "../threads/ThreadDetailScreen";

type Listener = () => void;

const harness = vi.hoisted(() => ({
  draftText: "",
  threadState: null as AgentThreadState | null,
  listeners: new Set<Listener>(),
  resolveApproval: vi.fn(async (_input: unknown) => {}),
  sendMessage: vi.fn(async (_input: unknown) => ({ runId: "run-next" })),
  loadThread: vi.fn(async (_threadId: string) => ({})),
  latestDetailProps: null as ThreadDetailScreenProps | null,
  drawerOpen: false,
  controlsShown: false,
}));

function setHostedThread(next: AgentThreadState | null) {
  harness.threadState = next;
  for (const listener of harness.listeners) listener();
}

type Children = { readonly children?: ReactNode };

vi.mock("@react-navigation/native", () => ({
  useFocusEffect: () => {},
  useNavigation: () => ({}),
}));
vi.mock("./openServerChats", () => ({ openServerChats: () => {} }));
vi.mock("../layout/workspace/useSelectWorkspaceDetail", () => ({
  useSelectWorkspaceDetail: () => () => {},
}));
vi.mock("../settings/settings-navigation", () => ({ openSettings: () => {} }));
vi.mock("../always-on/AlwaysOnDrawerEntry", () => ({
  AlwaysOnDrawerEntry: (props: {
    readonly onOpenThread: (thread: { environmentId: string; threadId: string }) => void;
  }) => (
    <button
      type="button"
      onClick={() =>
        props.onOpenThread({ environmentId: "agent-native", threadId: "assistant-thread" })
      }
    >
      Assistant
    </button>
  ),
}));
vi.mock("../always-on/AlwaysOnControlsSheet", () => ({
  AlwaysOnControlsSheet: () => {
    harness.controlsShown = true;
    return <div data-testid="assistant-controls" />;
  },
}));
vi.mock("../../state/alwaysOn", () => ({
  defaultAlwaysOnBot: () => ({ threadId: "assistant-thread" }),
  useAlwaysOn: () => ({ environmentId: "agent-native", state: {} }),
  useAlwaysOnCommands: () => ({ wakeNow: vi.fn(async () => ({ ok: true })) }),
}));
vi.mock("../../state/session", () => ({
  useEnvironmentScope: () => true,
}));

vi.mock("expo-haptics", () => ({
  selectionAsync: vi.fn(async () => {}),
}));

vi.mock("react-native", () => ({
  ActivityIndicator: () => null,
  Linking: { openURL: vi.fn(async () => {}) },
  Pressable: ({
    children,
    onPress,
    disabled,
  }: Children & { readonly onPress?: () => void; readonly disabled?: boolean }) => (
    <button type="button" disabled={disabled} onClick={() => onPress?.()}>
      {children}
    </button>
  ),
  ScrollView: ({ children }: Children) => <div>{children}</div>,
  View: ({ children }: Children) => <div>{children}</div>,
}));

vi.mock("react-native-keyboard-controller", () => ({
  useKeyboardState: () => false,
}));

vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: Children) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: {
    readonly label: string;
    readonly tone?: string;
    readonly disabled?: boolean;
    readonly onPress?: () => void;
  }) => (
    <button
      type="button"
      data-tone={props.tone ?? "secondary"}
      disabled={props.disabled}
      onClick={() => props.onPress?.()}
    >
      {props.label}
    </button>
  ),
}));
vi.mock("../../components/ui/GlassSurface", () => ({
  GlassSurface: ({ children }: Children) => <div>{children}</div>,
}));
vi.mock("../../components/ui/Menu", () => ({
  Menu: ({ children }: Children) => <div>{children}</div>,
}));
vi.mock("../../native/StackHeader", () => ({
  NativeStackScreenOptions: () => null,
}));
vi.mock("../../state/use-composer-drafts", () => ({
  clearComposerDraftContent: () => {
    harness.draftText = "";
  },
  getComposerDraftSnapshot: () => ({ text: harness.draftText }),
  setComposerDraftText: (_key: string, text: string) => {
    harness.draftText = text;
  },
}));
vi.mock("../bottom-row/bottomRow", () => ({
  AGENT_NATIVE_DRAFT_KEY: "agent-native-draft",
  useBottomRowEnabled: () => false,
  useBottomRowHeight: () => 0,
  useBottomRowMetrics: () => ({ keyboardOffset: 0 }),
}));
vi.mock("../bottom-row/ShellControls", () => ({
  FloatingIconButton: (props: { readonly label: string; readonly onPress: () => void }) => (
    <button type="button" aria-label={props.label} onClick={props.onPress}>
      {props.label}
    </button>
  ),
  WorkspaceRail: () => null,
}));
vi.mock("../layout/workspace/useSelectWorkspaceTab", () => ({
  useSelectWorkspaceTab: () => () => {},
}));
vi.mock("../layout/workspace/WorkspaceTabsContext", () => ({
  useWorkspaceTabs: () => ({ bottomClearance: 0 }),
}));
vi.mock("../workspace-apps/phoneEditor", () => ({ usePhoneEditor: () => ({ editable: false }) }));
vi.mock("../mac-handoff/PhoneChangeSheet", () => ({ PhoneChangeSheet: () => null }));
vi.mock("../workspace-apps/appPager", () => ({
  PagerChatOverlay: ({ children }: Children) => <div>{children}</div>,
}));
vi.mock("../workspace-apps/CompanionWorkspace", () => ({
  useCompanionSplit: () => false,
}));
vi.mock("../workspace-apps/companionStore", () => ({
  companionKey: (env: string, thread: string) => `${env}:${thread}`,
  showCompanion: () => {},
  useCompanion: () => null,
  usePendingApp: () => false,
}));
vi.mock("../workspace-apps/warmRuntime", () => ({
  appViewPool: { prepare: () => {} },
}));
vi.mock("../workspace-apps/WorkspaceAppCompanion", () => ({
  WorkspaceAppCompanion: () => null,
}));
vi.mock("./AgentNativeDrawerContent", () => ({
  AgentNativeDrawerContent: (props: { readonly pinnedEntry?: ReactNode }) => (
    <>{props.pinnedEntry}</>
  ),
}));
vi.mock("./ChatSidebar", () => ({
  ChatSidebar: (props: { readonly open: boolean; readonly children?: ReactNode }) => {
    harness.drawerOpen = props.open;
    return (
      <div data-testid="chat-sidebar" data-open={String(props.open)}>
        {props.children}
      </div>
    );
  },
}));
vi.mock("./NewChatScreen", () => ({
  NewChatScreen: () => <div data-testid="new-chat" />,
}));
vi.mock("./hostedAppPane", () => ({
  followHostedApp: () => {},
  hostedMessageText: (text: string) => text,
}));
vi.mock("./session", () => ({
  AI_SETUP_URL: "https://labs.agent-native.com/dispatch",
  AgentNativeAuthError: class AgentNativeAuthError extends Error {},
  clearToken: vi.fn(async () => {}),
  listThreads: vi.fn(async () => []),
  newThreadId: () => "thread-hosted-1",
  readToken: vi.fn(async () => "session-token"),
  signInToAgentNative: vi.fn(async () => true),
  chatClient: () => ({
    getThread: () => harness.threadState,
    subscribe: (listener: Listener) => {
      harness.listeners.add(listener);
      return () => {
        harness.listeners.delete(listener);
      };
    },
    resolveApproval: (input: unknown) => harness.resolveApproval(input),
    loadThread: (threadId: string) => harness.loadThread(threadId),
    sendMessage: (input: unknown) => harness.sendMessage(input),
    cancelRun: vi.fn(async () => {}),
  }),
}));

vi.mock("../threads/ThreadDetailScreen", async () => {
  const { PendingApprovalCard } = await import("../threads/PendingApprovalCard");
  return {
    ThreadDetailScreen: (props: ThreadDetailScreenProps) => {
      harness.latestDetailProps = props;
      return (
        <div data-testid="thread-detail">
          {props.connectionError ? <div role="alert">{props.connectionError}</div> : null}
          {props.activePendingApproval ? (
            <PendingApprovalCard
              environmentId={props.environmentId}
              canOperateThread={props.canOperateThread}
              approval={props.activePendingApproval}
              respondingApprovalId={props.respondingApprovalId}
              onRespond={props.onRespondToApproval}
            />
          ) : null}
        </div>
      );
    },
  };
});

import { AgentNativeChatScreen } from "./AgentNativeChatScreen";
import { setActiveAgentNativeThread } from "./chatBackend";
import { patchSharedChat } from "./sharedChatState";

function approvalThread(overrides: Record<string, unknown> = {}): AgentThreadState {
  return {
    id: "thread-hosted-1",
    messages: [
      {
        id: "m1",
        role: "user",
        parts: [{ type: "text", text: "send it" }],
        createdAt: "2026-11-28T10:00:00.000Z",
      },
    ],
    activeRunIds: ["run-1"],
    runs: {
      "run-1": {
        id: "run-1",
        status: "awaiting_approval",
        startedAt: "2026-11-28T10:00:01.000Z",
      },
    },
    approvals: {
      "ask-send-1": {
        id: "ask-send-1",
        title: "Approve this tool call?",
        kind: "approval",
        description: "send-email · call_123",
        metadata: {
          toolName: "send-email",
          toolCallId: "call_123",
          input: {
            to: "alex@acme.com",
            subject: "Re: Board Deck",
            body: "Looks great, let's ship it.",
          },
        },
      },
    },
    approvalRunIds: {
      "ask-send-1": "run-1",
    },
    ...overrides,
  } as unknown as AgentThreadState;
}

function setup(initialThread: AgentThreadState) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  harness.draftText = "";
  harness.listeners.clear();
  harness.latestDetailProps = null;
  harness.controlsShown = false;
  harness.resolveApproval = vi.fn(async () => {});
  harness.sendMessage = vi.fn(async () => ({ runId: "run-next" }));
  harness.loadThread = vi.fn(async () => ({}));
  harness.threadState = initialThread;
  setActiveAgentNativeThread("thread-hosted-1");
  patchSharedChat({
    auth: "signed-in",
    error: null,
    needsAiSetup: false,
    signingIn: false,
    outbox: [],
  });

  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(<AgentNativeChatScreen />));

  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((node) => node.textContent === label) ?? null;

  return {
    container,
    button,
    [Symbol.dispose]() {
      act(() => root.unmount());
      harness.listeners.clear();
    },
  };
}

it("renders the native PendingApprovalCard and dispatches Approve on hosted chat", async () => {
  let finishResolve!: () => void;
  using screen = setup(approvalThread());
  harness.resolveApproval = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finishResolve = resolve;
      }),
  );

  expect(screen.container.textContent).toContain("Approval needed");
  expect(screen.container.textContent).toContain("Send an email to alex@acme.com");
  expect(screen.container.textContent).toContain("To: alex@acme.com");
  expect(screen.container.textContent).toContain("Subject: Re: Board Deck");

  const approveButton = screen.button("Approve");
  const denyButton = screen.button("Deny");
  expect(approveButton?.dataset.tone).toBe("primary");
  expect(denyButton?.dataset.tone).toBe("danger");
  expect(approveButton?.disabled).toBe(false);

  act(() => {
    approveButton!.click();
  });

  // Buttons disable immediately while the approval request is in flight.
  expect(screen.button("Approve")?.disabled).toBe(true);
  expect(screen.button("Deny")?.disabled).toBe(true);
  expect(harness.resolveApproval).toHaveBeenCalledTimes(1);
  expect(harness.resolveApproval).toHaveBeenCalledWith({
    threadId: "thread-hosted-1",
    runId: "run-1",
    approvalId: "ask-send-1",
    response: {
      decision: "approve",
      optionIds: ["approve"],
    },
  });

  // Duplicate clicks while responding do not re-dispatch.
  act(() => {
    screen.button("Approve")?.click();
  });
  expect(harness.resolveApproval).toHaveBeenCalledTimes(1);

  await act(async () => {
    finishResolve();
    setHostedThread(
      approvalThread({
        runs: { "run-1": { id: "run-1", status: "running" } },
        approvals: {},
        approvalRunIds: {},
      }),
    );
  });

  expect(screen.button("Approve")).toBeNull();
  expect(screen.container.textContent).not.toContain("Approval needed");
});

it("shows the Assistant header sidebar button and opens chats when pressed", () => {
  using screen = setup(approvalThread());
  const button = screen.container.querySelector<HTMLButtonElement>(
    'button[aria-label="Show chats"]',
  );

  expect(button).not.toBeNull();
  act(() => button?.click());
  expect(harness.drawerOpen).toBe(true);
});

it("opens Assistant inside the Agent Native chat shell and shows its controls", () => {
  using screen = setup(approvalThread());
  act(() =>
    screen.container.querySelector<HTMLButtonElement>('button[aria-label="Show chats"]')?.click(),
  );
  expect(harness.drawerOpen).toBe(true);
  act(() => screen.button("Assistant")?.click());

  expect(harness.loadThread).toHaveBeenCalledWith("assistant-thread");
  expect(harness.drawerOpen).toBe(false);
  const assistantOptions = screen.container.querySelector<HTMLButtonElement>(
    'button[aria-label="Assistant options"]',
  );
  expect(assistantOptions).not.toBeNull();
  expect(screen.container.querySelector('[data-testid="thread-detail"]')).not.toBeNull();
  act(() => assistantOptions?.click());
  expect(harness.controlsShown).toBe(true);
  expect(screen.container.querySelector('[data-testid="assistant-controls"]')).not.toBeNull();
});

it("dispatches Deny and clears loading state on failure so the user can retry", async () => {
  using screen = setup(approvalThread());
  harness.resolveApproval = vi.fn(async () => {
    throw new Error("Network offline");
  });

  await act(async () => {
    screen.button("Deny")!.click();
  });

  expect(harness.resolveApproval).toHaveBeenCalledWith({
    threadId: "thread-hosted-1",
    runId: "run-1",
    approvalId: "ask-send-1",
    response: {
      decision: "deny",
      optionIds: ["deny"],
    },
  });
  expect(screen.container.textContent).toContain("Network offline");
  expect(screen.button("Deny")?.disabled).toBe(false);
});

it("declines pending approvals via beforeDispatch when redirecting from the composer", async () => {
  using _screen = setup(approvalThread());
  harness.draftText = "Wait, change the subject first";
  const detailProps = harness.latestDetailProps!;

  await act(async () => {
    await detailProps.onSendMessage(undefined, async () =>
      declinePendingApprovals(detailProps.activePendingApprovals, detailProps.onRespondToApproval),
    );
  });

  expect(harness.resolveApproval).toHaveBeenCalledWith({
    threadId: "thread-hosted-1",
    runId: "run-1",
    approvalId: "ask-send-1",
    response: {
      decision: "deny",
      optionIds: ["deny"],
    },
  });
  expect(harness.sendMessage).toHaveBeenCalledWith({
    threadId: "thread-hosted-1",
    text: "Wait, change the subject first",
    options: {},
  });
});
