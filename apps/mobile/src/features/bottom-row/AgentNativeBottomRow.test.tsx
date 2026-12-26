import { EnvironmentId } from "@t3tools/contracts";
import { registerPhoneEditorTarget, usePhoneEditor } from "../workspace-apps/phoneEditor";
import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

let mockWindow = { width: 820, height: 1180 };
let mockKeyboardVisible = false;
const mockOpenSettings = vi.fn(async () => {});
const mockChatSend = vi.fn(async (_text: string) => {});
const mockChatStop = vi.fn();
let mockChatRunning = false;
let mockDraftText = "";

const mockVoiceAudioLevels = {
  value: Array<number>(24).fill(0.4) as ReadonlyArray<number>,
  set(next: ReadonlyArray<number>) {
    this.value = next;
  },
};
const mockVoice = {
  isAvailable: false,
  state: { phase: "idle", error: null, errorAction: null } as VoiceInputState,
  elapsedSeconds: 0,
  onChangeDraftMessage: null as ((value: string) => void) | null,
  readDraftMessage: null as (() => string | null) | null,
  start: vi.fn(),
  stop: vi.fn(async () => {}),
  cancel: vi.fn(),
};

function resetMockVoice() {
  mockVoice.isAvailable = false;
  mockVoice.state = { phase: "idle", error: null, errorAction: null };
  mockVoice.elapsedSeconds = 0;
  mockVoice.onChangeDraftMessage = null;
  mockVoice.readDraftMessage = null;
  mockVoice.start.mockReset();
  mockVoice.stop.mockReset();
  mockVoice.stop.mockImplementation(async () => {});
  mockVoice.cancel.mockReset();
}

vi.mock("../layout/workspace-inspector-sheet", async () => {
  const React = await import("react");
  return { InspectorSheetContext: React.createContext(null) };
});

vi.mock("../../components/ComposerSurface", () => ({
  ComposerSurface: (props: { readonly children?: ReactNode }) => <div>{props.children}</div>,
}));

vi.mock("../voice-input/VoiceInputProvider", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    voiceInputAtom: Atom.make({ session: { showSilenceNote: () => false } }),
  };
});

vi.mock("expo-blur", () => ({
  BlurView: (props: { readonly children?: ReactNode }) => (
    <div data-blur="true">{props.children}</div>
  ),
}));

vi.mock("expo-haptics", () => ({
  selectionAsync: vi.fn(async () => {}),
  impactAsync: vi.fn(async () => {}),
  ImpactFeedbackStyle: { Light: "light" },
}));

vi.mock("react-native", () => ({
  ActivityIndicator: () => <span data-testid="activity-indicator" />,
  Linking: { openSettings: () => mockOpenSettings() },
  Platform: { OS: "ios" },
  Keyboard: { dismiss: vi.fn() },
  useWindowDimensions: () => mockWindow,
  StyleSheet: { absoluteFill: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 } },
  Text: (props: { readonly children?: ReactNode }) => <span>{props.children}</span>,
  View: (props: {
    readonly children?: ReactNode;
    readonly accessibilityLabel?: string;
    readonly style?: unknown;
  }) => (
    <div data-view="true" aria-label={props.accessibilityLabel}>
      {props.children}
    </div>
  ),
  ScrollView: (props: { readonly children?: ReactNode }) => <div>{props.children}</div>,
  Pressable: (props: {
    readonly children?: ReactNode;
    readonly accessibilityLabel?: string;
    readonly disabled?: boolean;
    readonly onPress?: (event: { readonly nativeEvent: Record<string, unknown> }) => void;
    readonly onLongPress?: () => void;
  }) => (
    <button
      type="button"
      aria-label={props.accessibilityLabel}
      disabled={props.disabled}
      onClick={() => props.onPress?.({ nativeEvent: {} })}
      onContextMenu={() => props.onLongPress?.()}
    >
      {props.children}
    </button>
  ),
}));

vi.mock("react-native-keyboard-controller", () => ({
  KeyboardStickyView: (props: { readonly children?: ReactNode }) => <div>{props.children}</div>,
  useKeyboardState: (select: (keyboard: { readonly isVisible: boolean }) => boolean) =>
    select({ isVisible: mockKeyboardVisible }),
}));

vi.mock("react-native-reanimated", () => ({
  default: {
    View: (props: { readonly children?: ReactNode; readonly pointerEvents?: string }) => (
      <div data-pointer-events={props.pointerEvents}>{props.children}</div>
    ),
    createAnimatedComponent: <T,>(component: T): T => component,
  },
  Easing: { out: () => () => 0, inOut: () => () => 0, cubic: () => 0, quad: () => 0 },
  Extrapolation: { CLAMP: "clamp" },
  FadeIn: { duration: () => ({ reduceMotion: () => ({}) }) },
  FadeOut: { duration: () => ({ reduceMotion: () => ({}) }) },
  FadeInDown: {
    duration: () => ({
      springify: () => ({
        damping: () => ({
          stiffness: () => ({
            reduceMotion: () => ({}),
          }),
        }),
      }),
    }),
  },
  FadeOutDown: { duration: () => ({ reduceMotion: () => ({}) }) },
  ReduceMotion: { System: "system" },
  cancelAnimation: () => {},
  interpolate: () => 0,
  makeMutable: (initial: number) => ({
    value: initial,
    set(next: number) {
      this.value = next;
    },
  }),
  runOnJS: (fn: unknown) => fn,
  useAnimatedStyle: () => ({}),
  useDerivedValue: () => ({ value: 0 }),
  useReducedMotion: () => true,
  withSpring: (v: number) => v,
  withTiming: (v: number) => v,
}));

vi.mock("react-native-worklets", () => ({
  scheduleOnRN: (
    fn: (...args: ReadonlyArray<unknown>) => unknown,
    ...args: ReadonlyArray<unknown>
  ) => fn(...args),
  scheduleOnUI: (
    fn: (...args: ReadonlyArray<unknown>) => unknown,
    ...args: ReadonlyArray<unknown>
  ) => fn(...args),
}));

vi.mock("react-native-gesture-handler", () => ({
  GestureDetector: (props: { readonly children?: ReactNode }) => <>{props.children}</>,
  usePanGesture: () => ({}),
}));

vi.mock("react-native-safe-area-context", () => ({
  SafeAreaInsetsContext: { Provider: (props: { readonly children?: ReactNode }) => props.children },
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

vi.mock("@react-navigation/native", async () => {
  const React = await import("react");
  const NavigationContext = React.createContext<unknown>(undefined);
  return {
    NavigationContext,
    NavigationRouteContext: React.createContext(undefined),
    // The bar is drawn above the navigator, where the real hook throws.
    useNavigation: () => {
      const navigation = React.use(NavigationContext);
      if (!navigation) throw new Error("Couldn't find a navigation object.");
      return navigation;
    },
  };
});

vi.mock("../../lib/rootNavigation", () => ({ rootNavigationRef: {} }));

vi.mock("../../components/ComposerToolbar", () => ({
  ComposerActionButton: (props: {
    readonly accessibilityLabel?: string;
    readonly disabled?: boolean;
    readonly onPress?: () => void;
  }) => (
    <button
      type="button"
      aria-label={props.accessibilityLabel}
      disabled={props.disabled}
      onClick={() => props.onPress?.()}
    />
  ),
}));

vi.mock("../../components/ui/AppSymbol", () => ({
  SymbolView: () => null,
}));

vi.mock("../../components/ui/Dialog", () => ({
  alert: vi.fn(),
  confirm: vi.fn(),
  prompt: vi.fn(),
}));

vi.mock("../../components/ui/useControlTheme", () => ({
  useControlTheme: () => ({ colorScheme: "dark" }),
}));

vi.mock("../../lib/uuid", () => ({ uuidv4: () => "phone-request" }));

const phoneSend = vi.hoisted(() => vi.fn());
vi.mock("../mac-handoff/macHandoffState", () => ({
  useEditPhoneApp: () => phoneSend,
}));

vi.mock("../../components/ui/AppText", () => ({
  AppText: (props: { readonly children?: ReactNode }) => <span>{props.children}</span>,
}));

vi.mock("../../components/ui/GlassSurface", () => ({
  GlassSurface: (props: { readonly children?: ReactNode }) => <div>{props.children}</div>,
}));

vi.mock("../../components/ui/Menu", () => ({
  Menu: (props: { readonly children?: ReactNode }) => <div>{props.children}</div>,
}));

vi.mock("../../lib/reserved-regions", () => ({
  deriveBottomControlInsets: () => ({ left: 0, right: 0, bottom: 0 }),
  deriveFullWidthBottomBarInsets: () => ({ left: 0, right: 0, bottom: 0 }),
}));

vi.mock("../../lib/useUniwindTheme", () => ({
  useUniwindTheme: () => ({ "--color-foreground": "#111" }),
}));

vi.mock("../../native/native-layout-metrics", () => ({
  useDeviceType: () => "duo-unfolded",
  useNativeLayoutMetrics: () => null,
}));

vi.mock("../../native/T3ComposerEditor", () => ({
  ComposerEditor: (props: { readonly onFocus?: () => void }) => (
    <button type="button" aria-label="Focus composer" onClick={props.onFocus} />
  ),
}));

vi.mock("../../native/v5-workspace-context", async () => {
  const React = await import("react");
  return {
    NativeWorkspaceTabActivityContext: React.createContext(null),
    WorkspaceSlotOptionsContext: React.createContext(null),
  };
});

vi.mock("../../state/use-composer-drafts", () => ({
  clearComposerDraftContent: () => {
    mockDraftText = "";
  },
  getComposerDraftSnapshot: () => ({ text: mockDraftText }),
  setComposerDraftText: (_key: string, value: string) => {
    mockDraftText = value;
  },
  useComposerDraft: () => ({ text: mockDraftText }),
}));

vi.mock("../agent-native-chat/chatBackend", () => ({
  AGENT_NATIVE_ENVIRONMENT_ID: "agent-native",
  setChatBackend: () => {},
  startNewAgentNativeChat: () => {},
  useActiveAgentNativeThread: () => "thread-1",
}));

let mockChatFeed: ReadonlyArray<unknown> = [];

vi.mock("../agent-native-chat/openServerChats", () => ({ openServerChats: () => {} }));

vi.mock("../agent-native-chat/useAgentNativeChat", () => ({
  useAgentNativeChat: () => ({
    auth: "signed-in",
    threadId: "thread-1",
    feed: mockChatFeed,
    pendingApprovals: [],
    running: mockChatRunning,
    send: mockChatSend,
    stop: mockChatStop,
  }),
}));

vi.mock("../browser/local/useAiBrowserFlags", () => ({
  useAiBrowserFlags: () => ({ enabled: true, pageContext: true }),
}));

vi.mock("../layout/AdaptiveWorkspaceLayout", () => ({
  useAdaptiveWorkspaceLayout: () => ({ openWorkspaceTab: () => {} }),
}));

const selectTab = vi.fn();
vi.mock("../layout/workspace/useSelectWorkspaceTab", () => ({
  useSelectWorkspaceTab: () => selectTab,
}));

vi.mock("../layout/workspace/WorkspaceTabsContext", () => ({
  WorkspaceTabsContext: { Provider: (props: { readonly children?: ReactNode }) => props.children },
  useWorkspaceTabs: () => ({
    settingsOpen: false,
    state: { selectedTab: "threads" },
    dispatch: () => {},
  }),
}));

vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeAppearance: "dark" }),
}));

vi.mock("../settings/appearance/useScaledTextRole", () => ({
  useScaledTextRole: () => ({ fontSize: 16, lineHeight: 22 }),
}));

vi.mock("../voice-input/useVoiceInputController", () => ({
  useVoiceInputController: (input: {
    readonly readDraftMessage: () => string | null;
    readonly onChangeDraftMessage: (value: string) => void;
  }) => {
    mockVoice.readDraftMessage = input.readDraftMessage;
    mockVoice.onChangeDraftMessage = input.onChangeDraftMessage;
    const isBusy =
      mockVoice.state.phase === "preparing" ||
      mockVoice.state.phase === "recording" ||
      mockVoice.state.phase === "transcribing" ||
      mockVoice.state.phase === "post-processing";
    return {
      isAvailable: mockVoice.isAvailable,
      state: mockVoice.state,
      audioLevels: mockVoiceAudioLevels,
      elapsedSeconds: mockVoice.elapsedSeconds,
      isBusy,
      freezesEditor: isBusy,
      blocksSubmission: isBusy,
      start: mockVoice.start,
      stop: mockVoice.stop,
      cancel: mockVoice.cancel,
    };
  },
}));

vi.mock("../workspace-apps/AppGlyph", () => ({
  AppGlyph: () => null,
}));

vi.mock("../workspace-apps/ConnectWorkspaceSheet", () => ({
  ConnectWorkspaceSheet: () => null,
}));

vi.mock("../../components/ui/Chip", () => ({ Chip: () => null }));

vi.mock("../workspace-apps/useAppNavigation", () => ({
  useAppNavigation: () => ({ dispatch: () => {} }),
}));

vi.mock("../workspace-apps/warmRuntime", () => ({
  appViewPool: { prepare: () => {} },
}));

vi.mock("expo-file-system", () => ({
  File: vi.fn(),
  Paths: { document: "" },
}));

import { OverlayPortalHost } from "../../components/ui/OverlayPortal";
import {
  getAppSurfaceChromeCollapsed,
  publishAppSurface,
  setAppSurfaceChromeCollapsed,
  setAppSurfaceVisible,
} from "../workspace-apps/appViewSurface";
import {
  closeCompanion,
  companionKey,
  getCompanion,
  showCompanion,
} from "../workspace-apps/companionStore";
import { AgentNativeBottomRow } from "./AgentNativeBottomRow";

const roots: Root[] = [];
const KEY = companionKey("agent-native", "thread-1");

afterEach(() => {
  setAppSurfaceChromeCollapsed(false);
  publishAppSurface(null);
  setAppSurfaceVisible(true);
  closeCompanion(KEY);
  mockWindow = { width: 820, height: 1180 };
  mockKeyboardVisible = false;
  mockChatFeed = [];
  mockChatRunning = false;
  mockDraftText = "";
  mockChatSend.mockReset();
  mockChatStop.mockReset();
  mockOpenSettings.mockReset();
  selectTab.mockReset();
  resetMockVoice();
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.innerHTML = "";
});

it("opens the full Apps library from a split app", () => {
  mockWindow = { width: 951, height: 669 };
  setAppSurfaceVisible(true);
  publishAppSurface({
    key: KEY,
    baseUrl: "https://labs.agent-native.com/mail-2",
    name: "Mail",
    interactive: true,
    split: true,
    splitCollapsed: false,
    chatRight: 380,
    latestReply: null,
    onBack: () => {},
    onReload: () => {},
    onChat: () => {},
  });

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);

  act(() => {
    root.render(
      <>
        <div data-layer="navigation">
          <AgentNativeBottomRow />
        </div>
        <div data-layer="app-view-host" />
        <div data-layer="overlay-portal-host">
          <OverlayPortalHost />
        </div>
      </>,
    );
  });

  const gridButton = container.querySelector('button[aria-label="Show all apps"]');
  expect(gridButton).not.toBeNull();

  act(() => {
    gridButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });

  expect(selectTab).toHaveBeenCalledWith("apps");
});

it("portals the portrait bottom Chat bar + Apps grid above AppViewHost and opens the Chat Drawer on tap", () => {
  mockWindow = { width: 669, height: 951 }; // Duo unfolded portrait
  showCompanion(KEY, {
    app: "mail",
    name: "Mail",
    baseUrl: "https://labs.agent-native.com/mail-2",
    url: "https://labs.agent-native.com/mail-2",
  });
  setAppSurfaceVisible(true);
  publishAppSurface({
    key: KEY,
    baseUrl: "https://labs.agent-native.com/mail-2",
    name: "Mail",
    interactive: true,
    split: false,
    drawerMode: true,
    latestReply: null,
    onBack: () => {},
    onReload: () => {},
    onChat: () => {},
  });

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);

  act(() => {
    root.render(
      <>
        <div data-layer="navigation">
          <AgentNativeBottomRow />
        </div>
        <div data-layer="app-view-host" />
        <div data-layer="overlay-portal-host">
          <OverlayPortalHost />
        </div>
      </>,
    );
  });

  const overlayLayer = container.querySelector('[data-layer="overlay-portal-host"]');
  const chatBar = overlayLayer?.querySelector('button[aria-label="Open chat about Mail"]');
  expect(chatBar).not.toBeNull();
  expect(overlayLayer?.querySelector('button[aria-label="Show all apps"]')).not.toBeNull();

  act(() => {
    chatBar?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  expect(getCompanion(KEY)?.mode).toBe("chat");
});

it("hides the left-column composer when landscape chat sidebar is collapsed", () => {
  mockWindow = { width: 951, height: 669 };
  setAppSurfaceVisible(true);
  publishAppSurface({
    key: KEY,
    baseUrl: "https://labs.agent-native.com/mail-2",
    name: "Mail",
    interactive: true,
    split: true,
    splitCollapsed: true,
    chatRight: 0,
    latestReply: null,
    onBack: () => {},
    onReload: () => {},
    onChat: () => {},
  });

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);

  act(() => {
    root.render(
      <>
        <div data-layer="navigation">
          <AgentNativeBottomRow />
        </div>
        <div data-layer="overlay-portal-host">
          <OverlayPortalHost />
        </div>
      </>,
    );
  });

  expect(container.querySelector('button[aria-label="Show all apps"]')).toBeNull();
});

it("omits the grid button when the library is already visible", () => {
  mockWindow = { width: 390, height: 844 };
  setAppSurfaceVisible(false);

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);

  act(() => {
    root.render(
      <>
        <div data-layer="navigation">
          <AgentNativeBottomRow />
        </div>
        <div data-layer="overlay-portal-host">
          <OverlayPortalHost />
        </div>
      </>,
    );
  });

  const bubble = container.querySelector('button[aria-label="Show all apps"]');
  expect(bubble).toBeNull();
});

it("keeps the grid reachable in a conversation while the keyboard is hidden", () => {
  mockChatFeed = [{ id: "active" }];
  mockWindow = { width: 390, height: 844 };
  mockKeyboardVisible = false;
  setAppSurfaceVisible(false);

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);

  act(() => {
    root.render(
      <>
        <AgentNativeBottomRow />
        <OverlayPortalHost />
      </>,
    );
  });

  act(() => {
    container.querySelector<HTMLButtonElement>('button[aria-label="Focus composer"]')?.click();
  });
  const appsButton = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Show all apps"]',
  );
  expect(appsButton).not.toBeNull();
  act(() => appsButton?.click());
  expect(selectTab).toHaveBeenCalledWith("apps");

  mockKeyboardVisible = true;
  act(() =>
    root.render(
      <>
        <AgentNativeBottomRow />
        <OverlayPortalHost />
      </>,
    ),
  );
  expect(container.querySelector('button[aria-label="Show all apps"]')).toBeNull();

  mockKeyboardVisible = false;
  act(() =>
    root.render(
      <>
        <AgentNativeBottomRow />
        <OverlayPortalHost />
      </>,
    ),
  );
  expect(container.querySelector('button[aria-label="Show all apps"]')).not.toBeNull();
});

it("hides the redundant portrait New chat button when already on a blank new chat and shows it for an active thread", () => {
  mockWindow = { width: 390, height: 844 };
  setAppSurfaceVisible(false);
  mockChatFeed = [];

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);

  act(() => {
    root.render(
      <>
        <div data-layer="navigation">
          <AgentNativeBottomRow />
        </div>
        <div data-layer="overlay-portal-host">
          <OverlayPortalHost />
        </div>
      </>,
    );
  });

  expect(container.querySelector('button[aria-label="New chat"]')).toBeNull();

  mockChatFeed = [{ id: "m1" }];
  act(() => {
    root.render(
      <>
        <div data-layer="navigation">
          <AgentNativeBottomRow />
        </div>
        <div data-layer="overlay-portal-host">
          <OverlayPortalHost />
        </div>
      </>,
    );
  });

  expect(container.querySelector('button[aria-label="New chat"]')).not.toBeNull();
  mockChatFeed = [];
});

it("tucks the chat bar and Apps button away while the browser scrolls down and restores them on app switch", () => {
  mockWindow = { width: 390, height: 844 };
  showCompanion(KEY, {
    app: "browser",
    name: "Browser",
    baseUrl: "agent-native://browser",
    url: "agent-native://browser",
  });
  setAppSurfaceVisible(true);
  const browserSurface = {
    key: KEY,
    baseUrl: "agent-native://browser",
    name: "Browser",
    interactive: true,
    split: false,
    drawerMode: true,
    latestReply: null,
    onBack: () => {},
    onReload: () => {},
    onChat: () => {},
  };
  publishAppSurface(browserSurface);

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => {
    root.render(
      <>
        <AgentNativeBottomRow />
        <OverlayPortalHost />
      </>,
    );
  });

  // The tucked dock is the only ancestor that stops taking touches.
  const dock = () =>
    container
      .querySelector('button[aria-label="Show all apps"]')
      ?.closest('[data-pointer-events="none"]');
  const chatBar = () => container.querySelector('button[aria-label="Open chat about Browser"]');
  expect(chatBar()).not.toBeNull();
  expect(dock()).toBeFalsy();

  act(() => setAppSurfaceChromeCollapsed(true));
  expect(chatBar()).not.toBeNull();
  expect(dock()?.getAttribute("data-pointer-events")).toBe("none");

  act(() => setAppSurfaceChromeCollapsed(false));
  expect(dock()).toBeFalsy();

  act(() => setAppSurfaceChromeCollapsed(true));
  act(() =>
    publishAppSurface({ ...browserSurface, baseUrl: "https://labs.agent-native.com/mail-2" }),
  );
  expect(getAppSurfaceChromeCollapsed()).toBe(false);
  expect(dock()).toBeFalsy();
});

function mountPortraitBar(baseUrl: string, name: string) {
  setAppSurfaceVisible(true);
  publishAppSurface({
    key: KEY,
    baseUrl,
    name,
    interactive: true,
    split: false,
    drawerMode: true,
    latestReply: null,
    onBack: () => {},
    onReload: () => {},
    onChat: () => {},
  });

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);

  const renderTree = () =>
    act(() => {
      root.render(
        <>
          <div data-layer="navigation">
            <AgentNativeBottomRow />
          </div>
          <div data-layer="overlay-portal-host">
            <OverlayPortalHost />
          </div>
        </>,
      );
    });

  renderTree();

  const overlay = () => container.querySelector('[data-layer="overlay-portal-host"]');
  return { renderTree, overlay };
}

it("records, cancels, and sends voice messages inline from the collapsed bottom bar without opening the chat drawer", () => {
  mockWindow = { width: 669, height: 951 }; // Duo unfolded portrait
  mockVoice.isAvailable = true;
  mockDraftText = "Existing typed draft";
  showCompanion(KEY, {
    app: "content",
    name: "Docs",
    baseUrl: "https://labs.agent-native.com/content-2",
    url: "https://labs.agent-native.com/content-2",
  });
  const { renderTree, overlay } = mountPortraitBar(
    "https://labs.agent-native.com/content-2",
    "Docs",
  );

  // 1. Idle collapsed bar shows both the drawer opener and the native mic button.
  expect(overlay()?.querySelector('button[aria-label="Open chat about Docs"]')).not.toBeNull();
  const micButton = overlay()?.querySelector<HTMLButtonElement>(
    'button[aria-label="Start dictation"]',
  );
  expect(micButton).not.toBeNull();

  // 2. Tapping mic starts dictation inline without opening the drawer.
  act(() => {
    micButton?.click();
  });
  expect(mockVoice.start).toHaveBeenCalledTimes(1);
  expect(getCompanion(KEY)?.mode).toBe("app");
  // Collapsed talk-to-send isolates itself from any existing typed draft.
  expect(mockVoice.readDraftMessage?.()).toBe("");

  // Transition into active recording state -> inline waveform + single-slot stop button (long-press cancels).
  mockVoice.state = { phase: "recording", error: null, errorAction: null };
  mockVoice.elapsedSeconds = 4;
  renderTree();

  const stopDictationButton = () =>
    overlay()?.querySelector<HTMLButtonElement>('button[aria-label="Stop voice input"]');
  expect(stopDictationButton()).not.toBeNull();
  expect(getCompanion(KEY)?.mode).toBe("app");

  // Chrome scroll-tuck stays suppressed while recording.
  act(() => setAppSurfaceChromeCollapsed(true));
  renderTree();
  expect(stopDictationButton()?.closest('[data-pointer-events="none"]')).toBeFalsy();
  act(() => setAppSurfaceChromeCollapsed(false));

  // 3. Long-pressing Stop voice input discards cleanly and returns to idle.
  act(() => {
    stopDictationButton()?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  });
  expect(mockVoice.cancel).toHaveBeenCalledTimes(1);
  mockVoice.state = { phase: "idle", error: null, errorAction: null };
  mockVoice.elapsedSeconds = 0;
  renderTree();
  expect(stopDictationButton()).toBeNull();

  // 4. Record again and tap Stop voice input -> transcribing -> sends immediately without opening drawer.
  act(() => {
    overlay()?.querySelector<HTMLButtonElement>('button[aria-label="Start dictation"]')?.click();
  });
  mockVoice.state = { phase: "recording", error: null, errorAction: null };
  mockVoice.elapsedSeconds = 2;
  renderTree();

  act(() => {
    stopDictationButton()?.click();
  });
  expect(mockVoice.stop).toHaveBeenCalledTimes(1);
  expect(getCompanion(KEY)?.mode).toBe("app");

  mockVoice.state = { phase: "transcribing", error: null, errorAction: null };
  renderTree();
  expect(overlay()?.querySelector('button[aria-label="Transcribing"]')).not.toBeNull();

  // Transcription completes and commits -> dispatches straight to chat without opening drawer or clobbering typed draft.
  act(() => {
    mockVoice.onChangeDraftMessage?.("  Summarize this doc  ");
  });
  expect(mockChatSend).toHaveBeenCalledWith("Summarize this doc");
  expect(getCompanion(KEY)?.mode).toBe("app");
  expect(mockDraftText).toBe("Existing typed draft");

  // 5. While the agent runs, collapsed bar shows Working + Stop agent and still opens drawer on tap.
  mockVoice.state = { phase: "idle", error: null, errorAction: null };
  mockChatRunning = true;
  renderTree();
  expect(overlay()?.textContent).toContain("Working");
  const stopBtn = overlay()?.querySelector<HTMLButtonElement>('button[aria-label="Stop agent"]');
  expect(stopBtn).not.toBeNull();
  act(() => {
    stopBtn?.click();
  });
  expect(mockChatStop).toHaveBeenCalledTimes(1);

  // 6. Permission denied error shows inline error with dismiss and Settings shortcut.
  mockChatRunning = false;
  mockVoice.state = {
    phase: "error",
    error: "Microphone access is off.",
    errorAction: "settings",
  };
  renderTree();
  expect(overlay()?.textContent).toContain("Microphone access is off.");
  expect(overlay()?.querySelector('button[aria-label="Dismiss voice input error"]')).not.toBeNull();
  const settingsBtn = overlay()?.querySelector<HTMLButtonElement>(
    'button[aria-label="Open microphone settings"]',
  );
  expect(settingsBtn).not.toBeNull();
  act(() => {
    settingsBtn?.click();
  });
  expect(mockOpenSettings).toHaveBeenCalledTimes(1);
});

it("restores progress and Stop for the same pending edit when app access returns", () => {
  mockWindow = { width: 390, height: 844 };
  mockDraftText = "Keep this draft";
  phoneSend.mockClear();
  const environmentId = EnvironmentId.make("studio");
  const baseUrl = "agent-native://editor/mac/studio/t3";
  const name = "T3 Code";
  showCompanion(KEY, {
    app: baseUrl,
    baseUrl,
    name,
    url: baseUrl,
    editor: { id: "t3", macId: environmentId },
  });
  const target = {
    environmentId,
    mac: "Studio",
    appId: "t3",
    appName: name,
    openedVersion: "base",
    updateReady: false,
    canEdit: true,
    online: true,
    request: {
      state: "working",
      id: "t3",
      version: "base",
      requestId: "pending",
      messageId: "message",
    },
    unavailable: undefined,
    reopen: vi.fn(),
  } as const;
  let clear = registerPhoneEditorTarget(baseUrl, target);
  const { overlay } = mountPortraitBar(baseUrl, name);
  const stop = () => overlay()?.querySelector('button[aria-label="Stop agent"]');
  try {
    expect(overlay()?.textContent).toContain("Working on Studio");
    expect(stop()).toBeTruthy();
    act(() => {
      clear();
      clear = registerPhoneEditorTarget(baseUrl, {
        ...target,
        online: false,
        request: undefined,
        unavailable: "App access is off on Studio",
      });
    });
    expect(overlay()?.textContent).toContain("App access is off on Studio");
    expect(overlay()?.textContent).not.toContain("Working on Studio");
    expect(stop()).toBeNull();
    // The server replays the same report. There is no new progress or send from the phone.
    act(() => {
      clear();
      clear = registerPhoneEditorTarget(baseUrl, target);
    });
    expect(overlay()?.textContent).toContain("Working on Studio");
    expect(stop()).toBeTruthy();
    expect(mockDraftText).toBe("Keep this draft");
    expect(phoneSend).not.toHaveBeenCalled();
  } finally {
    act(() => clear());
  }
});

it("keeps a busy phone edit, retries the latest words and hides editing for older peers", async () => {
  const target = {
    environmentId: EnvironmentId.make("local"),
    mac: "Mac",
    appId: "t3",
    appName: "T3 Code",
    openedVersion: "base",
    updateReady: false,
    canEdit: true,
    online: true,
    request: undefined,
    unavailable: undefined,
    reopen: vi.fn(),
  };
  const url = "mac:t3";
  let clear = registerPhoneEditorTarget(url, {
    ...target,
    unavailable: "Update the Mac app to edit.",
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  function Dock() {
    const hook = usePhoneEditor(url);
    return hook.editable ? (
      <button onClick={() => void (hook.sending ? hook.cancel() : hook.send())}>
        {hook.sending ? "Stop" : hook.canRetry ? "Try again" : "Send"}
      </button>
    ) : (
      <span>{hook.error}</span>
    );
  }
  try {
    await act(async () => root.render(<Dock />));
    expect(container.textContent).toBe("Update the Mac app to edit.");
    act(() => {
      clear();
      clear = registerPhoneEditorTarget(url, { ...target, online: false });
    });
    mockDraftText = "Earlier";
    await act(async () => container.querySelector("button")!.click());
    expect(phoneSend).not.toHaveBeenCalled();
    mockDraftText = "Latest";
    act(() => {
      clear();
      clear = registerPhoneEditorTarget(url, target);
    });
    mockDraftText = "a".repeat(8001);
    await act(async () => container.querySelector("button")!.click());
    expect((await import("../../components/ui/Dialog")).alert).toHaveBeenCalledWith(
      "Please shorten your request.",
    );
    expect(phoneSend).not.toHaveBeenCalled();
    expect(mockDraftText).toHaveLength(8001);
    mockDraftText = "Latest";
    const request = {
      state: "busy",
      requestId: "phone-request",
      id: "t3",
      version: "base",
      threadId: "chat",
      messageId: "phone",
      runId: "queued",
    } as const;
    phoneSend.mockResolvedValue({ _tag: "Success", value: request });
    await act(async () => container.querySelector("button")!.click());
    act(() => {
      clear();
      clear = registerPhoneEditorTarget(url, { ...target, request });
    });
    expect(phoneSend).toHaveBeenCalledWith(
      expect.objectContaining({ input: expect.objectContaining({ prompt: "Latest" }) }),
    );
    expect(mockDraftText).toBe("Latest");
    const publish = (state: "working" | "failed" | "stopped" | "saved") =>
      act(() => {
        clear();
        clear = registerPhoneEditorTarget(url, { ...target, request: { ...request, state } });
      });
    const late = Promise.withResolvers<unknown>();
    phoneSend
      .mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce({ _tag: "Success", value: { ...request, state: "stopped" } });
    const tap = () => act(async () => container.querySelector("button")!.click());
    await tap();
    expect(container.textContent).toBe("Stop");
    await tap();
    expect(phoneSend).toHaveBeenLastCalledWith(
      expect.objectContaining({ input: { action: "stop", requestId: request.requestId } }),
    );
    publish("stopped");
    await act(async () =>
      late.resolve({ _tag: "Success", value: { ...request, state: "working" } }),
    );
    expect(mockDraftText).toBe("Latest");
    expect(container.textContent).toBe("Try again");
    phoneSend.mockResolvedValue({ _tag: "Success", value: { ...request, state: "working" } });
    await tap();
    publish("working");
    expect(mockDraftText).toBe("Latest");
    publish("failed");
    expect(container.textContent).toBe("Try again");
    await tap();
    publish("working");
    publish("saved");
    expect(mockDraftText).toBe("");
  } finally {
    act(() => root.unmount());
    clear();
  }
});
