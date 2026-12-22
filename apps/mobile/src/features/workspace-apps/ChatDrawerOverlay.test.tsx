import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

let mockWindow = { width: 669, height: 951 }; // Duo Unfolded Portrait (height >= width!)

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

vi.mock("expo-haptics", () => ({
  selectionAsync: vi.fn(async () => {}),
  impactAsync: vi.fn(async () => {}),
  ImpactFeedbackStyle: { Light: "light" },
}));

vi.mock("react-native", () => ({
  ActivityIndicator: () => <span data-testid="activity-indicator" />,
  Linking: { openSettings: vi.fn(async () => {}) },
  Platform: { OS: "ios" },
  Keyboard: { dismiss: vi.fn() },
  useWindowDimensions: () => mockWindow,
  Text: (props: { readonly children?: ReactNode }) => <span>{props.children}</span>,
  View: (props: {
    readonly children?: ReactNode;
    readonly testID?: string;
    readonly style?: unknown;
  }) => (
    <div data-testid={props.testID} data-style={JSON.stringify(props.style ?? null)}>
      {props.children}
    </div>
  ),
  Pressable: (props: {
    readonly children?: ReactNode;
    readonly accessibilityLabel?: string;
    readonly disabled?: boolean;
    readonly onPress?: () => void;
  }) => (
    <button
      type="button"
      aria-label={props.accessibilityLabel}
      disabled={props.disabled}
      onClick={() => props.onPress?.()}
    >
      {props.children}
    </button>
  ),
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

vi.mock("react-native-reanimated", () => ({
  default: {
    View: (props: {
      readonly children?: ReactNode;
      readonly testID?: string;
      readonly pointerEvents?: string;
      readonly style?: unknown;
    }) => (
      <div
        data-testid={props.testID}
        data-pointer-events={props.pointerEvents}
        data-style={JSON.stringify(props.style ?? null)}
      >
        {props.children}
      </div>
    ),
    createAnimatedComponent: <T,>(component: T): T => component,
  },
  Easing: { out: () => () => 0, inOut: () => () => 0, cubic: () => 0, quad: () => 0 },
  Extrapolation: { CLAMP: "clamp" },
  FadeIn: { duration: () => ({ reduceMotion: () => ({}) }) },
  FadeOut: { duration: () => ({ reduceMotion: () => ({}) }) },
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
  useDerivedValue: (fn: () => number) => ({ value: fn() }),
  useReducedMotion: () => true,
  useSharedValue: (initial: number) => ({
    value: initial,
    set(next: number) {
      this.value = next;
    },
  }),
  withSpring: (v: number) => v,
  withTiming: (v: number) => v,
}));

vi.mock("react-native-safe-area-context", async () => {
  const React = await import("react");
  const SafeAreaInsetsContext = React.createContext({ top: 44, bottom: 34, left: 0, right: 0 });
  return {
    SafeAreaInsetsContext,
    useSafeAreaInsets: () => React.useContext(SafeAreaInsetsContext),
  };
});

vi.mock("@react-navigation/native", async () => {
  const React = await import("react");
  return {
    NavigationContext: React.createContext(undefined),
    NavigationRouteContext: React.createContext(undefined),
  };
});

vi.mock("../../lib/rootNavigation", () => ({ rootNavigationRef: {} }));

const { startNewAgentNativeChat } = vi.hoisted(() => ({ startNewAgentNativeChat: vi.fn() }));
vi.mock("../agent-native-chat/chatBackend", () => ({ startNewAgentNativeChat }));

vi.mock("../../components/ComposerToolbar", () => ({
  ComposerActionButton: (props: {
    readonly accessibilityLabel?: string;
    readonly onPress?: () => void;
  }) => (
    <button type="button" aria-label={props.accessibilityLabel} onClick={() => props.onPress?.()} />
  ),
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

vi.mock("../../lib/reserved-regions", () => ({
  deriveBottomControlInsets: () => ({ left: 0, right: 0, bottom: 0 }),
  deriveFullWidthBottomBarInsets: () => ({ left: 0, right: 0, bottom: 0 }),
  deriveContentSideInsets: () => ({ left: 0, right: 84 }),
}));

vi.mock("../../native/native-layout-metrics", () => ({
  useDeviceType: () => "duo-unfolded",
  useNativeLayoutMetrics: () => null,
}));

vi.mock("../../native/v5-workspace-context", async () => {
  const React = await import("react");
  return {
    NativeWorkspaceTabActivityContext: React.createContext(null),
    WorkspaceSlotOptionsContext: React.createContext(null),
  };
});

vi.mock("../bottom-row/bottomRow", () => ({
  BOTTOM_ROW_SIDE_GAP: 16,
  useBottomRowEnabled: () => false,
}));

vi.mock("../bottom-row/AppsDock", () => ({
  WideAppsPopover: () => null,
}));

vi.mock("../layout/AdaptiveWorkspaceLayout", () => ({
  useAdaptiveWorkspaceLayout: () => ({ openWorkspaceTab: () => {} }),
}));

vi.mock("../layout/workspace/useSelectWorkspaceTab", () => ({
  useSelectWorkspaceTab: () => () => {},
}));

vi.mock("../layout/workspace/WorkspaceTabsContext", async () => {
  const React = await import("react");
  const WorkspaceTabsContext = React.createContext(null);
  return {
    WorkspaceTabsContext,
    useWorkspaceTabs: () => React.useContext(WorkspaceTabsContext),
  };
});

vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeAppearance: "dark" }),
}));

vi.mock("./AppGlyph", () => ({
  AppGlyph: () => null,
}));

vi.mock("./ConnectWorkspaceSheet", () => ({
  ConnectWorkspaceSheet: () => null,
}));

vi.mock("./mobileApps", () => ({
  findCatalogApp: () => ({
    app: "mail",
    name: "Mail",
    baseUrl: "https://labs.example/mail",
    icon: "mail",
  }),
  getReadyApps: () => [],
}));

vi.mock("./warmRuntime", () => ({
  appViewPool: { prepare: () => {} },
}));

import { OverlayPortalHost } from "../../components/ui/OverlayPortal";
import {
  CHAT_DRAWER_HEIGHT_FRACTION,
  canBodyGestureDismissDrawer,
  drawerDragProgress,
  drawerGestureCommits,
  drawerHeightForViewport,
} from "./ChatDrawerOverlay";
import { CompanionWorkspace, useCompanionHost, useCompanionSplit } from "./CompanionWorkspace";
import { closeCompanion, getCompanion, setCompanionMode, showCompanion } from "./companionStore";

const roots: Root[] = [];
const KEY = "agent-native\u0000portrait-test";

afterEach(() => {
  closeCompanion(KEY);
  mockWindow = { width: 669, height: 951 };
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.innerHTML = "";
});

describe("ChatDrawerOverlay gesture math", () => {
  it("sizes the drawer to 85% of viewport height", () => {
    expect(CHAT_DRAWER_HEIGHT_FRACTION).toBe(0.85);
    expect(drawerHeightForViewport(1000)).toBe(850);
    expect(drawerHeightForViewport(951)).toBe(808);
  });

  it("fits below the Duo status bar while spanning the keyboard", () => {
    expect(
      drawerHeightForViewport(678, {
        width: 466,
        height: 678,
        hasHinge: true,
        horizontalSizeClass: "compact",
        verticalBarEdge: "right",
        safeArea: { top: 0, right: 84, left: 0, bottom: 34 },
        reservedRegions: [{ kind: "occlusion", x: 382, y: 0, width: 84, height: 174 }],
      }),
    ).toBe(504);
  });

  it("tracks vertical drag progress clamped to [0, 1] for both opening and closing", () => {
    expect(drawerDragProgress(false, 0, 800)).toBe(0);
    expect(drawerDragProgress(false, -400, 800)).toBe(0.5);
    expect(drawerDragProgress(false, -900, 800)).toBe(1);
    expect(drawerDragProgress(false, 120, 800)).toBe(0);

    expect(drawerDragProgress(true, 0, 800)).toBe(1);
    expect(drawerDragProgress(true, 400, 800)).toBe(0.5);
    expect(drawerDragProgress(true, 900, 800)).toBe(0);
    expect(drawerDragProgress(true, -120, 800)).toBe(1);
  });

  it("commits flick up/down past distance or velocity thresholds unless canceled", () => {
    // Flick up from closed
    expect(drawerGestureCommits(false, -100, -100, 800, false)).toBe(false);
    expect(drawerGestureCommits(false, -160, 0, 800, false)).toBe(true); // > 18% of 800 (144)
    expect(drawerGestureCommits(false, -20, -500, 800, false)).toBe(true); // velocity > 450
    expect(drawerGestureCommits(false, -300, -800, 800, true)).toBe(false); // canceled

    // Flick down from open
    expect(drawerGestureCommits(true, 100, 100, 800, false)).toBe(false);
    expect(drawerGestureCommits(true, 160, 0, 800, false)).toBe(true);
    expect(drawerGestureCommits(true, 20, 500, 800, false)).toBe(true);
    expect(drawerGestureCommits(true, 300, 800, 800, true)).toBe(false);
  });

  it("allows body swipe-down dismiss when empty or scrolled to top, and blocks mid-scroll", () => {
    expect(canBodyGestureDismissDrawer(false, 0)).toBe(true);
    expect(canBodyGestureDismissDrawer(false, 50)).toBe(true);
    expect(canBodyGestureDismissDrawer(true, 0)).toBe(true);
    expect(canBodyGestureDismissDrawer(true, 2)).toBe(true);
    expect(canBodyGestureDismissDrawer(true, 24)).toBe(false);
  });
});

describe("Portrait ChatDrawerOverlay (including Duo unfolded portrait)", () => {
  it("uses the portaled 85% Chat Drawer on Duo unfolded portrait (669x951) above AppViewHost", () => {
    mockWindow = { width: 669, height: 951 };
    showCompanion(KEY, {
      app: "mail",
      name: "Mail",
      baseUrl: "https://labs.example/mail",
      url: "https://labs.example/mail",
    });

    function Probe() {
      const host = useCompanionHost();
      const split = useCompanionSplit();
      return (
        <div
          data-testid="chat-probe"
          data-mode={host.mode ?? "none"}
          data-drawer={String(host.portraitDrawerActive)}
          data-split={String(split !== null)}
        >
          Chat body
        </div>
      );
    }

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);

    act(() => {
      root.render(
        <>
          <div data-layer="navigation">
            <CompanionWorkspace companionKey={KEY}>
              <Probe />
            </CompanionWorkspace>
          </div>
          <div data-layer="app-view-host" />
          <div data-layer="overlay-portal-host">
            <OverlayPortalHost />
          </div>
        </>,
      );
    });

    const navLayer = container.querySelector('[data-layer="navigation"]');
    const overlayLayer = container.querySelector('[data-layer="overlay-portal-host"]');

    // Drawer content renders inside OverlayPortalHost (above AppViewHost), NOT trapped in Navigation.
    expect(navLayer?.querySelector('[data-testid="chat-drawer-sheet"]')).toBeNull();
    const sheet = overlayLayer?.querySelector('[data-testid="chat-drawer-sheet"]');
    expect(sheet).not.toBeNull();
    expect(JSON.parse(sheet?.getAttribute("data-style") ?? "[]")[0]).toMatchObject({
      left: 0,
      right: 0,
    });
    expect(sheet?.getAttribute("data-pointer-events")).toBe("none"); // starts closed on live app

    // Context confirms portrait-drawer mode (NOT landscape-split) even though Duo is unfolded!
    const probe = overlayLayer?.querySelector('[data-testid="chat-probe"]');
    expect(probe?.getAttribute("data-mode")).toBe("portrait-drawer");
    expect(probe?.getAttribute("data-drawer")).toBe("true");
    expect(probe?.getAttribute("data-split")).toBe("false");

    // Tap the bottom Chat bar to open the 85% drawer.
    const openBtn = overlayLayer?.querySelector('button[aria-label="Open chat about Mail"]');
    expect(openBtn).not.toBeNull();
    act(() => {
      openBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(getCompanion(KEY)?.mode).toBe("chat");
    expect(
      overlayLayer
        ?.querySelector('[data-testid="chat-drawer-sheet"]')
        ?.getAttribute("data-pointer-events"),
    ).toBe("auto");

    // Tap the dimmed top 15% peek to dismiss back to the live app.
    const dismissPeek = overlayLayer?.querySelector('button[aria-label="Return to Mail"]');
    expect(dismissPeek).not.toBeNull();
    act(() => {
      dismissPeek?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(getCompanion(KEY)?.mode).toBe("app");

    // Re-open and collapse via the drawer header handle button.
    act(() => setCompanionMode(KEY, "chat"));
    const collapseBtn = overlayLayer?.querySelector('button[aria-label="Collapse chat drawer"]');
    expect(collapseBtn).not.toBeNull();
    act(() => {
      collapseBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(getCompanion(KEY)?.mode).toBe("app");

    // One-tap New chat from the open drawer header starts a blank chat and leaves the drawer.
    act(() => setCompanionMode(KEY, "chat"));
    const newChatBtn = overlayLayer?.querySelector('button[aria-label="New chat"]');
    expect(newChatBtn).not.toBeNull();
    act(() => {
      newChatBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(startNewAgentNativeChat).toHaveBeenCalledTimes(1);
    expect(getCompanion(KEY)).toBeNull();
  });
});
