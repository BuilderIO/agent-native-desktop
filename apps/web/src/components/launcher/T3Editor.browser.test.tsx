import "../../../test/modUpdateAgent";
import "../../../test/storeAgent";
import { currentAppCaptureTarget } from "@agent-native/shell";
import { page } from "vite-plus/test/browser";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import {
  acquire,
  closeEditor,
  noteModChanges,
  openEditorMods,
  removeEditor,
  selectSourceMod,
  setEditor,
  t3App,
  toggleDrawer,
  useLibrary,
} from "./library";
import { SourceMods } from "./StoreMods";
import { ReviewedActivation } from "./ReviewedActivation";
import { T3Editor } from "./T3Editor";
import { hasAdvancedAction, runAdvancedAction, type AdvancedAction } from "./customModAdvanced";
import type { SourceMod } from "./sourceClient";

const mocks = vi.hoisted(() => ({
  onWindowChange: vi.fn<(listener: (separate: boolean) => void) => () => void>(),
  chat: vi.fn(async (_path: string, _prompt: string) => {}),
  confirm: vi.fn(async (_message: string) => true),
  call: vi.fn(
    async (_request: {
      action: string;
      reviewedPatch?: string;
      mod?: SourceMod;
      page?: "next" | "previous";
    }) => ({}) as Record<string, unknown>,
  ),
}));
vi.mock("./sourceClient", () => ({
  hasSource: true,
  hasT3: true,
  hasT3Shortcut: true,
  subscribeToT3Window: mocks.onWindowChange,
  subscribeToT3Update: vi.fn(),
  source: mocks.call,
}));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => mocks.chat }));
vi.mock("~/confirmDialog", () => ({ requestConfirmDialog: mocks.confirm }));

const starter: SourceMod = {
  version: 1,
  base: "a".repeat(40),
  app: "t3",
  name: "Compact rows",
  instructions: "Show each sidebar thread card on a single line.",
  patch: "index 1234567..abc1234 100644\n+compact",
};
const applied = "index 123456789..abc123456 100644\n+compact";
const lent = (action: AdvancedAction) =>
  vi.waitFor(() => expect(hasAdvancedAction("t3", action)).toBe(true));
const advanced = (action: AdvancedAction) =>
  vi.waitFor(() => expect(runAdvancedAction("t3", action)).toBe(true));
const button = (name: string) => page.getByRole("button", { name, exact: true });

// The main list stays mounted behind Custom mods with its own installed theme.
const installedInCustomMods = () => page.getByRole("group").getByText("Installed", { exact: true });

function Surface() {
  const { panel } = useLibrary();
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <T3Editor visible drawer={panel === "mods"} />
      {panel === "chat" ? (
        <button type="button" onClick={toggleDrawer}>
          Reopen mods
        </button>
      ) : null}
    </GTProvider>
  );
}

it("shows the live window or brings it back even with the mods drawer closed", async () => {
  const state = edition();
  using _drawer = setupDrawer();
  const off = vi.fn();
  mocks.onWindowChange.mockReturnValue(off);
  {
    await using screen = await render(<Surface />);
    await button("Custom mods").click();
    const notify = mocks.onWindowChange.mock.calls.at(-1)?.[0];
    if (!notify) throw new Error("No window listener registered.");
    act(() => notify(true));
    await button("Close mods").click();
    await expect.element(screen.getByText("T3 Code is open in a separate window")).toBeVisible();
    const choose = async (name: string) => {
      await button("App options").click();
      await page.getByRole("menuitem", { name }).click();
    };
    await choose("Bring to front");
    expect(mocks.call.mock.calls.filter(([request]) => request.action === "pop")).toHaveLength(1);
    state.fail = "dock";
    await choose("Open here");
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Could not change the window.");
    state.fail = "";
    await choose("Open here");
    expect(mocks.call.mock.calls.filter(([request]) => request.action === "dock")).toHaveLength(2);
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
    await expect.element(button("App options")).toBeVisible();
    act(() => notify(false));
    await expect.element(button("App options")).not.toBeInTheDocument();
    expect(mocks.call).not.toHaveBeenCalledWith({ action: "close" });
    expect(mocks.call).not.toHaveBeenCalledWith({ action: "open" });
  }
  expect(off).toHaveBeenCalledTimes(mocks.onWindowChange.mock.calls.length);
});

it("unlocks reviewed mods in the open drawer after discarding a restored T3 preview", async () => {
  const state = edition();
  state.prepared = true;
  state.patch = applied;
  const original = mocks.call.getMockImplementation()!;
  mocks.call.mockImplementation(async (request) => {
    const preview = !!state.patch;
    if (request.action === "status") return { ...(await original(request)), preview };
    if (request.action !== "reviewedList") return original(request);
    return {
      reviewedStatus: {
        busy: false,
        canRetry: false,
        items: [
          {
            appId: t3App.id,
            id: "t3:inbox",
            name: "Inbox",
            description: "Inbox",
            installed: false,
            phase: "idle",
            ...(preview && { disabledReason: "Keep or discard your T3 preview first." }),
          },
        ],
      },
    };
  });
  using _drawer = setupDrawer();
  await using screen = await render(<Surface />);
  await expect.element(button("Get Inbox")).toBeDisabled();
  await button("Custom mods").click();
  await advanced("review");
  await button("Build preview").click();
  await expect.element(button("Keep")).toBeVisible();
  await button("Discard").click();
  await expect.element(screen.getByText("Create a mod")).toBeVisible();
  await button("Back to mods").click();
  await expect.element(button("Get Inbox")).toBeEnabled();
});

it("leaves a preview if the agent has already reverted every change", async () => {
  const state = edition();
  using _drawer = setupDrawer();
  await using screen = await render(<Surface />);
  await button("Custom mods").click();
  await button("Compact rows").click();
  await button("Build preview").click();
  await expect.element(button("Keep")).toBeVisible();
  state.patch = "";
  await button("Discard").click();
  await expect.element(screen.getByText("Create a mod")).toBeVisible();
  expect(mocks.call).toHaveBeenCalledWith({ action: "discard", reviewedPatch: "" });
});

function edition() {
  const state = {
    prepared: false,
    updatePending: false,
    setupIssue: "",
    fail: "",
    previewing: false,
    patch: "",
    savedPatch: "",
    afterApply: applied,
    reopenRequired: false,
    reopenBlocked: false,
    location: "",
    item: { ...starter, name: "Imported mod" },
    nextPage: false,
  };
  mocks.call.mockImplementation(async ({ action, page, mod }) => {
    if (state.fail === action) throw new Error("/private/managed/workspace");
    if (state.setupIssue && (action === "prepare" || action === "apply" || action === "preview"))
      return { setupIssue: state.setupIssue };
    switch (action) {
      case "open":
        return { version: "1" };
      case "reopenT3":
        if (state.reopenBlocked) return { reopenBlocked: true };
        state.reopenRequired = false;
        return { reopened: true };
      case "prepare":
        state.prepared = true;
        return { workspace: "/managed/app" };
      case "catalog":
      case "sync":
      case "import": {
        const selected = action === "import" ? state.item : mod;
        const more = action === "sync" && page === "next";
        return {
          ...(action === "import" && { item: state.item }),
          base: starter.base,
          mods: more ? [starter, { ...starter, name: "Page two", patch: "page two" }] : [starter],
          installedPatches: state.savedPatch ? [selected?.patch ?? starter.patch] : [],
          location: "/private/local-mods",
          nextPage: state.nextPage && !more,
          previousPage: more,
        };
      }
      case "review":
        return { patch: state.patch, savedPatch: state.savedPatch, base: starter.base };
      case "apply":
        if (state.savedPatch && mod) return { item: mod, installedPatches: [mod.patch] };
        state.prepared = true;
        state.patch = state.afterApply;
        return { patch: state.patch, matchesMod: state.patch === applied };
      case "preview":
        state.previewing = true;
        break;
      case "save":
        state.savedPatch = state.patch;
        state.patch = "";
        state.previewing = false;
        break;
      case "discard":
        state.patch = "";
        state.previewing = false;
        break;
      case "upgrade":
        state.updatePending = false;
        break;
      case "rollback":
        state.savedPatch = "";
        break;
      case "submit":
        return { location: state.location };
    }
    return {
      prepared: state.prepared,
      reopenRequired: state.reopenRequired,
      updatePending: state.updatePending,
      saved: !!state.savedPatch,
      canRollback: !!state.savedPatch,
      previewing: state.previewing,
    };
  });
  return state;
}

function setupDrawer() {
  vi.clearAllMocks();
  setEditor("t3");
  toggleDrawer();
  return {
    [Symbol.dispose]() {
      setEditor(null);
    },
  };
}

it("keeps the chosen mod when setup is cancelled or fails and allows a clean retry", async () => {
  const state = edition();
  using _drawer = setupDrawer();
  await using screen = await render(<Surface />);
  await button("Custom mods").click();
  await button("Compact rows").click();
  mocks.call.mockResolvedValueOnce({ setupIssue: "cancelled" });
  await button("Build preview").click();
  await expect.element(button("Build preview")).toBeEnabled();
  expect(mocks.call).not.toHaveBeenCalledWith(expect.objectContaining({ action: "apply" }));
  state.setupIssue = "cancelled";
  await button("Build preview").click();
  await expect.element(button("Build preview")).toBeEnabled();
  expect(screen.container.querySelector('[role="alert"]')).toBeNull();
  expect(state.prepared).toBe(false);
  state.setupIssue = "failed";
  await button("Build preview").click();
  await expect.element(screen.getByText(/check your connection and free space/i)).toBeVisible();
  expect(state.patch).toBe("");
  state.setupIssue = "";
  await button("Build preview").click();
  await expect.element(button("Keep")).toBeVisible();
});

it("browses without preparing source and only builds on explicit confirmation", async () => {
  const state = edition();
  using _drawer = setupDrawer();
  await using screen = await render(<Surface />);
  await button("Custom mods").click();
  await expect.element(button("Compact rows")).toBeVisible();
  expect(screen.container.querySelector("textarea")).toBeNull();
  expect(screen.container.textContent).not.toContain("/private/local-mods");
  expect(mocks.call).not.toHaveBeenCalledWith({ action: "prepare" });
  await button("Compact rows").click();
  // This fixture has the starter's name but a different patch.
  await expect
    .element(screen.getByRole("button", { name: "Enlarge Compact rows" }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByText("View code")).toBeVisible();
  expect(screen.container.querySelector("details")?.open).toBe(false);
  expect(mocks.call).not.toHaveBeenCalledWith(expect.objectContaining({ action: "apply" }));
  await screen.getByText("View code").click();
  await expect.element(screen.getByText(/\+compact/)).toBeVisible();
  await button("Build preview").click();
  await expect.element(button("Keep")).toBeVisible();
  expect(mocks.call).toHaveBeenCalledWith({ action: "apply", mod: starter });
  expect(mocks.call).toHaveBeenCalledWith({ action: "preview", reviewedPatch: applied });
  expect(state.savedPatch).toBe("");
  await button("Keep").click();
  expect(state.savedPatch).toBe(applied);
  await expect.element(installedInCustomMods()).toBeVisible();
  await expect.element(button("Get Compact rows")).not.toBeInTheDocument();
  await button("Compact rows").click();
  await expect.element(button("Build preview")).not.toBeInTheDocument();
  await button("Back to mods").click();
  await advanced("restore");
  await vi.waitFor(() => expect(mocks.confirm).toHaveBeenCalledOnce());
  await expect.element(button("Compact rows")).toBeVisible();
});

it("keeps prior edits intact and requires another review if the patch changed", async () => {
  const state = edition();
  state.patch = "existing work";
  state.prepared = true;
  using _drawer = setupDrawer();
  await using screen = await render(<Surface />);
  await button("Custom mods").click();
  await button("Compact rows").click();
  await button("Adapt with agent").click();
  await screen.getByText("View code").click();
  await expect.element(screen.getByText("existing work")).toBeVisible();
  expect(mocks.chat).not.toHaveBeenCalled();
  await button("Back to mods").click();
  await button("Compact rows").click();
  await button("Build preview").click();
  await expect.element(screen.getByText(/You have unsaved changes/)).toBeVisible();
  expect(mocks.call).not.toHaveBeenCalledWith(expect.objectContaining({ action: "apply" }));
  expect(state.patch).toBe("existing work");
  mocks.confirm.mockResolvedValueOnce(false);
  await button("Discard").click();
  expect(mocks.call).not.toHaveBeenCalledWith(expect.objectContaining({ action: "discard" }));
  expect(state.patch).toBe("existing work");
  state.patch = "new agent work";
  await button("Discard").click();
  await screen.getByText("View code").click();
  await expect.element(screen.getByText("new agent work")).toBeVisible();
  expect(mocks.call).not.toHaveBeenCalledWith(expect.objectContaining({ action: "discard" }));
  await button("Discard").click();
  await expect.element(button("Compact rows")).toBeVisible();
  expect(mocks.call).toHaveBeenCalledWith({ action: "discard", reviewedPatch: "new agent work" });
  state.afterApply = "an unexpected change";
  await button("Compact rows").click();
  await button("Build preview").click();
  await expect.element(screen.getByText(/The changes differ/)).toBeVisible();
  expect(mocks.call).not.toHaveBeenCalledWith(expect.objectContaining({ action: "preview" }));
  await button("Build preview").click();
  await expect.element(button("Keep")).toBeVisible();
  expect(mocks.call).toHaveBeenCalledWith({ action: "preview", reviewedPatch: state.afterApply });
  await button("Discard").click();
  await expect.element(button("Create a mod")).toBeVisible();
  expect(state.patch).toBe("");
});

it("opens a blank managed chat and can return to preview agent changes", async () => {
  const state = edition();
  using _drawer = setupDrawer();
  await using screen = await render(<Surface />);
  await button("Custom mods").click();
  await button("Create a mod").click();
  await expect.element(button("Reopen mods")).toBeVisible();
  expect(mocks.chat).toHaveBeenCalledExactlyOnceWith("/managed/app", "");
  expect(screen.container.querySelector("aside")).toBeNull();
  state.patch = "my reviewed diff";
  await button("Reopen mods").click();
  await button("Custom mods").click();
  await advanced("review");
  expect(mocks.call).not.toHaveBeenCalledWith(expect.objectContaining({ action: "preview" }));
  await button("Build preview").click();
  await expect.element(button("Keep")).toBeVisible();
  expect(mocks.call).toHaveBeenCalledWith({ action: "preview", reviewedPatch: state.patch });
});

const teamCalls = () =>
  mocks.call.mock.calls.filter(([request]) => request.action.startsWith("team"));

it("reads installed mods in the store, then recovers from an offline sync", async () => {
  const state = edition();
  state.savedPatch = applied;
  using _drawer = setupDrawer();
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <SourceMods query="" />
    </GTProvider>,
  );
  await expect.element(screen.getByText("Installed")).toBeVisible();
  await expect.element(button("Get Compact rows")).not.toBeInTheDocument();
  state.fail = "sync";
  await button("Refresh T3 Code mods").click();
  await expect.element(screen.getByText(/Could not refresh team mods/)).toBeVisible();
  await expect.element(screen.getByText("Installed")).toBeVisible();
  state.fail = "";
  state.savedPatch = "";
  await button("Refresh T3 Code mods").click();
  await expect.element(button("Get Compact rows")).toBeVisible();
});

it("checks saved patches after restarting, importing and updating the edition", async () => {
  const state = edition();
  state.fail = "catalog";
  state.savedPatch = applied;
  using _drawer = setupDrawer();
  await using _screen = await render(<Surface />);
  await button("Custom mods").click();
  await expect.element(button("Retry")).toBeVisible();
  state.fail = "";
  await button("Retry").click();
  await expect.element(installedInCustomMods()).toBeVisible();
  state.updatePending = true;
  state.savedPatch = "";
  window.dispatchEvent(new Event("launcher-source-updated"));
  await button("Compact rows").click();
  await expect.element(button("Build preview")).toBeDisabled();
  await button("Back to mods").click();
  state.updatePending = false;
  window.dispatchEvent(new Event("launcher-source-updated"));
  await expect.element(button("Compact rows")).toBeVisible();
  expect(mocks.call).not.toHaveBeenCalledWith(expect.objectContaining({ action: "apply" }));
});

it("shows a saved mod and a stale guest notice if the install won the race with preview", async () => {
  vi.clearAllMocks();
  const state = edition();
  await openEditorMods(t3App);
  try {
    await using screen = await render(<Surface />);
    await button("Custom mods").click();
    await button("Compact rows").click();
    await expect.element(button("Build preview")).toBeVisible();
    state.savedPatch = applied;
    state.reopenRequired = true;
    await button("Build preview").click();
    await expect.element(screen.getByText("Saved version")).toBeVisible();
    await expect
      .element(screen.getByText("Changes saved. Reopen T3 Code to apply them."))
      .toBeVisible();
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
    expect(state.patch).toBe("");
    expect(mocks.call).not.toHaveBeenCalledWith(expect.objectContaining({ action: "preview" }));
    expect(mocks.call).not.toHaveBeenCalledWith({ action: "close" });
  } finally {
    closeEditor(t3App.id);
    await removeEditor(t3App);
  }
});

it("keeps the saved change visible until T3 confirms reopening", async () => {
  const state = edition();
  state.reopenRequired = true;
  state.savedPatch = applied;
  state.reopenBlocked = true;
  await openEditorMods(t3App);
  try {
    await using screen = await render(<Surface />);
    const reopen = button("Reopen");
    await reopen.click();
    await expect
      .element(screen.getByText("Finish active work in T3 Code before reopening."))
      .toBeVisible();
    state.reopenBlocked = false;
    state.fail = "reopenT3";
    await reopen.click();
    await expect
      .element(screen.getByText("Could not reopen this app. Try again from My Apps."))
      .toBeVisible();
    state.fail = "";
    await reopen.click();
    await expect.element(reopen).not.toBeInTheDocument();
    expect(state.savedPatch).toBe(applied);
    expect(state.reopenRequired).toBe(false);
  } finally {
    closeEditor(t3App.id);
    await removeEditor(t3App);
  }
});

it("refreshes an open mod when a background install finishes without losing a draft", async () => {
  const state = edition();
  using _drawer = setupDrawer();
  await using screen = await render(<Surface />);
  await button("Custom mods").click();
  await button("Compact rows").click();
  await expect.element(button("Build preview")).toBeVisible();
  state.savedPatch = applied;
  state.patch = "unrelated work";
  window.dispatchEvent(new Event("launcher-mods-changed"));
  await expect.element(screen.getByRole("heading", { name: starter.name })).toBeVisible();
  await expect.element(installedInCustomMods()).toBeVisible();
  await expect.element(button("Build preview")).not.toBeInTheDocument();
  expect(state.patch).toBe("unrelated work");
  expect(mocks.call).not.toHaveBeenCalledWith(expect.objectContaining({ action: "apply" }));
});

it("keeps a directly opened card on the draft through failure, retry and Keep", async () => {
  const state = edition();
  using _drawer = setupDrawer();
  selectSourceMod(starter);
  await using screen = await render(<Surface />);
  state.fail = "preview";
  await button("Build preview").click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  expect(state.patch).toBe(applied);
  expect(state.savedPatch).toBe("");
  state.fail = "";
  await button("Build preview").click();
  await button("Keep").click();
  await expect.element(installedInCustomMods()).toBeVisible();
  expect(state.savedPatch).toBe(applied);
  expect(mocks.call.mock.calls.filter(([req]) => req.action === "apply")).toHaveLength(1);
});

it("retains a failed build for retry and a changed preview for fresh review", async () => {
  const state = edition();
  using _drawer = setupDrawer();
  await using screen = await render(<Surface />);
  await button("Custom mods").click();
  await button("Compact rows").click();
  state.fail = "preview";
  await button("Build preview").click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  expect(screen.container.textContent).not.toContain("/private/");
  expect(state.patch).toBe(applied);
  state.fail = "";
  await button("Build preview").click();
  await expect.element(button("Keep")).toBeVisible();
  expect(mocks.call.mock.calls.filter(([req]) => req.action === "apply")).toHaveLength(1);
  state.patch = "additional edits";
  state.fail = "save";
  await button("Keep").click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  state.fail = "";
  await advanced("review");
  await screen.getByText("View code").click();
  await expect.element(screen.getByText(state.patch)).toBeVisible();
  await button("Build preview").click();
  await button("Keep").click();
  expect(state.savedPatch).toBe("additional edits");
});

it("opens T3 directly on first use and on return, and shows mods only on request", async () => {
  vi.clearAllMocks();
  edition();
  await acquire(t3App, "get");
  try {
    await using screen = await render(<Surface />);
    const mods = screen.getByRole("button", { name: "Close mods" });
    await expect.element(mods).not.toBeInTheDocument();
    expect(mocks.call).not.toHaveBeenCalledWith(expect.objectContaining({ action: "catalog" }));
    await act(() => openEditorMods(t3App));
    await expect.element(mods).toBeVisible();
    await act(() => acquire(t3App, "open"));
    await expect.element(mods).not.toBeInTheDocument();
    expect(teamCalls()).toEqual([]);
  } finally {
    closeEditor(t3App.id);
    await removeEditor(t3App);
  }
});

it("does not offer Reopen on the first drawer frame after T3 confirmed activation", async () => {
  function ActivatingSurface() {
    const pending = useLibrary().tabs.find((tab) => tab.app.id === t3App.id)?.pendingMods;
    return (
      <>
        <Surface />
        {pending?.size ? <ReviewedActivation appId="t3" pending={pending} /> : null}
      </>
    );
  }
  vi.clearAllMocks();
  const state = edition();
  state.reopenRequired = true;
  const catalog = Promise.withResolvers<void>();
  const original = mocks.call.getMockImplementation()!;
  let hold = false;
  mocks.call.mockImplementation(async (request) => {
    if (hold && request.action === "catalog") await catalog.promise;
    return original(request);
  });
  await openEditorMods(t3App);
  try {
    await using screen = await render(<ActivatingSurface />);
    const reopen = button("Reopen");
    await expect.element(reopen).toBeVisible();
    await act(() => toggleDrawer());
    await expect.element(reopen).not.toBeInTheDocument();
    const target = () => currentAppCaptureTarget("editor:t3");
    const original = target();
    expect(original?.kind).toBe("t3-view");
    await act(() => noteModChanges([{ appId: t3App.id, id: "t3:inbox" }]));
    await vi.waitFor(() => expect(state.reopenRequired).toBe(false));
    const reopened = target();
    expect(reopened?.kind).toBe("t3-view");
    expect(reopened?.token).not.toBe(original?.token);
    hold = true;
    await act(() => toggleDrawer());
    await expect.element(screen.getByRole("button", { name: "Close mods" })).toBeVisible();
    expect(reopen.query()).toBeNull();

    // A later blocked activation still needs a manual action, even during the same slow read.
    state.reopenBlocked = true;
    await act(() => noteModChanges([{ appId: t3App.id, id: "t3:sidebar" }]));
    expect(target()).toBe(reopened);
    await expect.element(reopen).toBeVisible();
    await act(async () => {
      catalog.resolve();
      await catalog.promise;
    });
    await expect.element(reopen).toBeVisible();
    expect(mocks.call.mock.calls.filter(([request]) => request.action === "reopenT3")).toHaveLength(
      2,
    );
  } finally {
    catalog.resolve();
    closeEditor(t3App.id);
    await removeEditor(t3App);
  }
});

it("shows pending Store changes in the open guest drawer without closing the guest", async () => {
  vi.clearAllMocks();
  edition();
  await openEditorMods(t3App);
  try {
    await using screen = await render(<Surface />);
    const notice = screen.getByText("Changes saved. Reopen T3 Code to apply them.");
    await expect.element(notice).not.toBeInTheDocument();
    const inbox = { appId: t3App.id, id: "t3:inbox" };
    const sidebar = { appId: t3App.id, id: "t3:sidebar" };
    await act(() => noteModChanges([inbox, sidebar]));
    await expect.element(notice).toBeVisible();
    await act(() => noteModChanges([inbox]));
    await expect.element(notice).toBeVisible();
    await act(() => noteModChanges([sidebar]));
    await expect.element(notice).not.toBeInTheDocument();
    expect(mocks.call).not.toHaveBeenCalledWith({ action: "close" });
  } finally {
    closeEditor(t3App.id);
    await removeEditor(t3App);
  }
});

it.each(["rollback", "upgrade"] as const)(
  "clears the T3 reopen notice only after a successful %s",
  async (action) => {
    vi.clearAllMocks();
    const state = edition();
    state.savedPatch = starter.patch;
    state.updatePending = action === "upgrade";
    state.fail = action;
    await openEditorMods(t3App);
    try {
      await using screen = await render(<Surface />);
      await act(() => noteModChanges([{ appId: t3App.id, id: "t3:sidebar" }]));
      const notice = screen.getByText("Changes saved. Reopen T3 Code to apply them.");
      await expect.element(notice).toBeVisible();
      await button("Custom mods").click();
      const change = action === "rollback" ? "restore" : "latest";
      await advanced(change);
      await vi.waitFor(() => expect(mocks.call).toHaveBeenCalledWith({ action }));
      await expect.element(notice).toBeVisible();
      state.fail = "";
      await advanced(change);
      await expect.element(notice).not.toBeInTheDocument();
    } finally {
      closeEditor(t3App.id);
      await removeEditor(t3App);
    }
  },
);

it("requests the exact Store digest when building a publicly selected T3 mod", async () => {
  const state = edition();
  using _drawer = setupDrawer();
  const reviewedDigest = "d".repeat(64);
  selectSourceMod(starter, reviewedDigest);
  await using screen = await render(<Surface />);
  await expect.element(screen.getByRole("heading", { name: starter.name })).toBeVisible();
  state.fail = "apply";
  await button("Build preview").click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  expect(state.patch).toBe("");
  expect(mocks.call).not.toHaveBeenCalledWith(expect.objectContaining({ action: "preview" }));
  await expect.element(button("Keep")).not.toBeInTheDocument();
  state.fail = "";
  await button("Build preview").click();
  await expect.element(button("Keep")).toBeVisible();
  expect(mocks.call.mock.calls.filter(([request]) => request.action === "apply")).toEqual([
    [{ action: "apply", reviewedDigest }],
    [{ action: "apply", reviewedDigest }],
  ]);
  expect(state.patch).toBe(applied);
  expect(state.savedPatch).toBe("");
});

it("keeps active cards clear while later queued T3 editions build", async () => {
  vi.clearAllMocks();
  edition();
  const original = mocks.call.getMockImplementation()!;
  const names = ["Simple Sidebar", "Browser Element Picker", "Inbox"];
  let saved = 0;
  let active = 0;
  mocks.call.mockImplementation(async (request) => {
    if (request.action !== "reviewedList") return original(request);
    return {
      reviewedStatus: {
        busy: saved < names.length,
        t3Current: active > 0 && active === saved,
        items: names.map((name, index) => ({
          appId: t3App.id,
          id: "t3:" + index,
          name,
          description: name,
          installed: index < saved,
          phase: index < saved ? "installed" : index === saved ? "building" : "waiting",
          ...(index >= active && index < saved ? { reopenRequired: true } : {}),
        })),
      },
    };
  });
  await openEditorMods(t3App);
  try {
    await using screen = await render(<Surface />);
    const notice = screen.getByText("Changes saved. Reopen T3 Code to apply them.");
    const badge = screen.getByText("Reopen to finish updating");
    const building = (name: string) =>
      screen.getByRole("progressbar", { name: "Installing… " + name });
    await expect.element(building("Simple Sidebar")).toBeVisible();
    await act(() => toggleDrawer());
    await expect.element(building("Simple Sidebar")).not.toBeInTheDocument();
    active = 1;
    saved = 1;
    await act(() => toggleDrawer());
    await expect.element(building("Browser Element Picker")).toBeVisible();
    expect(notice.query()).toBeNull();
    expect(badge.query()).toBeNull();
    active = 2;
    saved = 2;
    await act(() => {
      window.dispatchEvent(new Event("launcher-source-updated"));
    });
    await expect.element(building("Inbox")).toBeVisible();
    expect(notice.query()).toBeNull();
    expect(badge.query()).toBeNull();
    saved = 3;
    await act(() => {
      window.dispatchEvent(new Event("launcher-source-updated"));
    });
    await expect.element(notice).toBeVisible();
    await expect.element(badge).toBeVisible();
    active = 3;
    await act(() => {
      window.dispatchEvent(new Event("launcher-source-updated"));
    });
    await expect.element(notice).not.toBeInTheDocument();
    await expect.element(badge).not.toBeInTheDocument();
    expect(mocks.call).not.toHaveBeenCalledWith({ action: "reopenT3" });
  } finally {
    saved = names.length;
    closeEditor(t3App.id);
    await removeEditor(t3App);
  }
});

it("shows only a quiet Create a mod prompt, with rare actions kept out of Custom mods", async () => {
  edition();
  using _drawer = setupDrawer();
  await using screen = await render(<Surface />);
  await button("Custom mods").click();
  await expect.element(button("Create a mod")).toBeVisible();
  for (const name of [
    "Team mods",
    "Edit with agent",
    "Share mod",
    "Review changes",
    "Roll back",
    "Update with mods",
  ])
    expect(screen.getByRole("button", { name }).query()).toBeNull();
  expect(screen.getByText("Advanced").query()).toBeNull();
  await button("Create a mod").click();
  await expect.element(button("Reopen mods")).toBeVisible();
  expect(mocks.chat).toHaveBeenCalledExactlyOnceWith("/managed/app", "");
});

it("confirms and runs the T3 update before the Mods drawer has ever opened", async () => {
  const state = edition();
  state.prepared = true;
  state.updatePending = true;
  vi.clearAllMocks();
  setEditor("t3");
  try {
    await using _screen = await render(<Surface />);
    mocks.confirm.mockResolvedValueOnce(false);
    await advanced("latest");
    await vi.waitFor(() => expect(mocks.confirm).toHaveBeenCalledOnce());
    expect(mocks.call).not.toHaveBeenCalledWith({ action: "upgrade" });
    await advanced("latest");
    await vi.waitFor(() => expect(state.updatePending).toBe(false));
    expect(mocks.call.mock.calls.filter(([request]) => request.action === "upgrade")).toHaveLength(
      1,
    );
    await vi.waitFor(() => expect(hasAdvancedAction("t3", "latest")).toBe(false));
  } finally {
    setEditor(null);
  }
});

it("lends Advanced actions from a cold T3 before the Mods drawer is opened", async () => {
  const state = edition();
  state.prepared = true;
  state.updatePending = true;
  vi.clearAllMocks();
  setEditor("t3");
  try {
    await using _screen = await render(<Surface />);
    await lent("latest");
    await lent("review");
    await advanced("review");
    await vi.waitFor(() => expect(mocks.call).toHaveBeenCalledWith({ action: "review" }));
  } finally {
    setEditor(null);
  }
});
