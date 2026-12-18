import "~/index.css";
import { workspaceAppName } from "@agent-native/shell/appNames";
import {
  DESKTOP_ORIGIN_ALLOWLIST,
  DESKTOP_WORKSPACES,
  resolveWorkspaceApps,
  type ShellAppEntry,
} from "@agent-native/shell";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { useLauncherThreads, type LauncherTabKey } from "~/launcherThreadTabs";
import { render } from "../../../test/render";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { TooltipProvider } from "../ui/tooltip";
import { AppPanePicker } from "./AppPanePicker";
import { LauncherTabs } from "./LauncherTabs";
import { editors, setPickerOpen, setWorkspaceInstalled, useLibrary } from "./library";
import { tabKey } from "./useLauncherTabOrder";

const bridge = vi.hoisted(() => ({
  selected: null as ShellAppEntry | null,
  guests: [] as ShellAppEntry[],
  source: vi.fn(),
  change: vi.fn(),
  close: vi.fn(),
  resolved: true,
}));
vi.mock("@agent-native/shell", async (original) => ({
  ...(await original<typeof import("@agent-native/shell")>()),
  useWorkspaceApp: () => bridge.selected,
  closeWorkspaceAppTab: bridge.close,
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
    activeEditor: () => editor.id,
    useLibrary() {
      const state = lib.useLibrary();
      return {
        ...state,
        active: editor.id,
        tabs: [{ app: editor, url: editor.url, version: "1" }],
        library: {
          installedProfiles: state.library.installedProfiles,
          installed: { excalidraw: {} },
          pins: [],
          recent: [],
        },
      };
    },
  };
});

const threadRef = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("chat") };
const entries = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries;
const mail = entries.find((entry) => entry.catalogId === "mail-2")!;
const editor = editors.find((app) => app.id === "excalidraw")!;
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
          <ConfirmDialogHost />
          {pickerOpen && <AppPanePicker onDismiss={() => setPickerOpen(false)} />}
          <input aria-label="Draft" defaultValue="Keep this draft" />
        </div>
      </TooltipProvider>
    </GTProvider>
  );
}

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
    if (action === "editorCheckpointRestore") {
      checkpoints[0]!.current = false;
      checkpoints[1]!.current = true;
      return { saved: true };
    }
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
  await expect.element(page.getByRole("listitem").nth(1)).toHaveAttribute("data-current", "true");
});

it("keeps both tabs in order while managing the focused app", async () => {
  bridge.selected = null;
  bridge.guests = [];
  bridge.source.mockReset().mockResolvedValue({});
  setPickerOpen(false);
  order(tabKey(mail), tabKey(editor));
  await using screen = await render(<Pane />);
  const labels = () =>
    Array.from(
      screen.container.querySelectorAll("[data-launcher-tab-target]"),
      (node) => node.textContent,
    );
  expect(labels()).toEqual([workspaceAppName(mail), editor.name]);
  await button("Drawing options").click();
  const item = (name: string) => page.getByRole("menuitem", { name, exact: true });
  await expect.element(item("Mods")).toBeVisible();
  await expect.element(item("Share")).toBeVisible();
  await item("Uninstall…").click();
  const dialog = page.getByRole("alertdialog");
  await expect.element(dialog).toBeVisible();
  expect(dialog.element().textContent).toContain("Your chats stay in Recent.");
  expect(dialog.element().textContent).toContain(
    "Projects and documents stay where you saved them.",
  );
  await button("Cancel").click();
  expect(labels()).toEqual([workspaceAppName(mail), editor.name]);
});

it("offers one vertical options menu for Mail even without a history slot", async () => {
  bridge.close.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  bridge.selected = mail;
  setWorkspaceInstalled(mail, true);
  bridge.guests = [mail];
  bridge.source.mockReset().mockResolvedValue({ macApp: { supported: true, installed: false } });
  setPickerOpen(false);
  order(tabKey(mail));
  try {
    await using _ = await render(<Pane />);
    const more = button("More");
    await expect.element(more).toBeVisible();
    expect(more.element().querySelector("svg.lucide-ellipsis-vertical")).not.toBeNull();
    await more.click();
    for (const name of ["Reload Mail", "Add Mac shortcut", /Uninstall/]) {
      await expect.element(page.getByRole("menuitem", { name })).toBeVisible();
    }
    expect(bridge.source).toHaveBeenCalledWith({
      action: "macAppStatus",
      macApp: { name: mail.displayName, url: mail.url },
    });
    const uninstall = page.getByRole("menuitem", { name: /Uninstall/ });
    const tabs = () => useLauncherThreads.getState().get(scopedThreadKey(threadRef))?.tabs;
    await uninstall.click();
    await button("Cancel").click();
    expect(bridge.close).not.toHaveBeenCalled();
    for (const attempt of [1, 2]) {
      await more.click();
      await uninstall.click();
      await button("Uninstall").click();
      expect(bridge.close).toHaveBeenCalledTimes(attempt);
      expect(bridge.close).toHaveBeenLastCalledWith(mail);
      if (attempt === 1) expect(tabs()).toContain(tabKey(mail));
    }
    await expect.poll(tabs).not.toContain(tabKey(mail));
    await more.click();
    await expect.element(uninstall).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
  } finally {
    setWorkspaceInstalled(mail, false);
    bridge.selected = null;
    bridge.guests = [];
  }
});
