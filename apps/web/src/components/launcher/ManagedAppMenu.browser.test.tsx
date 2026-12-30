import "~/index.css";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { MenuItem } from "../ui/menu";
import { registerAdvancedActions } from "./customModAdvanced";
import { ManagedAppMenu } from "./ManagedAppMenu";
import { WindowModeMenu } from "./WindowModeMenu";
import { publishExcalidrawEditionControls } from "./excalidrawEditionControls";

const mocks = vi.hoisted(() => ({
  action: vi.fn((request: Parameters<typeof import("./backgroundAction").runBackgroundAction>[0]) =>
    request.execute(new AbortController().signal),
  ),
  running: false,
  openChat: vi.fn(async () => true),
  toast: vi.fn(),
  build: vi.fn(async (_id: string, _command: string) => ({
    building: false,
    paused: false,
    rebuildable: true,
  })),
  call: vi.fn(
    async (_request: { action: string; enabled?: boolean }) => ({}) as Record<string, unknown>,
  ),
}));
vi.mock("./backgroundAction", async (original) => ({
  ...(await original<typeof import("./backgroundAction")>()),
  useBackgroundAction: () => (mocks.running ? { running: true } : null),
  runBackgroundAction: mocks.action,
  openBackgroundAction: mocks.openChat,
}));
vi.mock("../ui/toast", () => ({ toastManager: { add: mocks.toast } }));
vi.mock("./sourceClient", () => ({
  hasT3: true,
  supportsProductionBuild: (id: string) =>
    ["t3", "figcraft", "excalidraw", "mailcraft"].includes(id),
  productionBuild: mocks.build,
  hasT3Shortcut: true,
  subscribeToT3Window: () => () => {},
  source: mocks.call,
}));

function setup(appId: string, status = { installed: false, onDesktop: false }, history = false) {
  vi.clearAllMocks();
  let paused = false;
  mocks.build.mockImplementation(async (_id, command) => {
    if (command === "pause") paused = true;
    if (command === "resume") paused = false;
    return { paused, building: false, rebuildable: true };
  });

  mocks.call.mockImplementation(async ({ action }) =>
    action === "standaloneStatus"
      ? { enabled: status.installed, updatePending: status.installed }
      : action === "desktopShortcut"
        ? { enabled: status.onDesktop }
        : {},
  );
  return render(
    <GTProvider translations={{ en: {} }} locale="en">
      <WindowModeMenu appId={appId} />
      <ManagedAppMenu
        key={appId}
        appId={appId}
        showMacActions={appId === "t3"}
        history={
          history
            ? {
                anchor: vi.fn(),
                compare: <MenuItem>View original</MenuItem>,
                item: <MenuItem>History</MenuItem>,
              }
            : null
        }
      />
    </GTProvider>,
  );
}

const item = (name: string) => page.getByRole("menuitem", { name, exact: true });

it("keeps the Mac app ... menu beside the Window layout menu and offers Install", async () => {
  await using _view = await setup("t3", { installed: false, onDesktop: false });
  await expect.element(page.getByRole("button", { name: "Window layout" })).toBeVisible();
  await page.getByRole("button", { name: "App options" }).click();
  await expect.element(item("Install T3 (Custom)")).toBeVisible();
  await expect.element(item("Update T3 (Custom)")).not.toBeInTheDocument();
  await item("Install T3 (Custom)").click();
  await vi.waitFor(() => expect(mocks.call).toHaveBeenCalledWith({ action: "standaloneInstall" }));
});

it("explains the macOS password prompt on a pending rebuild with Keychain data", async () => {
  await using _view = await setup("t3", { installed: true, onDesktop: false });
  mocks.call.mockResolvedValueOnce({
    enabled: true,
    updatePending: true,
    keychainNotice:
      "After a rebuild with mods, macOS may ask for your keychain password, usually your Mac login password. Enter it only in the macOS window.",
  });
  await trigger().click();
  await expect
    .element(item("Update T3 (Custom)"))
    .toHaveAccessibleDescription(
      /macOS may ask for your keychain password.*Enter it only in the macOS window/,
    );
});

it("offers Update T3 (Custom) and Remove desktop shortcut once installed", async () => {
  await using _view = await setup("t3", { installed: true, onDesktop: true });
  await page.getByRole("button", { name: "App options" }).click();
  await expect.element(item("Update T3 (Custom)")).toBeVisible();
  await expect.element(page.getByText("Sync your saved changes to the Mac app")).toBeVisible();
  await expect.element(item("Remove desktop shortcut")).not.toBeInTheDocument();
  await item("Advanced").click();
  await expect.element(item("Remove desktop shortcut")).toBeVisible();
  await expect.element(item("Install T3 (Custom)")).not.toBeInTheDocument();
});

const trigger = () => page.getByRole("button", { name: "App options" });
const menuClosed = () => expect.element(page.getByRole("menu")).not.toBeInTheDocument();

it("pauses automatic T3 builds, rebuilds on demand while paused, and resumes", async () => {
  await using _view = await setup("t3");
  expect(mocks.build).not.toHaveBeenCalled();
  for (const [name, command] of [
    ["Pause automatic rebuilds", "pause"],
    ["Rebuild", "rebuild"],
    ["Resume automatic rebuilds", "resume"],
  ] as const) {
    await trigger().click();
    await vi.waitFor(() => expect(mocks.build).toHaveBeenLastCalledWith("t3", "status"));
    await item("Advanced").click();
    await item(name).click();
    await menuClosed();
    await vi.waitFor(() => expect(mocks.build).toHaveBeenLastCalledWith("t3", command));
  }
});

it("retains version history in the same menu as Mac app and build actions", async () => {
  await using _view = await setup("t3", { installed: true, onDesktop: false }, true);
  await trigger().click();
  await expect.element(item("History")).toBeVisible();
  await expect.element(item("View original")).toBeVisible();
  await expect.element(item("Update T3 (Custom)")).toBeVisible();
  await expect.element(item("Advanced")).toBeVisible();
  await expect.element(item("Rebuild")).not.toBeInTheDocument();
  expect(page.getByRole("menu").elements()).toHaveLength(1);
  await userEvent.keyboard("{Escape}");
  await menuClosed();
});

it("offers one confirmed update when both T3 and the Mac copy are behind", async () => {
  const latest = vi.fn();
  const off = registerAdvancedActions("t3", [{ action: "latest", run: latest }]);
  try {
    await using _view = await setup("t3", { installed: true, onDesktop: false });
    await trigger().click();
    await expect.element(item("Update T3 (Custom)")).toBeVisible();
    await expect.element(page.getByText("Get the latest version with your mods")).toBeVisible();
    expect(page.getByRole("menuitem", { name: /Update/ }).elements()).toHaveLength(1);
    await expect.element(item("Rebuild")).not.toBeInTheDocument();
    await item("Update T3 (Custom)").click();
    expect(latest).toHaveBeenCalledOnce();
    expect(mocks.build.mock.calls).toEqual([["t3", "status"]]);
    expect(mocks.call.mock.calls.map(([request]) => request.action)).toEqual([
      "standaloneStatus",
      "desktopShortcut",
    ]);
  } finally {
    off();
  }
});

it("keeps the update chat reachable while T3 waits for the Mac app agent", async () => {
  await using _view = await setup("t3", { installed: true, onDesktop: false });
  const done = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  mocks.action.mockImplementationOnce(async (request) => {
    mocks.running = true;
    request.onThread?.({
      environmentId: EnvironmentId.make("local"),
      threadId: ThreadId.make("mac-action"),
    });
    started.resolve();
    await done.promise;
    return request.execute(new AbortController().signal);
  });
  await trigger().click();
  await item("Update T3 (Custom)").click();
  await started.promise;
  try {
    await menuClosed();
    expect(trigger().element()).toBeEnabled();
    await trigger().click();
    await expect.element(item("Updating T3 (Custom)…")).toHaveAttribute("aria-disabled", "true");
    await item("Open chat").click();
    expect(mocks.openChat).toHaveBeenCalledWith(
      { appId: "t3", action: "update", modId: "mac" },
      expect.anything(),
    );
  } finally {
    mocks.running = false;
    done.resolve();
  }
  await vi.waitFor(() =>
    expect(mocks.call).toHaveBeenCalledWith({ action: "standaloneOpen", background: true }),
  );
});

it("shows the Mac update failure returned by the background action", async () => {
  await using _view = await setup("t3", { installed: true, onDesktop: false });
  const message = "Quit T3 (Custom) before updating its Mac app.";
  mocks.action.mockResolvedValueOnce({ status: "failed", message });
  await trigger().click();
  await item("Update T3 (Custom)").click();
  await menuClosed();
  expect(mocks.toast).toHaveBeenCalledWith({
    type: "error",
    title: "Could not update the Mac app",
    description: message,
  });
});

it("distinguishes a pending Mac update from an active session waiting for idle", async () => {
  await using _view = await setup("t3");
  let blocked = false;
  mocks.call.mockImplementation(async ({ action }) =>
    action === "standaloneStatus"
      ? { enabled: true, updatePending: true, reopenBlocked: blocked }
      : { reopenBlocked: true },
  );
  await trigger().click();
  await item("Update T3 (Custom)").click();
  await menuClosed();
  await vi.waitFor(() =>
    expect(mocks.call).toHaveBeenCalledWith({ action: "standaloneOpen", background: true }),
  );
  expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ type: "info" }));
  blocked = true;
  mocks.build.mockResolvedValueOnce({ building: true, paused: false, rebuildable: true });
  await trigger().click();
  await expect.element(item("Update T3 (Custom)")).toHaveAttribute("aria-disabled", "true");
  await expect.element(page.getByText("Mac app will update when idle")).toBeVisible();
  await item("Advanced").click();
  await expect.element(item("Rebuilding…")).toHaveAttribute("aria-disabled", "true");
  await userEvent.keyboard("{Escape}");
  expect(mocks.build).not.toHaveBeenCalledWith("t3", "rebuild");
});

it("installs and opens T3 and removes only the Desktop shortcut", async () => {
  await using _view = await setup("t3");
  await trigger().click();
  await item("Install T3 (Custom)").click();
  await menuClosed();
  expect(mocks.call).toHaveBeenCalledWith({ action: "standaloneInstall" });
  mocks.call.mockResolvedValue({ enabled: true, updatePending: false });
  await trigger().click();
  await expect.element(page.getByText("Up to date")).toBeVisible();
  await item("Open T3 (Custom)").click();
  await menuClosed();
  expect(mocks.call).toHaveBeenCalledWith({ action: "standaloneOpen" });
  await trigger().click();
  await item("Advanced").click();
  await item("Remove desktop shortcut").click();
  await menuClosed();
  expect(mocks.call).toHaveBeenCalledWith({ action: "desktopShortcut", enabled: false });
});

it("restricts other managed apps to their own builds and reports rejected rebuilds", async () => {
  await using _view = await setup("figcraft");
  await page.getByRole("button", { name: "App options" }).click();
  await expect.element(item("Rebuild")).toBeVisible();
  await expect.element(page.getByRole("menuitemradio")).not.toBeInTheDocument();
  mocks.build.mockRejectedValueOnce(new Error("Not ready"));
  await item("Rebuild").click();
  await menuClosed();
  expect(mocks.build.mock.calls).toEqual([
    ["figcraft", "status"],
    ["figcraft", "rebuild"],
  ]);
  expect(mocks.call).not.toHaveBeenCalled();
  expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
});

it("never applies delayed T3 status to a different app", async () => {
  await using view = await setup("t3");
  const status = Promise.withResolvers<{
    paused: boolean;
    building: boolean;
    rebuildable: boolean;
  }>();
  mocks.build.mockReturnValueOnce(status.promise);
  await trigger().click();
  await item("Advanced").click();
  await expect.element(item("Loading…")).toBeVisible();
  await view.rerender(
    <GTProvider translations={{ en: {} }} locale="en">
      <ManagedAppMenu key="figcraft" appId="figcraft" />
    </GTProvider>,
  );
  await menuClosed();
  await page.getByRole("button", { name: "App options" }).click();
  await expect.element(item("Rebuild")).toBeVisible();
  status.resolve({ paused: true, building: true, rebuildable: true });
  await status.promise;
  await item("Pause automatic rebuilds").click();
  await menuClosed();
  expect(mocks.build).toHaveBeenLastCalledWith("figcraft", "pause");
});

it("keeps T3 layout and Mac actions usable when build status fails", async () => {
  await using _view = await setup("t3");
  mocks.build.mockRejectedValueOnce(new Error("Unavailable"));
  await trigger().click();
  await item("Advanced").click();
  await expect.element(item("Build options unavailable")).toHaveAttribute("aria-disabled", "true");
  await expect.element(page.getByRole("button", { name: "Window layout" })).toBeVisible();
  await expect.element(item("Install T3 (Custom)")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(item("Advanced")).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await menuClosed();
});

it("shares Drawing options with the local edition without adding a second button", async () => {
  publishExcalidrawEditionControls({
    onWebsite: false,
    canCopy: false,
    copying: false,
    showWebsite: vi.fn(),
    showLocal: vi.fn(),
    copy: vi.fn(),
  });
  try {
    await using _view = await setup("excalidraw", undefined, true);
    await expect.element(page.getByRole("button", { name: "App options" })).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Drawing options" }).click();
    await expect.element(item("View original")).toBeVisible();
    await expect.element(page.getByRole("menuitemradio", { name: "Local edition" })).toBeVisible();
    await item("Rebuild").click();
    await menuClosed();
    expect(mocks.build).toHaveBeenLastCalledWith("excalidraw", "rebuild");
    expect(mocks.call).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "macAppInstall" }),
    );
  } finally {
    publishExcalidrawEditionControls(null);
  }
});

it("keeps T3 build controls available without Mac shortcut support", async () => {
  const anchor = vi.fn();
  const onOpen = vi.fn();
  const history = {
    anchor,
    onOpen,
    marked: true,
    compare: <MenuItem>Back to my version</MenuItem>,
    item: <MenuItem>History</MenuItem>,
  };
  vi.clearAllMocks();
  mocks.build.mockResolvedValue({ paused: false, building: false, rebuildable: true });
  await using _view = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ManagedAppMenu appId="t3" history={history} />
    </GTProvider>,
  );
  const button = page.getByRole("button", { name: "App options" });
  await button.click();
  expect(anchor).toHaveBeenCalledWith(button.element());
  expect(onOpen).toHaveBeenCalledOnce();
  expect(button.element().querySelector("[data-original-mark]")).not.toBeNull();
  await expect.element(item("Back to my version")).toBeVisible();
  await expect.element(item("History")).toBeVisible();
  await item("Advanced").click();
  await expect.element(item("Rebuild")).toBeVisible();
  await expect.element(item("Install T3 (Custom)")).not.toBeInTheDocument();
  expect(mocks.call).not.toHaveBeenCalled();
  await userEvent.keyboard("{Escape}");
  await expect.element(item("Advanced")).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await menuClosed();
});

it("hides the build actions when the app has no saved edition to rebuild", async () => {
  await using _view = await setup("t3");
  mocks.build.mockResolvedValueOnce({ paused: false, building: false, rebuildable: false });
  await trigger().click();
  await expect.element(item("Loading…")).not.toBeInTheDocument();
  await expect.element(item("Rebuild")).not.toBeInTheDocument();
  await expect.element(item("Pause automatic rebuilds")).not.toBeInTheDocument();
  await expect.element(item("Advanced")).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await menuClosed();
});

it("starts FigCraft's menu with an item, not a separator, when there is nothing to rebuild", async () => {
  await using _view = await setup("figcraft", undefined, true);
  mocks.build.mockResolvedValueOnce({ paused: false, building: false, rebuildable: false });
  await page.getByRole("button", { name: "App options" }).click();
  await expect.element(item("View original")).toBeVisible();
  expect(item("View original").element().previousElementSibling?.getAttribute("role")).not.toBe(
    "separator",
  );
});

it("adds no extra Drawing options separators when there is nothing to rebuild", async () => {
  publishExcalidrawEditionControls({
    onWebsite: false,
    canCopy: false,
    copying: false,
    showWebsite: vi.fn(),
    showLocal: vi.fn(),
    copy: vi.fn(),
  });
  const separators = async (rebuildable: boolean) => {
    await using _view = await setup("excalidraw", undefined, true);
    mocks.build.mockResolvedValueOnce({ paused: false, building: false, rebuildable });
    await page.getByRole("button", { name: "Drawing options" }).click();
    await expect.element(item("View original")).toBeVisible();
    const count = page.getByRole("separator").elements().length;
    await userEvent.keyboard("{Escape}");
    await menuClosed();
    return count;
  };
  try {
    const withBuild = await separators(true);
    expect(await separators(false)).toBe(withBuild - 1);
  } finally {
    publishExcalidrawEditionControls(null);
  }
});

it("installs and removes a Store app as its own Mac app from the app menu", async () => {
  await using _view = await setup("excalidraw", undefined, true);
  const macApp = { name: "Excalidraw", url: "agentnative-app://open/excalidraw" };
  let installed = false;
  mocks.call.mockImplementation(async ({ action }) =>
    action === "macAppStatus" || action === "macAppInstall" || action === "macAppRemove"
      ? {
          macApp: {
            supported: true,
            installed: action === "macAppInstall" ? (installed = true) : installed,
          },
        }
      : {},
  );
  await page.getByRole("button", { name: "Drawing options" }).click();
  await item("Add Mac shortcut").click();
  await vi.waitFor(() =>
    expect(mocks.call).toHaveBeenCalledWith({ action: "macAppInstall", macApp }),
  );
  expect(mocks.call).toHaveBeenCalledWith({ action: "macAppStatus", macApp });
  await page.getByRole("button", { name: "Drawing options" }).click();
  await expect.element(item("Remove Mac shortcut")).toBeVisible();
});

it("offers no Mac app shortcut for T3, which has its own Mac app", async () => {
  await using _view = await setup("t3");
  await page.getByRole("button", { name: "App options" }).click();
  expect(mocks.call).not.toHaveBeenCalledWith(expect.objectContaining({ action: "macAppStatus" }));
});

it("reports a running MailCraft when rebuilding", async () => {
  await using _view = await setup("mailcraft");
  await page.getByRole("button", { name: "App options" }).click();
  await expect.element(item("Rebuild")).toBeVisible();
  const title = "Quit MailCraft first so it can save your work.";
  mocks.build.mockRejectedValueOnce(new Error(title));
  await item("Rebuild").click();
  await menuClosed();
  expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title }));
});

it("offers the update instead of an impossible rebuild when the source is behind", async () => {
  await using _view = await setup("figcraft");
  const state = { paused: false, building: false, rebuildable: false, updatePending: true };
  mocks.build.mockResolvedValueOnce(state);
  await trigger().click();
  await expect.element(item("Update FigCraft")).toBeVisible();
  await expect.element(item("Rebuild")).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await menuClosed();
});
