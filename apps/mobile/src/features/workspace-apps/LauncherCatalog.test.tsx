import { EnvironmentId } from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { AppBarProps } from "../../components/ui/AppBar.types";
import type { ButtonProps } from "../../components/ui/Button";
import type { Preferences } from "../../persistence/mobile-preferences";
import { catalogEditors, LauncherCatalog, type LauncherTab } from "./LauncherCatalog";
import { editorApp } from "./editorCompanion";
import { phoneEditorTarget } from "./phoneEditor";
import { getAppBackgroundColor, hasDarkStatusBackground } from "./appViewSurface";
import { LauncherEditor, LauncherEditorScreen } from "./LauncherEditorScreen";

const { navigate, webView, mockMacHandoff } = vi.hoisted(() => ({
  navigate: vi.fn(),
  webView: vi.fn(),
  mockMacHandoff: {
    open: vi.fn(),
    select: vi.fn(),
    ask: vi.fn(),
    phoneApps: [] as Array<{ id: string; name: string; version: string }>,
    destinations: [] as Array<{
      readonly environmentId: string;
      readonly name: string;
      readonly online: boolean;
      readonly connectionPhase: string;
      readonly supportsHandoff: boolean;
      readonly canOperate: boolean;
      readonly availability: "ready" | "offline" | "read_only" | "unsupported";
    }>,
    selectedDestination: null as {
      readonly environmentId: string;
      readonly name: string;
      readonly online: boolean;
      readonly connectionPhase: string;
      readonly supportsHandoff: boolean;
      readonly canOperate: boolean;
      readonly availability: "ready" | "offline" | "read_only" | "unsupported";
    } | null,
    requestAppInstall: vi.fn().mockResolvedValue(null),
  },
}));
vi.mock("../prompt-links/newTaskPromptLink", () => ({ openMacAppTask: mockMacHandoff.ask }));
vi.mock("./useOpenEditor", () => ({
  useOpenEditor: () => (target: unknown) => navigate("LauncherEditor", target),
}));
vi.mock("../../components/ui/useControlTheme", () => ({
  useControlTheme: () => ({ colorScheme: "dark" }),
}));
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
  Keyboard: { dismiss: vi.fn() },
  ActivityIndicator: () => <span data-spinner="true" />,
  ScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  View: ({ children, pointerEvents }: { children?: ReactNode; pointerEvents?: string }) => (
    <div data-pointer-events={pointerEvents}>{children}</div>
  ),
  Pressable: ({
    children,
    onPress,
    accessibilityLabel,
  }: {
    children: ReactNode;
    onPress: () => void;
    accessibilityLabel: string;
  }) => (
    <button aria-label={accessibilityLabel} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("../../lib/appState", () => ({
  subscribeAppActive: vi.fn(),
  useAppForeground: () => true,
}));
vi.mock("../../state/entities", () => ({ useEnvironmentPreviewTunnelOff: () => false }));
vi.mock("../../state/session", () => ({
  useEnvironmentScope: () => true,
  useEnvironmentSessionId: () => "paired",
}));
vi.mock("../browser/TunnelWebView", () => ({ TunnelWebView: () => <div data-phone /> }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({
  AppActivityIndicator: () => <div data-loading />,
}));
vi.mock("../mac-handoff/macHandoffState", () => ({
  useEditPhoneApp: () => vi.fn(),
  useOpenPhoneApp: () => mockMacHandoff.open,

  usePairedMacs: () => ({
    canOpenApps: mockMacHandoff.selectedDestination?.canOperate,
    destinations: mockMacHandoff.destinations,
    selectedDestination: mockMacHandoff.selectedDestination,
    selectDestination: mockMacHandoff.select,
    hasCapableMac: mockMacHandoff.destinations.some((d) => d.supportsHandoff),
  }),
  useMacHandoff: (destination: typeof mockMacHandoff.selectedDestination) => ({
    destination,
    snapshot:
      destination?.supportsHandoff && mockMacHandoff.phoneApps.length
        ? { phoneApps: mockMacHandoff.phoneApps, editors: [], packages: [], t3: {} }
        : null,
    loading: false,
    error: null,
    submitting: false,
    commandError: null,
    clearCommandError: vi.fn(),
    refresh: vi.fn(),
    submitRequest: vi.fn().mockResolvedValue(null),
    requestAppInstall: mockMacHandoff.requestAppInstall,
    requestAppRollback: vi.fn().mockResolvedValue(null),
    requestT3ModPreview: vi.fn().mockResolvedValue(null),
    requestKeep: vi.fn().mockResolvedValue(null),
    requestDiscard: vi.fn().mockResolvedValue(null),
    requestRollback: vi.fn().mockResolvedValue(null),
    cancelRequest: vi.fn().mockResolvedValue(true),
    fetchReview: vi.fn().mockResolvedValue({ review: null, error: null }),
  }),
}));
vi.mock("../../components/ui/Chip", () => ({
  Chip: ({ label }: { label: string }) => <span>{label}</span>,
}));
vi.mock("../../components/ui/Notice", () => ({
  Notice: ({ message }: { message: string }) => <div role="alert">{message}</div>,
}));
vi.mock("../../components/ui/Sheet", () => ({
  Sheet: ({ title, children }: { title: string; children?: ReactNode }) => (
    <div data-sheet={title}>{children}</div>
  ),
}));
vi.mock("react-native-reanimated", () => ({
  default: { View: "div" },
  FadeOut: { duration: () => undefined },
}));
vi.mock("./NavigationLoadingStrip", () => ({
  NavigationLoadingStrip: ({ loading }: { loading: boolean }) =>
    loading ? <span data-launching /> : null,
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
    actions,
    onPressAction,
    accessibilityLabel,
  }: {
    actions: Array<{ id: string; title: string; state?: string }>;
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
    accessibilityLabel: string;
  }) =>
    actions.some((action) => action.id === "all" || action.id === "guides") ? (
      <div aria-label={accessibilityLabel}>
        {actions.map((action) => (
          <button
            key={action.id}
            aria-label={action.title}
            aria-pressed={action.state === "on"}
            onClick={() => onPressAction({ nativeEvent: { event: action.id } })}
          >
            {action.title}
          </button>
        ))}
      </div>
    ) : (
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
vi.mock("expo-image", () => ({ Image: () => null }));
vi.mock("./AppArtwork", () => ({ AppArtwork: () => null }));
vi.mock("./AppsHomeSection", () => ({
  AppTile: ({ app, onOpen }: { app: { name: string }; onOpen: () => void }) => (
    <button onClick={onOpen}>{app.name}</button>
  ),
}));

it("adds an editor, opens it without a chat bridge, and applies guides across views", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);

  const section = (tab: LauncherTab, query = "", tileWidth: "20%" | "25%" = "25%") =>
    act(async () =>
      root.render(
        <LauncherCatalog
          tab={tab}
          tileWidth={tileWidth}
          query={query}
          hasWorkspaceResults={false}
        />,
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
    await section("store", "", "20%");
    const featured = container.querySelector<HTMLButtonElement>(
      '[aria-label="Get featured T3 Code"]',
    );
    expect(featured).toBeTruthy();
    await act(async () => featured!.click());
    expect(navigate).toHaveBeenCalledExactlyOnceWith("LauncherEditor", { id: "t3" });
    navigate.mockClear();
    await section("library");
    expect(container.textContent).toContain("T3 Code");
    await section("store");
    expect(container.querySelector('[aria-label="Open featured T3 Code"]')).toBeNull();
    await select("Open T3 Code");
    expect(navigate).toHaveBeenCalledWith("LauncherEditor", { id: "t3" });
    await editor("t3");
    const t3 = webView.mock.lastCall?.[0];
    expect(t3.source).toEqual({ uri: "https://app.t3.codes/" });
    expect(t3.startInLoadingState).toBeUndefined();
    expect(t3.style.backgroundColor).toBe("transparent");
    expect(t3.containerStyle.backgroundColor).toBe("transparent");
    expect(container.querySelector("[data-launching]")).toBeTruthy();
    act(() => t3.onLoad());
    expect(container.querySelector("[data-launching]")).toBeNull();
    const key = editorApp({ id: "t3" }).baseUrl;
    t3.onMessage({ nativeEvent: { data: '{"type":"open","url":"https://example.com"}' } });
    expect(getAppBackgroundColor(key, "dark")).toBeNull();
    t3.onMessage({ nativeEvent: { data: "rgb(9, 9, 9)" } });
    expect(getAppBackgroundColor(key, "dark")).toBe("rgb(9, 9, 9)");
    expect(hasDarkStatusBackground(getAppBackgroundColor(key, "dark"), "dark")).toBe(true);
    expect(getAppBackgroundColor(key, "light")).toBeNull();
    expect(t3.sharedCookiesEnabled).toBe(false);
    expect(t3.onShouldStartLoadWithRequest({ url: "https://app.t3.codes/pair" })).toBe(true);
    expect(t3.onShouldStartLoadWithRequest({ url: "https://app.t3.codes.example.com/" })).toBe(
      false,
    );
    expect(container.textContent).not.toContain("Show composition guides");
    navigate.mockClear();
    await section("store", "post");
    await select("Get PostHog");
    expect(navigate).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Connect Mac");
    await select("Connect Mac");
    expect(navigate).toHaveBeenLastCalledWith("SettingsEnvironmentNew", { fromApps: true });
    navigate.mockClear();
    await select("Use website");
    expect(navigate).toHaveBeenCalledExactlyOnceWith("LauncherEditor", { id: "posthog" });
    await editor("posthog");
    const cloud = webView.mock.lastCall?.[0];
    expect(cloud.source).toEqual({ uri: "https://us.posthog.com/" });
    expect(cloud.onShouldStartLoadWithRequest({ url: "https://us.posthog.com/login" })).toBe(true);
    expect(cloud.onShouldStartLoadWithRequest({ url: "https://us.posthog.com.other.org/" })).toBe(
      false,
    );
    expect(container.textContent).not.toContain("Show reference photo");
    navigate.mockClear();
    await section("store", "post");
    await select("Options for PostHog");
    expect(container.textContent).toContain("Get PostHog");
    await section("store", "t3 code");
    expect(container.textContent).toContain("T3 Code");
    expect(container.querySelector('[aria-label="Open featured T3 Code"]')).toBeNull();
    expect(container.textContent).not.toContain("No matching apps");
    await section("store");
    // Desktop-only apps are listed for discovery with no way to add or open them.
    expect(container.textContent).toContain("On desktop");
    expect(container.textContent).toContain("FigCraft");
    expect(container.textContent).toContain("SolidCraft");
    expect(container.textContent).toContain("HyperFrames");
    expect(container.textContent).not.toContain("ArtCraft Launcher");
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="About FigCraft"]')?.click(),
    );
    const labels = Array.from(container.querySelectorAll("button")).map((node) => node.textContent);
    expect(labels).toContain("View FigCraft source");
    expect(labels.some((label) => /^(Get|Open) (FigCraft|SolidCraft)/.test(label ?? ""))).toBe(
      false,
    );
    for (const query of ["figma", "interactive prototypes"]) {
      await section("store", query);
      expect(container.textContent, query).toContain("FigCraft");
      expect(container.textContent, query).not.toContain("SolidCraft");
    }
    await section("store", "no such app");
    expect(container.textContent).toContain("No matching apps");
    for (const alias of ["vs code", "vscode", "visual studio code", "code oss"]) {
      await section("store", alias);
      expect(container.textContent, alias).toContain("VS Code (OSS)");
    }
    await section("mods");
    expect(container.textContent).not.toContain("SolidCraft");
    expect(container.textContent).toContain("Priority Inbox");
    expect(container.textContent).toContain("Meeting Follow-ups");
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Mail"]')?.click(),
    );
    expect(container.querySelector('button[aria-label="Mail"]')?.getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(container.textContent).toContain("Docked Compose");
    expect(container.textContent).not.toContain("Meeting Follow-ups");
    await select("About Priority Inbox");
    expect(container.textContent).toContain("Requires Agent-Native Mail");
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="All apps"]')?.click(),
    );
    await select("Create a mod");
    await select("Draft Classic toolbar");
    expect(navigate).toHaveBeenCalledWith("NewTaskProject", {
      prompt: expect.stringContaining("FigCraft"),
    });
    await select("Create a mod");
    await select("Start from scratch");
    expect(navigate).toHaveBeenCalledWith("NewTaskProject", {
      prompt: expect.stringContaining("make a mod"),
    });
    navigate.mockClear();
    await section("library");
    expect(container.textContent).not.toContain("SolidCraft");
    await editor("solidcraft");
    expect(container.querySelector("[data-editor]")).toBeNull();
    await section("store");
    await select("Get JS Paint");
    expect(navigate).toHaveBeenCalledExactlyOnceWith("LauncherEditor", { id: "jspaint" });
    navigate.mockClear();
    await section("library");
    await select("JS Paint");
    expect(navigate).toHaveBeenCalledWith("LauncherEditor", { id: "jspaint" });
    await editor("jspaint");
    expect(webView.mock.lastCall?.[0].source).toEqual({ uri: "https://jspaint.app/" });
    await section("store");
    await select("Get Excalidraw");
    expect(navigate).toHaveBeenCalledTimes(2);
    expect(navigate).toHaveBeenCalledWith("LauncherEditor", { id: "excalidraw" });
    await section("mods");
    await select("Open reference photos in Excalidraw");
    expect(navigate).toHaveBeenCalledWith("LauncherEditor", { id: "excalidraw", reference: true });
    await section("library");
    await select("Excalidraw");
    expect(navigate).toHaveBeenCalledTimes(4);
    await editor();
    const web = webView.mock.lastCall?.[0];
    expect(web.source).toEqual({ uri: "https://excalidraw.com/" });
    web.onMessage({ nativeEvent: { data: "rgb(255, 255, 255)" } });
    expect(getAppBackgroundColor(editorApp({ id: "excalidraw" }).baseUrl, "dark")).toBe(
      "rgb(255, 255, 255)",
    );
    expect(web.onShouldStartLoadWithRequest({ url: "https://labs.agent-native.com/mail" })).toBe(
      false,
    );
    expect(
      hasDarkStatusBackground(
        getAppBackgroundColor(editorApp({ id: "excalidraw" }).baseUrl, "dark"),
        "dark",
      ),
    ).toBe(false);
    await section("store", "excalidraw");
    await select("Show composition guides");
    await select("Show reference photo");
    expect(navigate).toHaveBeenLastCalledWith("LauncherEditor", {
      id: "excalidraw",
      reference: true,
    });
    await act(async () =>
      root.render(<LauncherEditor visible params={{ id: "excalidraw", reference: true }} />),
    );
    expect(container.textContent).toContain("Choose photo");
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Hide reference photo"]')?.click(),
    );
    expect(container.textContent).not.toContain("Choose photo");
    expect(container.querySelector('[data-pointer-events="none"]')).toBeTruthy();
    await section("store", "excalidraw");
    await select("Hide composition guides");
    await act(async () => root.render(<LauncherEditor visible params={{ id: "excalidraw" }} />));
    expect(container.querySelector('[data-pointer-events="none"]')).toBeNull();
    expect(container.querySelector("[data-editor]")).toBeTruthy();
    expect(container.querySelector("button")).toBeNull();
    await section("store", "excalidraw");
    await select("Remove from My Apps");
    await editor();
    expect(container.querySelector("[data-editor]")).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});

it("wires paired Mac handoff into desktop Store rows without offering install for unpackaged apps", async () => {
  mockMacHandoff.destinations = [
    {
      environmentId: "env-studio-mac",
      name: "Studio Mac",
      online: true,
      connectionPhase: "connected",
      supportsHandoff: true,
      canOperate: true,
      availability: "ready",
    },
  ];
  mockMacHandoff.selectedDestination = mockMacHandoff.destinations[0]!;
  mockMacHandoff.requestAppInstall.mockClear();

  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <LauncherCatalog tab="store" tileWidth="25%" query="" hasWorkspaceResults={false} />,
      ),
    );
    expect(container.textContent).toContain("Studio Mac");
    expect(container.textContent).toContain("HyperFrames");
    expect(container.textContent).not.toContain("ArtCraft Launcher");
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="About FigCraft"]')?.click(),
    );
    const labels = Array.from(container.querySelectorAll("button")).map((node) => node.textContent);
    expect(labels).toContain("Install FigCraft on Studio Mac");
    // Unpackaged discovery-only desktop apps stay default off.
    expect(labels).not.toContain("Install AniCraft on Studio Mac");
    expect(labels).not.toContain("Install ArtCraft on Studio Mac");
  } finally {
    mockMacHandoff.destinations = [];
    mockMacHandoff.selectedDestination = null;
    await act(async () => root.unmount());
  }
});

it("opens only a confirmed saved Mac build, follows later saves and never falls back offline", async () => {
  const macId = EnvironmentId.make("studio");
  const mac = {
    environmentId: macId,
    name: "Studio",
    online: true,
    connectionPhase: "connected",
    supportsHandoff: true,
    canOperate: true,
    availability: "ready" as const,
  };
  const macApp = { id: "t3", name: "T3 Code", version: "saved-a" };
  const params = { id: macApp.id, macId, macApp };
  mockMacHandoff.destinations = [mac];
  mockMacHandoff.selectedDestination = mac;
  mockMacHandoff.phoneApps = [macApp];
  mockMacHandoff.open.mockResolvedValue({ _tag: "Success", value: { launchId: "launch" } });
  webView.mockClear();
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = () => act(async () => root.render(<LauncherEditorScreen route={{ params }} />));
  try {
    await act(async () =>
      root.render(
        <LauncherCatalog
          tab="store"
          tileWidth="25%"
          query="t3"
          hasWorkspaceResults={false}
          macApps={[macApp]}
          macId={macId}
        />,
      ),
    );
    await act(async () => container.querySelector<HTMLButtonElement>("button")?.click());
    expect(navigate).toHaveBeenCalledWith("LauncherEditor", params);
    await render();
    expect(mockMacHandoff.open).not.toHaveBeenCalled();
    const button = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent === "Open from Studio",
    );
    expect(button).toBeTruthy();
    await act(async () => button?.click());
    expect(mockMacHandoff.open.mock.calls[0]?.[0]).toEqual({
      environmentId: macId,
      input: { id: "t3", version: "saved-a" },
    });
    expect(container.querySelector("[data-phone]")).toBeTruthy();
    mockMacHandoff.phoneApps = [{ ...macApp, version: "saved-b" }];
    await render();
    expect(phoneEditorTarget(editorApp({ id: "t3", macId }).baseUrl)).toMatchObject({
      openedVersion: "saved-a",
      latestVersion: "saved-b",
    });
    expect(mockMacHandoff.open).toHaveBeenCalledTimes(1);
    await act(async () => root.render(null));
    await render();
    expect(mockMacHandoff.open.mock.calls[1]?.[0].input.version).toBe("saved-b");
    await act(async () => root.render(null));
    mac.online = false;
    await render();
    expect(container.textContent).toContain("Studio is offline");
    expect(webView).not.toHaveBeenCalled();
  } finally {
    mockMacHandoff.destinations = [];
    mockMacHandoff.selectedDestination = null;
    mockMacHandoff.phoneApps = [];
    await act(async () => root.unmount());
  }
});

it("only shows explicit additions and apps advertised by the Mac on Home", () => {
  const posthog = { id: "posthog", name: "PostHog", version: "saved" };
  const t3 = { id: "t3", name: "T3 Code", version: "saved" };
  expect(catalogEditors([], {})).toEqual([]);
  expect(catalogEditors([], { excalidraw: "standard" }).map((app) => app.id)).toEqual([
    "excalidraw",
  ]);
  expect(catalogEditors([t3, posthog], { t3: "standard" }).map((app) => app.id)).toEqual([
    "t3",
    "posthog",
  ]);
  expect(catalogEditors([]).some((app) => app.id === "posthog")).toBe(true);
  expect(catalogEditors([posthog], { posthog: "standard" })).toMatchObject([
    { id: "posthog", url: "" },
  ]);
});
it("routes a Mac tile to the exact advertised copy and removes it on disconnect", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const saved = [
    { id: "t3", name: "T3 Code", version: "one" },
    { id: "posthog", name: "PostHog", version: "two" },
  ];
  const library = (paired: boolean) =>
    act(async () =>
      root.render(
        <LauncherCatalog
          tab="library"
          query=""
          tileWidth="25%"
          hasWorkspaceResults={paired}
          macId={paired ? EnvironmentId.make("studio") : undefined}
          macApps={paired ? saved : []}
        >
          <button>Mail</button>
        </LauncherCatalog>,
      ),
    );
  try {
    await library(false);
    expect(container.textContent).not.toContain("PostHog");
    await library(true);
    expect(container.textContent).toContain("Mail");
    const posthog = Array.from(container.querySelectorAll("button")).filter(
      (button) => button.textContent === "PostHog",
    );
    expect(posthog).toHaveLength(1);
    await act(async () => posthog[0]?.click());
    await library(false);
    expect(container.textContent).not.toContain("PostHog");
    expect(navigate).toHaveBeenCalledWith("LauncherEditor", {
      id: "posthog",
      macId: "studio",
      macApp: saved[1],
    });
  } finally {
    await act(async () => root.unmount());
  }
});

it("finds a custom app on another paired Mac without adding its website or changing Macs until selected", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const current = {
    environmentId: "old",
    name: "Laptop",
    online: true,
    connectionPhase: "connected",
    supportsHandoff: false,
    canOperate: true,
    availability: "unsupported" as const,
  };
  const studio = {
    ...current,
    environmentId: "studio",
    name: "Studio",
    supportsHandoff: true,
    availability: "ready" as const,
  };
  const app = { id: "posthog", name: "PostHog", version: "my-edition" };
  mockMacHandoff.destinations = [current, studio];
  mockMacHandoff.selectedDestination = current;
  mockMacHandoff.phoneApps = [app];
  mockMacHandoff.select.mockClear();
  navigate.mockClear();
  const press = async (label: string) => {
    const button = Array.from(container.querySelectorAll("button")).find(
      (node) => (node.getAttribute("aria-label") ?? node.textContent) === label,
    );
    expect(button?.disabled, label).toBe(false);
    await act(async () => button?.click());
  };
  try {
    await act(async () =>
      root.render(
        <LauncherCatalog tab="store" tileWidth="25%" query="post" hasWorkspaceResults={false} />,
      ),
    );
    await press("Get PostHog");
    expect(mockMacHandoff.select).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    await press("Ask Mac");
    expect(mockMacHandoff.ask).toHaveBeenCalledWith("old", expect.stringContaining("PostHog"));
    await press("Open from Studio");
    expect(mockMacHandoff.select).toHaveBeenCalledExactlyOnceWith("studio");
    expect(navigate).toHaveBeenCalledExactlyOnceWith("LauncherEditor", {
      id: "posthog",
      macId: "studio",
      macApp: app,
    });
    await act(async () =>
      root.render(
        <LauncherCatalog tab="library" tileWidth="25%" query="post" hasWorkspaceResults={false} />,
      ),
    );
    expect(container.textContent).not.toContain("PostHog");
  } finally {
    await act(async () => root.unmount());
    mockMacHandoff.destinations = [];
    mockMacHandoff.selectedDestination = null;
    mockMacHandoff.phoneApps = [];
  }
});
