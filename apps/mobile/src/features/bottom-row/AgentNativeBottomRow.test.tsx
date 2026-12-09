import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

let mockWindow = { width: 820, height: 1180 };
let mockKeyboardVisible = false;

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
  Platform: { OS: "ios" },
  Keyboard: { dismiss: vi.fn() },
  useWindowDimensions: () => mockWindow,
  StyleSheet: { absoluteFill: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 } },
  View: (props: { readonly children?: ReactNode; readonly style?: unknown }) => (
    <div data-view="true">{props.children}</div>
  ),
  ScrollView: (props: { readonly children?: ReactNode }) => <div>{props.children}</div>,
  Pressable: (props: {
    readonly children?: ReactNode;
    readonly accessibilityLabel?: string;
    readonly onPress?: () => void;
  }) => (
    <button type="button" aria-label={props.accessibilityLabel} onClick={() => props.onPress?.()}>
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
  },
  Easing: { out: () => () => 0, cubic: () => 0 },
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
  withSpring: (v: number) => v,
  withTiming: (v: number) => v,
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
  return {
    NavigationContext: React.createContext(undefined),
    NavigationRouteContext: React.createContext(undefined),
  };
});

vi.mock("../../components/ComposerToolbar", () => ({
  ComposerActionButton: () => null,
}));

vi.mock("../../components/ui/AppSymbol", () => ({
  SymbolView: () => null,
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
  clearComposerDraftContent: () => {},
  getComposerDraftSnapshot: () => ({ text: "" }),
  setComposerDraftText: () => {},
  useComposerDraft: () => ({ text: "" }),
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
    running: false,
    send: async () => {},
    stop: () => {},
  }),
}));

vi.mock("../browser/local/useAiBrowserFlags", () => ({
  useAiBrowserFlags: () => ({ enabled: true, pageContext: true }),
}));

vi.mock("../layout/AdaptiveWorkspaceLayout", () => ({
  useAdaptiveWorkspaceLayout: () => ({ openWorkspaceTab: () => {} }),
}));

vi.mock("../layout/workspace/useSelectWorkspaceTab", () => ({
  useSelectWorkspaceTab: () => () => {},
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
  useVoiceInputController: () => ({
    isAvailable: false,
    isBusy: false,
    freezesEditor: false,
    blocksSubmission: false,
    start: () => {},
    stop: async () => {},
  }),
}));

vi.mock("../workspace-apps/AppGlyph", () => ({
  AppGlyph: () => null,
}));

vi.mock("../workspace-apps/ConnectWorkspaceSheet", () => ({
  ConnectWorkspaceSheet: () => null,
}));

vi.mock("../../components/ui/Chip", () => ({ Chip: () => null }));
vi.mock("../workspace-apps/AppsHomeSection", () => ({ CreateAppComingSoonRow: () => null }));
vi.mock("../workspace-apps/usePreviewAppSettings", () => ({
  usePreviewAppSettings: () => ({ showPreviewApps: false }),
}));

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
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.innerHTML = "";
});

it("renders the Apps grid popover inside OverlayPortalHost above AppViewHost when an app is open", () => {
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

  // The popover must render in the OverlayPortalHost layer (above AppViewHost), never trapped inside Navigation.
  const navLayer = container.querySelector('[data-layer="navigation"]');
  const overlayLayer = container.querySelector('[data-layer="overlay-portal-host"]');
  expect(navLayer?.querySelector('button[aria-label="Close apps"]')).toBeNull();
  expect(overlayLayer?.querySelector('button[aria-label="Close apps"]')).not.toBeNull();
  expect(overlayLayer?.querySelector('button[aria-label="Open Team Chat"]')).not.toBeNull();
  expect(overlayLayer?.querySelector('button[aria-label="Connect workspace"]')).not.toBeNull();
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

it("shows the Apps grid bubble beside the blank-chat composer and opens the sheet on tap", () => {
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
  expect(bubble).not.toBeNull();
  act(() => {
    bubble?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  const overlayLayer = container.querySelector('[data-layer="overlay-portal-host"]');
  expect(overlayLayer?.querySelector('button[aria-label="Close apps"]')).not.toBeNull();
  expect(overlayLayer?.querySelector('button[aria-label="Open Mail"]')).not.toBeNull();
  expect(overlayLayer?.querySelector('button[aria-label="Open Browser"]')).toBeNull();
});

it("keeps the Apps grid reachable on Assistant while the composer is focused without the keyboard", () => {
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
  expect(container.querySelector('button[aria-label="Close apps"]')).not.toBeNull();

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
