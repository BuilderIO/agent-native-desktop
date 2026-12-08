import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";

const fixtures = vi.hoisted(() => ({
  ready: [
    { app: "browser", name: "Browser", baseUrl: "agent-native://browser", ready: true },
    { app: "mail", name: "Mail", baseUrl: "https://example.test/mail", ready: true },
  ],
}));

vi.mock("expo-blur", () => ({ BlurView: "div" }));
vi.mock("expo-haptics", () => ({
  selectionAsync: async () => {},
  impactAsync: async () => {},
  ImpactFeedbackStyle: { Light: "light" },
}));
vi.mock("react-native", () => {
  const passthrough = ({ children, ...props }: { children?: ReactNode }) =>
    createElement("div", props, children);
  return {
    Platform: { OS: "ios" },
    Pressable: ({ children, accessibilityLabel, onPress, ...props }: Record<string, unknown>) =>
      createElement(
        "button",
        { ...props, "aria-label": accessibilityLabel, onClick: onPress },
        children as ReactNode,
      ),
    ScrollView: passthrough,
    StyleSheet: { absoluteFill: {} },
    View: passthrough,
  };
});
vi.mock("react-native-gesture-handler", () => ({
  GestureDetector: ({ children }: { children?: ReactNode }) => children,
  usePanGesture: () => ({}),
}));
vi.mock("react-native-reanimated", () => {
  const passthrough = ({ children }: { children?: ReactNode }) => children;
  return {
    default: { View: passthrough },
    FadeIn: { duration: () => ({ reduceMotion: () => ({}) }) },
    FadeInDown: {
      duration: () => ({
        springify: () => ({ damping: () => ({ stiffness: () => ({ reduceMotion: () => ({}) }) }) }),
      }),
    },
    FadeOut: { duration: () => ({ reduceMotion: () => ({}) }) },
    FadeOutDown: { duration: () => ({ reduceMotion: () => ({}) }) },
    ReduceMotion: { System: "system" },
    runOnJS: (fn: unknown) => fn,
    useAnimatedStyle: () => ({}),
    useDerivedValue: () => 0,
    withSpring: (value: number) => value,
  };
});
vi.mock("gt-react-native", () => ({
  T: ({ children }: { children?: ReactNode }) => children,
  useGT: () => (key: string) => key,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({ AppText: "span" }));
vi.mock("../../components/ui/GlassSurface", () => ({ GlassSurface: "div" }));
vi.mock("../../components/ui/Menu", () => ({
  Menu: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeAppearance: "light" }),
}));
vi.mock("../../components/ui/Chip", () => ({ Chip: () => null }));
vi.mock("../workspace-apps/AppsHomeSection", () => ({ CreateAppComingSoonRow: () => null }));
vi.mock("../workspace-apps/usePreviewAppSettings", () => ({
  usePreviewAppSettings: () => ({ showPreviewApps: false }),
}));
vi.mock("../workspace-apps/AppGlyph", () => ({ AppGlyph: () => null }));
vi.mock("../workspace-apps/mobileApps", () => ({
  splitPinnedWorkspaceApps: (groups: ReadonlyArray<{ apps: ReadonlyArray<unknown> }>) => ({
    pinnedApps: [],
    groups,
  }),
  useReadyApps: () => fixtures.ready,
  useWorkspaceAppGroups: () => [
    { workspaceId: "labs", workspaceName: "Labs", apps: fixtures.ready },
  ],
  withoutLocalBrowser: (apps: ReadonlyArray<{ app: string }>) =>
    apps.filter((app) => app.app !== "browser"),
}));
vi.mock("../workspace-apps/pinnedAppsStore", () => ({
  openAppsStore: { closeOpen: vi.fn() },
  pinnedAppsStore: { togglePin: vi.fn() },
  useOpenAppIds: () => ["mail"],
  usePinnedAppIds: () => [],
  usePinnedApps: () => [],
}));

import { WideAppsPopover } from "./AppsDock";

it("offers Settings in the apps popover without a running-count label", () => {
  const markup = renderToStaticMarkup(
    createElement(WideAppsPopover, {
      activeAppId: "mail",
      maxWidth: 360,
      onSelectApp: () => {},
      onOpenSettings: () => {},
      onClose: () => {},
    }),
  );
  expect(markup).toContain('aria-label="Settings"');
  expect(markup).not.toContain("running");
  expect(markup).not.toContain("Browser");
});
