import "~/index.css";
import {
  DESKTOP_WORKSPACES,
  DESKTOP_ORIGIN_ALLOWLIST,
  resolveWorkspaceApps,
} from "@agent-native/shell";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { LauncherHome } from "./LauncherHome";
import { changeModStatus, type ModState } from "../mods/modState";

const { installer } = vi.hoisted(() => ({ installer: vi.fn() }));
vi.mock("../mods/useStarterModInstaller", () => ({ useStarterModInstaller: installer }));
vi.mock("./sourceClient", () => ({
  subscribeToT3Update: vi.fn(),
  hasT3: false,
  hasSource: false,
  source: vi.fn(),
}));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => vi.fn() }));

const entries = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries;
const listing = (name: string) =>
  page.getByRole("button", { name: name + " Agent Native", exact: true });
const open = vi.fn();
function store() {
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <LauncherHome initialPage="store" entries={entries} onOpenApp={open} onOpenMods={vi.fn()} />
      </TooltipProvider>
    </GTProvider>
  );
}

it("marks workspace apps as Preview even when they open directly from the Store", async () => {
  await using screen = await render(store());
  await screen.getByRole("tab", { name: "Apps" }).click();
  for (const entry of entries) {
    await expect.element(listing(entry.displayName)).toHaveAccessibleDescription("Preview");
  }
  await listing("Forms").click();
  expect(open).toHaveBeenCalledWith(entries.find((entry) => entry.catalogId === "forms-2"));
  await expect
    .element(screen.getByRole("tab", { name: "Apps" }))
    .toHaveAttribute("aria-selected", "true");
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
  }));
  await page.viewport(1120, 800);
  await using screen = await render(store());
  await screen.getByRole("tab", { name: "Apps", exact: true }).click();
  await listing("Mail").click();
  await expect.element(screen.getByText(/use existing workspace services/)).toBeVisible();
  await screen.getByRole("tab", { name: "Mods" }).click();
  await expect.element(screen.getByText("Priority Feed")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Preview Split Reading Pane" }).click();
  await expect.element(page.getByText("Requested permissions")).toBeVisible();
  const detail = page.getByRole("dialog");
  await expect.element(detail.getByRole("link")).not.toBeInTheDocument();
  expect(detail.element().querySelectorAll("ul li")).toHaveLength(2);
  expect(change).not.toHaveBeenCalled();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(change).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Preview Split Reading Pane" }).click();
  await page.getByRole("button", { name: "Install", exact: true }).click();
  expect(change).toHaveBeenCalledWith("mail-split-pane", "installed");
  await userEvent.keyboard("{Escape}");
  await screen.getByRole("button", { name: "Open Mail" }).click();
  expect(open).toHaveBeenCalledWith(entries.find((e) => e.catalogId === "mail-2"));
  await screen.getByRole("button", { name: "Back", exact: true }).click();
  await listing("Mail").click();
  await screen.getByRole("tab", { name: "Mods" }).click();
  await screen.getByRole("button", { name: "Pause Split Reading Pane" }).click();
  expect(state.enabledStarterMods).toEqual(["slack-priority-feed"]);
  expect(state.pausedStarterMods).toEqual(["mail-split-pane"]);
});

it("scopes shared mentions, Calendar and Merge to the live listing", async () => {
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
  await expect.element(screen.getByRole("button", { name: "Preview Focus Blocks" })).toBeVisible();
  await expect.element(screen.getByText("Pre-Meeting Briefs")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Conflict Preview")).not.toBeInTheDocument();
  await back.click();
  await listing("Team Chat").click();
  await screen.getByRole("tab", { name: "Mods" }).click();
  await expect.element(screen.getByRole("button", { name: "Preview Priority Feed" })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Preview Assistant Mentions" }))
    .toBeVisible();
  await expect.element(screen.getByText("Reply Catch-up")).not.toBeInTheDocument();
  await back.click();
  await listing("Docs").click();
  await screen.getByRole("tab", { name: "Mods" }).click();
  await expect.element(screen.getByText("Reviewed Promise Checklist")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Preview Assistant Mentions" }).click();
  await expect.element(page.getByRole("dialog")).toBeVisible();
  installer.mockReturnValue({ ...current, available: [] });
  await screen.rerender(store());
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await expect.element(screen.getByText("No mods yet.")).toBeVisible();
  await back.click();
  await listing("Merge").click();
  await expect.element(page.getByRole("heading", { name: "Merge" })).toBeVisible();
  await expect.element(page.getByRole("group", { name: "Screenshots" })).toBeVisible();
  await screen.getByRole("tab", { name: "Mods" }).click();
  await expect.element(screen.getByText("No mods yet.")).toBeVisible();
  installer.mockReturnValue({ ...current, available: ["merge-review-draft-tray"] });
  await screen.rerender(store());
  await screen.getByRole("button", { name: "Preview Review draft tray" }).click();
  const sheet = page.getByRole("dialog");
  const enlarge = sheet.getByRole("button", { name: "Show full window" });
  await enlarge.click();
  const after = page.getByRole("dialog", { name: "Review draft tray · After" });
  await expect.element(after).toBeVisible();
  const edited = after.getByRole("img").element().getAttribute("src");
  await userEvent.keyboard("{Escape}");
  await expect.element(enlarge).toHaveFocus();
  await sheet.getByRole("button", { name: "Before", exact: true }).click();
  await enlarge.click();
  const before = page.getByRole("dialog", { name: "Review draft tray · Before" });
  await expect.element(before).toBeVisible();
  expect(before.getByRole("img").element().getAttribute("src")).not.toBe(edited);
  await userEvent.keyboard("{Escape}");
  await expect.element(enlarge).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(sheet).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Open Merge" }).click();
  expect(open).toHaveBeenCalledWith(entries.find((e) => e.catalogId === "merge-2"));
  await back.click();
  await listing("Mail").click();
  await screen.getByRole("tab", { name: "Mods" }).click();
  await expect.element(screen.getByText("Unanswered questions")).not.toBeInTheDocument();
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
  await screen.getByRole("button", { name: "Preview Split Reading Pane" }).click();
  await expect.element(page.getByRole("button", { name: "Install", exact: true })).toBeDisabled();
  expect(change).not.toHaveBeenCalled();
});

it("filters the Mod Store by required app and restores all features", async () => {
  installer.mockReturnValue({
    state: { enabledStarterMods: [], pausedStarterMods: [] },
    ready: true,
    resolved: true,
    available: [],
    change: vi.fn(),
  });
  await page.viewport(1120, 800);
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <LauncherHome initialPage="mods" entries={entries} onOpenApp={open} onOpenMods={vi.fn()} />
      </TooltipProvider>
    </GTProvider>,
  );
  await expect.element(screen.getByText("Priority Feed")).toBeVisible();
  const filter = page.getByRole("combobox", { name: "Filter by app" });
  await expect.element(filter).toHaveTextContent("All apps");
  await expect.element(page.getByRole("button", { name: "Filter by app" })).not.toBeInTheDocument();
  await filter.click();
  await page.getByRole("option", { name: "Mail", exact: true }).click();
  await expect.element(filter).toHaveTextContent("Mail");
  await expect.element(screen.getByText("Priority Inbox")).toBeVisible();
  await expect.element(screen.getByText("Priority Feed")).not.toBeInTheDocument();
  await filter.click();
  await page.getByRole("option", { name: "All apps", exact: true }).click();
  await expect.element(screen.getByText("Priority Feed")).toBeVisible();
});
