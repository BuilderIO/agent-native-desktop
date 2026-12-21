import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";

const fixtures = vi.hoisted(() => ({
  themeAppearance: "light" as "light" | "dark",
  ready: [
    { app: "browser", name: "Browser", baseUrl: "agent-native://browser", ready: true },
    { app: "mail", name: "Mail", baseUrl: "https://example.test/mail", ready: true },
  ],
}));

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
  const passthrough = ({ children, style, ...props }: { children?: ReactNode; style?: unknown }) =>
    createElement("div", { ...props, "data-style": JSON.stringify(style ?? null) }, children);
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
  useAppearancePreferences: () => ({ themeAppearance: fixtures.themeAppearance }),
}));
vi.mock("../../components/ui/Chip", () => ({ Chip: () => null }));
vi.mock("../browser/local/useAiBrowserFlags", () => ({
  useAiBrowserFlags: () => ({ enabled: true }),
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
  visibleLauncherApps: (apps: ReadonlyArray<{ app: string }>) =>
    apps.filter((app) => app.app !== "browser"),
}));
vi.mock("../workspace-apps/pinnedAppsStore", () => ({
  openAppsStore: { closeOpen: vi.fn(), getEditor: vi.fn() },
  pinnedAppsStore: { togglePin: vi.fn() },
  useOpenAppIds: () => ["mail"],
  usePinnedAppIds: () => [],
  usePinnedApps: () => [],
}));

import { APPS_POPOVER_BACKDROP_COLOR, AppsPopoverBackdrop, WideAppsPopover } from "./AppsDock";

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
  expect(markup.indexOf('aria-label="Settings"')).toBeGreaterThan(markup.indexOf(">Mail<"));
  expect(markup).not.toContain("running");
  expect(markup).not.toContain("Browser");
});

it("uses a pure black opacity lightbox backdrop in both light and dark modes", () => {
  expect(APPS_POPOVER_BACKDROP_COLOR.dark).toMatch(/^rgba\(0,\s*0,\s*0,\s*0\.\d+\)$/);
  expect(APPS_POPOVER_BACKDROP_COLOR.light).toMatch(/^rgba\(0,\s*0,\s*0,\s*0\.\d+\)$/);

  fixtures.themeAppearance = "dark";
  const darkMarkup = renderToStaticMarkup(
    createElement(AppsPopoverBackdrop, { onDismiss: () => {} }),
  );
  expect(darkMarkup).toContain(APPS_POPOVER_BACKDROP_COLOR.dark);

  fixtures.themeAppearance = "light";
  const lightMarkup = renderToStaticMarkup(
    createElement(AppsPopoverBackdrop, { onDismiss: () => {} }),
  );
  expect(lightMarkup).toContain(APPS_POPOVER_BACKDROP_COLOR.light);
});
