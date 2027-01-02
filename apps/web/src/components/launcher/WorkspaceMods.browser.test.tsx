import "../../../test/storeAgent";
import "~/index.css";
import {
  DESKTOP_WORKSPACES,
  DESKTOP_ORIGIN_ALLOWLIST,
  hideWorkspaceApp,
  openWorkspaceApp,
  parseDispatchCatalog,
  resolveWorkspaceApps,
  selectedWorkspaceAppKey,
  shellAppKey,
} from "@agent-native/shell";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { setWorkspaceInstalled, requestStoreDetail } from "./library";
import { act, render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { LauncherTabs } from "./LauncherTabs";
import { WorkspaceModsButton } from "./WorkspaceAppDetail";
import { LauncherHome } from "./LauncherHome";
import { changeModStatus, type ModState } from "../mods/modState";

const { installer } = vi.hoisted(() => ({ installer: vi.fn() }));
vi.mock("../mods/useStarterModInstaller", () => ({ useStarterModInstaller: installer }));
vi.mock("./sourceClient", () => ({
  subscribeToT3Update: vi.fn(),
  hasT3: false,
  hasT3Shortcut: false,
  supportsProductionBuild: () => false,
  productionBuild: vi.fn(),
  subscribeToT3Window: vi.fn(),
  hasSource: false,
  source: vi.fn(),
}));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => vi.fn() }));

const entries = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries;
const listing = (name: string) =>
  page.getByRole("button", { name: new RegExp(`^(Agent-Native )?${name}( |$)`) });
const open = vi.fn();
function store(apps = entries, initialPage: "store" | "home" = "store") {
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <LauncherHome
          initialPage={initialPage}
          entries={apps}
          onOpenApp={open}
          onOpenMods={vi.fn()}
        />
      </TooltipProvider>
    </GTProvider>
  );
}

it("lists workspace apps without a badge and opens them directly from the Store", async () => {
  installer.mockReturnValue({
    state: { enabledStarterMods: [], pausedStarterMods: [] },
    ready: true,
    resolved: false,
    error: "sign-in-required",
    change: vi.fn(),
  });
  await using screen = await render(store());
  await screen.getByRole("tab", { name: "Apps" }).click();
  await screen.getByRole("combobox", { name: "Sort by" }).click();
  await page.getByRole("option", { name: "Name", exact: true }).click();
  for (const entry of entries) {
    if (!["mail-2", "calendar-2", "clips", "design"].includes(entry.catalogId ?? "")) {
      await expect.element(listing(entry.displayName)).not.toBeInTheDocument();
      continue;
    }
    const name = entry.displayName;
    await expect.element(listing(name)).not.toHaveAccessibleDescription();
    expect(listing(name).element().textContent).toContain("Agent-Native " + name);
    expect(listing(name).element().textContent).not.toContain("Preview");
  }
  await screen.getByRole("button", { name: "Get Agent-Native Clips", exact: true }).click();
  expect(open).toHaveBeenCalledWith(entries.find((entry) => entry.catalogId === "clips"));
  await expect
    .element(screen.getByRole("tab", { name: "Apps" }))
    .toHaveAttribute("aria-selected", "true");
  open.mockClear();
  await listing("Clips").click();
  await expect
    .element(screen.getByRole("heading", { name: "About Agent-Native Clips" }))
    .toBeVisible();
  await expect.element(screen.getByText(/Clips is a screen recorder/)).toBeVisible();
  await screen.getByRole("tab", { name: "Mods" }).click();
  await expect.element(screen.getByRole("button", { name: "Get Loop selection" })).toBeEnabled();
  await expect.element(screen.getByText(/Sign in to the app/)).not.toBeInTheDocument();
  expect(open).not.toHaveBeenCalled();
});

it("filters live workspace additions before discovery, categories and search", async () => {
  const workspace = parseDispatchCatalog(
    {
      builder: true,
      apps: [
        { path: "/mail-2", name: "Mail" },
        { path: "/meeting-notes-2", name: "Meetings" },
        { path: "/decks-2", name: "Slides" },
        { path: "/forms-2", name: "Forms" },
        { path: "/future-2", name: "Future" },
      ],
    },
    true,
  )!;
  const live = resolveWorkspaceApps([workspace], DESKTOP_ORIGIN_ALLOWLIST).entries;
  expect(live).toHaveLength(5);
  const slides = live.find((app) => app.catalogId === "decks-2")!;
  expect(slides.appId).toBe("slides");
  installer.mockReturnValue({
    state: { enabledStarterMods: [], pausedStarterMods: [] },
    ready: true,
    resolved: true,
    available: [],
    change: vi.fn(),
  });
  setWorkspaceInstalled(slides, true);
  await page.viewport(480, 720);
  await using screen = await render(store(live));
  const excluded = /Agent-Native (Meetings|Slides|Decks|Forms|Future)/;
  const discovery = screen.container.textContent;
  await screen.getByRole("tab", { name: "Apps" }).click();
  await expect.element(listing("Mail")).toBeVisible();
  await screen.getByRole("searchbox").fill("Agent-Native");
  await expect.element(listing("Mail")).toBeVisible();
  expect(discovery).not.toMatch(excluded);
  expect(screen.container.textContent).not.toMatch(excluded);
  for (const name of ["Meetings", "Slides", "Decks", "Forms", "Future"]) {
    await screen.getByRole("searchbox").fill("Agent-Native " + name);
    await expect.element(screen.getByText("No apps found matching your search")).toBeVisible();
  }
  for (const request of [
    "decks-2",
    { tab: "apps", app: "slides" },
    { tab: "apps", app: "decks" },
  ] as const) {
    await act(() => requestStoreDetail(request));
    await expect.element(screen.getByRole("searchbox")).toBeVisible();
    expect(screen.container.textContent).not.toMatch(excluded);
  }
  await screen.getByRole("tab", { name: "Installed" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Open Agent-Native Slides" }))
    .toBeVisible();
  await screen.rerender(store(live, "home"));
  await expect.element(listing("Slides").first()).toBeVisible();
});

it("keeps excluded apps and their mods closed even on direct Store requests", async () => {
  installer.mockReturnValue({
    state: { enabledStarterMods: [], pausedStarterMods: [] },
    ready: true,
    resolved: true,
    available: ["merge-review-draft-tray", "content-promise-checklist", "local-assistant-mentions"],
    change: vi.fn(),
  });
  await using screen = await render(store());
  open.mockClear();
  await screen.getByRole("tab", { name: "Apps" }).click();
  const search = screen.getByRole("searchbox");
  const viewMods = screen.getByRole("button", { name: /^View \d+ matching mod/ });
  await search.fill("Priority Inbox");
  await expect.element(viewMods).toBeVisible();
  await search.fill("Assistant Mentions");
  await expect.element(viewMods).not.toBeInTheDocument();
  for (const request of [
    "merge-2",
    "content-2",
    { tab: "apps", app: "docs" },
    { tab: "apps", app: "merge" },
    { tab: "mods", mod: "merge-review-draft-tray" },
    { tab: "mods", mod: "content-promise-checklist" },
    { tab: "mods", mod: "local-assistant-mentions" },
  ] as const) {
    await act(() => requestStoreDetail(request));
    await expect.element(screen.getByRole("searchbox")).toBeVisible();
    expect(screen.container.textContent).not.toMatch(
      /Agent-Native (Docs|Merge)|Review draft tray|Promise Checklist|Assistant Mentions/,
    );
  }
  await act(() => requestStoreDetail({ tab: "apps", app: "mail" }));
  await expect
    .element(screen.getByRole("heading", { name: "About Agent-Native Mail" }))
    .toBeVisible();
  expect(open).not.toHaveBeenCalled();
});

it("previews without changing the workspace and reads back the confirmed selection on reopen", async () => {
  let state: ModState = { enabledStarterMods: ["slack-priority-feed"], pausedStarterMods: [] };
  const change = vi.fn((id: string, status: "installed" | "paused") => {
    state = changeModStatus(state, id, status);
    return Promise.resolve(true);
  });
  installer.mockImplementation(() => ({
    state,
    ready: true,
    resolved: true,
    available: [],
    change,
    queueInstall: (id: string) => void change(id, "installed"),
  }));
  await page.viewport(1120, 800);
  await using screen = await render(store());
  await screen.getByRole("tab", { name: "Apps", exact: true }).click();
  await listing("Mail").click();
  await expect.element(screen.getByText(/use existing workspace services/)).not.toBeInTheDocument();
  await screen.getByRole("tab", { name: "Mods" }).click();
  await expect.element(screen.getByText("Priority Feed")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Split Reading Pane", exact: true }).click();
  await expect.element(page.getByText("Compatible app versions")).toBeVisible();
  const detail = page.getByRole("article", { name: "Split Reading Pane" });
  await expect.element(detail.getByRole("link")).not.toBeInTheDocument();
  expect(detail.element().querySelectorAll("ul li")).toHaveLength(2);
  expect(change).not.toHaveBeenCalled();
  await detail.getByRole("button", { name: "Back to mods" }).click();
  await expect.element(page.getByText("Compatible app versions")).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Split Reading Pane", exact: true }))
    .toHaveFocus();
  expect(change).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Split Reading Pane", exact: true }).click();
  await page.getByRole("button", { name: "Get Split Reading Pane", exact: true }).click();
  expect(change).toHaveBeenCalledWith("mail-split-pane", "installed");
  await detail.getByRole("button", { name: "Back to mods" }).click();
  open.mockClear();
  await screen.getByRole("button", { name: "Get Agent-Native Mail" }).click();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(open).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledWith(entries.find((e) => e.catalogId === "mail-2"));
  await screen.getByRole("button", { name: "Back", exact: true }).click();
  await listing("Mail").click();
  await screen.getByRole("tab", { name: "Mods" }).click();
  await screen.getByRole("button", { name: "Manage Split Reading Pane" }).click();
  await page.getByRole("menuitem", { name: "Pause", exact: true }).click();
  expect(state.enabledStarterMods).toEqual(["slack-priority-feed"]);
  expect(state.pausedStarterMods).toEqual(["mail-split-pane"]);
});

it("opens Calendar directly once per launch and keeps mods available on demand", async () => {
  const queueInstall = vi.fn();
  installer.mockReturnValue({
    state: { enabledStarterMods: [], pausedStarterMods: [] },
    ready: true,
    resolved: true,
    available: ["calendar-focus-blocks", "calendar-meeting-briefs", "calendar-conflict-preview"],
    change: vi.fn(),
    queueInstall,
  });
  await using screen = await render(store());
  await screen.getByRole("tab", { name: "Apps", exact: true }).click();
  await listing("Calendar").click();
  open.mockClear();
  const launch = screen.getByRole("button", { name: "Open Agent-Native Calendar", exact: true });
  const pending = Promise.withResolvers<void>();
  open.mockReturnValueOnce(pending.promise);
  const calendar = entries.find((e) => e.catalogId === "calendar-2");
  await screen.getByRole("button", { name: "Get Agent-Native Calendar" }).click();
  expect(open).toHaveBeenCalledExactlyOnceWith(calendar);
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await expect.element(launch).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("progressbar", { name: /Preparing.*Calendar/ }))
    .toBeVisible();
  expect(open).toHaveBeenCalledTimes(1);
  pending.resolve();
  await pending.promise;
  await launch.click();
  expect(open).toHaveBeenCalledTimes(2);
  expect(open).toHaveBeenLastCalledWith(calendar);
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(queueInstall).not.toHaveBeenCalled();

  await screen.getByRole("tab", { name: "Mods" }).click();
  for (const name of ["Focus Blocks", "Pre-Meeting Briefs", "Conflict Preview"])
    await screen.getByRole("button", { name: "Get " + name }).click();
  expect(queueInstall.mock.calls).toEqual([
    ["calendar-focus-blocks"],
    ["calendar-meeting-briefs"],
    ["calendar-conflict-preview"],
  ]);
  expect(open).toHaveBeenCalledTimes(2);
});

it("scopes Calendar and Mail mods to the live listing", async () => {
  const state = { enabledStarterMods: [], pausedStarterMods: [] };
  const change = vi.fn();
  const current = {
    state,
    change,
    ready: true,
    resolved: true,
    available: ["local-assistant-mentions", "calendar-focus-blocks"],
  };
  installer.mockReturnValue(current);
  await using screen = await render(store());
  await screen.getByRole("tab", { name: "Apps", exact: true }).click();
  const back = screen.getByRole("button", { name: "Back", exact: true });
  await listing("Calendar").click();
  await screen.getByRole("tab", { name: "Mods" }).click();
  await expect.element(screen.getByRole("button", { name: "Get Focus Blocks" })).toBeVisible();
  await expect.element(screen.getByText("Pre-Meeting Briefs")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Conflict Preview")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Focus Blocks", exact: true }).click();
  await expect.element(page.getByText("Compatible app versions")).toBeVisible();
  installer.mockReturnValue({ ...current, available: [] });
  await screen.rerender(store());
  await expect.element(page.getByText("Compatible app versions")).not.toBeInTheDocument();
  await expect.element(screen.getByText("No mods yet.")).toBeVisible();
  await back.click();
  await listing("Mail").click();
  await expect.element(page.getByRole("group", { name: "Screenshots" })).toBeVisible();
  await screen.getByRole("tab", { name: "Mods" }).click();
  await expect.element(screen.getByText("Unanswered questions")).not.toBeInTheDocument();
  installer.mockReturnValue({ ...current, available: ["mail-unanswered-questions"] });
  await screen.rerender(store());
  await screen.getByRole("button", { name: "Unanswered questions", exact: true }).click();
  const sheet = page.getByRole("article", { name: "Unanswered questions" });
  const enlarge = sheet
    .getByRole("button", { name: /Show full window|Enlarge Unanswered questions/ })
    .first();
  await enlarge.click();
  const viewer = page.getByRole("dialog", { name: /^Unanswered questions/ }).last();
  await expect.element(viewer.getByRole("img").first()).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(enlarge).toHaveFocus();
  await sheet.getByRole("button", { name: "Back to mods" }).click();
  await expect.element(sheet.getByRole("button", { name: "Back to mods" })).not.toBeInTheDocument();
  await expect
    .element(sheet.getByRole("button", { name: "Unanswered questions", exact: true }))
    .toHaveFocus();
  expect(change).not.toHaveBeenCalled();
});

it("disables saving while the workspace is unavailable and hides stale opt-in listings", async () => {
  const change = vi.fn();
  installer.mockReturnValue({
    state: { enabledStarterMods: [], pausedStarterMods: [] },
    ready: true,
    resolved: false,
    error: "unavailable",
    available: ["calendar-focus-blocks"],
    change,
    refresh: vi.fn(),
  });
  await using screen = await render(store());
  await screen.getByRole("tab", { name: "Apps", exact: true }).click();
  await listing("Calendar").click();
  await screen.getByRole("tab", { name: "Mods" }).click();
  await expect.element(screen.getByRole("status")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Retry" })).toBeVisible();
  await expect.element(screen.getByText("Focus Blocks")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Back", exact: true }).click();
  await listing("Mail").click();
  await screen.getByRole("tab", { name: "Mods" }).click();
  await screen.getByRole("button", { name: "Split Reading Pane", exact: true }).click();
  await expect
    .element(page.getByRole("button", { name: "Get Split Reading Pane", exact: true }))
    .toBeDisabled();
  expect(change).not.toHaveBeenCalled();
});

it("filters the Mod Store by app and keeps the same Mail tiles after Get", async () => {
  let state: ModState = { enabledStarterMods: [], pausedStarterMods: [] };
  installer.mockImplementation(() => ({
    state,
    ready: true,
    resolved: true,
    available: [
      "merge-review-draft-tray",
      "slack-priority-feed",
      "slack-new-replies",
      "local-assistant-mentions",
      "meetings-to-tasks",
      "content-promise-checklist",
      "calendar-focus-blocks",
    ],
    change: vi.fn(),
    queueInstall: (id: string) => {
      state = changeModStatus(state, id, "installed");
    },
  }));
  await page.viewport(1120, 800);
  const view = () => (
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <LauncherHome initialPage="mods" entries={entries} onOpenApp={open} onOpenMods={vi.fn()} />
      </TooltipProvider>
    </GTProvider>
  );
  await using screen = await render(view());
  await expect.element(screen.getByText("Meeting Follow-ups")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Review draft tray")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Priority Feed")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Reply Catch-up")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Assistant Mentions")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Meetings to Tasks")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Reviewed Promise Checklist")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Focus Blocks")).toBeVisible();
  const mailImages = () =>
    ["Priority Inbox", "Split Reading Pane", "Docked Compose"].map(
      (name) =>
        screen.getByRole("article", { name, exact: true }).element().querySelector("img")!.src,
    );
  expect(new Set(mailImages()).size).toBe(3);
  const filter = page.getByRole("combobox", { name: "Filter by app" });
  await expect.element(filter).toHaveTextContent("All apps");
  await expect.element(page.getByRole("button", { name: "Filter by app" })).not.toBeInTheDocument();
  await filter.click();
  await expect.element(page.getByRole("option", { name: "Agent-Native Calendar" })).toBeVisible();
  expect(page.getByRole("option").elements()).toHaveLength(5);
  for (const [app, first, second] of [
    ["Clips", "Copy chapters", "Loop selection"],
    ["Design", "Stress text", "Check tap zones"],
  ] as const) {
    await page.getByRole("option", { name: "Agent-Native " + app, exact: true }).click();
    await expect.element(screen.getByRole("article", { name: first, exact: true })).toBeVisible();
    await expect.element(screen.getByRole("article", { name: second, exact: true })).toBeVisible();
    await expect.element(screen.getByText("Focus Blocks")).not.toBeInTheDocument();
    await filter.click();
  }
  await page.getByRole("option", { name: "Agent-Native Mail", exact: true }).click();
  await expect.element(filter).toHaveTextContent("Agent-Native Mail");
  expect(new Set(mailImages()).size).toBe(3);
  await expect.element(screen.getByText("Priority Inbox")).toBeVisible();
  await expect.element(screen.getByText("Focus Blocks")).not.toBeInTheDocument();
  const mailTiles = () =>
    Array.from(screen.container.querySelectorAll("article [data-mod^='mail-']"), (tile) =>
      tile.getAttribute("data-mod"),
    );
  const leadingTiles = mailTiles();
  expect(leadingTiles).toEqual(["mail-priority-inbox", "mail-split-pane"]);
  for (const name of ["Priority Inbox", "Split Reading Pane"]) {
    await screen.getByRole("button", { name: `Get ${name}`, exact: true }).click();
    await screen.rerender(view());
    await expect
      .element(screen.getByRole("button", { name: `Manage ${name}`, exact: true }))
      .toBeVisible();
    expect(mailTiles()).toEqual(leadingTiles);
  }
  await filter.click();
  await page.getByRole("option", { name: "All apps", exact: true }).click();
  await expect.element(screen.getByText("Focus Blocks")).toBeVisible();
});

it("finds available and installed mods in the open Mail pane without leaving the inbox", async () => {
  const mail = entries.find((app) => app.catalogId === "mail-2")!;
  const change = vi.fn();
  const state: ModState = { enabledStarterMods: [], pausedStarterMods: [] };
  installer.mockReturnValue({ state, ready: true, resolved: true, available: [], change });
  await openWorkspaceApp(mail, "fullPage", { persist: false });
  try {
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <LauncherTabs />
        </TooltipProvider>
      </GTProvider>,
    );
    const mods = screen.getByRole("button", { name: "Mods", exact: true });
    const dialog = page.getByRole("dialog", { name: "Agent-Native Mail mods" });
    const preview = dialog.getByRole("button", { name: "Split Reading Pane", exact: true });
    await mods.click();
    await expect.element(dialog).toBeVisible();
    await expect.element(dialog.getByText("Priority Feed")).not.toBeInTheDocument();
    await preview.click();
    await expect.element(dialog.getByText("Compatible app versions")).toBeVisible();
    await dialog.getByRole("button", { name: "Back to mods" }).click();
    await expect.element(preview).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(mods).toHaveFocus();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(selectedWorkspaceAppKey()).toBe(shellAppKey(mail));

    installer.mockReturnValue({
      state: changeModStatus(state, "mail-split-pane", "installed"),
      ready: true,
      resolved: true,
      available: [],
      change,
    });
    await mods.click();
    const row = dialog.getByRole("article", { name: "Split Reading Pane", exact: true });
    await expect.element(row.getByText("Installed", { exact: true })).toBeVisible();
    expect(row.element().querySelector("img:not([width])")).toBeNull();
    expect(row.getByRole("button", { name: "Pause Split Reading Pane" }).query()).toBeNull();
    await preview.click();
    await expect
      .element(dialog.getByRole("button", { name: "Manage Split Reading Pane" }))
      .toBeEnabled();
    expect(selectedWorkspaceAppKey()).toBe(shellAppKey(mail));
    expect(change).not.toHaveBeenCalled();
  } finally {
    hideWorkspaceApp();
  }
});

it("keeps installed shared mods accessible from Docs outside the Store", async () => {
  const docs = entries.find((app) => app.catalogId === "content-2")!;
  installer.mockReturnValue({
    state: { enabledStarterMods: ["local-assistant-mentions"], pausedStarterMods: [] },
    ready: true,
    resolved: true,
    available: ["local-assistant-mentions"],
    change: vi.fn(),
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <WorkspaceModsButton app={docs} />
      </TooltipProvider>
    </GTProvider>,
  );
  await screen.getByRole("button", { name: "Mods" }).click();
  const row = page.getByRole("article", { name: "Assistant Mentions", exact: true });
  await expect.element(row.getByText("Installed", { exact: true })).toBeVisible();
});

it("does not offer built-in mods to a connected Mail lookalike", async () => {
  const mail = entries.find((app) => app.catalogId === "mail-2")!;
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <WorkspaceModsButton
        app={{ ...mail, workspaceId: "studio", url: "https://studio.invalid/mail-2" }}
      />
    </GTProvider>,
  );
  expect(screen.getByRole("button", { name: "Mods" }).query()).toBeNull();
});

it.each([
  [
    "mail-2",
    "Agent-Native Mail mods",
    { code: "http", httpStatus: 503 } as const,
    "The workspace service returned HTTP 503.",
  ],
  [
    "calendar-2",
    "Agent-Native Calendar mods",
    { code: "timeout" } as const,
    "The workspace service timed out. Try again in a moment.",
  ],
])(
  "surfaces actionable workspace mod check error detail in the %s mods drawer and supports Retry",
  async (catalogId, dialogName, errorFailure, expectedDetail) => {
    const app = entries.find((entry) => entry.catalogId === catalogId)!;
    const refresh = vi.fn();
    installer.mockReturnValue({
      state: { enabledStarterMods: [], pausedStarterMods: [] },
      ready: true,
      resolved: false,
      checking: false,
      saving: false,
      activity: [],
      error: "unavailable",
      errorFailure,
      available: undefined,
      refresh,
      change: vi.fn(),
      queueInstall: vi.fn(),
    });
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <TooltipProvider>
          <WorkspaceModsButton app={app} />
        </TooltipProvider>
      </GTProvider>,
    );
    await screen.getByRole("button", { name: "Mods" }).click();
    const dialog = page.getByRole("dialog", { name: dialogName });
    await expect.element(dialog).toBeVisible();
    const status = dialog.getByRole("status");
    await expect.element(status).toBeVisible();
    expect(status.element().textContent).toContain("Could not check workspace mods.");
    expect(status.element().textContent).toContain(expectedDetail);
    await dialog.getByRole("button", { name: "Retry", exact: true }).click();
    expect(refresh).toHaveBeenCalledOnce();
  },
);
