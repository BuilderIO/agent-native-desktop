import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { AppBarProps } from "../../components/ui/AppBar.types";
import type { ButtonProps } from "../../components/ui/Button";
import type { Preferences } from "../../persistence/mobile-preferences";
import { LauncherCatalog, type LauncherTab } from "./LauncherCatalog";
import { LauncherEditorScreen } from "./LauncherEditorScreen";

const { navigate, webView } = vi.hoisted(() => ({ navigate: vi.fn(), webView: vi.fn() }));
vi.mock("./launcherEnabled", () => ({ launcherEnabled: true }));
vi.mock("expo-secure-store", () => ({}));
vi.mock("../../lib/runtime", async () => {
  const { Effect, Layer } = await import("effect");
  const { MobilePreferencesStore } = await import("../../persistence/mobile-preferences");
  let prefs: Preferences = { launcherApps: { solidcraft: "guides" } };
  return {
    layer: Layer.mock(MobilePreferencesStore, {
      load: Effect.sync(() => prefs),
      update: (transform) =>
        Effect.sync(() => {
          prefs = { ...prefs, ...transform(prefs) };
          return prefs;
        }),
    }),
  };
});
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({ navigate }) }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({ children, pointerEvents }: { children?: ReactNode; pointerEvents?: string }) => (
    <div data-pointer-events={pointerEvents}>{children}</div>
  ),
  Pressable: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("react-native-webview", () => ({
  WebView: (props: unknown) => {
    webView(props);
    return <div data-editor />;
  },
}));
vi.mock("../../components/ui/useBarInset", () => ({ useBarOverlap: () => 0 }));
vi.mock("../../components/ui/AppBar", () => ({
  AppBar: ({ actions }: AppBarProps) =>
    actions?.map((action) => (
      <button key={action.accessibilityLabel} onClick={action.onPress}>
        {action.accessibilityLabel}
      </button>
    )),
}));
vi.mock("../../components/ui/AppText", () => ({ AppText: "span" }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/Menu", () => ({
  Menu: ({
    onPressAction,
    accessibilityLabel,
  }: {
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
    accessibilityLabel: string;
  }) => (
    <button onClick={() => onPressAction({ nativeEvent: { event: "remove" } })}>
      {accessibilityLabel}
    </button>
  ),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({ accessibilityLabel, label, disabled, onPress }: ButtonProps) => (
    <button disabled={disabled} onClick={onPress}>
      {accessibilityLabel ?? label}
    </button>
  ),
}));
vi.mock("../../components/ui/ListToggleRow", () => ({
  ListToggleRow: ({
    label,
    value,
    onValueChange,
  }: {
    label: string;
    value: boolean;
    onValueChange: (next: boolean) => void;
  }) => (
    <button aria-pressed={value} onClick={() => onValueChange(!value)}>
      {label}
    </button>
  ),
}));
vi.mock("../settings/components/SettingsSection", () => ({ SettingsSection: "section" }));
vi.mock("./AppGlyph", () => ({ AppGlyph: () => null }));
vi.mock("./AppsHomeSection", () => ({
  AppTile: ({ app, onOpen }: { app: { name: string }; onOpen: () => void }) => (
    <button onClick={onOpen}>{app.name}</button>
  ),
}));

it("adds an editor, opens it without a chat bridge, and applies guides across views", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const section = (tab: LauncherTab, query = "") =>
    act(async () =>
      root.render(
        <LauncherCatalog tab={tab} tileWidth="25%" query={query} hasWorkspaceResults={false} />,
      ),
    );
  const editor = (id = "excalidraw") =>
    act(async () => root.render(<LauncherEditorScreen route={{ params: { id } }} />));
  const select = async (label: string) => {
    const button = Array.from(container.querySelectorAll("button")).find(
      (node) => node.textContent === label,
    );
    expect(button?.disabled, label).toBe(false);
    await act(async () => button?.click());
  };
  try {
    await section("store");
    expect(container.textContent).not.toContain("SolidCraft");
    await section("store", "figcraft");
    expect(container.textContent).toContain("No matching apps");
    await section("mods");
    expect(container.textContent).not.toContain("SolidCraft");
    await section("library");
    expect(container.textContent).not.toContain("SolidCraft");
    await editor("solidcraft");
    expect(container.querySelector("[data-editor]")).toBeNull();
    await section("store");
    await select("Get JS Paint");
    await section("library");
    await select("JS Paint");
    expect(navigate).toHaveBeenCalledWith("LauncherEditor", { id: "jspaint" });
    await editor("jspaint");
    expect(webView.mock.lastCall?.[0].source).toEqual({ uri: "https://jspaint.app/" });
    await section("store");
    await select("Get Excalidraw");
    await select("Open Excalidraw");
    expect(navigate).toHaveBeenCalledWith("LauncherEditor", { id: "excalidraw" });
    await section("mods");
    await select("Excalidraw");
    await section("library");
    await select("Excalidraw");
    expect(navigate).toHaveBeenCalledTimes(3);
    await editor();
    const web = webView.mock.lastCall?.[0];
    expect(web.source).toEqual({ uri: "https://excalidraw.com/" });
    expect(web.onMessage).toBeUndefined();
    expect(web.onShouldStartLoadWithRequest({ url: "https://labs.agent-native.com/mail" })).toBe(
      false,
    );
    expect(container.querySelector('[data-pointer-events="none"]')).toBeTruthy();
    await select("Hide composition guides");
    expect(container.querySelector('[data-pointer-events="none"]')).toBeNull();
    await section("store");
    await select("Options for Excalidraw");
    await editor();
    expect(container.querySelector("[data-editor]")).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});
