import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

const { Box, probe } = vi.hoisted(() => {
  const probe = {
    glass: [] as Array<Record<string, unknown>>,
    styles: [] as unknown[],
    appearance: "light" as "light" | "dark",
  };
  const Box = (props: { readonly children?: ReactNode; readonly style?: unknown }) => {
    probe.styles.push(props.style);
    return <div>{props.children}</div>;
  };
  return { Box, probe };
});

vi.mock("expo-blur", () => ({ BlurView: () => null }));
vi.mock("expo-haptics", () => ({
  selectionAsync: vi.fn(async () => {}),
  impactAsync: vi.fn(async () => {}),
  ImpactFeedbackStyle: { Light: "light" },
}));
vi.mock("gt-react-native", () => ({ useGT: () => (value: string) => value }));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  Pressable: Box,
  StyleSheet: { absoluteFill: {}, hairlineWidth: 0.5 },
  TextInput: () => null,
  View: Box,
  useWindowDimensions: () => ({ width: 390, height: 844 }),
}));
vi.mock("react-native-gesture-handler", () => ({
  GestureDetector: (props: { readonly children?: ReactNode }) => <>{props.children}</>,
  usePanGesture: () => ({}),
}));
vi.mock("react-native-reanimated", () => ({
  default: { View: Box },
  interpolate: () => 0,
  ReduceMotion: { System: "system" },
  runOnJS: (fn: unknown) => fn,
  useAnimatedStyle: () => ({}),
  useDerivedValue: () => ({ value: 0 }),
  withTiming: (value: number) => value,
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }),
}));
vi.mock("../../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../../components/ui/AppText", () => ({ AppText: Box }));
vi.mock("../../../components/ui/GlassSurface", () => ({
  GlassSurface: (props: Record<string, unknown> & { readonly children?: ReactNode }) => {
    probe.glass.push(props);
    return <div>{props.children}</div>;
  },
}));
vi.mock("../../../components/ui/Menu", () => ({
  Menu: (props: { readonly children?: ReactNode }) => <>{props.children}</>,
}));
vi.mock("../../../lib/reserved-regions", () => ({ deriveSharedTopBand: () => null }));
vi.mock("../../../native/native-layout-metrics", () => ({ useNativeLayoutMetrics: () => null }));
vi.mock("../../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({
    themeAppearance: probe.appearance,
    themeVariables: { "--color-sheet-solid": "#ffffff", "--color-primary": "#000000" },
  }),
}));
vi.mock("./SiteBadge", () => ({ SiteBadge: () => null }));

import { LocalBrowserChrome } from "./LocalBrowserChrome";

const HARSH_INK = new Set(["#000", "#000000", "#111827", "black"]);

function renderChrome(pageColor: string) {
  probe.glass = [];
  probe.styles = [];
  const root = createRoot(document.createElement("div"));
  act(() =>
    root.render(
      <LocalBrowserChrome
        url="https://example.com/docs"
        loading
        progress={0.4}
        canGoBack
        canGoForward={false}
        tabCount={3}
        compact={false}
        embedded
        pageColor={pageColor}
        menuActions={[]}
        onExpand={() => {}}
        onBack={() => {}}
        onForward={() => {}}
        onReload={() => {}}
        onStop={() => {}}
        onSubmit={() => {}}
        onDraftChange={() => {}}
        onOpenTabGrid={() => {}}
        onCycleTab={() => {}}
        onMenuAction={() => {}}
      />,
    ),
  );
  return root;
}

const flatStyles = () =>
  probe.styles
    .flat(4)
    .filter((style): style is Record<string, unknown> => !!style && typeof style === "object");

afterEach(() => {
  probe.appearance = "light";
});

it("frames a white page in soft glass instead of black outlines", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = renderChrome("#ffffff");
  try {
    const omnibox = probe.glass[0] ?? {};
    expect(String(omnibox.className ?? "")).not.toMatch(/border/);
    expect(String(omnibox.fallbackClassName ?? "")).not.toMatch(/border/);
    expect(omnibox.tintColor).toBe("rgba(118, 118, 128, 0.12)");
    expect((omnibox.style as Record<string, unknown>).borderColor).toBe("rgba(0, 0, 0, 0.06)");

    const bordered = flatStyles().filter((style) => style.borderColor !== undefined);
    expect(bordered.length).toBeGreaterThan(0);
    for (const style of bordered) {
      expect(HARSH_INK.has(String(style.borderColor).toLowerCase())).toBe(false);
      expect(Number(style.borderWidth ?? 0)).toBeLessThanOrEqual(1.5);
    }
    const backgrounds = flatStyles().map((style) => String(style.backgroundColor ?? ""));
    expect(backgrounds).toContain("rgba(0, 0, 0, 0.06)");
    // The progress bar uses the iOS blue, not the theme's black primary.
    expect(backgrounds).toContain("#007aff");
    expect(backgrounds).not.toContain("#000000");
  } finally {
    act(() => root.unmount());
  }
});

it("keeps dark pages on the dark glass palette", () => {
  const root = renderChrome("#0b0b0f");
  try {
    expect(probe.glass[0]?.tintColor).toBe("rgba(118, 118, 128, 0.24)");
    const backgrounds = flatStyles().map((style) => String(style.backgroundColor ?? ""));
    expect(backgrounds).toContain("#0a84ff");
    expect(backgrounds).toContain("rgba(255, 255, 255, 0.08)");
  } finally {
    act(() => root.unmount());
  }
});
