import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import { getMessages } from "gt-react";
import type { CSSProperties } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { ToastProvider } from "../ui/toast";
import { render, stubGlobal } from "../../../test/render";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { Sidebar, SidebarProvider } from "../ui/sidebar";
import { SidebarChromeFooter } from "./SidebarChrome";
import { SidebarUpdatePill } from "./SidebarUpdatePill";
import { UpdateEverythingDialog } from "./UpdateEverythingDialog";
import type { UpdateEverythingRow } from "./updateEverything.logic";

const mocks = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    version: 0,
    isElectron: true,
    update: null as DesktopUpdateState | null,
    hasUpdates: false,
    hasRefusedServer: false,
    note: null as string | null,
    run: vi.fn(async () => undefined),
    rows: [] as ReadonlyArray<UpdateEverythingRow>,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    notify: () => {
      mocks.version += 1;
      for (const listener of listeners) listener();
    },
  };
});
vi.mock("../../state/desktopUpdate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/desktopUpdate")>()),
  useDesktopUpdateState: (await import("react")).useSyncExternalStore.bind(
    null,
    mocks.subscribe,
    () => mocks.update,
  ),
}));
vi.mock("../../env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../env")>()),
  get isElectron() {
    return mocks.isElectron;
  },
}));
vi.mock("../../state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/environments")>()),
  usePullRequestsSupported: () => true,
  useIssuesSupported: () => true,
}));
vi.mock("./useUpdateEverything", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useUpdateEverything: () => {
      useSyncExternalStore(mocks.subscribe, () => mocks.version);
      return {
        hasUpdates: mocks.hasUpdates,
        hasRefusedServer: mocks.hasRefusedServer,
        summary: "Update everything",
        version: null,
        providerCount: 0,
        rows: mocks.rows,
        machines: [],
        restarts: [],
        run: mocks.run,
        uncheckedProvidersNote: mocks.note,
      };
    },
  };
});

function nightlyUpdate(releaseNotes: DesktopUpdateState["releaseNotes"]): DesktopUpdateState {
  return {
    enabled: true,
    status: "available",
    channel: "nightly",
    currentVersion: "0.0.50-nightly.1",
    hostArch: "arm64",
    appArch: "arm64",
    runningUnderArm64Translation: false,
    availableVersion: "0.0.50-nightly.2",
    downloadedVersion: null,
    releaseNotes,
    omittedReleaseCount: 0,
    downloadPercent: null,
    checkedAt: null,
    message: null,
    errorContext: null,
    canRetry: false,
  };
}

function setup(
  update: DesktopUpdateState | null,
  {
    isElectron = true,
    hasUpdates = false,
    hasRefusedServer = false,
    rows = [],
  }: {
    isElectron?: boolean;
    hasUpdates?: boolean;
    hasRefusedServer?: boolean;
    rows?: ReadonlyArray<UpdateEverythingRow>;
  } = {},
) {
  mocks.isElectron = isElectron;
  mocks.update = update;
  mocks.note = null;
  mocks.hasUpdates = hasUpdates;
  mocks.hasRefusedServer = hasRefusedServer;
  mocks.rows = rows;
}

it("shows preparation in the same button until the install is refused", async () => {
  const state = {
    ...nightlyUpdate([]),
    status: "downloaded",
    downloadedVersion: "0.0.50-nightly.2",
  } as const;
  setup(state);
  const pending = Promise.withResolvers<void>();
  const installUpdate = vi.fn(async () => {
    await pending.promise;
    return { accepted: false, completed: false, state };
  });
  using _bridge = stubGlobal("desktopBridge", { installUpdate, onUpdateState: () => () => {} });
  await using screen = await render(
    <AppAtomRegistryProvider>
      <SidebarUpdatePill />
    </AppAtomRegistryProvider>,
  );
  const button = screen.getByRole("button");
  const original = button.element();
  const width = original.getBoundingClientRect().width;
  try {
    await userEvent.click(button);
    await expect.element(button).toHaveAccessibleName("Preparing to restart...");
    await expect.element(button).toHaveAttribute("aria-busy", "true");
    expect(button.element()).toBe(original);
    expect(original.getBoundingClientRect().width).toBe(width);
    expect(original.querySelector("svg.lucide-refresh-cw")).not.toBeNull();
    original.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(installUpdate).toHaveBeenCalledTimes(1);
  } finally {
    pending.resolve();
  }
  await expect.element(button).not.toHaveAttribute("aria-busy");
});

it("offers a retry when a manual check ran but returned an error", async () => {
  const failed = {
    ...nightlyUpdate([]),
    status: "error",
    errorContext: "check",
    canRetry: true,
    availableVersion: null,
    message: "Offline",
  } as const;
  setup(failed);
  const checkForUpdate = vi
    .fn()
    .mockResolvedValueOnce({
      checked: true,
      state: failed,
    })
    .mockResolvedValueOnce({
      checked: true,
      state: { ...failed, status: "up-to-date", errorContext: null, message: null },
    });
  using _bridge = stubGlobal("desktopBridge", { checkForUpdate });
  await using screen = await render(
    <ToastProvider>
      <SidebarUpdatePill />
    </ToastProvider>,
  );
  await userEvent.click(screen.getByRole("button"));
  await expect.element(page.getByText("Offline")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Retry" }));
  expect(checkForUpdate).toHaveBeenCalledTimes(2);
  await expect.element(page.getByText("Offline")).not.toBeInTheDocument();
});
describe("SidebarUpdatePill update everything", () => {
  // Retired in the open: these cases asserted the "Update N machines?" dialog (Cancel visible,
  // Escape closes it) that Steve asked to remove on 11/4 15:13. Its safety - no restart under a
  // running turn - now lives in the run (waitUntilNoTurnsRunning).
  it("starts the update on the first click instead of asking", async () => {
    mocks.run.mockClear();
    setup(null, { hasUpdates: true });
    mocks.note = "Could not check for provider updates: Laptop";
    await using screen = await render(<SidebarUpdatePill />);
    const button = screen.getByRole("button", { name: "Update everything" });
    await expect.element(button).toHaveAttribute("aria-description", mocks.note);
    await userEvent.hover(button);
    await expect.element(page.getByText(mocks.note)).toBeVisible();
    await userEvent.click(button);

    await vi.waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(page.getByRole("button", { name: "Cancel" }).query()).toBeNull();
  });

  it("explains a refused release without trying it again, then runs an actionable update directly", async () => {
    mocks.run.mockClear();
    setup(null, {
      isElectron: false,
      hasRefusedServer: true,
      rows: [
        {
          environmentId: null,
          label: "Remote box",
          app: null,
          skipped: "old launcher",
          providers: [],
        },
      ],
    });
    await using screen = await render(<SidebarUpdatePill />);
    await userEvent.click(screen.getByRole("button", { name: "Update available" }));
    await userEvent.click(page.getByText("1 skipped"));
    await expect.element(page.getByText("old launcher")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Update", exact: true })).toBeDisabled();
    expect(mocks.run).not.toHaveBeenCalled();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
    mocks.hasUpdates = true;
    mocks.notify();
    await userEvent.click(screen.getByRole("button", { name: "Update everything" }));
    await vi.waitFor(() => expect(mocks.run).toHaveBeenCalledOnce());
    expect(page.getByRole("alertdialog").query()).toBeNull();
  });

  it("keeps focus on the update button, since there is no dialog to return from", async () => {
    mocks.run.mockClear();
    setup(null, { hasUpdates: true });
    await using screen = await render(<SidebarUpdatePill />);
    const button = screen.getByRole("button", { name: "Update everything" });
    await userEvent.click(button);

    await vi.waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    expect(document.activeElement).toBe(button.element());
  });

  it("checks this app too when it has no update on offer", async () => {
    mocks.run.mockClear();
    const upToDate: DesktopUpdateState = {
      ...nightlyUpdate([]),
      status: "up-to-date",
      availableVersion: null,
    };
    const checkForUpdate = vi.fn(async () => ({ checked: true, state: upToDate }));
    using _bridge = stubGlobal("desktopBridge", { checkForUpdate });
    setup(upToDate, { hasUpdates: true });
    await using screen = await render(<SidebarUpdatePill />);
    await userEvent.click(screen.getByRole("button", { name: "Update everything" }));

    await vi.waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    expect(checkForUpdate).toHaveBeenCalledOnce();
  });

  it("exposes the machines as a table with each value in its column", async () => {
    const label = "DESKTOP-WORKSTATION-UPSTAIRS";
    await using _screen = await render(
      <UpdateEverythingDialog
        open
        onOpenChange={() => {}}
        version={null}
        providerCount={1}
        rows={[
          { environmentId: null, label, app: "this-app", skipped: null, providers: ["Claude"] },
        ]}
        restarts={[]}
        onConfirm={() => {}}
      />,
    );

    const table = page.getByRole("table");
    await expect.element(table.getByRole("columnheader", { name: "Machine" })).toBeVisible();
    await expect.element(table.getByRole("columnheader", { name: "Agent-Native" })).toBeVisible();
    await expect.element(table.getByRole("columnheader", { name: "Providers" })).toBeVisible();
    const row = table.getByRole("row", { name: new RegExp(label) });
    await expect.element(row.getByRole("cell", { name: label, exact: true })).toBeVisible();
    await expect.element(row.getByRole("cell", { name: "Claude", exact: true })).toBeVisible();
  });

  it("avoids an empty 0-machine table and disables Update when only skipped machines remain", async () => {
    await using _screen = await render(
      <UpdateEverythingDialog
        open
        onOpenChange={() => {}}
        version={null}
        providerCount={0}
        rows={[
          {
            environmentId: null,
            label: "Remote box",
            app: null,
            skipped: "not connected",
            providers: [],
          },
        ]}
        restarts={[]}
        onConfirm={() => {}}
      />,
    );

    await expect.element(page.getByText("Nothing to update")).toBeVisible();
    await expect.element(page.getByText("1 skipped")).toBeVisible();
    await expect.element(page.getByText("Update 0 machines?")).not.toBeInTheDocument();
    await expect.element(page.getByRole("table")).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Update", exact: true })).toBeDisabled();
  });

  it("still surfaces the update button for remote or provider updates when desktop updates are disabled", async () => {
    mocks.run.mockClear();
    const disabled: DesktopUpdateState = {
      ...nightlyUpdate([]),
      enabled: false,
      status: "disabled",
      availableVersion: null,
      message: "Automatic updates on Linux require the AppImage or the .deb package.",
    };
    const checkForUpdate = vi.fn(async () => ({ checked: false, state: disabled }));
    using _bridge = stubGlobal("desktopBridge", { checkForUpdate });
    setup(disabled, { isElectron: true, hasUpdates: true });
    await using screen = await render(<SidebarUpdatePill />);

    const button = screen.getByRole("button", { name: "Update everything" });
    await expect.element(button).toBeVisible();
    await userEvent.click(button);

    await vi.waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1));
    expect(checkForUpdate).not.toHaveBeenCalled();
  });
});

describe("SidebarUpdatePill install", () => {
  it("shows the release notes on focus and installs the selected version when idle", async () => {
    const installUpdate = vi.fn(async () => ({ accepted: true, completed: true }));
    using _bridge = stubGlobal("desktopBridge", {
      getLocalEnvironmentBootstraps: () => [],
      installUpdate,
      onUpdateState: () => () => {},
    });
    setup({
      ...nightlyUpdate([
        { version: "0.0.50-nightly.2", items: ["Faster sidebar scrolling."], totalItems: 1 },
      ]),
      status: "downloaded",
      downloadedVersion: "0.0.50-nightly.2",
    });
    await using _screen = await render(
      <>
        <SidebarUpdatePill />
        <ConfirmDialogHost />
      </>,
    );
    await getMessages();
    await userEvent.tab();
    await expect.element(page.getByText("Faster sidebar scrolling.")).toBeVisible();

    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() =>
      expect(installUpdate).toHaveBeenCalledExactlyOnceWith("0.0.50-nightly.2"),
    );
    expect(page.getByRole("alertdialog").query()).toBeNull();
  });
});

describe("SidebarChromeFooter at the narrowest sidebar", () => {
  it.each([
    ["one update button", "up-to-date", 2],
    ["the manual update notice and Update everything", "manual", 3],
  ] as const)("keeps every button inside with %s", async (_, status, count) => {
    await page.viewport(1280, 800);
    setup({ ...nightlyUpdate([]), status }, { hasUpdates: true });
    await using screen = await render(
      <SidebarProvider style={{ "--sidebar-width": "13rem" } as CSSProperties}>
        <Sidebar>
          <SidebarChromeFooter isElectron />
        </Sidebar>
      </SidebarProvider>,
    );
    const last = screen.getByRole("button", { name: "Update everything" });
    await expect.element(last).toBeVisible();
    const footer = last.element().closest('[data-sidebar="footer"]')!;
    expect(footer.querySelectorAll("button")).toHaveLength(count);
    expect(last.element().getBoundingClientRect().right).toBeLessThanOrEqual(
      footer.getBoundingClientRect().right,
    );
  });
});
