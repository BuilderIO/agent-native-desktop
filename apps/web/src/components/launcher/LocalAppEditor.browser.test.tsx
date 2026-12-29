import { GTProvider } from "gt-react";
import { use } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { LauncherSideChatContext } from "~/lib/appLauncher";
import { toastManager } from "../ui/toast";
import { TooltipProvider } from "../ui/tooltip";
import { LauncherHome } from "./LauncherHome";
import { LauncherSurface } from "./LauncherSurface";
import {
  closeEditor,
  liveTab,
  setEditor,
  stageVerifiedLocalPreview,
  startImportedApp,
  startLocalApp,
} from "./library";
import "~/index.css";

const mocks = vi.hoisted(() => ({
  beforeRemoval: vi.fn<typeof import("./appThread").readBuildBeforeRemoval>(),
  recover: vi.fn<typeof import("./backgroundAction").runBackgroundAction>(),
  open: vi.fn(async () => true),
  source: vi.fn(
    async (_request: { action: string; id?: string }) => ({}) as Record<string, unknown>,
  ),
  chat: vi.fn(async (_workspace: string, _prompt: string) => {}),
  track: vi.fn(),
  confirm: vi.fn(async (_message: string) => true),
  route: null as null | { kind: "server"; threadRef: { environmentId: string; threadId: string } },
  scratch: false,
  turn: { mode: "auto", running: false, runId: "first" } as {
    mode: string;
    running: boolean;
    runId: string;
    stopped?: boolean;
  },
}));
vi.mock("~/lib/publishIntent", () => ({ trackPublishIntent: mocks.track }));
vi.mock("./publicationChat", () => ({
  connectForAppPublication: async () => true,
  prepareAppListing: async (id: string) => {
    const { revealEditorChat, reviewAppListing } = await import("./library");
    revealEditorChat();
    reviewAppListing(id, "digest");
  },
}));
vi.mock("./backgroundAction", async (original) => ({
  ...(await original<typeof import("./backgroundAction")>()),
  runBackgroundAction: mocks.recover,
  hasBackgroundAction: () => false,
  useBackgroundAction: () => null,
  openBackgroundAction: mocks.open,
}));
vi.mock("./appThread", async (original) => ({
  ...(await original<typeof import("./appThread")>()),
  readBuildBeforeRemoval: mocks.beforeRemoval,
}));
vi.mock("./sourceClient", async (original) => ({
  ...(await original<typeof import("./sourceClient")>()),
  source: mocks.source,
  hasSource: true,
  hasT3: false,
}));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => mocks.chat }));
vi.mock("~/confirmDialog", () => ({ requestConfirmDialog: mocks.confirm }));
vi.mock("~/hooks/useThreadRouteTarget", async (original) => {
  const real = await original<typeof import("~/hooks/useThreadRouteTarget")>();
  return { ...real, useThreadRouteTarget: () => mocks.route ?? real.useThreadRouteTarget() };
});
vi.mock("~/state/environments", async (original) => ({
  ...(await original<typeof import("~/state/environments")>()),
  readPrimaryEnvironmentId: () => "local",
  usePrimaryEnvironmentId: () => "local",
}));
vi.mock("~/state/entities", async (original) => {
  const real = await original<typeof import("~/state/entities")>();
  return {
    ...real,
    useProject: (ref: Parameters<typeof real.useProject>[0]) => {
      const project = real.useProject(ref);
      return ref?.projectId === "reading"
        ? { workspaceRoot: "/projects/reading", isScratch: mocks.scratch }
        : project;
    },
    useQuietThreadShell: (ref: Parameters<typeof real.useQuietThreadShell>[0]) =>
      mocks.route
        ? ref?.threadId === mocks.route.threadRef.threadId
          ? {
              projectId: "reading",
              runtimeMode: mocks.turn.mode,
              runtime: { status: mocks.turn.running ? "running" : "idle" },
              latestRun: {
                status: mocks.turn.running
                  ? "running"
                  : mocks.turn.stopped
                    ? "interrupted"
                    : "completed",
                runId: mocks.turn.runId,
              },
              hasPendingApprovals: false,
              hasPendingUserInput: false,
            }
          : undefined
        : real.useQuietThreadShell(ref),
  };
});

const item = (name: string) => page.getByRole("menuitem", { name, exact: true });
const options = () => page.getByRole("button", { name: "App options", exact: true });
async function option(name: string) {
  await options().click();
  await item(name).click();
}

function Content() {
  return use(LauncherSideChatContext) ? (
    <output>Compact chat</output>
  ) : (
    <LauncherHome entries={[]} onOpenApp={() => {}} onOpenMods={() => {}} />
  );
}

function setup() {
  vi.clearAllMocks();
  mocks.scratch = false;
  mocks.recover.mockResolvedValue({ status: "unavailable", message: "" });
  const state = {
    buildThread: "",
    hasPreview: false,
    ready: false,
    saved: 0,
    changed: false,
    broken: false,
    same: false,
  };
  mocks.source.mockImplementation(async ({ action, id }) => {
    if (action === "create") return { workspace: "/projects/reading", id: "reading" };
    if (action === "localList") {
      return {
        apps:
          state.saved || state.ready
            ? [
                {
                  id: "reading",
                  name: "Reading list",
                  updatedAt: state.saved,
                  draft: !state.saved,
                  hasPreview: state.hasPreview,
                  canRollback: state.saved > 1,
                },
              ]
            : [],
      };
    }
    if (id === "other" && action === "localDraftState") return {};
    if (id !== "reading") throw new Error("Wrong workspace");
    switch (action) {
      case "localDraftState":
        return {
          ...(state.buildThread ? { buildThread: state.buildThread } : {}),
          ...(state.hasPreview ? { reviewedUrl: "about:blank#blocked" } : {}),
        };
      case "localCheckImport":
        break;
      case "localStartBuild":
        state.buildThread = "local:import";
        break;
      case "localRename":
        break;
      case "localWorkspace":
        return { workspace: "/projects/reading" };
      case "localPreview":
        if (!state.ready) throw new Error("Missing /private/project/public/index.html");
        return { url: "about:blank#preview" };
      case "localOpen":
        if (state.broken || !state.saved) throw new Error("App was never kept");
        return { url: "about:blank#saved" };
      case "localSave":
        if (state.changed) throw new Error("Stale preview");
        if (state.same) return { changed: false };
        state.saved++;
        return { changed: true };
      case "localRollback":
        state.saved--;
        break;
      case "localDiscard":
        break;
      case "localRemove":
        state.saved = 0;
        state.ready = false;
        break;
      default:
        throw new Error("Unexpected action");
    }
    return {};
  });
  return {
    state,
    [Symbol.dispose]() {
      mocks.route = null;
      closeEditor("local:reading");
      closeEditor("local:other");
    },
  };
}

function renderLauncher() {
  return render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <TooltipProvider>
        <div className="h-screen">
          <LauncherSurface>
            <Content />
          </LauncherSurface>
        </div>
      </TooltipProvider>
    </GTProvider>,
  );
}

it.each(["localOpen", "localOpenPreview", "localPreview", "localSave"])(
  "offers removal instead of repair when %s finds a blocked version",
  async (action) => {
    using fixture = setup();
    fixture.state.ready = true;
    fixture.state.saved = action === "localOpen" ? 1 : 0;
    fixture.state.hasPreview = action === "localOpenPreview";
    const original = mocks.source.getMockImplementation()!;
    mocks.source.mockImplementation(async (request) => {
      if (request.action === action)
        throw new Error(
          "CommunityAppsError: This app revision was blocked and can’t be installed.",
        );
      return original(request);
    });
    await using screen = await renderLauncher();
    if (action === "localOpen" || action === "localOpenPreview")
      await screen.getByRole("button", { name: "Reading list", exact: true }).click();
    else {
      await act(() => startLocalApp("reading"));
      await option("Preview");
      if (action === "localSave")
        await page.getByRole("button", { name: "Keep", exact: true }).click();
    }
    await expect.element(screen.getByText(/This version was blocked/)).toBeVisible();
    expect(screen.container.querySelector("iframe")).toBeNull();
    expect(mocks.recover).not.toHaveBeenCalled();
    const remove = screen.getByRole("button", { name: "Remove app", exact: true });
    mocks.confirm.mockResolvedValueOnce(false);
    await remove.click();
    await expect.element(remove).toBeEnabled();
    expect(mocks.source).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "localRemove" }),
    );
    await remove.click();
    await vi.waitFor(() =>
      expect(mocks.source).toHaveBeenCalledWith({
        action: "localRemove",
        id: "reading",
        ...(action === "localOpen" ? {} : { draftOnly: true }),
        ...(action === "localOpenPreview" ? { reviewedUrl: "about:blank#blocked" } : {}),
        ...(action === "localSave" ? { reviewedUrl: "about:blank#preview" } : {}),
      }),
    );
  },
);

it.each(["preview", "save", "auto-save", "saved version", "build recovery"])(
  "preserves the live document after a withdrawal during %s",
  async (step) => {
    using fixture = setup();
    fixture.state.saved = 1;
    fixture.state.ready = step !== "build recovery";
    if (step === "build recovery")
      mocks.recover.mockImplementationOnce(({ execute }) => execute(new AbortController().signal));
    if (step === "auto-save") {
      mocks.route = { kind: "server", threadRef: { environmentId: "local", threadId: "reading" } };
      mocks.turn = { mode: "auto", running: true, runId: "blocked-update" };
    }
    const original = mocks.source.getMockImplementation()!;
    const blockedAction =
      step === "build recovery"
        ? "localVerify"
        : step === "preview" || step === "saved version"
          ? "localPreview"
          : "localSave";
    mocks.source.mockImplementation(async (request) => {
      if (request.action === blockedAction)
        throw new Error(
          step === "saved version"
            ? "CommunityAppsError: This app revision was blocked and can’t be installed."
            : "CommunityAppsError: This app update was blocked for safety.",
        );
      return original(request);
    });
    await using screen = await renderLauncher();
    await screen.getByRole("button", { name: "Reading list", exact: true }).click();
    await option("Edit with agent");
    const saved = screen.container.querySelector("iframe")!;
    const field = saved.contentDocument!.createElement("input");
    field.value = "Unsaved note";
    saved.contentDocument!.body.append(field);
    if (step === "auto-save") {
      mocks.turn = { ...mocks.turn, running: false };
      await act(() => setEditor("local:reading", true));
    } else {
      await option("Refresh preview");
      if (step === "save") {
        await vi.waitFor(() => expect(saved.hidden).toBe(true));
        await option("Save changes");
      }
    }
    if (step === "saved version") {
      await expect.element(screen.getByText(/Save or export your work/)).toBeVisible();
      mocks.confirm.mockResolvedValueOnce(false);
      await screen.getByRole("button", { name: "Remove app", exact: true }).click();
    } else {
      await expect.element(screen.getByText(/This update was blocked/)).toBeVisible();
      expect(screen.getByRole("button", { name: "Remove app", exact: true }).query()).toBeNull();
      expect(saved.hidden).toBe(false);
      await screen.getByRole("button", { name: "Discard update" }).click();
      await expect.element(screen.getByText(/This update was blocked/)).not.toBeInTheDocument();
      expect(mocks.source).toHaveBeenCalledWith({ action: "localDiscard", id: "reading" });
    }
    expect(screen.container.querySelector("iframe")).toBe(saved);
    expect(saved.contentDocument!.querySelector("input")?.value).toBe("Unsaved note");
    expect(mocks.recover).toHaveBeenCalledTimes(step === "build recovery" ? 1 : 0);
    expect(fixture.state.saved).toBe(1);
  },
);

it("restores editing and publishing only after Undo opens a clean version", async () => {
  using fixture = setup();
  fixture.state.saved = 2;
  fixture.state.ready = true;
  const original = mocks.source.getMockImplementation()!;
  mocks.source.mockImplementation(async (request) => {
    if (request.action === "githubStatus") return { github: { update: "a".repeat(40) } };
    if (request.action === "localPreview" && fixture.state.saved === 2)
      throw new Error("This app revision was blocked and can’t be installed.");
    return original(request);
  });
  await using screen = await renderLauncher();
  await screen.getByRole("button", { name: "Reading list", exact: true }).click();
  await option("Edit with agent");
  await option("Refresh preview");
  const warning = screen.getByText(/Save or export your work/);
  await expect.element(warning).toBeVisible();
  await options().click();
  expect(item("Publish app").query()).toBeNull();
  expect(item("Update from GitHub").query()).toBeNull();
  await item("Undo last save").click();
  await expect.element(warning).not.toBeInTheDocument();
  await options().click();
  await expect.element(item("Publish app")).toBeEnabled();
  await expect.element(item("Update from GitHub")).toBeEnabled();
  await item("Refresh preview").click();
  await options().click();
  await expect.element(item("Save changes")).toBeEnabled();
});

it("closes only the isolated update window on a blocked save", async () => {
  using fixture = setup();
  fixture.state.saved = 1;
  fixture.state.ready = true;
  const saved = "t3code-dev://reading-saved.localapp.invalid/";
  const update = "t3code-dev://reading-v1.localapp.invalid/";
  const original = mocks.source.getMockImplementation()!;
  mocks.source.mockImplementation(async (request) => {
    if (request.action.startsWith("localView")) return {};
    if (request.action === "localOpen") return { url: saved, crossOriginIsolated: true };
    if (request.action === "localPreview") return { url: update, crossOriginIsolated: true };
    if (request.action === "localSave") throw new Error("This app update was blocked for safety.");
    return original(request);
  });
  await using screen = await renderLauncher();
  await screen.getByRole("button", { name: "Reading list", exact: true }).click();
  await option("Edit with agent");
  await option("Refresh preview");
  await option("Save changes");
  await expect.element(screen.getByText(/This update was blocked/)).toBeVisible();
  await screen.getByRole("button", { name: "Discard update" }).click();
  await expect.element(screen.getByText(/This update was blocked/)).not.toBeInTheDocument();
  const views = mocks.source.mock.calls.flatMap(([r]) =>
    r.action === "localViewOpen" || r.action === "localViewClose" ? [r] : [],
  );
  expect(views).toEqual([
    { action: "localViewOpen", id: "reading", reviewedUrl: saved },
    { action: "localViewOpen", id: "reading", reviewedUrl: update },
    { action: "localViewClose", id: "reading", reviewedUrl: update },
  ]);
});

it("keeps an isolated preview after recovering from a stale save", async () => {
  using fixture = setup();
  using toast = vi.spyOn(toastManager, "add");
  await using screen = await renderLauncher();
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  const frame = () => screen.container.querySelector("iframe");
  await button("Create new app").click();
  await expect.element(screen.getByText("Compact chat")).toBeVisible();
  await option("Preview");
  await expect.element(screen.getByRole("alert")).toBeVisible();
  expect(screen.container.textContent).not.toContain("/private/project");
  expect(frame()).toBeNull();
  fixture.state.ready = true;
  await option("Preview");
  await expect.element(options()).toBeEnabled();
  expect(frame()?.getAttribute("sandbox")).toBe(
    "allow-scripts allow-same-origin allow-forms allow-modals",
  );
  expect(frame()?.getAttribute("src")).toBe("about:blank#preview");
  // Read the actual submit event, which the iframe can block even when scripts run.
  await vi.waitFor(() => expect(frame()?.contentDocument?.body).toBeTruthy());
  const doc = frame()!.contentDocument!;
  const form = doc.createElement("form");
  const submitted = vi.fn((event: SubmitEvent) => event.preventDefault());
  form.addEventListener("submit", submitted);
  doc.body.append(form);
  form.requestSubmit();
  expect(submitted).toHaveBeenCalledOnce();
  const input = doc.createElement("input");
  form.append(input);
  input.value = "unsaved";
  const refresh = Promise.withResolvers<Record<string, unknown>>();
  mocks.source.mockReturnValueOnce(refresh.promise);
  await option("Refresh preview");
  await expect.element(options()).toBeDisabled();
  refresh.reject(new Error("Invalid metadata"));
  await expect.element(screen.getByRole("alert")).toBeVisible();
  expect(frame()?.contentDocument?.querySelector("input")?.value).toBe("unsaved");
  await expect.element(button("Keep")).toBeDisabled();
  await option("Refresh preview");
  await expect.element(options()).toBeEnabled();
  fixture.state.changed = true;
  await page.getByRole("button", { name: "Keep", exact: true }).click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  expect(mocks.source).toHaveBeenCalledWith({
    action: "localSave",
    id: "reading",
    reviewedUrl: "about:blank#preview",
  });
  expect(fixture.state.saved).toBe(0);
  expect(toast).not.toHaveBeenCalled();
  await expect.element(button("Keep")).toBeDisabled();
  await act(() => closeEditor("local:reading"));
  await button("Reading list").click();
  expect(mocks.source).not.toHaveBeenCalledWith({ action: "localOpen", id: "reading" });
  fixture.state.changed = false;
  await option("Preview");
  await page.getByRole("button", { name: "Keep", exact: true }).click();
  await vi.waitFor(() => expect(frame()?.getAttribute("src")).toBe("about:blank#saved"));
  expect(fixture.state.saved).toBe(1);
  expect(toast).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ type: "success", title: "Saved to My Apps" }),
  );
  expect(mocks.chat.mock.calls).toEqual([["/projects/reading", ""]]);
});

it("renames a saved app without reloading the running frame", async () => {
  using fixture = setup();
  fixture.state.saved = 1;
  await using screen = await renderLauncher();
  await screen.getByRole("button", { name: "Reading list", exact: true }).click();
  const frame = screen.container.querySelector("iframe");
  await option("Rename…");
  const input = page.getByRole("textbox", { name: "App name" });
  await input.fill("   ");
  await expect.element(page.getByRole("button", { name: "Rename", exact: true })).toBeDisabled();
  await input.fill("  Books  ");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(frame?.title).toBe("Books"));
  expect(screen.container.querySelector("iframe")).toBe(frame);
  expect(mocks.source).toHaveBeenCalledWith({
    action: "localRename",
    id: "reading",
    displayName: "Books",
  });
});

it("reopens a saved app, edits it and removes it only after confirmation", async () => {
  using fixture = setup();
  fixture.state.saved = 1;
  fixture.state.ready = true;
  fixture.state.broken = true;
  await using screen = await renderLauncher();
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  const frame = () => screen.container.querySelector("iframe");
  await button("Reading list").click();
  await options().click();
  await expect.element(item("Preview")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  expect(frame()).toBeNull();
  fixture.state.broken = false;
  await act(() => closeEditor("local:reading"));
  await button("Reading list").click();
  await options().click();
  await expect.element(item("Edit with agent")).toBeVisible();
  expect(item("Preview").query()).toBeNull();
  expect(item("Refresh preview").query()).toBeNull();
  expect(frame()?.getAttribute("src")).toBe("about:blank#saved");
  await item("Edit with agent").click();
  await expect.element(screen.getByText("Compact chat")).toBeVisible();
  expect(mocks.chat.mock.calls).toEqual([["/projects/reading", ""]]);
  await option("Refresh preview");
  await options().click();
  await expect.element(item("Save changes")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await option("Discard unsaved edits…");
  expect(mocks.confirm).toHaveBeenLastCalledWith(expect.any(String), {
    variant: "destructive",
    confirmLabel: "Discard",
  });
  await vi.waitFor(() => expect(frame()?.getAttribute("src")).toBe("about:blank#saved"));
  await option("Refresh preview");
  await option("Save changes");
  await vi.waitFor(() => expect(frame()?.getAttribute("src")).toBe("about:blank#saved"));
  const beforeUndo = frame();
  await option("Undo last save");
  expect(mocks.confirm).toHaveBeenLastCalledWith(expect.any(String), {
    variant: "destructive",
    confirmLabel: "Restore",
  });
  await vi.waitFor(() => expect(frame()).not.toBe(beforeUndo));
  expect(fixture.state.saved).toBe(1);
  const retained = frame();
  expect(retained?.getAttribute("src")).toBe("about:blank#saved");
  mocks.confirm.mockResolvedValueOnce(false);
  await option("Remove from My Apps");
  expect(mocks.confirm).toHaveBeenLastCalledWith(expect.any(String), {
    variant: "destructive",
    confirmLabel: "Remove",
  });
  await expect.element(options()).toBeEnabled();
  expect(fixture.state.saved).toBe(1);
  expect(frame()).toBe(retained);
  expect(mocks.source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "localRemove" }));
  await option("Remove from My Apps");
  await expect.element(button("Create new app")).toBeVisible();
  expect(mocks.source).toHaveBeenCalledWith({ action: "localRemove", id: "reading" });
  expect(fixture.state.saved).toBe(0);
  expect(frame()).toBeNull();
});

it("reveals a verified import after Stop and allows Discard after its chat leaves the active list", async () => {
  using fixture = setup();
  fixture.state.ready = true;
  mocks.route = { kind: "server", threadRef: { environmentId: "local", threadId: "import" } };
  mocks.turn = { mode: "auto", running: true, runId: "import" };
  await using screen = await renderLauncher();
  await act(() => startImportedApp("reading", "Reading list", "local:import"));
  await vi.waitFor(() => expect(liveTab("local:reading")?.buildThread).toBe("local:import"));
  await act(() =>
    stageVerifiedLocalPreview({
      id: "reading",
      url: "about:blank#verified",
      crossOriginIsolated: false,
    }),
  );
  mocks.turn = { ...mocks.turn, running: false, stopped: true };
  await act(() => setEditor("local:reading", true));
  await expect.element(screen.getByRole("button", { name: "Keep", exact: true })).toBeEnabled();
  expect(liveTab("local:reading")?.buildThread).toBeUndefined();
  expect(screen.container.querySelector("iframe")?.getAttribute("src")).toBe(
    "about:blank#verified",
  );
  fixture.state.buildThread = "local:stored";
  mocks.beforeRemoval.mockResolvedValueOnce(undefined);
  await screen.getByRole("button", { name: "Discard", exact: true }).click();
  await vi.waitFor(() =>
    expect(mocks.source).toHaveBeenCalledWith({
      action: "localRemove",
      id: "reading",
      draftOnly: true,
      buildThread: "local:stored",
      reviewedUrl: "about:blank#verified",
    }),
  );
});

it("keeps a saved app's edits after an auto-mode turn it watched", async () => {
  using fixture = setup();
  fixture.state.saved = 1;
  fixture.state.ready = true;
  mocks.route = { kind: "server", threadRef: { environmentId: "local", threadId: "edit" } };
  mocks.turn = { mode: "auto", running: false, runId: "earlier" };
  await using screen = await renderLauncher();
  const frame = () => screen.container.querySelector("iframe");
  using toast = vi.spyOn(toastManager, "add");
  const saves = () => mocks.source.mock.calls.filter(([request]) => request.action === "localSave");
  async function turn(runId: string) {
    mocks.turn = { ...mocks.turn, running: true, runId };
    await act(() => setEditor("local:reading", true));
    mocks.turn = { ...mocks.turn, running: false };
    await act(() => setEditor("local:reading", true));
  }
  await screen.getByRole("button", { name: "Reading list", exact: true }).click();
  await option("Edit with agent");
  await expect.element(screen.getByText("Compact chat")).toBeVisible();
  // A run that finished before this editor watched it is not this editor's to keep.
  expect(saves()).toEqual([]);
  const before = frame();
  await turn("edit");
  await vi.waitFor(() => expect(frame()).not.toBe(before));
  expect(fixture.state.saved).toBe(2);
  expect(saves()).toEqual([
    [{ action: "localSave", id: "reading", reviewedUrl: "about:blank#preview" }],
  ]);
  const kept = frame();
  expect(kept?.getAttribute("src")).toBe("about:blank#saved");
  fixture.state.same = true;
  await turn("question");
  await vi.waitFor(() => expect(saves()).toHaveLength(2));
  await expect.element(options()).toBeEnabled();
  expect(frame()).toBe(kept);
  mocks.scratch = true;
  await turn("repair");
  expect(saves()).toHaveLength(2);
  mocks.scratch = false;
  const delayed = Promise.withResolvers<Record<string, unknown>>();
  const original = mocks.source.getMockImplementation()!;
  mocks.source.mockImplementation((request) =>
    request.action === "localPreview" ? delayed.promise : original(request),
  );
  await turn("superseded");
  await vi.waitFor(() =>
    expect(mocks.source).toHaveBeenLastCalledWith({ action: "localPreview", id: "reading" }),
  );
  mocks.turn = { ...mocks.turn, mode: "approval-required" };
  await act(async () => {
    await setEditor("local:reading", true);
  });
  await act(async () => {
    delayed.resolve({ url: "about:blank#old" });
    await delayed.promise;
  });
  await turn("reviewed");
  expect(saves()).toHaveLength(2);
  expect(fixture.state.saved).toBe(2);
  expect(toast).not.toHaveBeenCalled();
});

it("leaves a recovered auto-save for review beside the original running app", async () => {
  using fixture = setup();
  fixture.state.ready = true;
  fixture.state.saved = 1;
  fixture.state.changed = true;
  mocks.route = { kind: "server", threadRef: { environmentId: "local", threadId: "reading" } };
  mocks.turn = { mode: "auto", running: true, runId: "edit" };
  const original = mocks.source.getMockImplementation()!;
  mocks.source.mockImplementation(async (request) =>
    request.action === "localVerify"
      ? {
          verification: { status: "ready", appId: "reading", previewUrl: "about:blank#recovered" },
          downloads: true,
        }
      : original(request),
  );
  mocks.recover.mockImplementationOnce(({ execute }) => execute(new AbortController().signal));
  await using screen = await renderLauncher();
  await screen.getByRole("button", { name: "Reading list", exact: true }).click();
  await option("Edit with agent");
  const frame = screen.container.querySelector("iframe");
  expect(frame).not.toBeNull();
  mocks.turn = { ...mocks.turn, running: false };
  await act(() => setEditor("local:reading", true));
  const review = screen.getByRole("button", { name: "Review changes" });
  await expect.element(review).toBeVisible();
  expect(review.element().getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
  expect(screen.container.querySelector("iframe")).toBe(frame);
  expect(mocks.open).not.toHaveBeenCalled();
  expect(mocks.source.mock.calls.filter(([r]) => r.action === "localSave")).toHaveLength(1);
  expect(mocks.source).toHaveBeenCalledWith({
    action: "localVerify",
    id: "reading",
    workspace: "/projects/reading",
    background: true,
  });
  await review.click();
  const pending = screen.container.querySelector("iframe");
  expect(pending?.getAttribute("src")).toBe("about:blank#recovered");
  expect(pending?.sandbox.contains("allow-downloads")).toBe(true);
  expect(fixture.state.saved).toBe(1);
});

it("resumes an Auto save after the editor remounts, in the owning chat only", async () => {
  using fixture = setup();
  fixture.state.saved = 1;
  fixture.state.ready = true;
  const owner = {
    kind: "server" as const,
    threadRef: { environmentId: "local", threadId: "app-chat" },
  };
  mocks.route = owner;
  mocks.turn = { mode: "auto", running: true, runId: "customize" };
  await using screen = await renderLauncher();
  const openApp = screen.getByRole("button", { name: "Reading list", exact: true });
  const saves = () => mocks.source.mock.calls.filter(([request]) => request.action === "localSave");
  await openApp.click();
  await option("Edit with agent");
  await expect.element(screen.getByText("Compact chat")).toBeVisible();
  await act(() => closeEditor("local:reading"));

  mocks.turn = { ...mocks.turn, running: false };
  mocks.route = { ...owner, threadRef: { ...owner.threadRef, threadId: "other-chat" } };
  await openApp.click();
  await act(() => setEditor("local:reading", true));
  expect(saves()).toHaveLength(0);

  mocks.route = owner;
  await act(() => setEditor("local:reading", true));
  await vi.waitFor(() => expect(fixture.state.saved).toBe(2));
  expect(saves()).toHaveLength(1);
});

it("reports a failed reopen without claiming Keep succeeded", async () => {
  using fixture = setup();
  fixture.state.ready = true;
  fixture.state.broken = true;
  await using screen = await renderLauncher();
  using toast = vi.spyOn(toastManager, "add");
  await act(() => startLocalApp("reading"));
  await option("Preview");
  const original = screen.container.querySelector("iframe");
  expect(original).not.toBeNull();
  await page.getByRole("button", { name: "Keep", exact: true }).click();
  await expect.element(screen.getByText(/Could not reopen this app/)).toBeVisible();
  expect(screen.container.querySelector("iframe")).toBe(original);
  await expect.element(options()).toBeEnabled();
  expect(fixture.state.saved).toBe(1);
  expect(toast).not.toHaveBeenCalled();
});

it("recovers a committed save by opening the saved app without repeating the write", async () => {
  using fixture = setup();
  fixture.state.ready = true;
  fixture.state.broken = true;
  mocks.recover.mockImplementationOnce(async ({ execute }) => {
    fixture.state.broken = false;
    return execute(new AbortController().signal);
  });
  await using screen = await renderLauncher();
  await act(() => startLocalApp("reading"));
  await option("Preview");
  await page.getByRole("button", { name: "Keep", exact: true }).click();
  await vi.waitFor(() =>
    expect(screen.container.querySelector("iframe")?.getAttribute("src")).toBe("about:blank#saved"),
  );
  expect(fixture.state.saved).toBe(1);
  expect(mocks.recover).toHaveBeenCalledOnce();
  expect(mocks.open).not.toHaveBeenCalled();
  expect(mocks.chat).not.toHaveBeenCalled();
});

it("verifies failed edits without saving a replacement or exposing a private error", async () => {
  using fixture = setup();
  const original = mocks.source.getMockImplementation()!;
  mocks.source.mockImplementation(async (request) => {
    if (request.action === "localVerify")
      return {
        verification: { status: "ready", appId: "reading", previewUrl: "about:blank#verified" },
      };
    return original(request);
  });
  mocks.recover.mockImplementationOnce(({ execute }) => execute(new AbortController().signal));
  await using screen = await renderLauncher();
  await act(() => startLocalApp("reading"));
  await option("Preview");
  await expect.element(page.getByRole("button", { name: "Keep", exact: true })).toBeEnabled();
  expect(screen.container.querySelector("iframe")?.getAttribute("src")).toBe(
    "about:blank#verified",
  );
  expect(screen.getByRole("alert").query()).toBeNull();
  expect(fixture.state.saved).toBe(0);
  expect(mocks.recover).toHaveBeenCalledOnce();
  expect(JSON.stringify(mocks.recover.mock.calls)).not.toContain("/private");
  expect(mocks.open).not.toHaveBeenCalled();
});

it("keeps an unsaved note when opening and closing a local app listing twice", async () => {
  using fixture = setup();
  fixture.state.saved = 1;
  await using screen = await renderLauncher();
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  await button("Reading list").click();
  await option("Edit with agent");
  await expect.element(screen.getByText("Compact chat")).toBeVisible();
  const frame = screen.container.querySelector("iframe")!;
  await vi.waitFor(() => expect(frame.contentDocument?.body).toBeTruthy());
  const note = frame.contentDocument!.createElement("input");
  note.value = "Finish chapter three";
  frame.contentDocument!.body.append(note);
  for (let attempt = 0; attempt < 2; attempt++) {
    await option("Publish app");
    await button("Close listing").click();
    if (attempt === 0) {
      await act(() => startLocalApp("other"));
      await options().click();
      await expect.element(item("Discard draft")).toBeVisible();
      expect(item("Publish app").query()).toBeNull();
      mocks.confirm.mockResolvedValueOnce(false);
      await item("Discard draft").click();
      expect(mocks.confirm).toHaveBeenLastCalledWith(expect.any(String), {
        variant: "destructive",
        confirmLabel: "Discard",
      });
      await act(() => setEditor("local:reading", true));
    }
    const current = screen.container.querySelector("iframe");
    expect(current?.contentDocument?.querySelector("input")?.value).toBe("Finish chapter three");
    expect(current).toBe(frame);
  }
  expect(mocks.source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "localSave" }));
});

it("opens Publish app from My Apps once and keeps the listing beside chat", async () => {
  using fixture = setup();
  fixture.state.saved = 1;
  await using screen = await renderLauncher();
  await expect
    .element(screen.getByRole("button", { name: "Share", exact: true }))
    .not.toBeInTheDocument();
  await screen
    .getByRole("button", { name: "Reading list", exact: true })
    .click({ button: "right" });
  mocks.track.mockClear();
  await item("Publish app").click();
  await expect.element(options()).toBeVisible();
  expect(mocks.chat).not.toHaveBeenCalled();
  await act(() => setEditor("local:reading", true));
  await expect.element(screen.getByText("Compact chat")).toBeVisible();
  await expect.element(screen.getByRole("region", { name: "Listing" })).toBeVisible();
  expect(mocks.track).toHaveBeenCalledExactlyOnceWith("app", "my_apps_menu");
  await screen.getByRole("button", { name: "Close listing" }).click();
  await option("Publish app");
  await expect.element(screen.getByRole("region", { name: "Listing" })).toBeVisible();
  expect(mocks.track).toHaveBeenLastCalledWith("app", "app_chat");
  expect(mocks.track).toHaveBeenCalledTimes(2);
});

it("surfaces actionable preview errors without leaking host paths and opens COI views for verified previews", async () => {
  using fixture = setup();
  const extraCalls: Array<{ action: string; id?: string; reviewedUrl?: string }> = [];
  const baseImpl = mocks.source.getMockImplementation()!;
  let previewError = "public/.htaccess: hidden files are not served. Remove dotfiles when copying.";
  mocks.source.mockImplementation(
    async (req: { action: string; id?: string; reviewedUrl?: string }) => {
      if (
        req.action === "localViewOpen" ||
        req.action === "localViewBounds" ||
        req.action === "localViewClose"
      ) {
        extraCalls.push(req);
        return {};
      }
      if (req.action === "localPreview" && previewError) {
        throw new Error(previewError);
      }
      if (req.action === "localPreview") {
        return { url: "t3code-dev://reading-v1.localapp.invalid/", crossOriginIsolated: true };
      }
      return baseImpl(req);
    },
  );

  await using screen = await renderLauncher();
  await act(() => startLocalApp("reading", undefined, "openDAW"));
  await option("Preview");
  await expect.element(screen.getByRole("alert")).toBeVisible();
  expect(screen.getByRole("alert").element().textContent).toContain("public/.htaccess");
  expect(screen.container.querySelector("iframe")).toBeNull();

  // Verified preview stages directly in the editor and uses the top-level WebContentsView for COI apps.
  previewError = "";
  await act(() =>
    stageVerifiedLocalPreview({
      id: "reading",
      url: "t3code-dev://reading-v1.localapp.invalid/",
      crossOriginIsolated: true,
    }),
  );
  await vi.waitFor(() =>
    expect(extraCalls).toContainEqual({
      action: "localViewOpen",
      id: "reading",
      reviewedUrl: "t3code-dev://reading-v1.localapp.invalid/",
    }),
  );
  expect(screen.container.querySelector("iframe")).toBeNull();
  expect(screen.container.querySelector('[data-launcher-coi-view="reading"]')).not.toBeNull();
  await expect.element(page.getByRole("button", { name: "Keep", exact: true })).toBeEnabled();
  expect(fixture.state.saved).toBe(0);

  // A later failed, blocked or repairable verification withdraws the staged readiness.
  await act(() =>
    stageVerifiedLocalPreview({ id: "reading", url: "", crossOriginIsolated: false }),
  );
  await expect
    .element(page.getByRole("button", { name: "Keep", exact: true }))
    .not.toBeInTheDocument();
  expect(fixture.state.saved).toBe(0);
});
