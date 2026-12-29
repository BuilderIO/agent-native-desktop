import { readConnectAi } from "~/lib/connectAi";
import { newThreadId } from "~/lib/utils";
import * as Atom from "effect/reactivity/Atom";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadDetails } from "~/state/threads";
import { restoreThreadTab } from "./ThreadTabs";
import {
  createRootRoute,
  createRoute,
  createRouter,
  createMemoryHistory,
  redirect,
  RouterProvider,
  useLocation,
} from "@tanstack/react-router";
import { startMainAppLocationTracking, useCloseAppModal } from "../sidebar/mainAppLocation";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { showThreadTab, threadSelection, useLauncherThreads } from "~/launcherThreadTabs";
import { claimModTool } from "./modInstall";
import { resolveAppInstallThread, sessionForThread } from "./installSession";
import { editorSourceById } from "@agent-native/shell/editorSources";
import { sourcePackages } from "@agent-native/shell/sourcePackages";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { acquireFromChat } from "./installChat";
import { LauncherLanding } from "./LauncherLanding";
import { LauncherSurface } from "./LauncherSurface";
import {
  activeEditor,
  acquire,
  restoreEditorTab,
  toggleDrawer,
  closeEditor,
  editors,
  rememberNativeInstall,
  removeEditor,
  requestStoreDetail,
  selectLauncherPage,
  setAppPaneHidden,
  setEditor,
  setPickerOpen,
  visibleChatEditor,
} from "./library";

const source = vi.hoisted(() => {
  localStorage.removeItem("agent-native:launcher-library:v1");
  vi.stubGlobal("launcherPackages", { remove: vi.fn().mockResolvedValue(undefined) });
  return vi.fn();
});
vi.mock("./sourceClient", async (load) => ({
  ...(await load<typeof import("./sourceClient")>()),
  source,
  hasT3: true,
  hasSource: true,
  subscribeToTabStop: () => () => {},
}));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => vi.fn() }));
vi.mock("~/hooks/useScratchProject", async (original) => ({
  ...(await original<typeof import("~/hooks/useScratchProject")>()),
  useScratchProject: () => ({}),
}));

vi.unstubAllGlobals();

vi.mock("~/state/environments", async (load) => ({
  ...(await load<typeof import("~/state/environments")>()),
  readPrimaryEnvironmentId: () => "local",
}));
vi.mock("~/state/server", async (load) => ({
  ...(await load<typeof import("~/state/server")>()),
  environmentServerConfigsAtom: Atom.make(new Map([["local", { settings: {}, providers: [] }]])),
}));
const connection = vi.hoisted(() => ({ ready: true }));
vi.mock("./sourceAgent", async (load) => ({
  ...(await load<typeof import("./sourceAgent")>()),
  preferredAppChoice: () =>
    connection.ready ? { selection: { instanceId: "codex", model: "test" } } : undefined,
}));
vi.mock("~/state/waitForAtomValue", () => ({ waitForAtomValue: async () => true }));
vi.mock("./modAppChat", async (load) => ({
  ...(await load<typeof import("./modAppChat")>()),
  openModChat: async (router: import("@tanstack/react-router").AnyRouter, ref: typeof thread) => {
    threadSelection.current = scopedThreadKey(ref);
    const editor = activeEditor();
    if (editor) showThreadTab(threadSelection.current, `editor:${editor}`, true);
    const layout = useLauncherThreads.getState().get(threadSelection.current);
    if (layout) restoreThreadTab(threadSelection.current, layout.active, layout.chat);
    await router.navigate({ to: "/local/" + ref.threadId });
  },
}));
const turns = Atom.family((_key: string) =>
  Atom.make({
    projection: { runs: [] as { id: string; userMessageId: string; status: string }[] },
  }),
);
let beforeClaim: Promise<void> | undefined;
vi.mock("./modJobGateway", () => ({
  resumeModJobs: vi.fn(),
  modJobGateway: {
    createThread: async () => ({ ...thread, threadId: newThreadId() }),
    sendTurn: async (
      ref: typeof thread,
      _text: string,
      _context: unknown,
      { messageId }: { messageId: string },
    ) => {
      appAtomRegistry.set(turns(scopedThreadKey(ref)), {
        projection: {
          runs: [{ id: "run-" + messageId, userMessageId: messageId, status: "running" }],
        },
      });
      const session = sessionForThread(ref)!;
      const mod = session.active?.modId;
      if (mod)
        return claimModTool(ref, {
          operation: "appControl",
          action: "installMod",
          app: session.appId,
          mods: [mod],
        });
      if (beforeClaim) await beforeClaim;
      return acquireFromChat(
        ref,
        session.appId,
        "get",
        () => threadSelection.current === scopedThreadKey(ref),
      );
    },
  },
}));

function Shopping({ mountBehindSettings = false } = {}) {
  const path = useLocation({ select: (location) => location.pathname });
  // Desktop can mount the hash-less home behind Settings during the route transition.
  if (path.startsWith("/settings/")) return mountBehindSettings ? <LauncherLanding /> : null;
  const ref = path === "/" ? null : { ...thread, threadId: ThreadId.make(path.slice(7)) };
  return (
    <LauncherSurface thread={ref}>
      {ref ? <textarea aria-label="Chat draft" /> : <LauncherLanding />}
    </LauncherSurface>
  );
}

const thread = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("chat") };

it("opens the guest beside the requesting chat and preserves its draft", async () => {
  const bounds: (DOMRectReadOnly | null)[] = [];
  source.mockImplementation(async ({ action, rect }) => {
    if (action === "bounds") bounds.push(rect);
    return { saved: true, version: "1" };
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <div className="h-screen">
          <LauncherSurface>
            <input aria-label="Draft" />
          </LauncherSurface>
        </div>
      </TooltipProvider>
    </GTProvider>,
    { router: "/local/chat" },
  );
  try {
    const draft = screen.getByLabelText("Draft");
    await draft.fill("keep this");
    for (const action of ["get", "open", "get"] as const) {
      const result = await acquireFromChat(thread, "opendaw", action, () => true);
      expect(result.status).toBe("opened");
      expect(bounds.at(-1)?.width).toBeGreaterThan(0);
      expect(bounds.at(-1)?.height).toBeGreaterThan(0);
      await expect.element(draft).toBeVisible();
      await expect.element(draft).toHaveValue("keep this");
      await act(() => setAppPaneHidden(true));
      expect(bounds.at(-1)).toBeNull();
    }
    const placing = Promise.withResolvers<void>();
    const placed = Promise.withResolvers<void>();
    source.mockImplementation(async ({ action, rect }) => {
      if (action === "bounds" && rect) {
        placing.resolve();
        await placed.promise;
      }
      return {};
    });
    const opening = acquireFromChat(thread, "opendaw", "open", () => true);
    await placing.promise;
    await act(() => setAppPaneHidden(true));
    placed.resolve();
    expect((await opening).status).toBe("superseded");
    await expect.element(draft).toHaveValue("keep this");
  } finally {
    closeEditor("opendaw");
  }
});

it("leaves the app picker open when a chat install finishes after a new selection", async () => {
  const build = Promise.withResolvers<{ saved: boolean }>();
  source.mockImplementation(async ({ action }) =>
    action === "editorInstall" ? build.promise : { version: "1" },
  );
  const installing = acquireFromChat(thread, "opendaw", "get", () => true);
  try {
    setPickerOpen(true);
    build.resolve({ saved: true });
    expect((await installing).status).toBe("superseded");
    expect(activeEditor()).toBeNull();
  } finally {
    setPickerOpen(false);
    closeEditor("opendaw");
  }
});

it.each([
  ["hyperframes", "HyperFrames", "0.10.42", "details"],
  ["hyperframes", "HyperFrames", "0.10.42", "retry"],
  ["opencode", "OpenCode", "1.0.0", "search"],
  ["plannotator", "Plannotator", "1.0.0", "cancel"],
] as const)(
  "shows the %s destination immediately and restores the scrolled Apps list after launch (%s %s, %s)",
  async (appId, name, version, scenario) => {
    await page.viewport(1024, 520);
    rememberNativeInstall(appId, version);
    selectLauncherPage("store");
    let gate: PromiseWithResolvers<{ version: string }>;
    let opens = 0;
    const bounds: (DOMRectReadOnly | null)[] = [];
    source.mockImplementation(async ({ id, action, rect }) => {
      if (action === "close") return { closed: true };
      if (id === appId && action === "open") {
        opens++;
        return gate.promise;
      }
      if (id === appId && action === "bounds") bounds.push(rect);
      return {
        apps: [],
        listings: [],
        mods: [],
        reviewedStatus: { items: [], busy: false, canRetry: false },
      };
    });
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <div className="h-screen">
            <LauncherSurface>
              <LauncherLanding />
            </LauncherSurface>
          </div>
        </TooltipProvider>
      </GTProvider>,
    );
    const apps = screen.getByRole("tab", { name: "Apps", exact: true });
    await apps.click();
    for (const attempt of scenario === "cancel" ? [1, 2] : [1]) {
      gate = Promise.withResolvers<{ version: string }>();
      const open = screen.getByRole("button", { name: `Open ${name}`, exact: true }).last();
      await expect.element(open).toBeVisible();
      const button = open.element();
      button.scrollIntoView({ block: "center", behavior: "instant" });
      const main = screen.getByRole("main");
      const top = main.element().scrollTop;
      expect(top).toBeGreaterThan(0);
      if (scenario === "details" || scenario === "search") {
        await screen
          .getByRole("button", { name: new RegExp("^" + name + " ") })
          .last()
          .click();
        await screen.getByRole("tab", { name: "Mods", exact: true }).click();
        if (appId === "hyperframes") {
          await screen.getByRole("button", { name: "Back", exact: true }).click();
          expect(main.element().scrollTop).toBe(top);
        }
      }
      await open.click();
      const loader = screen.getByText(`Launching ${name}…`);
      expect(loader.element()).toBeVisible();
      expect(
        screen.container.querySelector(`[data-app-launching="${appId}"] [role="status"]`),
      ).not.toBeNull();
      const pendingTab = screen.container.querySelector(
        '[data-launcher-tab-target][aria-current="page"]',
      );
      expect(pendingTab?.textContent).toBe(name);
      expect(screen.container.querySelector("[data-app-launching]")).toBeVisible();
      await expect
        .element(screen.getByRole("button", { name: "Close mods" }))
        .not.toBeInTheDocument();
      expect(opens).toBe(attempt);
      expect(activeEditor()).toBeNull();
      if (appId === "plannotator" && attempt === 1) {
        await screen.getByRole("button", { name: "Close Plannotator" }).click();
        await expect.element(loader).not.toBeInTheDocument();
        await act(() => gate.resolve({ version }));
        await expect.element(open).toBeEnabled();
        expect(activeEditor()).toBeNull();
        expect(main.element().scrollTop).toBe(top);
        continue;
      }
      if (scenario === "retry") {
        await act(() => gate.reject(new Error("App unavailable")));
        await expect.element(loader).not.toBeInTheDocument();
        expect(main.element().scrollTop).toBe(top);
        gate = Promise.withResolvers<{ version: string }>();
        await screen.getByRole("button", { name: "Retry", exact: true }).click();
        expect(loader.element()).toBeVisible();
        expect(opens).toBe(2);
      }
      await act(() => gate.resolve({ version }));
      expect(activeEditor()).toBe(appId);
      if (attempt === 1 && scenario !== "retry")
        expect(
          screen.container.querySelector('[data-launcher-tab-target][aria-current="page"]'),
        ).toBe(pendingTab);
      await expect
        .element(screen.getByRole("button", { name: "Close mods" }))
        .not.toBeInTheDocument();
      await expect.element(loader).not.toBeInTheDocument();
      expect(bounds.at(-1)?.height).toBeGreaterThan(0);
      expect(bounds.at(-1)?.width).toBeGreaterThan(0);
      await act(() => {
        if (appId !== "opencode") closeEditor(appId);
        selectLauncherPage("store");
        setEditor(null);
      });
      await expect.element(apps).toHaveAttribute("aria-selected", "true");
      expect(main.element().scrollTop).toBe(top);
    }
    if (appId === "opencode") {
      // An installed tab resumes its search. Removing the app invalidates that return.
      const search = screen.getByRole("searchbox", { name: "Search" });
      await search.fill(name);
      const reopen = screen.getByRole("button", { name: `Open ${name}`, exact: true }).first();
      await reopen.click();
      expect(activeEditor()).toBe(appId);
      await act(() => setEditor(null));
      await expect.element(search).toHaveValue(name);
      await reopen.click();
      expect(opens).toBe(1);
      await act(() => removeEditor(editors.find((app) => app.id === appId)!));
      await act(() => selectLauncherPage("store"));
      await expect.element(search).toHaveValue("");
    }
  },
);

it.each(["general", "providers", "new visit"])(
  "only restores the same Store visit after a Settings menu redirect (%s)",
  async (route) => {
    await page.viewport(1024, 520);
    source.mockResolvedValue({
      apps: [],
      listings: [],
      mods: [],
      reviewedStatus: { items: [], busy: false, canRetry: false },
    });
    selectLauncherPage("home");
    const opening = Promise.withResolvers<void>();
    function Shell() {
      const path = useLocation({ select: (location) => location.pathname });
      const close = useCloseAppModal();
      return (
        <>
          <div className="h-screen">
            <LauncherLanding />
          </div>
          {path.startsWith("/settings") && (
            <button className="fixed top-0" onClick={close}>
              Close Settings
            </button>
          )}
        </>
      );
    }
    const root = createRootRoute({ component: Shell });
    const router = createRouter({
      routeTree: root.addChildren([
        createRoute({ getParentRoute: () => root, path: "/" }),
        createRoute({
          getParentRoute: () => root,
          path: "/settings",
          beforeLoad: async () => {
            // Hold the real redirect until the hash-less My Apps has mounted behind Settings.
            await opening.promise;
            throw redirect({ to: "/settings/general", replace: true });
          },
        }),
        createRoute({ getParentRoute: () => root, path: "/settings/general" }),
        createRoute({ getParentRoute: () => root, path: "/settings/providers" }),
      ]),
      history: createMemoryHistory({ initialEntries: ["/#store"] }),
    });
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <RouterProvider router={router} />
        </TooltipProvider>
      </GTProvider>,
      { router: false },
    );
    using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };
    const apps = screen.getByRole("tab", { name: "Apps", exact: true });
    await apps.click();
    const row = screen.getByRole("button", { name: /^Plannotator / }).last();
    await expect.element(row).toBeVisible();
    row.element().scrollIntoView({ block: "center", behavior: "instant" });
    const main = screen.getByRole("main");
    const top = main.element().scrollTop;
    expect(top).toBeGreaterThan(0);
    const pending = router.navigate({ to: "/settings" });
    try {
      await expect.element(apps).not.toBeInTheDocument();
    } finally {
      opening.resolve();
    }
    await pending;
    await vi.waitFor(() =>
      expect(router.state.resolvedLocation?.pathname).toBe("/settings/general"),
    );
    if (route === "providers") await router.navigate({ to: "/settings/providers" });
    if (route === "new visit") selectLauncherPage("store");
    await screen.getByRole("button", { name: "Close Settings" }).click();
    await expect.element(apps).toBeVisible();
    expect.soft(apps.element()).toHaveAttribute("aria-selected", String(route !== "new visit"));
    expect(main.element().scrollTop).toBe(route === "new visit" ? 0 : top);
    expect(await resolveAppInstallThread("plannotator")).toBeNull();
  },
);

it.each(["All apps", "Excalidraw"])(
  "restores a filtered Mods row for %s after provider Settings while the catalog reloads",
  async (app) => {
    await page.viewport(1024, 520);
    const items = Array.from({ length: 20 }, (_, i) => ({
      id: "excalidraw:drawing-" + i,
      appId: "excalidraw",
      name: "Drawing " + i,
      description: "Draw a diagram",
      installed: false,
      canUndo: false,
      phase: "idle",
    }));
    const catalog = Promise.withResolvers<void>();
    let returning = false;
    source.mockImplementation(async ({ action }) => {
      if (returning && action === "catalog") await catalog.promise;
      return {
        base: "example",
        apps: [],
        listings: [],
        mods: [],
        reviewedStatus: { items, busy: false, canRetry: false },
      };
    });
    selectLauncherPage("store");
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <div className="h-screen">
            <Shopping />
          </div>
        </TooltipProvider>
      </GTProvider>,
    );
    const router = screen.router!;
    const tab = screen.getByRole("tab", { name: "Mods", exact: true });
    await tab.click();
    const search = screen.getByRole("searchbox");
    await search.fill("drawing");
    const filter = screen.getByRole("combobox", { name: "Filter by app" });
    if (app !== "All apps") {
      await filter.click();
      await page.getByRole("option", { name: app, exact: true }).click();
    }
    const get = screen.getByRole("button", { name: "Get Drawing 17", exact: true });
    await expect.element(get).toBeEnabled();
    get.element().scrollIntoView({ block: "center", behavior: "instant" });
    const main = screen.getByRole("main");
    const top = main.element().scrollTop;
    const y = get.element().getBoundingClientRect().top;
    expect(top).toBeGreaterThan(0);
    connection.ready = false;
    try {
      await get.click();
      readConnectAi()!.onMoreProviders!(router);
      await expect.element(tab).not.toBeInTheDocument();
      returning = true;
      await router.navigate({ href: "/", replace: true });
      await expect.element(tab).toHaveAttribute("aria-selected", "true");
      await expect.element(search).toHaveValue("drawing");
      // The pending row disappears on cancellation before the catalog has answered.
      await expect
        .element(screen.getByRole("article", { name: "Drawing 17" }))
        .not.toBeInTheDocument();
      expect.soft(main.element().scrollTop).toBe(top);
      await act(async () => catalog.resolve());
      await expect.element(get).toBeEnabled();
      expect.soft(filter.element().textContent).toContain(app);
      expect.soft(main.element().scrollTop).toBe(top);
      expect(get.element().getBoundingClientRect().top).toBe(y);
      expect(await resolveAppInstallThread("excalidraw")).toBeNull();
    } finally {
      catalog.resolve();
      connection.ready = true;
    }
  },
);

it("returns to the linked mod after leaving provider settings without connecting", async () => {
  const mod = "filmcraft-copy-chapters";
  const { manifest, patchId } = sourcePackages[mod];
  const item = {
    appId: manifest.app,
    id: manifest.app + ":" + patchId,
    name: manifest.title,
    description: manifest.description,
    installed: false,
    canUndo: false,
    phase: "idle",
  };
  source.mockResolvedValue({
    apps: [],
    listings: [],
    mods: [],
    base: manifest.base,
    editorPatches: [manifest.app],
    reviewedStatus: { items: [item], busy: false, canRetry: false },
  });
  connection.ready = false;
  requestStoreDetail({ tab: "mods", mod });
  try {
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <div className="h-screen">
            <Shopping mountBehindSettings />
          </div>
        </TooltipProvider>
      </GTProvider>,
      { router: "/#store" },
    );
    const router = screen.router!;
    const back = page.getByRole("button", { name: "Back to mods" });
    const get = page.getByRole("button", { name: "Get Copy chapters", exact: true });
    await expect.element(back).toBeVisible();
    await get.click();
    readConnectAi()!.onMoreProviders!(router);
    await expect.element(back).not.toBeInTheDocument();
    await router.navigate({ href: "/#store", replace: true });
    await expect.element(back).toBeVisible();
    await expect.element(page.getByText("for FilmCraft", { exact: true })).toBeVisible();
    await expect.element(get).toBeEnabled();
    expect(await resolveAppInstallThread(manifest.app)).toBeNull();
    await back.click();
    await expect.element(back).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("tab", { name: "Mods" }))
      .toHaveAttribute("aria-selected", "true");
  } finally {
    connection.ready = true;
    requestStoreDetail(null);
  }
});

it("restores the search and app detail only when returning to the same visit", async () => {
  await page.viewport(1024, 520);
  source.mockResolvedValue({
    apps: [],
    listings: [],
    mods: [],
    reviewedStatus: { items: [], busy: false, canRetry: false },
  });
  selectLauncherPage("store");
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <div className="h-screen">
          <Shopping />
        </div>
      </TooltipProvider>
    </GTProvider>,
  );
  const router = screen.router!;
  const apps = screen.getByRole("tab", { name: "Apps", exact: true });
  const search = screen.getByRole("searchbox", { name: "Search" });
  await apps.click();
  await search.fill("plannotator");
  await screen
    .getByRole("button", { name: /^Plannotator / })
    .first()
    .click();
  const back = screen.getByRole("button", { name: "Back", exact: true });
  await expect.element(back).toBeVisible();
  await router.navigate({ to: "/settings/providers" });
  await expect.element(back).not.toBeInTheDocument();
  await router.navigate({ href: "/", replace: true });
  await back.click();
  await expect.element(apps).toHaveAttribute("aria-selected", "true");
  await expect.element(search).toHaveValue("plannotator");
  await router.navigate({ to: "/settings/providers" });
  await expect.element(search).not.toBeInTheDocument();
  selectLauncherPage("store");
  await router.navigate({ href: "/", replace: true });
  await expect.element(search).toHaveValue("");
  await expect.element(apps).toHaveAttribute("aria-selected", "false");
});

it.each([
  ["Discover", "opencode", "OpenCode", false, "ready"],
  ["Discover", "plannotator", "Plannotator", false, "ready"],
  ["Apps", "hyperframes", "HyperFrames", false, "ready"],
  ["Apps", "opencode", "OpenCode", false, "ready"],
  ["Apps", "plannotator", "Plannotator", false, "ready"],
  ["Apps", "plannotator", "Plannotator", false, "dismiss"],
  ["Apps", "plannotator", "Plannotator", false, "dismiss-hash"],
  ["Apps", "opencode", "OpenCode", false, "connect-hash"],
  ["Apps", "opencode", "OpenCode", false, "connect"],
  ["Apps", "super-productivity", "Super Productivity", true, "ready"],
  ["Apps", "excalidraw", "Excalidraw", true, "ready"],
] as const)(
  "keeps %s at the same scroll position through a background Get of %s ($4)",
  async (storeTab, appId, name, offersMods, settings) => {
    await page.viewport(1024, 520);
    const app = editors.find((entry) => entry.id === appId)!;
    const hold =
      appId === "opencode" || appId === "plannotator" ? Promise.withResolvers<void>() : null;
    const mod =
      appId === "excalidraw"
        ? sourcePackages["excalidraw-code"]
        : sourcePackages["super-productivity-freshstart"];
    source.mockImplementation(async ({ id, action }) => {
      if (action === "close") return { closed: true };
      if (id === appId && action === "open") {
        if (!connection.ready) throw new Error("Setup failed");
        await hold?.promise;
        return { version: "0.10.42" };
      }
      if (action === "editorStock" && appId === "excalidraw")
        return { version: "0.18.1", editionUrl: "t3code://excalidraw.artcraft.invalid/" };
      if (action === "editorPrepare") return { workspace: `/workspace/${appId}` };
      if (action === "editorInstall")
        return { version: "1", editionUrl: `t3code://${appId}.artcraft.invalid/` };
      if (action === "editorStatus")
        return { prepared: true, version: "1", editionUrl: `t3code://${appId}.artcraft.invalid/` };
      const items = offersMods
        ? [
            {
              id: `${appId}:${mod.patchId}`,
              appId,
              name: mod.manifest.title,
              description: "",
              installed: false,
              canUndo: false,
              phase: "idle",
            },
          ]
        : [];
      return {
        apps: [],
        listings: [],
        mods: [],
        reviewedStatus: { items, busy: false, canRetry: false },
      };
    });
    expect(await removeEditor(app)).toBe(true);
    const hashEntry = settings.endsWith("-hash");
    selectLauncherPage(hashEntry ? "home" : "store");
    try {
      await using screen = await render(
        <GTProvider translations={{ en: {} }} locale="en">
          <TooltipProvider>
            <div className="h-screen">
              <Shopping mountBehindSettings={hashEntry} />
            </div>
          </TooltipProvider>
        </GTProvider>,
        { router: hashEntry ? "/#store" : "/" },
      );
      const tab = screen.getByRole("tab", { name: storeTab, exact: true });
      await tab.click();
      const get = screen.getByRole("button", { name: `Get ${name}`, exact: true }).last();
      await expect.element(get).toBeVisible();
      get.element().scrollIntoView({ block: "center", behavior: "instant" });
      const main = screen.getByRole("main");
      const top = main.element().scrollTop;
      expect(top).toBeGreaterThan(0);
      const slot = get.element().getBoundingClientRect();
      connection.ready = settings === "ready";
      await get.click();
      if (settings !== "ready") {
        expect(readConnectAi()).toBeNull();
        await screen.getByRole("button", { name: "Connect AI", exact: true }).click();
        const router = screen.router!;
        const href = router.state.location.href;
        readConnectAi()!.onMoreProviders!(router);
        await expect.element(tab).not.toBeInTheDocument();
        connection.ready = settings.startsWith("connect");
        await router.navigate({ href, replace: true });
        await expect.element(tab).toBeVisible();
        expect.soft(tab.element()).toHaveAttribute("aria-selected", "true");
        expect.soft(main.element().scrollTop).toBe(top);
        if (settings.startsWith("dismiss")) {
          await expect.element(get).toBeEnabled();
          expect(await resolveAppInstallThread(appId)).toBeNull();
          return;
        }
      }
      if (hold) {
        try {
          await expect
            .element(screen.getByRole("button", { name: "View progress" }).last())
            .toBeVisible();
          const ring = screen.getByRole("progressbar").last().element().getBoundingClientRect();
          expect(main.element().scrollTop).toBe(top);
          expect(Math.abs(slot.left + slot.width / 2 - ring.left - ring.width / 2)).toBeLessThan(1);
          expect(Math.abs(slot.top + slot.height / 2 - ring.top - ring.height / 2)).toBeLessThan(1);
          expect(screen.container.querySelector("[data-app-launching]")).toBeNull();
          expect(activeEditor()).toBeNull();
        } finally {
          hold.resolve();
        }
      }
      await expect
        .element(screen.getByRole("button", { name: "Open " + name, exact: true }).last())
        .toBeEnabled();
      expect(screen.router!.state.location.pathname).toBe("/");
      expect(activeEditor()).toBeNull();
      await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
      await expect.element(tab).toHaveAttribute("aria-selected", "true");
      expect(main.element().scrollTop).toBe(top);
    } finally {
      connection.ready = true;
      hold?.resolve();
      closeEditor(appId);
      expect(await removeEditor(app)).toBe(true);
    }
  },
);

it.each(["select", "finish", "dismiss"])(
  "handles Excalidraw mods during Get (%s)",
  async (choice) => {
    await page.viewport(1160, 720);
    const app = editors.find((entry) => entry.id === "excalidraw")!;
    const spec = editorSourceById(app.id)!;
    const stock = Promise.withResolvers<void>();
    const build = Promise.withResolvers<void>();
    const installed: string[] = [];
    let backgroundJobs = false;
    const items = [spec.reviewedPatchSha256, spec.additionalReviewedPatches![0]!.sha256].map(
      (digest, index) => ({
        id: app.id + ":" + digest,
        appId: app.id,
        name: index ? "Present frames" : "Code window",
        description: "",
        installed: false,
        phase: "idle",
        canUndo: false,
      }),
    );
    expect(await removeEditor(app)).toBe(true);
    selectLauncherPage("store");
    source.mockReset().mockImplementation(async ({ action, ids }) => {
      if (action === "close") return { closed: true };
      if (action === "editorStock") {
        await stock.promise;
        return { version: spec.version, editionUrl: "t3code://excalidraw.artcraft.invalid/" };
      }
      if (action === "reviewedInstall") {
        if (installed.length) await build.promise;
        installed.push(...ids);
      }
      return {
        apps: [],
        listings: [],
        mods: [],
        reviewedStatus: {
          items: backgroundJobs
            ? items.map((item, index) => ({ ...item, phase: index ? "building" : "waiting" }))
            : items.map((item) =>
                installed.includes(item.id)
                  ? { ...item, installed: true, phase: "installed" }
                  : item,
              ),
          busy: backgroundJobs,
          canRetry: false,
        },
      };
    });
    try {
      await using screen = await render(
        <GTProvider translations={{ en: {} }} locale="en">
          <TooltipProvider>
            <div className="h-screen">
              <Shopping />
            </div>
          </TooltipProvider>
        </GTProvider>,
      );
      const button = (name: string) => screen.getByRole("button", { name, exact: true });
      await screen.getByRole("tab", { name: "Apps", exact: true }).click();
      await screen.getByRole("searchbox", { name: "Search" }).fill("Excalidraw");
      const get = button("Get Excalidraw").first();
      const slot = get.element().getBoundingClientRect();
      await get.click();
      await expect.element(button("View progress").first()).toBeVisible();
      expect(screen.router!.state.location.pathname).toBe("/");
      const ring = screen.getByRole("progressbar").first().element().getBoundingClientRect();
      expect(Math.abs(slot.left + slot.width / 2 - ring.left - ring.width / 2)).toBeLessThan(1);
      expect(Math.abs(slot.top + slot.height / 2 - ring.top - ring.height / 2)).toBeLessThan(1);
      await expect.element(button("Cancel")).not.toBeInTheDocument();
      const expected = await resolveAppInstallThread(app.id);
      if (choice === "dismiss") {
        await act(() => selectLauncherPage("home"));
        const tile = button("Excalidraw");
        await expect.element(tile).toHaveAttribute("aria-busy", "true");
        await tile.click();
      } else await button("View progress").first().click();
      await vi.waitFor(() =>
        expect(screen.router!.state.location.pathname).toBe("/local/" + expected!.threadId),
      );
      const draft = screen.getByLabelText("Chat draft");
      await expect.element(draft).not.toBeVisible();
      await button("Chat").first().click();
      await draft.fill("Keep my unsent question");
      await expect.element(screen.getByRole("tab", { name: "Apps" })).not.toBeInTheDocument();
      const tab = screen
        .getByRole("navigation", { name: "Open apps" })
        .getByRole("button", { name: app.name, exact: true });
      await expect.element(tab).toBeVisible();
      await expect.element(screen.getByText(/Preparing Excalidraw/)).toBeVisible();
      await expect.element(button("Get Code window")).toBeEnabled();
      expect(button("Close mods").query()).toBeNull();
      // Wide normal tab lays out promo cards two up without a third dedicated sidebar.
      const firstCard = screen.container.querySelector('[data-mod-card="excalidraw-code"]');
      const secondCard = screen.container.querySelector('[data-mod-card="excalidraw-slides"]');
      expect(firstCard && secondCard).toBeTruthy();
      expect(
        Math.abs(firstCard!.getBoundingClientRect().top - secondCard!.getBoundingClientRect().top),
      ).toBeLessThan(8);
      expect(secondCard!.getBoundingClientRect().left).toBeGreaterThan(
        firstCard!.getBoundingClientRect().right - 2,
      );
      expect(activeEditor()).toBeNull();
      if (choice === "dismiss") await button("Close Excalidraw").click();
      else {
        await button("Get Code window").click();
        await button("Get Present frames").click();
        await expect.element(button("Cancel Present frames")).toBeVisible();
      }
      expect(installed).toEqual([]);
      await act(() => stock.resolve());
      await vi.waitFor(() => expect(activeEditor()).toBe(app.id));
      await expect.element(draft).toBeVisible();
      await expect.element(draft).toHaveValue("Keep my unsent question");
      // The embedded app takes over the same normal tab automatically without auto-opening Mods.
      await expect.element(button("Close mods")).not.toBeInTheDocument();
      const pane = screen.container.querySelector('[data-style-tab="excalidraw"]')!;
      expect(pane).toBeVisible();
      if (choice !== "dismiss") {
        await vi.waitFor(() => expect(installed).toEqual([items[0]!.id]));
        // Reopen Mods on demand in the normal tab while the second mod is still building.
        await button("Mods").click();
        await expect
          .element(screen.getByRole("progressbar", { name: /Present frames/ }))
          .toBeVisible();
        await expect.element(screen.getByText("Reopen to finish updating")).not.toBeInTheDocument();
        await expect.element(button("Reopen")).not.toBeInTheDocument();
        if (choice === "finish") {
          await act(() => build.resolve());
          await expect.element(button("Reopen")).toBeVisible();
          await expect
            .element(screen.getByText("Reopen to finish updating"))
            .not.toBeInTheDocument();
        }
        await expect.element(button("Go to app")).toBeVisible();
        await button("Go to app").click();
        expect(pane.isConnected).toBe(true);
        expect(pane).toBeVisible();
        if (choice === "select") {
          expect(installed).toEqual([items[0]!.id]);
          await act(() => build.resolve());
        }
        await vi.waitFor(() => expect(installed).toEqual(items.map((item) => item.id)));
      } else {
        expect(installed).toEqual([]);
        await expect.element(button("Close mods")).not.toBeInTheDocument();
        backgroundJobs = true;
        // Reopen Mods on demand via + on the tab bar.
        await button("New tab").click();
        await button("Excalidraw mods").click();
        const progress = (name: string) => screen.getByRole("progressbar", { name });
        await expect.element(progress("Queued Code window")).toBeVisible();
        await expect.element(progress("Installing… Present frames")).toBeVisible();
        await expect.element(button("Custom mods")).toBeVisible();
        await expect.element(button("Go to app")).toBeVisible();
        await button("Present frames").click();
        await expect.element(button("Back to mods")).toBeVisible();
        await expect.element(button("Go to app")).toBeVisible();
        await button("Back to mods").click();
        await button("Custom mods").click();
        await expect.element(button("Go to app")).toBeVisible();
        await button("Close mods").click();
        backgroundJobs = false;
        await act(() => {
          window.dispatchEvent(new Event("launcher-mods-changed"));
        });
      }
      await expect.element(button("Close mods")).not.toBeInTheDocument();
      expect(activeEditor()).toBe(app.id);
      const actions = source.mock.calls.map(([request]) => request.action);
      expect(actions.filter((action) => action === "editorStock")).toHaveLength(1);
      expect(actions).not.toContain("editorPrepare");
      await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    } finally {
      stock.resolve();
      build.resolve();
      closeEditor(app.id);
      expect(await removeEditor(app)).toBe(true);
    }
  },
);

it.each([true, false])(
  "keeps Plannotator and the selected mods with their own chat (away: %s)",
  async (away) => {
    await page.viewport(1280, 800);
    // Native Gets can be queued together. Only the projected turn can claim its mod.
    using _projection = vi
      .spyOn(environmentThreadDetails, "quietThreadAtom")
      .mockImplementation((ref) => turns(scopedThreadKey(ref)) as never);
    const app = editors.find((item) => item.id === "plannotator")!;
    const gate = Promise.withResolvers<void>();
    const installed: string[] = [];
    const ids = ["check-anchors", "check-overlaps"];
    source.mockReset().mockImplementation(async ({ action, id, modId }) => {
      if (action === "close") return { closed: true };
      if (id === app.id && action === "open") {
        await gate.promise;
        return { version: "1" };
      }
      if (action === "localWebSetMod") installed.push(modId);
      return {
        apps: [],
        listings: [],
        mods: [],
        reviewedStatus: { items: [], busy: false, canRetry: false },
        localWebMods: ids.map((key) => ({
          id: key,
          name: key,
          description: key,
          enabled: installed.includes(key),
        })),
      };
    });
    await removeEditor(app);
    selectLauncherPage("store");
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <div className="h-screen">
            <Shopping />
          </div>
        </TooltipProvider>
      </GTProvider>,
    );
    const button = (name: string) => screen.getByRole("button", { name, exact: true });
    try {
      await screen.getByRole("tab", { name: "Apps", exact: true }).click();
      await screen.getByRole("searchbox", { name: "Search" }).fill(app.name);
      await button("Get Plannotator").first().click();
      await expect.element(button("View progress").first()).toBeVisible();
      expect(screen.router!.state.location.pathname).toBe("/");
      await button("View progress").first().click();
      const tab = screen
        .getByRole("navigation", { name: "Open apps" })
        .getByRole("button", { name: app.name, exact: true });
      await expect.element(tab).toBeVisible();
      await expect.element(screen.getByText(/Preparing Plannotator/)).toBeVisible();
      await expect.element(button("Get Check anchors")).toBeEnabled();
      expect(button("Close mods").query()).toBeNull();
      expect(screen.getByRole("searchbox", { name: "Search mods" }).query()).toBeNull();
      const path = screen.router!.state.location.pathname;
      const key = threadSelection.current!;
      expect(installed).toEqual([]);
      await button("Get Check anchors").click();
      await button("Get Check overlaps").click();
      expect(installed).toEqual([]);
      if (away) {
        await act(async () => {
          const elsewhere = { ...thread, threadId: ThreadId.make("elsewhere") };
          threadSelection.current = scopedThreadKey(elsewhere);
          await screen.router!.navigate({ to: "/$environmentId/$threadId", params: elsewhere });
        });
        await expect.element(tab).not.toBeInTheDocument();
        await screen.getByLabelText("Chat draft").fill("Unsent on the other thread");
      }
      gate.resolve();
      await vi.waitFor(() => expect(installed).toEqual(ids));
      if (away) {
        expect(activeEditor()).toBeNull();
        await expect
          .element(screen.getByLabelText("Chat draft"))
          .toHaveValue("Unsent on the other thread");
        await act(async () => {
          threadSelection.current = key;
          await screen.router!.navigate({ to: path });
        });
      }
      await vi.waitFor(() => expect(activeEditor()).toBe(app.id));
      await expect.element(screen.getByLabelText("Chat draft")).toBeVisible();
      // Plannotator opens automatically in the same tab without auto-opening Mods.
      await expect.element(button("Close mods")).not.toBeInTheDocument();
      await vi.waitFor(() =>
        expect(
          source.mock.calls.some(
            ([request]) => request.action === "bounds" && request.id === app.id && request.rect,
          ),
        ).toBe(true),
      );
      const closesBeforeMods = source.mock.calls.filter(
        ([request]) => request.action === "close" && request.id === app.id,
      ).length;
      if (away) {
        await button("New tab").click();
        await button("Plannotator mods").click();
      } else {
        await button("Mods").click();
      }
      // Opening in-tab Mods hides the native WebContentsView without closing Plannotator or dropping chat context.
      expect(visibleChatEditor()).toBe(app.id);
      await vi.waitFor(() =>
        expect(
          source.mock.calls.some(
            ([request]) =>
              request.action === "bounds" && request.id === app.id && request.rect === null,
          ),
        ).toBe(true),
      );
      expect(
        source.mock.calls.filter(([request]) => request.action === "close" && request.id === app.id)
          .length,
      ).toBe(closesBeforeMods);
      await expect.element(button("Manage Check anchors")).toBeVisible();
      await expect.element(button("Manage Check overlaps")).toBeVisible();
      await expect.element(button("Go to app")).toBeVisible();
      expect(screen.getByRole("searchbox", { name: "Search mods" }).query()).toBeNull();
      expect(screen.router!.state.location.pathname).toBe(path);
      // Clicking the active app tab returns cleanly from Mods to Plannotator.
      await tab.click();
      await expect.element(button("Close mods")).not.toBeInTheDocument();
      expect(visibleChatEditor()).toBe(app.id);
      await act(() => setAppPaneHidden(true));
      await expect.element(button("Mods")).not.toBeInTheDocument();
    } finally {
      gate.resolve();
      threadSelection.current = null;
      useLauncherThreads.setState(new Map(), true);
      closeEditor(app.id);
      await removeEditor(app);
    }
  },
);

it("keeps a dirty open editor and its in-tab mods through three quick Gets, resize, and a chat restore", async () => {
  await page.viewport(1350, 800);
  const id = "excalidraw";
  const spec = editorSourceById(id)!;
  const names = ["Code window", "Present frames", "Paste table"];
  const ids = [
    spec.reviewedPatchSha256,
    ...spec.additionalReviewedPatches!.map((item) => item.sha256),
  ]
    .slice(0, 3)
    .map((digest) => id + ":" + digest);
  const applied: string[] = [];
  const gate = Promise.withResolvers<void>();
  const app = {
    id,
    name: "Excalidraw",
    url: "about:blank",
    source: "",
    category: "Drawing",
    summary: "",
  };
  source.mockReset().mockImplementation(async ({ action, ids: chosen }) => {
    if (action === "close") return { closed: true };
    if (action === "reviewedInstall") {
      await gate.promise;
      applied.push(...chosen);
    }
    return {
      reviewedStatus: {
        busy: false,
        canRetry: false,
        items: ids.map((key, i) => ({
          id: key,
          appId: id,
          name: names[i],
          description: "",
          installed: applied.includes(key),
          phase: applied.includes(key) ? "installed" : "idle",
          canUndo: false,
        })),
      },
    };
  });
  await acquire(app, "open");
  toggleDrawer();
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <div className="h-screen">
          <Shopping />
        </div>
      </TooltipProvider>
    </GTProvider>,
  );
  try {
    const tabPane = () =>
      screen.container.querySelector<HTMLElement>('[data-style-tab="excalidraw"]')!;
    const frame = () =>
      screen.container.querySelector<HTMLIFrameElement>('[data-style-tab="excalidraw"] iframe')!;
    const drawing = frame().contentDocument!;
    drawing.body.dataset.unsaved = "diagram";
    const picker = screen.getByRole("button", { name: "Close mods" }).element();
    const modsAside = () =>
      screen.getByRole("complementary", { name: "Excalidraw mods" }).element();
    expect(screen.getByRole("searchbox", { name: "Search mods" }).query()).toBeNull();
    // In-tab Mods fills the normal app tab at wide width with 2-up promo cards (no third sidebar).
    expect(
      Math.abs(modsAside().getBoundingClientRect().width - tabPane().getBoundingClientRect().width),
    ).toBeLessThan(2);
    const wideCard0 = screen.container.querySelector('[data-mod-card="excalidraw-code"]')!;
    const wideCard1 = screen.container.querySelector('[data-mod-card="excalidraw-slides"]')!;
    expect(
      Math.abs(wideCard0.getBoundingClientRect().top - wideCard1.getBoundingClientRect().top),
    ).toBeLessThan(8);
    expect(wideCard1.getBoundingClientRect().left).toBeGreaterThan(
      wideCard0.getBoundingClientRect().right - 2,
    );
    const choices = names.map((name) =>
      screen.getByRole("button", { name: "Get " + name, exact: true }),
    );
    for (const choice of choices) await expect.element(choice).toBeEnabled();
    await choices[0]!.click();
    await expect.element(screen.getByLabelText("Chat draft")).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "View progress" }).click();
    await screen.getByLabelText("Chat draft").fill("Unsent instructions");
    await choices[1]!.click();
    await choices[2]!.click();
    await act(() => restoreEditorTab(id, true));
    expect(picker.isConnected).toBe(true);
    // At narrow width Mods stays full-pane in the single app tab and stacks cards in one column.
    await page.viewport(805, 720);
    const tabRect = tabPane().getBoundingClientRect();
    const asideRect = modsAside().getBoundingClientRect();
    expect(tabRect.width).toBeGreaterThanOrEqual(320);
    expect(Math.abs(asideRect.width - tabRect.width)).toBeLessThan(2);
    expect(Math.abs(asideRect.top - tabRect.top)).toBeLessThan(2);
    expect(wideCard1.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      wideCard0.getBoundingClientRect().bottom - 2,
    );
    expect(frame().contentDocument).toBe(drawing);
    expect(drawing.body.dataset.unsaved).toBe("diagram");
    // Return to the mounted dirty board while Mods is still busy, then let the queue finish.
    await screen.getByRole("button", { name: "Go to app", exact: true }).click();
    await expect
      .element(screen.getByRole("button", { name: "Close mods" }))
      .not.toBeInTheDocument();
    expect(frame().contentDocument).toBe(drawing);
    expect(drawing.body.dataset.unsaved).toBe("diagram");
    gate.resolve();
    await vi.waitFor(() => expect(applied).toEqual(ids));
    await expect.element(screen.getByLabelText("Chat draft")).toHaveValue("Unsent instructions");
    expect(frame().contentDocument).toBe(drawing);
    expect(drawing.body.dataset.unsaved).toBe("diagram");
    // Reopen Mods via + on the tab bar and confirm the dirty guest, chat context and applied mods survive.
    await screen.getByRole("button", { name: "New tab", exact: true }).click();
    await screen.getByRole("button", { name: "Excalidraw mods", exact: true }).click();
    await expect
      .element(screen.getByRole("complementary", { name: "Excalidraw mods" }))
      .toBeVisible();
    expect(visibleChatEditor()).toBe(id);
    expect(frame().contentDocument).toBe(drawing);
    expect(drawing.body.dataset.unsaved).toBe("diagram");
  } finally {
    gate.resolve();
    closeEditor(id);
    threadSelection.current = null;
    useLauncherThreads.setState(new Map(), true);
  }
});

it.each([
  { id: "ghostty", away: false, claimInStore: true },
  { id: "zen", away: true, claimInStore: false },
  { id: "zed", away: false, claimInStore: false },
])(
  "keeps $id mods beside the owning conversation without relaunch on return",
  async ({ id, away, claimInStore }) => {
    await page.viewport(880, 810);
    const app = editors.find((entry) => entry.id === id)!;
    const setup = Promise.withResolvers<void>();
    const claim = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    let installed = false;
    let launches = 0;
    let pending = false;
    let reloads = 0;
    source.mockReset().mockImplementation(async ({ action, id: target }) => {
      if (action === "close") return { closed: true };
      if (id === target && action === "nativeExternalInstall") {
        started.resolve();
        await setup.promise;
        installed = true;
      }
      if (id === target && action === "nativeExternalLaunch") launches++;
      if (id === target && action === "nativeReload") reloads++;
      return {
        apps: [],
        listings: [],
        mods: [],
        reviewedStatus: { items: [], busy: false, canRetry: false },
        nativeReload: {
          running: !!launches,
          changesPending: pending,
          autoReload: id !== "zed",
          changeToken: pending ? "update" : null,
          reload: "blocked",
        },
        nativeExternal: {
          id: target,
          supported: true,
          installed: id === target && installed,
          verified: true,
          source: id === "zen" ? "system" : "managed",
          canRollbackEdit: installed,
          profileEditId: "prepared",
          hasProfileChanges: installed && id === "zed",
          version: "1",
          mods: [{ id: "quiet", name: "Quiet mode", summary: "Hide distractions", enabled: false }],
        },
      };
    });
    await removeEditor(app);
    selectLauncherPage("store");
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <div className="h-screen">
            <Shopping />
          </div>
        </TooltipProvider>
      </GTProvider>,
    );
    const button = (name: string) => screen.getByRole("button", { name, exact: true });
    try {
      await screen.getByRole("tab", { name: "Apps", exact: true }).click();
      await screen.getByRole("searchbox", { name: "Search" }).fill(app.name);
      if (!claimInStore) beforeClaim = claim.promise;
      await button("Get " + app.name)
        .first()
        .click();
      await expect.element(button("View progress").first()).toBeVisible();
      expect(screen.router!.state.location.pathname).toBe("/");
      expect(launches).toBe(0);
      if (claimInStore) await started.promise;
      const owner = await resolveAppInstallThread(id);
      await button("View progress").first().click();
      await vi.waitFor(() =>
        expect(screen.router!.state.location.pathname).toBe("/local/" + owner!.threadId),
      );
      const draft = screen.getByLabelText("Chat draft");
      await expect.element(button("Get Quiet mode")).toBeEnabled();
      claim.resolve();
      await started.promise;
      const tab = screen
        .getByRole("navigation", { name: "Open apps" })
        .getByRole("button", { name: app.name, exact: true });
      await expect.element(tab).toBeVisible();
      await expect.element(draft).not.toBeVisible();
      await button("Chat").first().click();
      await expect.element(draft).toBeVisible();
      const preparingTab = tab.element();
      const header = screen.getByRole("heading", { name: app.name, exact: true }).element();
      const modsTop = screen
        .getByRole("heading", { name: "Let’s add some mods", exact: true })
        .element()
        .getBoundingClientRect().top;
      const mod = button("Get Quiet mode").element();
      await expect.element(screen.getByText(new RegExp("Preparing " + app.name))).toBeVisible();
      expect(button("Open " + app.name).query()).toBeNull();
      expect(button("Close mods").query()).toBeNull();
      await draft.fill("Unsent work");
      expect(launches).toBe(0);
      const key = threadSelection.current!;
      const path = screen.router!.state.location.pathname;
      if (away) {
        await act(async () => {
          const elsewhere = { ...thread, threadId: ThreadId.make("elsewhere") };
          threadSelection.current = scopedThreadKey(elsewhere);
          await screen.router!.navigate({ to: "/$environmentId/$threadId", params: elsewhere });
        });
        await expect.element(button("Get Quiet mode")).not.toBeInTheDocument();
      }
      setup.resolve();
      await vi.waitFor(() => expect(installed).toBe(true));
      if (away) {
        expect(activeEditor()).toBeNull();
        await act(async () => {
          threadSelection.current = key;
          await screen.router!.navigate({ to: path });
        });
      }
      const initialLaunches = away || claimInStore ? 0 : 1;
      const open = button((initialLaunches ? "Show " : "Open ") + app.name);
      await expect.element(open).toBeEnabled();
      if (!away) {
        expect(tab.element()).toBe(preparingTab);
        expect(header.isConnected).toBe(true);
        expect(
          screen
            .getByRole("heading", { name: "Let’s add some mods", exact: true })
            .element()
            .getBoundingClientRect().top,
        ).toBe(modsTop);
        expect(button("Get Quiet mode").element()).toBe(mod);
      }
      expect(button("Undo prompt edits").query()).toBeNull();
      if (id !== "zed") expect(screen.getByText(/· Custom/).query()).toBeNull();
      else await expect.element(screen.getByText(/· Custom/)).toBeVisible();
      expect(launches).toBe(initialLaunches);
      await open.click();
      await vi.waitFor(() => expect(launches).toBe(initialLaunches + 1));
      await expect.element(button("Get Quiet mode")).toBeVisible();
      await expect.element(draft).toHaveValue("Unsent work");
      expect(screen.router!.state.location.pathname).toBe(path);
      const pane = screen.getByRole("complementary", { name: app.name + " mods" });
      expect(pane.element().getBoundingClientRect().left).toBeGreaterThanOrEqual(
        draft.element().getBoundingClientRect().right,
      );
      expect(source.mock.calls.some(([request]) => request.action === "nativeExternalSetMod")).toBe(
        false,
      );
      await act(() => setAppPaneHidden(true));
      pending = true;
      await act(() => restoreEditorTab(id, true));
      await expect.element(button("Get Quiet mode")).toBeVisible();
      expect(launches).toBe(initialLaunches + 1);
      if (id === "ghostty") {
        expect(screen.getByRole("switch", { name: "Auto-reload" }).query()).toBeNull();
        await expect.element(screen.getByText(/Press ⌘⇧,/)).toBeVisible();
        expect(button("Reopen").query()).toBeNull();
        expect(reloads).toBe(0);
      } else if (id === "zed") {
        await expect.element(screen.getByRole("switch", { name: "Auto-reload" })).toBeVisible();
        await expect.element(button("Reopen")).toBeEnabled();
        expect(reloads).toBe(0);
        await button("Reopen").click();
        await expect.element(screen.getByRole("alert")).toBeVisible();
        expect(reloads).toBe(1);
        await expect.element(draft).toHaveValue("Unsent work");
      }
    } finally {
      beforeClaim = undefined;
      claim.resolve();
      setup.resolve();
      threadSelection.current = null;
      useLauncherThreads.setState(new Map(), true);
      closeEditor(id);
      await removeEditor(app);
    }
  },
);
