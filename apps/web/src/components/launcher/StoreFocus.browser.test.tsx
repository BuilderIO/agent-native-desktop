import "../../../test/storeAgent";
import "~/index.css";
import { createRef, useImperativeHandle } from "react";
import { useStarterModInstaller } from "../mods/useStarterModInstaller";
import {
  DESKTOP_ORIGIN_ALLOWLIST,
  DESKTOP_WORKSPACES,
  DISPATCH_STARTER_SETUP_IDS,
  LABS_ORIGIN,
  resolveWorkspaceApps,
} from "@agent-native/shell";
import { GTProvider } from "gt-react";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { setWorkspaceInstalled } from "./library";
import { page, userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { TooltipProvider } from "../ui/tooltip";
import { LauncherHome } from "./LauncherHome";
import { StoreMods } from "./StoreMods";

const { read, apply, onGuest, persist } = vi.hoisted(() => ({
  read: vi.fn(),
  persist: vi.fn(),
  apply: vi.fn(),
  onGuest: vi.fn(),
}));
vi.mock("@agent-native/shell", async (original) => ({
  ...(await original<typeof import("@agent-native/shell")>()),
  onWorkspaceAppGuestReady: onGuest,
  readWorkspaceStarterSetups: read,
  applyWorkspaceStarterSetups: apply,
}));
vi.mock("../../env", async (original) => ({
  ...(await original<typeof import("../../env")>()),
  isElectron: true,
}));
vi.mock("../../state/session", async (original) => ({
  ...(await original<typeof import("../../state/session")>()),
  useEnvironmentScope: () => true,
}));
vi.mock("../../state/environments", async (original) => ({
  ...(await original<typeof import("../../state/environments")>()),
  usePrimaryEnvironmentId: () => "focus-test",
  readPrimaryEnvironmentId: () => "focus-test",
}));
vi.mock("../../hooks/useSettings", async (original) => ({
  ...(await original<typeof import("../../hooks/useSettings")>()),
  usePrimarySettings: () => [],
}));
vi.mock("./sourceClient", () => ({
  subscribeToT3Update: vi.fn(),
  hasT3: true,
  hasT3Shortcut: false,
  subscribeToT3Window: vi.fn(),
  hasSource: true,
  source: vi.fn(async ({ action }) =>
    action === "catalog"
      ? {
          base: "0".repeat(40),
          mods: [{ name: "Installed T3 mod", instructions: "Example", patch: "example" }],
          editorPatches: ["figcraft", "photocraft"],
          installedPatches: ["example"],
        }
      : { apps: [], reviewedStatus: { items: [], busy: false, canRetry: false } },
  ),
}));

vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => persist }));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => vi.fn() }));
vi.mock("./library", async (original) => {
  const library = await original<typeof import("./library")>();
  return {
    ...library,
    useLibrary: () => {
      const session = library.useLibrary();
      return {
        ...session,
        library: { ...session.library, installed: { t3: {}, figcraft: {}, photocraft: {} } },
      };
    },
  };
});

it("keeps catalog rows steady and disabled during focus checks, dropping them on sign-out", async () => {
  const ready = {
    status: "ready",
    overrides: { "calendar-focus-blocks": true },
    available: ["calendar-focus-blocks", "calendar-meeting-briefs", "slack-new-replies"],
  };
  onGuest.mockReturnValue(() => {});
  const held = Promise.withResolvers<typeof ready>();
  const previousSession = Promise.withResolvers<typeof ready>();
  const stale = Promise.withResolvers<typeof ready>();
  read
    .mockResolvedValueOnce(ready)
    .mockReturnValueOnce(held.promise)
    .mockReturnValueOnce(stale.promise)
    .mockReturnValueOnce(previousSession.promise)
    .mockResolvedValueOnce({ status: "sign-in-required" });
  await page.viewport(1000, 700);
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <StoreMods query="" onManage={vi.fn()} />
    </GTProvider>,
  );
  const pause = screen.getByRole("button", { name: "Manage Focus Blocks" });
  await expect.element(pause).toBeEnabled();
  const row = screen.getByRole("button", { name: "Priority Inbox", exact: true });
  const top = row.element().getBoundingClientRect().top;
  const focus = () =>
    act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
  await focus();
  await focus();
  expect(read).toHaveBeenCalledTimes(2);
  expect(row.element().getBoundingClientRect().top).toBe(top);
  await expect.element(pause).toBeDisabled();
  await act(async () => held.resolve(ready));
  await expect.element(pause).toBeEnabled();
  expect(row.element().getBoundingClientRect().top).toBe(top);
  await focus();
  const guestReady = () =>
    act(async () => {
      onGuest.mock.calls.at(-1)![0]({ url: LABS_ORIGIN + "/dispatch" });
    });
  await guestReady();
  await expect.element(pause).not.toBeInTheDocument();
  await guestReady();
  await act(async () => previousSession.resolve(ready));
  await act(async () => stale.resolve(ready));
  await expect.element(screen.getByText("Focus Blocks")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Get Priority Inbox" })).toBeDisabled();
  expect(read).toHaveBeenCalledTimes(5);
  expect(apply).not.toHaveBeenCalled();
});

const catalog = { status: "ready", overrides: {}, available: DISPATCH_STARTER_SETUP_IDS };

it("keeps the signed-out notice in place during a returning Mods check until recovery", async () => {
  const denied = { status: "sign-in-required" };
  const held = Promise.withResolvers<typeof denied>();
  read.mockReset().mockResolvedValueOnce(denied).mockReturnValueOnce(held.promise);
  onGuest.mockReturnValue(() => {});
  const visit = () =>
    render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <StoreMods query="Priority Inbox" onManage={vi.fn()} />
        </TooltipProvider>
      </GTProvider>,
    );
  const row = page.getByRole("button", { name: "Priority Inbox", exact: true });
  let top: number;
  {
    await using first = await visit();
    await expect.element(first.getByRole("status")).toBeVisible();
    expect(first.getByRole("status").element().textContent).toContain("Sign in to the app");
    top = row.element().getBoundingClientRect().top;
  }
  await using second = await visit();
  try {
    expect(read).toHaveBeenCalledTimes(2);
    expect(row.element().getBoundingClientRect().top).toBe(top);
    await expect.element(second.getByRole("button", { name: "Retry", exact: true })).toBeDisabled();
  } finally {
    await act(async () => held.resolve(denied));
  }
  expect(row.element().getBoundingClientRect().top).toBe(top);
  read.mockResolvedValueOnce(catalog);
  const retry = page.getByRole("button", { name: "Retry", exact: true });
  await expect.element(retry).toBeEnabled();
  await act(() => window.dispatchEvent(new Event("focus")));
  await expect.element(second.getByRole("status")).not.toBeInTheDocument();
  await expect.element(second.getByRole("button", { name: "Get Priority Inbox" })).toBeEnabled();
});

it.each([
  ["Check tap zones", "design-check-tap-zones", "sign-in-required"],
  ["Copy chapters", "clips-copy-chapters", "unavailable"],
])("installs %s locally while the hosted catalog is inaccessible", async (title, id, status) => {
  const held = Promise.withResolvers<{ status: string }>();
  read.mockReset().mockReturnValue(held.promise);
  onGuest.mockReturnValue(() => {});
  apply.mockReset();
  persist
    .mockReset()
    .mockImplementation(async ({ input }) => ({ _tag: "Success", value: input.patch }));
  using _config = vi.spyOn(appAtomRegistry, "get").mockReturnValue({
    settings: { enabledStarterMods: ["mail-priority-inbox"], pausedStarterMods: [] },
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <StoreMods query={title} onManage={vi.fn()} />
      </TooltipProvider>
    </GTProvider>,
  );
  const get = screen.getByRole("button", { name: "Get " + title });
  try {
    await expect.element(get).toBeEnabled();
    if (status === "unavailable") await get.click();
  } finally {
    await act(async () => held.resolve({ status }));
  }
  await expect.element(screen.getByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  if (status === "sign-in-required") await get.click();
  await vi.waitFor(() => expect(persist).toHaveBeenCalledOnce());
  expect(persist.mock.calls[0]![0].input.patch.enabledStarterMods).toEqual([
    "mail-priority-inbox",
    id,
  ]);
  expect(apply).not.toHaveBeenCalled();
});

it("keeps an uninstall confirmed after a refresh starts when its stale reply arrives last", async () => {
  const id = "calendar-focus-blocks";
  const installed = { ...catalog, overrides: { [id]: true } };
  const stale = Promise.withResolvers<typeof installed>();
  read.mockReset().mockResolvedValue(installed);
  onGuest.mockReturnValue(() => {});
  apply.mockReset().mockResolvedValue([{ status: "applied", id, enabled: false }]);
  persist
    .mockReset()
    .mockImplementation(async ({ input }) => ({ _tag: "Success", value: input.patch }));
  using _config = vi
    .spyOn(appAtomRegistry, "get")
    .mockReturnValue({ settings: { enabledStarterMods: [id], pausedStarterMods: [] } });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <ConfirmDialogHost />
        <LauncherHome initialPage="updates" entries={[]} onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
      </TooltipProvider>
    </GTProvider>,
  );
  const manage = screen.getByRole("button", { name: "Manage Focus Blocks" });
  await manage.click();
  await page.getByRole("menuitem", { name: "Uninstall mod" }).click();
  const dialog = page.getByRole("alertdialog", { name: /Uninstall Focus Blocks/ });
  await expect.element(dialog).toBeVisible();

  const previousReads = read.mock.calls.length;
  read.mockReturnValueOnce(stale.promise);
  try {
    await act(() => window.dispatchEvent(new Event("focus")));
    expect(read).toHaveBeenCalledTimes(previousReads + 1);
    await dialog.getByRole("button", { name: "Uninstall mod", exact: true }).click();
    await expect.element(manage).not.toBeInTheDocument();
    expect(apply).toHaveBeenCalledExactlyOnceWith("focus-test", [{ id, enabled: false }]);
    expect(persist).toHaveBeenCalledExactlyOnceWith({
      environmentId: "focus-test",
      input: { patch: { enabledStarterMods: [], pausedStarterMods: [] } },
    });
  } finally {
    await act(() => stale.resolve(installed));
  }
  await expect.element(manage).not.toBeInTheDocument();
});

it("keeps the last installed mods on a failed refresh and recovers through Retry", async () => {
  const id = "calendar-focus-blocks";
  const installed = { ...catalog, overrides: { [id]: true }, available: [id] };
  read.mockReset().mockResolvedValue(installed);
  onGuest.mockReturnValue(() => {});
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <LauncherHome initialPage="updates" entries={[]} onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
      </TooltipProvider>
    </GTProvider>,
  );
  const manage = screen.getByRole("button", { name: "Manage Focus Blocks" });
  await expect.element(manage).toBeEnabled();
  read.mockResolvedValueOnce({ status: "unavailable", failure: { code: "http", httpStatus: 503 } });
  await act(() => window.dispatchEvent(new Event("focus")));
  const banner = screen
    .getByRole("alert")
    .filter({ hasText: "Could not check your installed mods." });
  await expect.element(banner).toBeVisible();
  expect(banner.element().textContent).toContain("HTTP 503");
  await expect.element(manage).toBeDisabled();
  await expect.element(screen.getByText("No mods installed yet.")).not.toBeInTheDocument();
  await banner.getByRole("button", { name: "Retry" }).click();
  await expect.element(banner).not.toBeInTheDocument();
  await expect.element(manage).toBeEnabled();
});

it.each(["browse", "installed"])(
  "opens the installed mod's actual Mail profile from the %s detail only",
  async (view) => {
    onGuest.mockReturnValue(() => {});
    read.mockResolvedValue({ ...catalog, overrides: { "mail-split-pane": true } });
    const { entries } = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST);
    const mail = entries.find((app) => app.catalogId === "mail-2")!;
    setWorkspaceInstalled(mail, true);
    onTestFinished(() => {
      setWorkspaceInstalled(mail, false);
    });
    const other = { ...mail, workspaceId: "other", profileId: "other-mail" };
    const open = vi.fn();
    await page.viewport(1000, 680);
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <div style={{ height: "100vh" }}>
            <LauncherHome
              initialPage="mods"
              entries={[other, mail]}
              onOpenApp={open}
              onOpenMods={vi.fn()}
            />
          </div>
        </TooltipProvider>
      </GTProvider>,
    );
    const button = (name: string) => screen.getByRole("button", { name, exact: true });
    if (view === "installed") {
      const filter = screen.getByRole("combobox", { name: "Filter by app" });
      await filter.click();
      await page.getByRole("option", { name: "Agent-Native Mail" }).click();
      await expect
        .element(screen.getByRole("region", { name: "Featured" }))
        .not.toBeInTheDocument();
      await button("Manage installed mods").click();
      await expect
        .element(screen.getByRole("heading", { name: "Mods", exact: true }))
        .toHaveFocus();
      await expect.element(filter).toHaveTextContent("Agent-Native Mail");
    }
    const manage = button("Manage Split Reading Pane");
    const launch = button("Open in Mail");
    await expect.element(manage).toBeEnabled();
    if (view === "browse") await expect.element(button("Get Priority Inbox")).toBeEnabled();
    else expect(button("Priority Inbox").query()).toBeNull();
    expect(launch.query()).toBeNull();
    await button("Split Reading Pane").click();
    await expect.element(launch).toBeEnabled();
    expect(launch.element().getBoundingClientRect().left).toBeGreaterThan(
      manage.element().getBoundingClientRect().right,
    );
    await page.screenshot({
      element: launch.element().closest("article")!,
      path:
        view === "browse"
          ? "test-results/open-in-mail.png"
          : "test-results/installed-open-in-mail.png",
    });
    expect(button("Back to mods").elements()).toHaveLength(1);
    await launch.click();
    expect(open).toHaveBeenCalledExactlyOnceWith(mail);
  },
);

const listing = (
  <GTProvider translations={{ en: {} }} locale="en">
    <TooltipProvider>
      <div style={{ height: "100vh" }}>
        <LauncherHome initialPage="mods" entries={[]} onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
      </div>
    </TooltipProvider>
  </GTProvider>
);
it.each([
  ["Focus Blocks", "calendar-focus-blocks", "click"],
  ["Pre-Meeting Briefs", "calendar-meeting-briefs", "keyboard"],
  ["Conflict Preview", "calendar-conflict-preview", "blocked"],
  ["Split Reading Pane", "mail-split-pane", "interrupted"],
  ["Focus Blocks", "calendar-focus-blocks", "return"],
  ["Conflict Preview", "calendar-conflict-preview", "sign-out"],
])("workspace Get for %s (%s) handles %s", async (title, id, mode) => {
  onGuest.mockReturnValue(() => {});
  read.mockResolvedValue(catalog);
  apply.mockReset();
  const held = Promise.withResolvers<unknown>();
  apply.mockReturnValueOnce(held.promise);
  persist
    .mockReset()
    .mockImplementation(async ({ input }) => ({ _tag: "Success", value: input.patch }));
  const config = vi
    .spyOn(appAtomRegistry, "get")
    .mockReturnValue({ settings: { enabledStarterMods: [], pausedStarterMods: [] } });
  try {
    await page.viewport(mode === "keyboard" ? 480 : 1060, 540);
    await using screen = await render(listing);
    const get = screen.getByRole("button", { name: "Get " + title, exact: true });
    await expect.element(get).toBeEnabled();
    const main = screen.getByRole("main").element();
    const trigger = get.element() as HTMLButtonElement;
    const row = trigger.closest("article")!;
    trigger.scrollIntoView({ block: "center" });
    const top = main.scrollTop;
    expect(top).toBeGreaterThan(0);
    if (mode === "keyboard") {
      trigger.focus({ preventScroll: true });
      await userEvent.keyboard("{Enter}");
    } else await get.click();
    await vi.waitFor(() =>
      expect(apply).toHaveBeenCalledExactlyOnceWith("focus-test", [{ id, enabled: true }]),
    );
    const progress = screen.getByRole("progressbar", { name: "Installing… " + title });
    await expect.element(progress).toBeVisible();
    expect(row.contains(progress.element())).toBe(true);
    expect(main.scrollTop).toBe(top);
    if (mode === "keyboard") await userEvent.keyboard("{Enter}");
    if (mode === "return") {
      await screen.getByRole("tab", { name: "Apps", exact: true }).click();
      await screen.getByRole("tab", { name: "Mods", exact: true }).click();
      await expect.element(progress).toBeVisible();
    }
    expect(apply).toHaveBeenCalledTimes(1);
    await act(async () => {
      held.resolve(
        mode === "blocked"
          ? [{ status: "unavailable" }]
          : mode === "sign-out"
            ? [{ status: "sign-in-required" }]
            : mode === "interrupted"
              ? []
              : [{ status: "applied", id, enabled: true }],
      );
    });
    await expect.element(progress).not.toBeInTheDocument();
    if (mode === "sign-out") {
      await expect.element(get).not.toBeInTheDocument();
      await expect
        .element(screen.getByRole("button", { name: "Get Priority Inbox" }))
        .toBeDisabled();
      expect(persist).not.toHaveBeenCalled();
      return;
    }
    if (mode === "blocked" || mode === "interrupted") {
      expect(persist).not.toHaveBeenCalled();
      const retry = screen.getByRole("button", { name: "Get " + title });
      await expect.element(retry).toBeEnabled();
      expect(main.scrollTop).toBe(top);
      apply.mockResolvedValueOnce([{ status: "applied", id, enabled: true }]);
      await retry.click();
      await vi.waitFor(() => expect(apply).toHaveBeenCalledTimes(2));
      expect(apply).toHaveBeenLastCalledWith("focus-test", [{ id, enabled: true }]);
    }
    const pause = screen.getByRole("button", { name: "Manage " + title });
    await expect.element(pause).toBeEnabled();
    expect(persist).toHaveBeenCalledTimes(1);
    if (mode !== "return") {
      expect(row.contains(pause.element())).toBe(true);
      expect(row.textContent).toContain("Manage");
      expect(main.scrollTop).toBe(top);
    }
  } finally {
    config.mockRestore();
  }
});

it("workspace Get queues distinct rows, cancels only the waiting choice and keeps the first result", async () => {
  onGuest.mockReturnValue(() => {});
  read.mockResolvedValue(catalog);
  const held = Promise.withResolvers<unknown>();
  apply
    .mockReset()
    .mockReturnValueOnce(held.promise)
    .mockResolvedValueOnce([{ status: "applied", id: "calendar-meeting-briefs", enabled: true }]);
  persist
    .mockReset()
    .mockImplementation(async ({ input }) => ({ _tag: "Success", value: input.patch }));
  const config = vi
    .spyOn(appAtomRegistry, "get")
    .mockReturnValue({ settings: { enabledStarterMods: [], pausedStarterMods: [] } });
  try {
    await page.viewport(1060, 650);
    await using screen = await render(listing);
    const button = (name: string) => screen.getByRole("button", { name, exact: true });
    await button("Get Focus Blocks").click();
    await button("Get Conflict Preview").click();
    await button("Get Pre-Meeting Briefs").click();
    await expect
      .element(screen.getByRole("progressbar", { name: "Queued Pre-Meeting Briefs" }))
      .toBeVisible();
    await button("Cancel Conflict Preview").click();
    await expect.element(button("Get Conflict Preview")).toBeEnabled();
    expect(apply).toHaveBeenCalledTimes(1);
    await act(async () =>
      held.resolve([{ status: "applied", id: "calendar-focus-blocks", enabled: true }]),
    );
    await expect.element(button("Manage Focus Blocks")).toBeEnabled();
    await expect.element(button("Manage Pre-Meeting Briefs")).toBeEnabled();
    expect(apply).toHaveBeenCalledTimes(2);
    expect(apply).toHaveBeenLastCalledWith("focus-test", [
      { id: "calendar-meeting-briefs", enabled: true },
    ]);
    expect(persist).toHaveBeenCalledTimes(2);
  } finally {
    config.mockRestore();
  }
});

it("omits shared mods for excluded apps even when the workspace offers every setup", async () => {
  onGuest.mockReturnValue(() => {});
  read.mockResolvedValue(catalog);
  const open = vi.fn();
  apply.mockReset();
  persist.mockReset();
  const config = vi
    .spyOn(appAtomRegistry, "get")
    .mockReturnValue({ settings: { enabledStarterMods: [], pausedStarterMods: [] } });
  try {
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <LauncherHome initialPage="mods" entries={[]} onOpenApp={open} onOpenMods={vi.fn()} />
        </TooltipProvider>
      </GTProvider>,
    );
    await expect.element(screen.getByRole("button", { name: "Get Focus Blocks" })).toBeEnabled();
    await expect
      .element(screen.getByRole("button", { name: "Get Assistant Mentions" }))
      .not.toBeInTheDocument();
    expect(persist).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    await expect
      .element(screen.getByText("Priority Feed", { exact: true }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByText("Reply Catch-up", { exact: true }))
      .not.toBeInTheDocument();
  } finally {
    config.mockRestore();
  }
});

it("reconciles every starter result, retries settings only and ignores an old session's reply", async () => {
  const installer = createRef<ReturnType<typeof useStarterModInstaller>>();
  function Probe() {
    const value = useStarterModInstaller({ observe: true });
    useImperativeHandle(installer, () => value);
    return null;
  }
  const first = "calendar-focus-blocks";
  const second = "calendar-meeting-briefs";
  const last = "calendar-conflict-preview";
  const applied = (id: string) => ({ id, enabled: true, status: "applied" });
  const held = Promise.withResolvers<unknown>();
  onGuest.mockReturnValue(() => {});
  read.mockReset().mockResolvedValue(catalog);
  apply
    .mockReset()
    .mockResolvedValueOnce([applied(first)])
    .mockResolvedValueOnce([{ status: "unavailable" }])
    .mockResolvedValueOnce([applied(last)])
    .mockReturnValueOnce(held.promise);
  persist
    .mockReset()
    .mockResolvedValueOnce({ _tag: "Failure" })
    .mockResolvedValueOnce({ _tag: "Failure" })
    .mockImplementation(async ({ input }) => ({ _tag: "Success", value: input.patch }));
  using _config = vi
    .spyOn(appAtomRegistry, "get")
    .mockReturnValue({ settings: { enabledStarterMods: [], pausedStarterMods: [] } });
  await using _screen = await render(<Probe />);
  await vi.waitFor(() => expect(installer.current?.resolved).toBe(true));
  expect(installer.current!.state.enabledStarterMods).toEqual([]);
  await act(async () => {
    expect(await installer.current!.apply([first, second, last])).toBe(false);
  });
  expect(installer.current!.state.enabledStarterMods).toEqual([first, last]);
  expect(persist.mock.calls.map(([request]) => request.input.patch.enabledStarterMods)).toEqual([
    [first],
    [last],
  ]);
  expect(installer.current!.activity.map(({ id, phase }) => [id, phase])).toEqual([
    [first, "failed"],
    [second, "failed"],
    [last, "failed"],
  ]);
  await act(async () => {
    expect(await installer.current!.apply([first, last])).toBe(true);
  });
  expect(apply).toHaveBeenCalledTimes(3);
  const old = installer.current!.change(second, "installed");
  await vi.waitFor(() => expect(apply).toHaveBeenCalledTimes(4));
  await act(async () => {
    onGuest.mock.calls.at(-1)![0]({ url: LABS_ORIGIN + "/dispatch" });
  });
  expect(installer.current!.state.enabledStarterMods).not.toContain(first);
  await act(async () => {
    held.resolve([applied(second)]);
    expect(await old).toBe(false);
  });
  expect(installer.current!.state.enabledStarterMods).not.toContain(second);
  expect(installer.current!.activity).toEqual([]);
  expect(persist).toHaveBeenCalledTimes(4);
});
