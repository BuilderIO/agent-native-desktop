import "../../../test/storeAgent";
import { sourcePackages } from "@agent-native/shell/sourcePackages";
import { loadStoreFont } from "./storeTestFont";
import "~/index.css";
import {
  DESKTOP_WORKSPACES,
  DESKTOP_ORIGIN_ALLOWLIST,
  resolveWorkspaceApps,
  togglePinnedApp,
  type ShellAppEntry,
} from "@agent-native/shell";
import { GTProvider } from "gt-react";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { applyThemeColorPreview, getDefaultThemeColors } from "~/themePalette";
import { refreshTheme } from "~/hooks/useTheme";
import { TooltipProvider } from "../ui/tooltip";
import { source } from "./sourceClient";
import { watchPersonalLibrary } from "./personalLibrary";
import { confirmDesktopAction } from "../desktopUpdate.toast";
import * as environments from "~/state/environments";
import { appControl } from "./liveAppState";
import { acquireFromChat } from "./installChat";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { LauncherHome } from "./LauncherHome";
import {
  acquire,
  acquireById,
  activeEditor,
  closeEditor,
  editors,
  rememberNativeInstall,
  removeEditor,
  recordLaunch,
  setWorkspaceInstalled,
  selectLauncherPage,
} from "./library";

const { ensure, localList, create, chat, cliAction, native, reviewed } = vi.hoisted(() => {
  const ensure = vi.fn();
  vi.stubGlobal("launcherPackages", { ensure, remove: vi.fn() });
  return {
    ensure,
    reviewed: vi.fn().mockReturnValue([]),
    cliAction: vi.fn(),
    native: vi.fn(),
    localList: vi.fn(),
    create: vi.fn(),
    chat: vi.fn(),
  };
});
vi.mock("./sourceClient", () => ({
  subscribeToT3Update: vi.fn(),
  hasT3: true,
  hasSource: true,
  source: vi.fn(async ({ action, enabled }) => {
    if (action === "create") return create();
    if (action === "localList") return localList();
    if (action === "localOpen") return { url: "t3code://app.localapp.invalid/" };
    if (action === "cliOpen" || action === "cliRemoveMod") return cliAction();
    if (action === "nativeExternalStatus" || action === "nativeExternalSetMod")
      return native(enabled);
    if (action === "catalog") return { mods: [], base: "test", editorPatches: [] };
    if (action === "communityList") return { listings: [] };
    return { reviewedStatus: { items: reviewed(), busy: false, canRetry: false } };
  }),
}));
vi.mock("../desktopUpdate.toast", async (original) => ({
  ...(await original<typeof import("../desktopUpdate.toast")>()),
  confirmDesktopAction: vi.fn(),
}));
vi.mock("~/state/environments", { spy: true });
vi.mock("./useSourceChat", () => ({ useSourceChat: () => chat }));
vi.unstubAllGlobals();

const { entries } = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST);
const mail = entries.find((entry) => entry.catalogId === "mail-2")!;
const view = (open = vi.fn(), apps: readonly ShellAppEntry[] = entries) => (
  <GTProvider translations={{ en: {} }} locale="en">
    <TooltipProvider>
      <div style={{ height: "100vh" }}>
        <LauncherHome entries={apps} onOpenApp={open} onOpenMods={vi.fn()} />
      </div>
    </TooltipProvider>
  </GTProvider>
);

it("keeps the bundled catalog out of empty My Apps and separates Store search results", async () => {
  const apps = Promise.withResolvers<{ apps: never[] }>();
  localList.mockResolvedValue({ apps: [] }).mockReturnValueOnce(apps.promise);
  selectLauncherPage("home");
  expect(entries.length).toBeGreaterThan(5);
  onTestFinished(() => refreshTheme());
  await using screen = await render(view());
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  const empty = screen.getByRole("heading", { name: "Add your first app to My Apps" });
  await expect.element(screen.getByRole("status", { name: "Loading apps…" })).toBeVisible();
  expect(empty.query()).toBeNull();
  await act(() => apps.resolve({ apps: [] }));
  const main = screen.getByRole("main").element();
  await loadStoreFont();
  for (const width of [360, 1160]) {
    await page.viewport(width, 760);
    for (const theme of ["light", "dark"] as const) {
      applyThemeColorPreview(getDefaultThemeColors(theme), theme, undefined);
      await expect.element(empty).toBeVisible();
      await expect.element(button("Create new app")).toBeEnabled();
      await expect.element(button("Import")).toBeEnabled();
      await expect.element(button("Browse Apps & Mods")).toBeEnabled();
      expect(main.querySelectorAll("[data-art]")).toHaveLength(8);
      // Store apps appear only in the separate Recommended apps section below the empty state.
      const recommended = screen.getByRole("region", { name: "Recommended apps" });
      await expect.element(recommended).toBeVisible();
      for (const get of screen.getByRole("button", { name: /^Get / }).elements())
        expect(recommended.element().contains(get)).toBe(true);
      expect(empty.element().compareDocumentPosition(recommended.element())).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
      expect(main.scrollWidth).toBeLessThanOrEqual(main.clientWidth + 1);
      await page.screenshot({
        element: main,
        path: `test-results/my-apps-${width}-${theme}.png`,
      });
    }
  }
  const search = screen.getByRole("searchbox");
  const suggestions = screen.getByRole("region", { name: "In Apps & Mods" });
  for (const width of [360, 1160]) {
    await page.viewport(width, 760);
    for (const theme of ["light", "dark"] as const) {
      applyThemeColorPreview(getDefaultThemeColors(theme), theme, undefined);
      await search.fill("t3 cod");
      await expect
        .element(suggestions.getByRole("button", { name: "Get T3 Code", exact: true }))
        .toBeVisible();
      expect(main.scrollWidth).toBeLessThanOrEqual(main.clientWidth + 1);
      await page.screenshot({ element: main, path: `test-results/search-${width}-${theme}.png` });
    }
  }
  await suggestions.getByRole("button", { name: /^T3 Code / }).click();
  await screen.getByRole("button", { name: "Back", exact: true }).click();
  await expect.element(search).toHaveValue("t3 cod");
  await search.fill("qzzxyqzzxy");
  await expect.element(screen.getByText("No matches in My Apps")).toBeVisible();
  expect(suggestions.query()).toBeNull();
  await page.screenshot({ element: main, path: "test-results/search-no-matches.png" });
  await button("Clear search").click();
  await expect.element(empty).toBeVisible();
  for (const query of ["Mail", "FigCraft", "photoshop", "excalidrw", "compress png"]) {
    await search.fill(query);
    await expect.element(screen.getByText("No matches in My Apps")).toBeVisible();
    expect(empty.query()).toBeNull();
    expect(button("Browse Apps & Mods").query()).toBeNull();
    expect(screen.getByRole("region", { name: "Recommended apps" }).query()).toBeNull();
  }
  await search.fill("");
  await expect.element(empty).toBeVisible();
});

it("restores a private app through Get only after consent and keeps the local tile on sign-out", async () => {
  const app = editors.find((a) => a.id === "figcraft")!;
  const item = {
    app: app.id,
    digest: "a".repeat(64),
    revision: "638a2a25-200d-4601-87aa-2283eae80e49",
    updatedAt: "2026-12-21T12:00:00Z",
  };
  let owner = "b".repeat(64);
  const saved = {
    ...item,
    digest: "c".repeat(64),
    revision: "738a2a25-200d-4601-87aa-2283eae80e49",
  };
  let head = item;
  const original = vi.mocked(source).getMockImplementation()!;
  const calls: string[] = [];
  vi.mocked(environments.readPrimaryEnvironmentId).mockReturnValue(EnvironmentId.make("local"));
  vi.mocked(source).mockImplementation(async (request) => {
    const op = request.personal;
    if (!op) return original(request);
    calls.push(op.operation);
    if (op.operation === "list")
      return { personal: { status: "library", library: { owner, items: [head], removed: [] } } };
    if (op.operation === "inspect")
      return { personal: { status: "local", digest: "c".repeat(64), customized: false } };
    if (op.operation === "save") {
      expect(op).toMatchObject({
        app: app.id,
        expected: item.revision,
        owner,
        mods: ["agent-mentions"],
      });
      head = saved;
      return { personal: { status: "saved", item: saved } };
    }
    expect(op).toMatchObject({ operation: "restore", app: app.id, expected: item.revision, owner });
    return { personal: { status: "restored", item, mods: ["agent-mentions"] } };
  });
  localList.mockResolvedValue({ apps: [] });
  ensure.mockResolvedValue({
    url: "t3code://figcraft.artcraft.invalid/",
    version: app.web!.version,
    checkedAt: 1000,
  });
  selectLauncherPage("home");
  await page.viewport(1100, 720);
  const stop = watchPersonalLibrary();
  onTestFinished(async () => {
    stop();
    vi.mocked(source).mockImplementation(original);
    vi.mocked(environments.readPrimaryEnvironmentId).mockRestore();
    await closeEditor(app.id);
    if (activeEditor() !== app.id) await removeEditor(app);
  });
  await using screen = await render(view());
  const restore = screen.getByRole("button", {
    name: "Restore FigCraft from your account",
    exact: true,
  });
  await expect.element(restore).toBeVisible();
  await page.screenshot({
    element: screen.getByRole("main").element(),
    path: "test-results/personal-app.png",
  });
  vi.mocked(confirmDesktopAction).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await restore.click();
  await expect.poll(() => calls.filter((op) => op === "inspect").length).toBe(1);
  expect(calls).not.toContain("restore");
  await restore.click();
  await expect.poll(activeEditor).toBe(app.id);
  expect(calls.filter((op) => op === "restore")).toHaveLength(1);
  // A saved edit follows the restored version. A second writer or a new account breaks that link.
  window.dispatchEvent(new Event("launcher-source-updated"));
  await expect.poll(() => calls.filter((op) => op === "save").length, { timeout: 4000 }).toBe(1);
  for (const change of [
    () => {
      head = item;
    },
    () => {
      head = saved;
      owner = "d".repeat(64);
    },
  ]) {
    change();
    const start = calls.length;
    window.dispatchEvent(new Event("online"));
    await expect.poll(() => calls.length, { timeout: 4000 }).toBeGreaterThan(start);
    expect(calls.slice(start)).toEqual(["list"]);
  }
  await act(() => {
    stop();
    closeEditor(app.id);
    selectLauncherPage("home");
  });
  await expect.element(screen.getByRole("button", { name: "FigCraft", exact: true })).toBeVisible();
  await expect.element(restore).not.toBeInTheDocument();
});

it("returns from Get with just the acquired app in My Apps and Installed", async () => {
  localList.mockResolvedValue({ apps: [] });
  selectLauncherPage("home");
  await page.viewport(1160, 760);
  onTestFinished(() => refreshTheme());
  applyThemeColorPreview(getDefaultThemeColors("dark"), "dark", undefined);
  await using screen = await render(view());
  await loadStoreFont();
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  const empty = screen.getByRole("heading", { name: "Add your first app to My Apps" });
  const search = screen.getByRole("searchbox");
  const suggestions = screen.getByRole("region", { name: "In Apps & Mods" });
  const main = screen.getByRole("main").element();
  await expect.element(empty).toBeVisible();
  await button("Browse Apps & Mods").click();
  await expect
    .element(screen.getByRole("tab", { name: "Discover" }))
    .toHaveAttribute("aria-selected", "true");
  const app = editors.find((item) => item.id === "figcraft")!;
  ensure.mockResolvedValue({
    url: "t3code://figcraft.artcraft.invalid/",
    version: app.web!.version,
    checkedAt: 1000,
  });
  try {
    await button("Get FigCraft").first().click();
    await expect.poll(activeEditor).toBe(app.id);
    await act(() => {
      closeEditor(app.id);
      selectLauncherPage("home");
    });
    await expect.element(button("FigCraft")).toBeVisible();
    expect(button("Agent-Native Mail").query()).toBeNull();
    expect(screen.getByRole("region", { name: "Featured" }).query()).toBeNull();
    await page.screenshot({
      element: screen.getByRole("main").element(),
      path: "test-results/my-apps-after-get.png",
    });
    await search.fill("craft");
    await expect.element(button("Open FigCraft")).toBeVisible();
    await expect.element(suggestions.getByText("PhotoCraft", { exact: true })).toBeVisible();
    expect(suggestions.getByText("FigCraft", { exact: true }).query()).toBeNull();
    await page.screenshot({ element: main, path: "test-results/search-mixed.png" });
    await search.fill("");
    await act(() => selectLauncherPage("store"));
    await screen.getByRole("tab", { name: "Installed" }).click();
    expect(screen.getByRole("heading", { name: "Apps", exact: true }).query()).toBeNull();
    await expect
      .element(
        screen
          .getByRole("region", { name: "Apps", exact: true })
          .getByRole("button", { name: "Open FigCraft" }),
      )
      .toBeVisible();
    expect(button("Open PhotoCraft").query()).toBeNull();
    await act(() => selectLauncherPage("home"));
  } finally {
    await act(() => removeEditor(app));
  }
  await expect.element(empty).toBeVisible();
});

it("shows local projects without treating pins or recent opens as installs", async () => {
  localList.mockResolvedValue({
    apps: [
      { id: "agent-native-desktop", name: "Host" },
      { id: "same-name", name: "Agent-Native" },
      { id: "project", name: "My project", draft: true },
      { id: "repo", name: "Imported repo" },
    ],
  });
  selectLauncherPage("home");
  await using screen = await render(view());
  const tile = screen.getByRole("button", { name: "Agent-Native Mail", exact: true });
  await expect.element(screen.getByRole("button", { name: "My project" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Imported repo" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Host", exact: true }).query()).toBeNull();
  await expect
    .element(screen.getByRole("button", { name: "Agent-Native", exact: true }))
    .toBeVisible();
  expect(tile.query()).toBeNull();
  await act(() => togglePinnedApp(mail));
  try {
    await act(() => recordLaunch(mail));
    expect(tile.query()).toBeNull();
  } finally {
    await act(() => togglePinnedApp(mail));
  }
  expect(tile.query()).toBeNull();
});

it("opens a saved Desktop project from its shortcut ID only after it is saved", async () => {
  const id = "app-" + "b".repeat(24);
  const item = { id, name: "Planner" };
  localList.mockResolvedValue({ apps: [{ ...item, draft: true }] });
  expect((await acquireById(id, "open")).status).toBe("unavailable");
  localList.mockResolvedValue({ apps: [item] });
  expect((await acquireById(id, "open")).status).toBe("opened");
  expect(activeEditor()).toBe("local:" + id);
  closeEditor("local:" + id);
});

const context = {
  threadId: "fixture",
  threadKey: "local:fixture",
  current: () => true,
  installReviewed: vi.fn(),
};

it("opens CLI copies by registry ID and refreshes their installed mods on focus", async () => {
  const id = "cli-" + "a".repeat(64);
  const app = { id, name: "Canvas", cliMods: [{ id: "grid", name: "Snap to grid" }] };
  localList.mockResolvedValue({ apps: [app] });
  selectLauncherPage("home");
  await using screen = await render(view());
  const tile = screen.getByRole("button", { name: "Canvas (an-mod)", exact: true });
  await expect.element(tile).toBeVisible();
  await loadStoreFont();
  onTestFinished(() => refreshTheme());
  async function capture(view: string) {
    for (const width of [360, 1160]) {
      await page.viewport(width, 760);
      for (const theme of ["light", "dark"] as const) {
        applyThemeColorPreview(getDefaultThemeColors(theme), theme, undefined);
        const main = screen.getByRole("main").element();
        expect(main.scrollWidth).toBeLessThanOrEqual(main.clientWidth + 1);
        await page.screenshot({
          element: main,
          path: "test-results/an-mod-" + view + "-" + width + "-" + theme + ".png",
        });
      }
    }
  }
  await capture("home");
  const thread = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("fixture") };
  const open = (key: string) => acquireFromChat(thread, key, "open", () => true);
  expect(await open("an-mod")).toMatchObject({
    status: "choose",
    choices: [{ id, name: "Canvas (an-mod)" }],
  });
  expect((await open("cli-" + "b".repeat(64))).status).toBe("unavailable");
  expect((await acquireById(id, "get")).status).toBe("unavailable");
  expect((await acquireById(id, "pin_to_dock")).status).toBe("unavailable");
  expect(source).not.toHaveBeenCalledWith({ action: "cliOpen", id });
  const visible = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
  expect((await acquireFromChat(thread, id, "open", visible)).status).toBe("unavailable");
  expect(cliAction).not.toHaveBeenCalled();
  cliAction
    .mockResolvedValue({ opened: true })
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce({ opened: false });
  expect((await open(id)).status).toBe("failed");
  expect((await open(id)).status).toBe("declined");
  expect((await open(id)).status).toBe("opened");
  await tile.click();
  expect(vi.mocked(source).mock.calls.filter(([request]) => request.action === "cliOpen")).toEqual(
    Array.from({ length: 4 }, () => [{ action: "cliOpen", id }]),
  );
  expect(activeEditor()).toBeNull();
  await act(() => selectLauncherPage("store"));
  await screen.getByRole("tab", { name: "Installed" }).click();
  await expect.element(screen.getByText("Snap to grid")).toBeVisible();
  await capture("installed");
  const mods = () => appControl({ action: "listMods", app: id }, context);
  expect(await mods()).toMatchObject({ status: "ok", mods: [{ id: "grid", installed: true }] });
  const manage = screen.getByRole("button", { name: "Manage Snap to grid" });
  await manage.click();
  cliAction.mockResolvedValueOnce({ applied: false });
  await page.getByRole("menuitem", { name: "Uninstall mod" }).click();
  expect(source).toHaveBeenCalledWith({ action: "cliRemoveMod", id, ids: ["grid"] });
  await expect.element(manage).toBeEnabled();
  cliAction.mockImplementationOnce(() => {
    localList.mockResolvedValue({ apps: [{ ...app, cliMods: [] }] });
    return { applied: true };
  });
  expect((await appControl({ action: "removeMod", app: id, mods: ["grid"] }, context)).status).toBe(
    "ok",
  );
  await expect.element(manage).not.toBeInTheDocument();
  localList.mockResolvedValue({ apps: [app] });
  await act(() => {
    window.dispatchEvent(new Event("focus"));
  });
  await expect.element(manage).toBeVisible();
  localList.mockResolvedValue({ apps: [{ ...app, cliMods: [] }] });
  await act(() => {
    window.dispatchEvent(new Event("focus"));
  });
  await expect.element(screen.getByText("Snap to grid")).not.toBeInTheDocument();
  await act(() => selectLauncherPage("home"));
});

it("registers Get before opening, even if the first open fails, and only for that profile", async () => {
  localList.mockResolvedValue({ apps: [] });
  const open = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const other = {
    ...mail,
    workspaceId: "second",
    profileId: "second-mail",
    displayName: "Other Mail",
  };
  selectLauncherPage("home");
  await using screen = await render(view(open, [...entries, other]));
  const tile = screen.getByRole("button", { name: "Agent-Native Mail", exact: true });
  onTestFinished(() => {
    setWorkspaceInstalled(mail, false);
  });
  for (const action of ["Get", "Open"]) {
    await act(() => selectLauncherPage("store"));
    await screen
      .getByRole("button", { name: action + " Agent-Native Mail", exact: true })
      .first()
      .click();
    expect(open).toHaveBeenLastCalledWith(mail);
    await act(() => selectLauncherPage("home"));
    await expect.element(tile).toBeVisible();
    expect(screen.getByRole("button", { name: /Other Mail/ }).query()).toBeNull();
  }

  const app = editors.find((item) => item.id === "figcraft")!;
  ensure.mockResolvedValue({
    url: "t3code://figcraft.artcraft.invalid/",
    version: app.web!.version,
    checkedAt: 1000,
  });
  try {
    await act(() => acquire(app, "get"));
    await act(() => closeEditor(app.id));
    await expect
      .element(screen.getByRole("button", { name: "FigCraft", exact: true }))
      .toBeVisible();
    await expect.element(tile).toBeVisible();
  } finally {
    await act(() => removeEditor(app));
  }
  await act(() => selectLauncherPage("home"));
  await expect.element(tile).toBeVisible();
  expect(screen.getByRole("button", { name: "FigCraft", exact: true }).query()).toBeNull();
});

it("retries the editing chat for the same new app after the launcher remounts", async () => {
  localList.mockResolvedValue({ apps: [] });
  create.mockResolvedValue({ id: "app-one", workspace: "/projects/app-one/workspace" });
  chat.mockRejectedValueOnce(new Error("Disconnected")).mockResolvedValueOnce("draft-one");
  selectLauncherPage("home");
  {
    await using screen = await render(view());
    await screen.getByRole("button", { name: "Create new app" }).click();
    await expect.element(screen.getByRole("alert")).toHaveTextContent("Could not open the chat.");
  }
  await using screen = await render(view());
  await screen.getByRole("button", { name: "Retry" }).click();
  await vi.waitFor(() => expect(activeEditor()).toBe("local:app-one"));
  closeEditor("local:app-one");
  expect(create).toHaveBeenCalledTimes(1);
  expect(chat.mock.calls.map(([workspace]) => workspace)).toEqual([
    "/projects/app-one/workspace",
    "/projects/app-one/workspace",
  ]);
});

it("uses Ghostty's saved Toggle tabs choice in Installed and chat", async () => {
  let enabled = true;
  native.mockImplementation((next?: boolean) => {
    enabled = next ?? enabled;
    return {
      nativeExternal: {
        id: "ghostty",
        installed: true,
        mods: [{ id: "toggle-tabs", name: "Toggle tabs", summary: "Switch tabs", enabled }],
      },
    };
  });
  localList.mockResolvedValue({ apps: [] });
  rememberNativeInstall("ghostty", "1");
  selectLauncherPage("store");
  await using screen = await render(view());
  await screen.getByRole("tab", { name: "Installed" }).click();
  const row = screen.getByRole("button", { name: "Manage Toggle tabs" });
  await expect.element(row).toBeVisible();
  const mods = () => appControl({ action: "listMods", app: "ghostty" }, context);
  expect((await mods()).mods).toContainEqual(
    expect.objectContaining({ id: "toggle-tabs", installed: true }),
  );
  await row.click();
  await page.getByRole("menuitem", { name: "Uninstall mod" }).click();
  await expect.element(row).not.toBeInTheDocument();
  expect((await mods()).mods).toContainEqual(
    expect.objectContaining({ id: "toggle-tabs", installed: false }),
  );
  enabled = true;
  await act(() => {
    window.dispatchEvent(new Event("focus"));
  });
  await expect.element(row).toBeVisible();
  expect(
    (await appControl({ action: "removeMod", app: "ghostty", mods: ["toggle-tabs"] }, context))
      .status,
  ).toBe("ok");
  await expect.element(row).not.toBeInTheDocument();
  await act(() => selectLauncherPage("home"));
});

it("reports the same Store mod titles to chat and Installed", async () => {
  const rows = [
    { appId: "excalidraw", name: "Excalidraw", key: "excalidraw-code", title: "Code window" },
    { appId: "figcraft", name: "FigCraft", key: "figcraft-classic", title: "Classic UI" },
  ] as const;
  const saved = rows.map(({ appId, name, key }) => ({
    appId,
    name,
    id: appId + ":" + sourcePackages[key].patchId,
    installed: true,
    description: "",
    phase: "idle",
    canUndo: false,
  }));
  reviewed.mockReturnValue(saved);
  onTestFinished(() => {
    reviewed.mockReturnValue([]);
  });
  for (const { appId, title } of rows) {
    const result = await appControl({ action: "listMods", app: appId }, context);
    expect(result.mods).toContainEqual(expect.objectContaining({ title, installed: true }));
  }
  selectLauncherPage("store");
  await using screen = await render(view());
  await screen.getByRole("tab", { name: "Installed" }).click();
  for (const { title } of rows)
    await expect.element(screen.getByText(title, { exact: true })).toBeVisible();
  await act(() => selectLauncherPage("home"));
});

it("opens Discover from Recommended apps without restoring a previous Store search", async () => {
  localList.mockResolvedValue({ apps: [] });
  selectLauncherPage("home");
  await using screen = await render(view());
  const viewAll = screen
    .getByRole("region", { name: "Recommended apps" })
    .getByRole("button", { name: "See all" });
  const discover = screen.getByRole("tab", { name: "Discover" });
  await viewAll.click();
  await expect.element(discover).toHaveAttribute("aria-selected", "true");
  await screen.getByRole("tab", { name: "Apps", exact: true }).click();
  await screen.getByRole("searchbox").fill("photocraft");
  await act(() => selectLauncherPage("home"));
  await viewAll.click();
  await expect.element(discover).toHaveAttribute("aria-selected", "true");
  await expect.element(screen.getByRole("searchbox")).toHaveValue("");
});
