import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

let mockWindow = { width: 951, height: 669 }; // Duo Unfolded Landscape (width > height!)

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
  ActivityIndicator: () => null,
  Linking: { openSettings: vi.fn(async () => {}) },
  Platform: { OS: "ios" },
  Keyboard: { dismiss: vi.fn() },
  useWindowDimensions: () => mockWindow,
  Text: (props: { readonly children?: ReactNode }) => <span>{props.children}</span>,
  View: (props: { readonly children?: ReactNode; readonly testID?: string }) => (
    <div data-testid={props.testID}>{props.children}</div>
  ),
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
    }) => (
      <div data-testid={props.testID} data-pointer-events={props.pointerEvents}>
        {props.children}
      </div>
    ),
    createAnimatedComponent: <T,>(component: T): T => component,
  },
  Easing: { out: () => () => 0, inOut: () => () => 0, cubic: () => 0, quad: () => 0 },
  Extrapolation: { CLAMP: "clamp" },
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
  const SafeAreaInsetsContext = React.createContext({ top: 24, bottom: 20, left: 0, right: 0 });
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

vi.mock("../agent-native-chat/chatBackend", () => ({ startNewAgentNativeChat: () => {} }));

vi.mock("../../components/ui/AppSymbol", () => ({
  SymbolView: (props: { readonly name?: string }) => <span data-symbol={props.name} />,
}));

vi.mock("../../components/ui/AppText", () => ({
  AppText: (props: { readonly children?: ReactNode }) => <span>{props.children}</span>,
}));

vi.mock("../../components/ui/GlassSurface", () => ({
  GlassSurface: (props: { readonly children?: ReactNode }) => <div>{props.children}</div>,
}));

vi.mock("../../lib/reserved-regions", () => ({
  deriveBottomControlInsets: () => ({ left: 0, right: 0, bottom: 0 }),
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
  useBottomRowEnabled: () => true,
}));

vi.mock("../bottom-row/AppsDock", () => ({
  WideAppsPopover: (props: { readonly onClose: () => void }) => (
    <div data-testid="landscape-apps-popover">
      <button type="button" aria-label="Close apps" onClick={props.onClose} />
    </div>
  ),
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
import { CompanionWorkspace, useCompanionHost, useCompanionSplit } from "./CompanionWorkspace";
import {
  closeCompanion,
  isLandscapeChatCollapsed,
  setLandscapeChatCollapsed,
  showCompanion,
} from "./companionStore";

const roots: Root[] = [];
const KEY = "agent-native\u0000landscape-test";

afterEach(() => {
  closeCompanion(KEY);
  setLandscapeChatCollapsed(false);
  mockWindow = { width: 951, height: 669 };
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.innerHTML = "";
});

describe("LandscapeSplitLayout", () => {
  it("renders Chat-Left + App-Right split in landscape and collapses/expands the Chat sidebar", () => {
    mockWindow = { width: 951, height: 669 };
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
          data-testid="split-probe"
          data-mode={host.mode ?? "none"}
          data-collapsed={String(split?.collapsed ?? false)}
          data-chat-width={String(split?.chatWidth ?? -1)}
          data-app-left={String(split?.appLeft ?? -1)}
          data-app-width={String(split?.appWidth ?? -1)}
        >
          Chat Sidebar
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
    const probe = navLayer?.querySelector('[data-testid="split-probe"]');

    // Landscape starts side-by-side: Chat-Left (380pt) + App-Right (559pt).
    expect(probe?.getAttribute("data-mode")).toBe("landscape-split");
    expect(probe?.getAttribute("data-collapsed")).toBe("false");
    expect(probe?.getAttribute("data-chat-width")).toBe("380");
    expect(probe?.getAttribute("data-app-left")).toBe("392");
    expect(probe?.getAttribute("data-app-width")).toBe("559");

    // Collapse button lives inside the Chat sidebar header (not on the divider overlay),
    // matching Claude & ChatGPT's native sidebar collapse UX.
    const sidebar = navLayer?.querySelector('[data-testid="landscape-chat-sidebar"]');
    const collapseBtn = sidebar?.querySelector('button[aria-label="Collapse chat sidebar"]');
    expect(collapseBtn).not.toBeNull();
    expect(collapseBtn?.querySelector('[data-symbol="sidebar.left"]')).not.toBeNull();
    expect(overlayLayer?.querySelector('button[aria-label="Collapse chat sidebar"]')).toBeNull();
    act(() => {
      collapseBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(isLandscapeChatCollapsed()).toBe(true);
    expect(probe?.getAttribute("data-collapsed")).toBe("true");
    expect(probe?.getAttribute("data-chat-width")).toBe("0");
    expect(probe?.getAttribute("data-app-left")).toBe("0");
    expect(probe?.getAttribute("data-app-width")).toBe("951");
    expect(
      navLayer
        ?.querySelector('[data-testid="landscape-chat-sidebar"]')
        ?.getAttribute("data-pointer-events"),
    ).toBe("none");

    // Expand toggle appears in OverlayPortalHost and restores side-by-side split on click.
    const expandBtn = overlayLayer?.querySelector('button[aria-label="Expand chat sidebar"]');
    expect(expandBtn).not.toBeNull();
    act(() => {
      expandBtn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(isLandscapeChatCollapsed()).toBe(false);
    expect(probe?.getAttribute("data-collapsed")).toBe("false");
    expect(probe?.getAttribute("data-chat-width")).toBe("380");
    expect(probe?.getAttribute("data-app-width")).toBe("559");
  });
});
