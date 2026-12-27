import { EnvironmentId, type DesktopHandoffSnapshot } from "@t3tools/contracts";
import { RegistryContext } from "@effect/atom-react";
import { AtomRegistry } from "effect/reactivity";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { AppBarProps } from "../../components/ui/AppBar.types";
import type { ButtonProps } from "../../components/ui/Button";
import type { StoredPreferencesJson } from "../../persistence/mobile-database";
import { fileChecks } from "./phoneAppFiles";
import { LauncherCatalog } from "./LauncherCatalog";
import { usePhoneEditor } from "./phoneEditor";
import { editorApp } from "./editorCompanion";
import { getAppBackgroundColor, hasDarkStatusBackground } from "./appViewSurface";
import { LauncherEditorScreen } from "./LauncherEditorScreen";

const { navigate, webView, mockMacHandoff, storage } = vi.hoisted(() => ({
  storage: {
    unreadable: false,
    dropWrite: false,
    stored: undefined as StoredPreferencesJson | undefined,
  },
  navigate: vi.fn(),
  webView: vi.fn(),
  mockMacHandoff: {
    version: vi.fn(),
    keep: vi.fn(),
    open: vi.fn(),
    close: vi.fn(),
    retry: vi.fn(),
    ask: vi.fn(),
    online: true,
    access: true,
    policy: true,
    snapshot: undefined as Partial<DesktopHandoffSnapshot> | undefined,
    paired: true,
    phoneApps: [] as Array<{ id: string; name: string; version: string }>,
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
vi.mock("../../lib/uuid", () => ({ uuidv4: vi.fn() }));
vi.mock("expo-secure-store", () => ({}));
vi.mock("../../lib/runtime", async () => {
  const { Effect, Layer, Option } = await import("effect");
  const { layer } = await import("../../persistence/mobile-preferences");
  const { MobileDatabase } = await import("../../persistence/mobile-database");
  const { MobileSecureStorage, MobileSecureStorageError } =
    await import("../../persistence/mobile-secure-storage");
  return {
    layer: layer.pipe(
      Layer.provide(
        Layer.merge(
          Layer.mock(MobileDatabase, {
            loadPreferencesJson: Effect.sync(() => Option.fromNullishOr(storage.stored)),
            savePreferencesJson: (payload, updatedAt) =>
              Effect.sync(() => {
                if (!storage.dropWrite) storage.stored = { payload, updatedAt };
              }),
          }),
          Layer.mock(MobileSecureStorage, {
            getItem: (key) =>
              Effect.suspend(() =>
                storage.unreadable
                  ? Effect.fail(
                      new MobileSecureStorageError({
                        operation: "read",
                        key,
                        cause: "unavailable",
                      }),
                    )
                  : Effect.succeed(null),
              ),
            removeItem: () => Effect.void,
          }),
        ),
      ),
    ),
  };
});
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate }),
  createNavigationContainerRef: () => ({ navigate }),
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  useWindowDimensions: () => ({ width: 390, height: 844 }),
  Keyboard: { dismiss: vi.fn() },
  Alert: { alert: vi.fn() },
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
vi.mock("../../state/entities", () => ({
  useEnvironmentPreviewTunnelOff: () => false,
  useEnvironmentServerConfig: () => ({
    settings: { enablePreviewTunnel: mockMacHandoff.access },
    managedPolicy: { limits: { previewTunnel: mockMacHandoff.policy } },
  }),
}));
vi.mock("../../state/session", () => ({
  useEnvironmentScope: () => true,
  useEnvironmentSessionId: () => "paired",
  useEnvironmentsWithScope: () => new Set(["studio"]),
}));
vi.mock("../../state/environments", () => ({
  useEnvironments: () => ({
    environments: [
      {
        environmentId: "studio",
        label: "Studio",
        connection: { phase: mockMacHandoff.online ? "connected" : "reconnecting" },
        serverConfig: {
          environment: { platform: { os: "darwin" }, capabilities: { desktopHandoff: true } },
        },
      },
    ],
  }),
}));
vi.mock("../connection/useRetryEnvironment", () => ({
  useRetryEnvironment: () => mockMacHandoff.retry,
}));
vi.mock("../browser/TunnelWebView", () => ({
  phoneAppVersion: mockMacHandoff.version,
  keepPhoneApp: mockMacHandoff.keep,
  TunnelWebView: ({
    phoneApp,
  }: {
    phoneApp: { id: string; launchId: string | null; version?: string };
  }) => <div data-phone={phoneApp.id} data-launch={phoneApp.launchId ?? phoneApp.version} />,
}));
vi.mock("../../components/ui/AppActivityIndicator", () => ({
  AppActivityIndicator: () => <div data-loading />,
}));
vi.mock("../mac-handoff/macHandoffState", () => ({
  useEditPhoneApp: () => vi.fn(),
  usePairedMacs: () => ({
    destinations: mockMacHandoff.paired
      ? [{ environmentId: "studio", online: mockMacHandoff.online }]
      : [],
  }),
  useOpenPhoneApp: () => mockMacHandoff.open,
  useClosePhoneApp: () => mockMacHandoff.close,
  useMacHandoff: () => ({
    snapshot: mockMacHandoff.online
      ? (mockMacHandoff.snapshot ?? { phoneApps: mockMacHandoff.phoneApps })
      : null,
    loading: false,
    refresh: vi.fn(),
  }),
}));
vi.mock("./ModGallery", () => ({ ModGallery: () => null }));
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

const macId = EnvironmentId.make("studio");
const macApp = { id: "excalidraw", name: "Excalidraw", version: "saved-a" };
function mount() {
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = (node: ReactNode) => act(async () => root.render(node));
  const button = (label: string) =>
    Array.from(container.querySelectorAll("button")).find((node) => node.textContent === label);
  const press = async (label: string) => {
    expect(button(label), label).toBeTruthy();
    await act(async () => button(label)?.click());
  };
  return { container, root, render, button, press };
}

it("lets Home and Add retry a failed read without offering the website instead", async () => {
  const registry = AtomRegistry.make();
  const view = mount();
  const previous = storage.stored;
  storage.unreadable = true;
  storage.stored = {
    payload: JSON.stringify({
      macLibrary: { macs: { studio: { name: "Studio", apps: [macApp] } } },
    }),
    updatedAt: 1,
  };
  const render = (tab: "library" | "store") =>
    view.render(
      <RegistryContext.Provider value={registry}>
        <LauncherCatalog tab={tab} tileWidth="25%" query="" workspaceRows={[]} />
      </RegistryContext.Provider>,
    );
  try {
    await render("library");
    await view.press("Try again");
    expect(view.button("Try again")).toBeTruthy();
    await render("store");
    expect(view.button("Get Excalidraw")).toBeFalsy();
    storage.unreadable = false;
    await view.press("Try again");
    expect(view.button("Open Excalidraw")).toBeTruthy();
    await render("library");
    expect(view.button("Excalidraw")).toBeTruthy();
    expect(view.button("Try again")).toBeFalsy();
  } finally {
    storage.unreadable = false;
    storage.stored = previous;
    await act(async () => view.root.unmount());
    registry.dispose();
  }
});

it("waits for a readable, persisted store before opening a drawing", async () => {
  const registry = AtomRegistry.make();
  const view = mount();
  const previous = storage.stored;
  storage.stored = undefined;
  mockMacHandoff.online = true;
  mockMacHandoff.phoneApps = [macApp];
  mockMacHandoff.open
    .mockClear()
    .mockResolvedValueOnce({ _tag: "Success", value: { launchId: "saved" } });
  storage.unreadable = true;
  try {
    await view.render(
      <RegistryContext.Provider value={registry}>
        <LauncherEditorScreen route={{ params: { id: macApp.id, macId, macApp } }} />
      </RegistryContext.Provider>,
    );
    expect(mockMacHandoff.open).not.toHaveBeenCalled();
    storage.unreadable = false;
    storage.dropWrite = true;
    await view.press("Try again");
    expect(mockMacHandoff.open).not.toHaveBeenCalled();
    expect(view.container.querySelector("[data-phone]")).toBeNull();
    storage.dropWrite = false;
    const key = JSON.stringify([macId, macApp.id]);
    storage.stored = {
      payload: JSON.stringify({
        macLibrary: { macs: "unsupported", stores: { [key]: "earlier" } },
      }),
      updatedAt: 1,
    };
    await view.press("Try again");
    expect(view.container.querySelector("[data-phone]")?.getAttribute("data-phone")).toBe(
      JSON.stringify(["earlier", macApp.id]),
    );
  } finally {
    storage.unreadable = false;
    storage.dropWrite = false;
    storage.stored = previous;
    await act(async () => view.root.unmount());
    mockMacHandoff.open.mockClear();
    registry.dispose();
  }
});

it("opens the listed Mac app with no confirmation, and ends its launch when the page closes", async () => {
  mockMacHandoff.online = true;
  mockMacHandoff.phoneApps = [macApp];
  mockMacHandoff.open.mockResolvedValue({
    _tag: "Success",
    value: { launchId: "launch", closable: true },
  });
  const params = { id: macApp.id, macId, macApp };
  const view = mount();
  try {
    await view.render(<LauncherEditorScreen route={{ params }} />);
    expect(mockMacHandoff.open.mock.calls[0]?.[0]).toEqual({
      environmentId: macId,
      input: { id: "excalidraw", version: "saved-a" },
    });
    expect(view.container.querySelector("[data-phone]")).toBeTruthy();
    // A save on the Mac does not reload the page under the person.
    mockMacHandoff.phoneApps = [{ ...macApp, version: "saved-b" }];
    await view.render(<LauncherEditorScreen route={{ params }} />);
    expect(mockMacHandoff.open).toHaveBeenCalledTimes(1);
    expect(mockMacHandoff.close).not.toHaveBeenCalled();
    await view.render(null);
    expect(mockMacHandoff.close).toHaveBeenCalledExactlyOnceWith({
      environmentId: macId,
      input: { launchId: "launch" },
    });
  } finally {
    await act(async () => view.root.unmount());
  }
});

it("distinguishes restricted editing from an older Mac and preserves request errors", async () => {
  const app = { ...macApp, canEdit: true };
  const params = { id: app.id, macId, macApp: app };
  const view = mount();
  mockMacHandoff.online = true;
  mockMacHandoff.phoneApps = [app];
  mockMacHandoff.open.mockClear().mockResolvedValue({
    _tag: "Success",
    value: { launchId: "editing", closable: true },
  });
  function EditHint() {
    const edit = usePhoneEditor(editorApp(params).baseUrl);
    return <span data-hint>{edit.target?.unavailable}</span>;
  }
  const hint = async (snapshot: Partial<DesktopHandoffSnapshot>) => {
    mockMacHandoff.snapshot = snapshot;
    await view.render(
      <>
        <LauncherEditorScreen route={{ params }} />
        <EditHint />
      </>,
    );
    return view.container.querySelector("[data-hint]")?.textContent;
  };
  try {
    expect(await hint({ phoneApps: [app] })).toBe("Update the Mac app to edit.");
    expect(await hint({ macOnly: true })).toBe("Edit on your Mac.");
    mockMacHandoff.access = false;
    expect(await hint({ macOnly: true })).toBe("App access is off on Studio");
    expect(view.container.textContent).toContain("Turn it on in Settings");
    mockMacHandoff.policy = false;
    for (const access of [false, true]) {
      mockMacHandoff.access = access;
      expect(await hint({ macOnly: true })).toBe("Edit on your Mac.");
      // Once on the page and once as the edit hint.
      expect(view.container.textContent?.split("Edit on your Mac.")).toHaveLength(3);
      expect(view.container.textContent).not.toContain("App access is off");
      expect(view.container.textContent).not.toContain("Turn it on");
    }
    mockMacHandoff.policy = true;
    expect(await hint({ phoneRequestError: "Unavailable" })).toBe("Unavailable");
    expect(await hint({ phoneApps: [app], phoneRequests: [] })).toBe("");
    expect(mockMacHandoff.open).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => view.root.unmount());
    mockMacHandoff.snapshot = undefined;
    mockMacHandoff.access = true;
    mockMacHandoff.policy = true;
    mockMacHandoff.open.mockClear();
    mockMacHandoff.close.mockClear();
  }
});

it("keeps only eligible launches and opens the pinned store without a Mac lease", async () => {
  const app = { ...macApp, needsMac: false };
  const params = { id: app.id, macId, macApp: app };
  const view = mount();
  mockMacHandoff.open
    .mockClear()
    .mockResolvedValue({ _tag: "Success", value: { launchId: "real", closable: true } });
  mockMacHandoff.close.mockClear();
  mockMacHandoff.online = true;
  mockMacHandoff.phoneApps = [app];
  mockMacHandoff.version.mockResolvedValue(app.version);
  mockMacHandoff.keep.mockResolvedValue(true);
  const controller = new AbortController();
  fileChecks.set(
    macId,
    new Map([
      [app.id, { version: app.version, controller, checked: false, wanted: false, retry: vi.fn() }],
    ]),
  );
  try {
    await view.render(<LauncherEditorScreen route={{ params }} />);
    const page = () => view.container.querySelector("[data-phone]");
    const profile = page()?.getAttribute("data-phone");
    expect(profile).toBe(JSON.stringify(["paired", app.id]));
    expect(page()?.getAttribute("data-launch")).toBe("real");
    expect(mockMacHandoff.keep).toHaveBeenCalledExactlyOnceWith(
      macId,
      app.id,
      app.version,
      "real",
      controller.signal,
    );
    const livePage = page();
    mockMacHandoff.online = false;
    await view.render(<LauncherEditorScreen route={{ params }} />);
    expect(page()).toBe(livePage);
    await view.render(null);
    mockMacHandoff.online = true;
    await view.render(<LauncherEditorScreen route={{ params }} />);
    expect(page()?.getAttribute("data-launch")).toBe(app.version);
    const keptPage = page();
    mockMacHandoff.online = false;
    await view.render(<LauncherEditorScreen route={{ params }} />);
    expect(page()).toBe(keptPage);
    await view.render(null);
    fileChecks.delete(macId);
    await view.render(<LauncherEditorScreen route={{ params }} />);
    expect(page()?.getAttribute("data-phone")).toBe(profile);
    expect(page()?.getAttribute("data-launch")).toBe(app.version);
    mockMacHandoff.online = true;
    mockMacHandoff.phoneApps = [{ ...app, version: "saved-b" }];
    await view.render(<LauncherEditorScreen route={{ params }} />);
    expect(page()?.getAttribute("data-launch")).toBe(app.version);
    await view.render(null);
    expect(mockMacHandoff.open).toHaveBeenCalledTimes(1);
    expect(mockMacHandoff.close).toHaveBeenCalledExactlyOnceWith({
      environmentId: macId,
      input: { launchId: "real" },
    });
  } finally {
    fileChecks.delete(macId);
    await act(async () => view.root.unmount());
  }
});

it("never opens downloaded bytes in an unconfirmed store and adopts the legacy store offline", async () => {
  const registry = AtomRegistry.make();
  const view = mount();
  const previous = storage.stored;
  const app = { ...macApp, needsMac: false };
  const params = { id: app.id, macId, macApp: app };
  mockMacHandoff.online = false;
  mockMacHandoff.open.mockClear();
  mockMacHandoff.version.mockResolvedValue(app.version);
  storage.stored = undefined;
  const page = () => view.container.querySelector("[data-phone]");
  try {
    await view.render(
      <RegistryContext.Provider value={registry}>
        <LauncherEditorScreen route={{ params }} />
      </RegistryContext.Provider>,
    );
    expect(page()).toBeNull();
    expect(view.button("Try again")).toBeTruthy();
    storage.stored = {
      payload: JSON.stringify({
        macAppChoices: {
          [app.id]: {
            environmentId: macId,
            sessionId: "original",
            name: app.name,
            mac: "Studio",
            website: false,
          },
        },
      }),
      updatedAt: 1,
    };
    storage.dropWrite = true;
    await view.press("Try again");
    expect(page()).toBeNull();
    storage.dropWrite = false;
    await view.press("Try again");
    expect(page()?.getAttribute("data-phone")).toBe(JSON.stringify(["original", app.id]));
    expect(page()?.getAttribute("data-launch")).toBe(app.version);
    expect(mockMacHandoff.open).not.toHaveBeenCalled();
  } finally {
    storage.stored = previous;
    storage.dropWrite = false;
    mockMacHandoff.online = true;
    await act(async () => view.root.unmount());
    registry.dispose();
  }
});

it("releases a launch that arrives after the page closes", async () => {
  const pending = Promise.withResolvers<{
    _tag: "Success";
    value: { launchId: string; closable: true };
  }>();
  mockMacHandoff.online = true;
  mockMacHandoff.phoneApps = [macApp];
  mockMacHandoff.open.mockClear().mockReturnValueOnce(pending.promise);
  mockMacHandoff.close.mockClear();
  const view = mount();
  try {
    await view.render(
      <LauncherEditorScreen route={{ params: { id: macApp.id, macId, macApp } }} />,
    );
    expect(mockMacHandoff.open).toHaveBeenCalledExactlyOnceWith({
      environmentId: macId,
      input: { id: macApp.id, version: macApp.version },
    });
    await view.render(null);
    await act(async () =>
      pending.resolve({ _tag: "Success", value: { launchId: "late", closable: true } }),
    );
    expect(mockMacHandoff.close).toHaveBeenCalledExactlyOnceWith({
      environmentId: macId,
      input: { launchId: "late" },
    });
  } finally {
    await act(async () => view.root.unmount());
  }
});

it("says which Mac is offline and never loads a website in its place", async () => {
  vi.useFakeTimers();
  mockMacHandoff.online = false;
  webView.mockClear();
  const view = mount();
  try {
    await view.render(
      <LauncherEditorScreen route={{ params: { id: macApp.id, macId, macApp } }} />,
    );
    expect(view.container.textContent).toContain("Connecting to");
    expect(mockMacHandoff.retry).toHaveBeenCalledWith(macId);
    await act(async () => vi.advanceTimersByTime(8_000));
    expect(view.container.textContent).toContain("is offline");
    expect(view.button("Try again")).toBeTruthy();
    expect(webView).not.toHaveBeenCalled();
  } finally {
    await act(async () => view.root.unmount());
    vi.useRealTimers();
  }
});

it("asks for a Mac before offering T3 Code's website, with no bridge into it", async () => {
  const view = mount();
  webView.mockClear();
  try {
    mockMacHandoff.paired = true;
    await view.render(<LauncherEditorScreen route={{ params: { id: "t3" } }} />);
    // A paired Mac without T3 Code asks for it there, not for another Mac.
    expect(view.container.textContent).toContain("Set up");
    expect(view.button("Connect Mac")).toBeFalsy();
    mockMacHandoff.paired = false;
    await view.render(<LauncherEditorScreen route={{ params: { id: "t3" } }} />);
    expect(webView).not.toHaveBeenCalled();
    await view.press("Connect Mac");
    expect(navigate).toHaveBeenLastCalledWith("SettingsEnvironmentNew", { fromApps: true });
    await view.press("Open website");
    const t3 = webView.mock.lastCall?.[0];
    expect(t3.source).toEqual({ uri: "https://app.t3.codes/" });
    expect(t3.sharedCookiesEnabled).toBe(false);
    expect(t3.onShouldStartLoadWithRequest({ url: "https://app.t3.codes.example.com/" })).toBe(
      false,
    );
    const key = editorApp({ id: "t3" }).baseUrl;
    t3.onMessage({ nativeEvent: { data: '{"type":"open","url":"https://example.com"}' } });
    expect(getAppBackgroundColor(key, "dark")).toBeNull();
    t3.onMessage({ nativeEvent: { data: "rgb(9, 9, 9)" } });
    expect(hasDarkStatusBackground(getAppBackgroundColor(key, "dark"), "dark")).toBe(true);
  } finally {
    await act(async () => view.root.unmount());
  }
});

it("lists each app once in Add, with one button and the person's own copies first", async () => {
  const view = mount();
  try {
    await view.render(<LauncherCatalog tab="store" tileWidth="25%" query="" workspaceRows={[]} />);
    const labels = Array.from(view.container.querySelectorAll("button"))
      .map((node) => node.textContent ?? "")
      .filter((label) => label.startsWith("Get ") || label.startsWith("Open "));
    expect(labels).toHaveLength(new Set(labels).size);
    await view.press("Get JS Paint");
    expect(navigate).toHaveBeenLastCalledWith("LauncherEditor", { id: "jspaint" });
    await view.render(
      <LauncherCatalog tab="library" tileWidth="25%" query="" workspaceRows={[]} />,
    );
    expect(view.button("JS Paint")).toBeTruthy();
    expect(view.button("T3 Code")).toBeTruthy();
  } finally {
    await act(async () => view.root.unmount());
  }
});
