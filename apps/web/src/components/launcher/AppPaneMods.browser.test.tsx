import "~/index.css";
import {
  DESKTOP_ORIGIN_ALLOWLIST,
  DESKTOP_WORKSPACES,
  resolveWorkspaceApps,
  type ShellAppEntry,
} from "@agent-native/shell";
import { editorSourceById } from "@agent-native/shell/editorSources";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { useLauncherThreads, type LauncherTabKey } from "~/launcherThreadTabs";
import { act, render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { AppPanePicker } from "./AppPanePicker";
import { LauncherTabs } from "./LauncherTabs";
import { editors, setPickerOpen, t3App, useLibrary } from "./library";
import { tabKey } from "./useLauncherTabOrder";

const bridge = vi.hoisted(() => ({
  app: undefined as { readonly id: string } | undefined,
  selected: null as ShellAppEntry | null,
  guests: [] as ShellAppEntry[],
  source: vi.fn(),
  change: vi.fn(),
  resolved: true,
}));
vi.mock("@agent-native/shell", async (original) => ({
  ...(await original<typeof import("@agent-native/shell")>()),
  useWorkspaceApp: () => bridge.selected,
  useWorkspaceAppMode: () => "panel",
  useWorkspaceAppCache: () => bridge.guests.map((entry) => ({ entry, lastUsed: 1 })),
  useWorkspaceAppEntries: () => entries,
  useInstalledWorkspaceAppEntries: () => [mail],
}));
vi.mock("./sourceClient", async (original) => ({
  ...(await original<typeof import("./sourceClient")>()),
  hasSource: true,
  hasT3Shortcut: true,
  source: bridge.source,
}));
vi.mock("./modJobGateway", () => ({
  resumeModJobs: vi.fn(),
  modJobGateway: { createThread: async () => null },
}));
vi.mock("../mods/useStarterModInstaller", () => ({
  useStarterModInstaller: () => ({
    state: {
      enabledStarterMods: ["mail-priority-inbox"],
      pausedStarterMods: ["mail-compose-dock"],
    },
    ready: true,
    resolved: bridge.resolved,
    available: [],
    change: bridge.change,
    queueInstall: (id: string) => bridge.change(id, "installed"),
  }),
}));
vi.mock("~/hooks/useThreadRouteTarget", () => ({
  useThreadRouteTarget: () => ({ kind: "server", threadRef }),
}));
vi.mock("~/lib/appLauncher", async (original) => ({
  ...(await original<typeof import("~/lib/appLauncher")>()),
  useLauncherPreview: () => true,
}));
vi.mock("./sideTools", async (original) => ({
  ...(await original<typeof import("./sideTools")>()),
  useOfferedSideTools: () => ["browser", "terminal"],
}));
vi.mock("./library", async (original) => {
  const lib = await original<typeof import("./library")>();
  return {
    ...lib,
    activeEditor: () => (bridge.app ?? editor).id,
    useLibrary() {
      const state = lib.useLibrary();
      const app = (bridge.app as typeof editor | undefined) ?? editor;
      return {
        ...state,
        active: app.id,
        tabs: [{ app, url: app.url, version: "1" }],
        library: { installed: { [app.id]: {} }, pins: [], recent: [] },
      };
    },
  };
});

const threadRef = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("chat") };
const entries = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries;
const mail = entries.find((entry) => entry.catalogId === "mail-2")!;
const connected = {
  ...mail,
  workspaceId: "connected",
  url: "https://other.example.invalid/mail-2",
};
const browser = {
  ...mail,
  appId: "browser",
  displayName: "Browser",
  catalogId: "browser",
  url: "https://browser.example.invalid",
};
const editor = editors.find((app) => app.id === "excalidraw")!;
const id = editor.id + ":" + editorSourceById(editor.id)!.reviewedPatchSha256;
const button = (name: string) => page.getByRole("button", { name, exact: true });

function order(...tabs: LauncherTabKey[]) {
  const active = tabKey(bridge.selected ?? editor);
  useLauncherThreads.setState(
    new Map([[scopedThreadKey(threadRef), { tabs, active, chat: true }]]),
    true,
  );
}
function Pane() {
  const { pickerOpen } = useLibrary();
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <div className="flex h-screen flex-col bg-background text-foreground">
          <LauncherTabs />
          {pickerOpen && <AppPanePicker onDismiss={() => setPickerOpen(false)} />}
          <input aria-label="Draft" defaultValue="Keep this draft" />
        </div>
      </TooltipProvider>
    </GTProvider>
  );
}

it("uses the last rendered tab even when Mail is active and installs only the reviewed editor patch", async () => {
  bridge.selected = mail;
  bridge.guests = [mail];
  let installed = false;
  bridge.source.mockImplementation(async ({ action }) => {
    if (action === "localList") return { apps: [] };
    if (action === "reviewedInstall") installed = true;
    return {
      reviewedStatus: {
        busy: false,
        canRetry: false,
        items: [
          {
            id,
            appId: editor.id,
            name: "Code",
            description: "Example",
            installed,
            canUndo: installed,
            phase: installed ? "installed" : "idle",
          },
          {
            id: "unavailable",
            appId: editor.id,
            name: "Unavailable",
            disabledReason: "Unsupported",
          },
          { id: "other", appId: "figcraft", name: "Other app" },
        ],
      },
    };
  });
  setPickerOpen(false);
  order(tabKey(mail), tabKey(editor));
  await using screen = await render(<Pane />);
  await screen.getByRole("textbox").fill("Draft for Mail");
  await button("New tab").click();
  const mod = button("Code window");
  await expect.element(mod).toBeVisible();
  expect(
    [...screen.container.querySelectorAll("[data-launcher-tab-target]")].map(
      (tab) => tab.textContent,
    ),
  ).toEqual(["Agent Native Mail", "Excalidraw"]);
  expect(
    screen.getByRole("region", { name: "Mods for Excalidraw" }).getByRole("button").elements(),
  ).toHaveLength(2);
  const apps = screen.getByRole("list", { name: "Apps" }).element();
  const tools = screen.getByRole("list", { name: "Tools" }).element();
  expect(
    apps.compareDocumentPosition(mod.element()) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    mod.element().compareDocumentPosition(tools) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  await mod.click();
  await expect.element(button("Get Code window")).toBeEnabled();
  await userEvent.keyboard("{Escape}");
  await expect.element(mod).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await button("Get Code window").click();
  expect(bridge.source).toHaveBeenCalledWith({ action: "reviewedInstall", ids: [id] });
  await expect.element(page.getByText("Installed", { exact: true })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(mod).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("list", { name: "Apps" }).getByRole("button").first())
    .toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(button("New tab")).toHaveFocus();
  await expect.element(screen.getByRole("textbox")).toHaveValue("Draft for Mail");
});

it("updates an open editor picker on reorder and never skips a tool to recommend an earlier app", async () => {
  bridge.selected = null;
  // Mail is a restored background tab. It is installed but has no mounted guest.
  bridge.guests = [browser, connected];
  setPickerOpen(false);
  order(tabKey(editor), tabKey(mail));
  await using screen = await render(<Pane />);
  await button("New tab").click();
  const mods = screen.getByRole("region", { name: "Mods for Mail" });
  await expect.element(mods.getByRole("button")).toHaveLength(2);
  await button("Split Reading Pane").click();
  const detail = page.getByRole("article", { name: "Split Reading Pane" });
  await expect.element(detail.getByText("Requested permissions")).toBeVisible();
  await detail.getByRole("button", { name: "Get Split Reading Pane", exact: true }).click();
  expect(bridge.change).toHaveBeenCalledExactlyOnceWith("mail-split-pane", "installed");
  await act(() => order(tabKey(editor), tabKey(mail), tabKey(browser)));
  await expect.element(detail).not.toBeInTheDocument();
  await expect.element(mods).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("list", { name: "Apps" }).getByRole("button").first())
    .toHaveFocus();
  await expect.element(screen.getByRole("list", { name: "Tools" })).toBeVisible();
  // A connected guest can have the same app name and catalog id as the built-in app.
  await act(() => order(tabKey(editor), tabKey(mail), tabKey(connected)));
  const tabs = screen.getByRole("navigation", { name: "Open apps" });
  for (const name of ["Agent Native Mail", "Mail"]) {
    const tab = tabs.getByRole("button", { name, exact: true });
    await expect.element(tab).toHaveTextContent(name);
    expect(tab.element().querySelectorAll("[data-app-icon]")).toHaveLength(1);
  }
  await expect.element(mods).not.toBeInTheDocument();
  bridge.resolved = false;
  await act(() => order(tabKey(browser), tabKey(editor), tabKey(mail)));
  await expect.element(mods).not.toBeInTheDocument();
  bridge.resolved = true;
  await act(() => order(tabKey(editor), tabKey(mail)));
  await expect.element(mods).toBeVisible();
  await expect.element(button("Back to mods")).not.toBeInTheDocument();
  await button("Split Reading Pane").click();
  await userEvent.keyboard("{Escape}");
  await expect.element(button("Split Reading Pane")).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(button("New tab")).toHaveFocus();
});

it("puts T3's one ... menu after Mods, with Open Mac app once installed", async () => {
  bridge.selected = null;
  bridge.guests = [];
  bridge.app = t3App;
  bridge.source
    .mockReset()
    .mockImplementation(async ({ action }) =>
      action === "standaloneStatus" ? { enabled: true, updatePending: false } : {},
    );
  setPickerOpen(false);
  try {
    useLauncherThreads.setState(
      new Map([
        [scopedThreadKey(threadRef), { tabs: [tabKey(t3App)], active: tabKey(t3App), chat: true }],
      ]),
      true,
    );
    await using _ = await render(<Pane />);
    const mods = button("Mods");
    const more = button("Mac app options");
    await expect.element(more).toBeVisible();
    expect(page.getByRole("button", { name: "More", exact: true }).elements()).toHaveLength(0);
    expect(
      mods.element().compareDocumentPosition(more.element()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await more.click();
    await expect.element(page.getByRole("menuitem", { name: "Open Mac app" })).toBeVisible();
  } finally {
    bridge.app = undefined;
  }
});

it("puts Excalidraw's one ... menu after Mods", async () => {
  bridge.selected = null;
  bridge.guests = [];
  bridge.source.mockReset().mockImplementation(async () => ({}));
  setPickerOpen(false);
  order(tabKey(editor));
  await using _ = await render(<Pane />);
  const more = button("Drawing options");
  await expect.element(more).toBeVisible();
  expect(
    button("Mods").element().compareDocumentPosition(more.element()) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

it("switches between the original and the user's version from the ... menu without rebuilding", async () => {
  bridge.selected = null;
  bridge.guests = [];
  let viewing = false;
  bridge.source.mockReset().mockImplementation(async ({ action, enabled }) => {
    if (action === "editorViewOriginal") viewing = enabled === true;
    if (action === "editorStatus" || action === "editorViewOriginal")
      return { saved: true, canViewOriginal: true, ...(viewing ? { viewingOriginal: true } : {}) };
    return {};
  });
  setPickerOpen(false);
  order(tabKey(editor));
  await using _ = await render(<Pane />);
  const menu = button("Drawing options");
  const item = (name: string) => page.getByRole("menuitem", { name });
  for (let round = 0; round < 2; round++) {
    await menu.click();
    await item("View original").click();
    await expect.poll(() => viewing).toBe(true);
    await expect.poll(() => menu.element().querySelector("[data-original-mark]")).not.toBeNull();
    await menu.click();
    await item("Back to my version").click();
    await expect.poll(() => viewing).toBe(false);
    await expect.poll(() => menu.element().querySelector("[data-original-mark]")).toBeNull();
  }
  const actions = bridge.source.mock.calls.map(([request]) => request.action);
  expect(actions.filter((action) => action === "editorViewOriginal")).toHaveLength(4);
  // Comparing only selects an existing build: nothing is prepared, previewed, kept or rebuilt.
  for (const build of ["editorPrepare", "editorPreview", "editorSave", "editorInstall", "rebuild"])
    expect(actions).not.toContain(build);
});

it("offers no original when only one version is on this computer", async () => {
  bridge.selected = null;
  bridge.guests = [];
  bridge.source
    .mockReset()
    .mockImplementation(async ({ action }) => (action === "editorStatus" ? { saved: true } : {}));
  setPickerOpen(false);
  order(tabKey(editor));
  await using _ = await render(<Pane />);
  await button("Drawing options").click();
  await expect.element(page.getByRole("menuitem", { name: "History" })).toBeVisible();
  await expect
    .element(page.getByRole("menuitem", { name: "View original" }))
    .not.toBeInTheDocument();
});

it("opens History from the app's own ... menu and restores a version from it", async () => {
  bridge.selected = null;
  bridge.guests = [];
  const checkpoints = [
    { id: "a".repeat(40), title: "Added dark canvas", at: 1, current: true },
    { id: "original", title: "Original", current: false },
  ];
  bridge.source.mockReset().mockImplementation(async ({ action }) => {
    if (action === "editorCheckpoints") return { checkpoints, dirty: false };
    if (action === "editorCheckpointRestore") return { saved: true };
    return {};
  });
  setPickerOpen(false);
  order(tabKey(editor));
  await using _ = await render(<Pane />);
  await expect.element(button("History")).not.toBeInTheDocument();
  // Excalidraw already has a ... menu, so History joins it instead of adding a second one.
  await expect.element(button("More")).not.toBeInTheDocument();
  await button("Drawing options").click();
  await page.getByRole("menuitem", { name: "History" }).click();
  await expect.element(page.getByText("Added dark canvas")).toBeVisible();
  expect(bridge.source).toHaveBeenCalledWith({ action: "editorCheckpoints", id: editor.id });
  await userEvent.hover(page.getByRole("listitem").nth(1));
  await button("Restore").click();
  expect(bridge.source).toHaveBeenCalledWith({
    action: "editorCheckpointRestore",
    id: editor.id,
    checkpointId: "original",
  });
});
