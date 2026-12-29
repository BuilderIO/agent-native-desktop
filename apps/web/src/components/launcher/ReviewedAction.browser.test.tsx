import "~/index.css";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import { page } from "vite-plus/test/browser";
import { SidebarModCard, sidebarListing } from "./SidebarModCard";
import { createModJobStore, modJobStore } from "./modJobs";
import { markChatTabClosed, rememberThreadLayout } from "~/appChatStore";
import { ReviewedAction } from "./ReviewedAction";
import { ModBatchRow } from "./ModManageMenu";
import { trackModInstall } from "./modInstallProgress";
import type { ReviewedMod, ReviewedMods } from "./useReviewedMods";

vi.mock("~/state/environments", async (original) => ({
  ...(await original<typeof import("~/state/environments")>()),
  readPrimaryEnvironmentId: () => "local",
  usePrimaryEnvironmentId: () => "local",
}));

const shells = vi.hoisted(
  () =>
    new Map<string, { archivedAt: string | null; deletedAt?: string; settledOverride?: string }>(),
);
vi.mock("~/state/entities", async (original) => ({
  ...(await original<typeof import("~/state/entities")>()),
  readThreadShell: (ref: { threadId: string }) => shells.get(ref.threadId) ?? null,
  useQuietThreadShell: (ref: { threadId: string } | null) =>
    ref ? (shells.get(ref.threadId) ?? null) : null,
}));

const saved = vi.hoisted(() => ({
  hasBackgroundAction: vi.fn(() => false),
  openBackgroundAction: vi.fn(),
  registerReviewedModUpdate: vi.fn(),
}));
vi.mock("./backgroundAction", () => saved);

const installs = vi.hoisted(() => ({
  needingAI: vi.fn((_app: string, _mod: string): unknown => undefined),
}));
vi.mock("./installSession", async (original) => ({
  ...(await original<typeof import("./installSession")>()),
  pendingModInstall: installs.needingAI,
}));

const openModChat = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("./modAppChat", () => ({ openModChat }));

const chat = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("chat-1") };
const base: ReviewedMod = {
  id: "excalidraw:dark",
  appId: "excalidraw",
  name: "Dark",
  description: "",
  installed: false,
  canUndo: false,
  phase: "building",
};
const controller = {
  items: [],
  busy: true,
  canRetry: false,
  cancel: vi.fn(),
} as unknown as ReviewedMods;

function view(item: ReviewedMod) {
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <ReviewedAction item={item} controller={controller} />
    </GTProvider>
  );
}

it("shows only the spinner for a patch install with no agent running", async () => {
  await using screen = await render(view({ ...base }));
  await expect.element(screen.getByRole("progressbar")).toBeVisible();
  expect(screen.getByRole("button", { name: /progress|chat/i }).query()).toBeNull();
});

it("offers Connect AI and Cancel in place of the spinner while a Get waits for AI", async () => {
  const waiting = { state: "connecting", proceed: vi.fn(), cancel: vi.fn() };
  installs.needingAI.mockImplementation((app, mod) =>
    app === base.appId && mod === base.id ? waiting : undefined,
  );
  using _reset = { [Symbol.dispose]: () => void installs.needingAI.mockReset() };
  await using screen = await render(sidebar({ ...base, phase: "waiting", installChat: true }, 320));
  expect(screen.getByRole("progressbar").query()).toBeNull();
  await screen.getByRole("button", { name: "Connect AI to finish installing Dark" }).click();
  expect(waiting.proceed).toHaveBeenCalledOnce();
  await screen.getByRole("button", { name: "Cancel Dark" }).click();
  expect(controller.cancel).toHaveBeenCalledExactlyOnceWith(base.id);
  const card = screen.getByRole("article").element();
  expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth);
});

it("keeps the same repair chat available after the agent stops", async () => {
  await using screen = await render(view({ ...base, adaptationChat: chat }));
  openModChat.mockClear();
  const progress = screen.getByRole("progressbar").element();
  const link = screen.getByRole("button", { name: "View chat" });
  await expect.element(link).toBeVisible();
  expect(
    progress.compareDocumentPosition(link.element()) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(openModChat).not.toHaveBeenCalled();
  await screen.rerender(
    view({ ...base, phase: "failed", adaptationChat: chat, failure: { kind: "conflict" } }),
  );
  expect(screen.getByRole("button", { name: "Retry Dark" }).query()).toBeNull();
  await expect.element(screen.getByText("This conflicts with another change")).toBeVisible();
  expect(screen.container.textContent).not.toContain("Retry to resolve");
  const cont = screen.getByRole("button", { name: "Continue in chat" });
  await expect.element(cont).toBeVisible();
  await cont.click();
  expect(openModChat).toHaveBeenCalledWith(expect.anything(), chat);
});

const sidebar = (row: ReviewedMod, width: number) => (
  <GTProvider translations={{ en: {} }} locale="en">
    <div className="bg-background px-4 text-foreground" style={{ width }}>
      <SidebarModCard listing={sidebarListing(row)} mods={controller} onSelect={vi.fn()} />
    </div>
  </GTProvider>
);

it.each([320, 360])("keeps repair controls reachable in a %ipx mods sidebar", async (width) => {
  const item = {
    ...base,
    phase: "preparing" as const,
    name: "Fixed Dark Mode",
    adaptationChat: chat,
  };
  await using screen = await render(sidebar(item, width));
  const card = screen.getByRole("article").element();
  await page.screenshot({ element: card, path: `test-results/a03-after-${width}.png` });
  expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth);
  await expect.element(screen.getByRole("button", { name: "View chat" })).toBeVisible();
  await screen.getByRole("button", { name: "Cancel Fixed Dark Mode" }).click();
  expect(controller.cancel).toHaveBeenCalledWith(item.id);
  await screen.rerender(
    sidebar({ ...item, phase: "failed", failure: { kind: "conflict" } }, width),
  );
  const panel = screen.container.firstElementChild!;
  expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth);
  expect(screen.getByRole("button", { name: /Retry/ }).query()).toBeNull();
  await expect.element(screen.getByText("This conflicts with another change")).toBeVisible();
  await page.screenshot({ element: panel, path: `test-results/a03-blocked-${width}.png` });
  await screen.getByRole("button", { name: "Continue in chat" }).click();
  expect(openModChat).toHaveBeenCalledWith(expect.anything(), chat);
});

it("reattaches only to the newest matching repair attempt after a reload", async () => {
  const item = {
    ...base,
    id: "excalidraw:reload",
    phase: "failed" as const,
    attempt: {
      id: "one",
      operation: "install" as const,
      requestedId: "excalidraw:reload",
      phase: "failed" as const,
    },
  };
  const job = modJobStore.begin([item.id], [item])!;
  modJobStore.patch(job.id, (j) => ({
    ...j,
    items: j.items.map((row) => ({ ...row, attemptId: "one" })),
    chat: "ready",
    thread: chat,
    asked: true,
    repairMessageId: "message-one",
    repairRequestId: "copy-one",
    status: "failed",
  }));
  openModChat.mockClear();
  await using screen = await render(view(item));
  const link = screen.getByRole("button", { name: "Continue in chat" });
  await expect.element(link).toBeVisible();
  await link.click();
  expect(openModChat).toHaveBeenCalledExactlyOnceWith(expect.anything(), chat);
  await screen.rerender(view({ ...item, attempt: { ...item.attempt, id: "two" } } as ReviewedMod));
  expect(link.query()).toBeNull();
  await screen.rerender(view({ ...base, id: item.id, phase: "failed" }));
  expect(link.query()).toBeNull();
});

const idle: ReviewedMod = { ...base, name: "Code window", phase: "idle", setupGB: 4 };

it("offers Update, not Get, for an installed older version, and Get only when not installed", async () => {
  const update = vi.fn(async () => {});
  const withUpdate = { ...controller, busy: false, update } as unknown as ReviewedMods;
  const show = (item: ReviewedMod) => (
    <GTProvider translations={{ en: {} }} locale="en">
      <ReviewedAction item={item} controller={withUpdate} />
    </GTProvider>
  );
  await using older = await render(show({ ...idle, installed: true, updateAvailable: true }));
  expect(older.getByRole("button", { name: /^Get / }).query()).toBeNull();
  await older.getByRole("button", { name: "Update Code window" }).click();
  expect(update).toHaveBeenCalledWith(idle.id);
  await using current = await render(show({ ...idle, installed: true }));
  expect(current.getByRole("button", { name: /^(Get|Update) / }).query()).toBeNull();
  await using fresh = await render(show(idle));
  await expect.element(fresh.getByRole("button", { name: "Get Code window" })).toBeVisible();
});

it("identifies the queued item on the spinner without a ticking timer", async () => {
  await using screen = await render(view({ ...base, phase: "waiting" }));
  await expect.element(screen.getByRole("progressbar", { name: "Queued Dark" })).toBeVisible();
  expect(screen.getByText(/\d+s/).query()).toBeNull();
});

it("keeps management available after a failed update but hides it for a failed Get", async () => {
  await using screen = await render(view({ ...base, phase: "failed", canUndo: true }));
  await expect.element(screen.getByRole("button", { name: "Retry Dark" })).toBeVisible();
  const manage = screen.getByRole("button", { name: "Manage Dark" });
  expect(manage.query()).toBeNull();
  await screen.rerender(view({ ...base, phase: "failed", installed: true, operation: "update" }));
  await expect.element(manage).toBeVisible();
});

it("keeps the failed update's chat beside Manage and retries the update from the menu", async () => {
  const item: ReviewedMod = {
    ...base,
    installed: true,
    operation: "update",
    phase: "failed",
    adaptationChat: chat,
  };
  const retry = vi.fn();
  const install = vi.fn();
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ReviewedAction
        item={item}
        controller={{ ...controller, busy: false, items: [item], retry, install }}
        management
      />
    </GTProvider>,
  );
  openModChat.mockClear();
  await screen.getByRole("button", { name: "Continue in chat" }).click();
  expect(openModChat).toHaveBeenCalledExactlyOnceWith(expect.anything(), chat);
  expect(screen.getByRole("button", { name: /Retry/ }).query()).toBeNull();
  await screen.getByRole("button", { name: "Manage Dark" }).click();
  await page.getByRole("menuitem", { name: "Retry", exact: true }).click();
  expect(retry).toHaveBeenCalledExactlyOnceWith(item.id);
  expect(install).not.toHaveBeenCalled();
});

it.each(["idle", "failed", "cancelled"] as const)(
  "keeps Update or Retry available for a %s row while another app builds",
  async (phase) => {
    const item: ReviewedMod = {
      ...base,
      installed: true,
      canUndo: true,
      updateAvailable: true,
      phase,
    };
    if (phase !== "idle") {
      item.operation = "update";
      item.attempt = { id: "update-1", requestedId: base.id, operation: "update", phase };
    }
    const update = vi.fn();
    const retry = vi.fn();
    const other = { ...base, id: "mail:labels", appId: "mail" };
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <ReviewedAction
          item={item}
          controller={{ ...controller, items: [other, item], update, retry }}
          management
        />
      </GTProvider>,
    );
    await screen.getByRole("button", { name: "Manage Dark" }).click();
    for (const name of ["Undo last change", "Uninstall mod"]) {
      await expect
        .element(page.getByRole("menuitem", { name }))
        .toHaveAttribute("aria-disabled", "true");
    }
    await page.getByRole("menuitem", { name: phase === "idle" ? "Update" : "Retry" }).click();
    expect(phase === "idle" ? update : retry).toHaveBeenCalledExactlyOnceWith(item.id);
    expect(phase === "idle" ? retry : update).not.toHaveBeenCalled();
  },
);

it("keeps Manage locked for blocked updates and non-update actions while busy", async () => {
  const show = (item: ReviewedMod) => (
    <GTProvider translations={{ en: {} }} locale="en">
      <ReviewedAction item={item} controller={controller} management />
    </GTProvider>
  );
  const item: ReviewedMod = { ...base, phase: "idle", installed: true };
  await using screen = await render(show(item));
  const manage = screen.getByRole("button", { name: "Manage Dark" });
  await expect.element(manage).toBeDisabled();
  await screen.rerender(show({ ...item, updateAvailable: true, disabledReason: "Locked" }));
  await expect.element(manage).toBeDisabled();
  await screen.rerender(
    show({ ...item, updateAvailable: true, phase: "failed", operation: "remove" }),
  );
  await expect.element(manage).toBeDisabled();
});

it("states unavailable Undo directly without offering a Retry button", async () => {
  await using screen = await render(
    view({
      ...base,
      installed: true,
      canUndo: false,
      operation: "undo",
      phase: "failed",
      failure: { kind: "operation-unavailable" },
    }),
  );
  await expect.element(screen.getByText("This change can no longer be undone.")).toBeVisible();
  expect(screen.getByRole("button", { name: /Retry/ }).query()).toBeNull();
  expect(screen.getByRole("button", { name: /Continue in chat|View chat/ }).query()).toBeNull();
});

it("restores Manage instead of retrying a cancelled uninstall", async () => {
  const item = { ...base, installed: true, operation: "remove" as const };
  await using screen = await render(sidebar(item, 360));
  await screen.getByRole("button", { name: "Cancel Dark" }).click();
  expect(controller.cancel).toHaveBeenCalledWith(item.id);
  await screen.rerender(sidebar({ ...item, phase: "cancelled" }, 360));
  expect(screen.getByRole("button", { name: "Retry Dark" }).query()).toBeNull();
  await expect.element(screen.getByRole("button", { name: "Manage Dark" })).toBeVisible();
});

it("shows Get cancellation immediately and offers Retry only after confirmation", async () => {
  const item = { ...base, name: "Slides sidebar", phase: "preparing" as const };
  const card = (row: ReviewedMod) => sidebar(row, 360);
  await using screen = await render(card(item));
  const capture = (state: string) =>
    page.screenshot({
      element: screen.getByRole("article").element(),
      path: `test-results/a19-${state}.png`,
    });
  await capture("preparing");
  await screen.getByRole("button", { name: "Cancel Slides sidebar" }).click();
  await screen.rerender(card({ ...item, stopping: true }));
  expect(screen.getByRole("button", { name: /Cancel|Retry/ }).query()).toBeNull();
  await expect
    .element(screen.getByRole("progressbar", { name: "Stopping… Slides sidebar" }))
    .toBeVisible();
  await capture("stopping");
  await screen.rerender(card({ ...item, phase: "building", applying: true }));
  await expect
    .element(screen.getByRole("progressbar"))
    .toHaveAttribute("aria-description", "Building app");
  expect(screen.getByRole("button", { name: /Cancel|Retry/ }).query()).toBeNull();
  await screen.rerender(card({ ...item, phase: "cancelled" }));
  await expect.element(screen.getByRole("button", { name: "Retry Slides sidebar" })).toBeVisible();
  await capture("retry");
});

it("opens the saved update chat without starting another update", async () => {
  saved.hasBackgroundAction.mockReturnValue(true);
  try {
    await using screen = await render(
      view({
        ...base,
        installed: true,
        updateAvailable: true,
        operation: "update",
        phase: "failed",
      }),
    );
    expect(screen.getByRole("button", { name: /Retry/ }).query()).toBeNull();
    await screen.getByRole("button", { name: "Continue in chat" }).click();
    expect(saved.openBackgroundAction).toHaveBeenCalledWith(
      { appId: base.appId, modId: base.id, action: "update" },
      screen.router,
    );
  } finally {
    saved.hasBackgroundAction.mockReturnValue(false);
  }
});

it("opens the same Store conversation after a reviewed mod finishes and its row remounts", async () => {
  openModChat.mockClear();
  const item = { ...base, id: "excalidraw:progress", installChat: true };
  trackModInstall(item.appId, item.id, Promise.resolve(chat), new AbortController().signal);
  await using screen = await render(view(item));
  await screen.getByRole("button", { name: "View progress" }).click();
  expect(openModChat).toHaveBeenCalledExactlyOnceWith(screen.router, chat, {
    progressFor: item.appId,
  });
  openModChat.mockClear();
  await screen.rerender(<div />);
  const failed = {
    ...item,
    phase: "failed",
    adaptationChat: chat,
    failure: { kind: "network" },
  } as const;
  await screen.rerender(view(failed));
  await expect.element(screen.getByRole("button", { name: "Get Dark" })).toBeVisible();
  await expect.element(screen.getByText("Check your connection and try again.")).toBeVisible();
  await screen.rerender(<ModBatchRow value={{ queued: false }}>{view(failed)}</ModBatchRow>);
  await expect.element(screen.getByText("Check your connection.")).toBeVisible();
  await screen.getByRole("button", { name: "Continue in chat" }).click();
  expect(openModChat).toHaveBeenCalledExactlyOnceWith(screen.router, chat);
  openModChat.mockClear();
  await screen.rerender(view({ ...item, installed: true, phase: "installed" }));
  expect(openModChat).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "View chat" }).click();
  expect(openModChat).toHaveBeenCalledExactlyOnceWith(screen.router, chat, {
    progressFor: item.appId,
  });
});

it("keeps the sidebar open and links the mod conversation during and after Get", async () => {
  openModChat.mockClear();
  const item = { ...base, id: "excalidraw:sidebar-progress", installChat: true };
  trackModInstall(item.appId, item.id, Promise.resolve(chat), new AbortController().signal);
  await using screen = await render(sidebar(item, 320));
  const progress = screen.getByRole("button", { name: "View progress" });
  await expect.element(progress).toBeVisible();
  expect(openModChat).not.toHaveBeenCalled();
  await progress.click();
  expect(openModChat).toHaveBeenCalledExactlyOnceWith(screen.router, chat, {
    progressFor: item.appId,
  });
  await screen.rerender(sidebar({ ...item, installed: true, phase: "installed" }, 320));
  const card = screen.getByRole("article").element();
  expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth);
  await screen.getByRole("button", { name: "View chat" }).click();
  expect(openModChat).toHaveBeenCalledTimes(2);
  expect(openModChat).toHaveBeenLastCalledWith(screen.router, chat, { progressFor: item.appId });
});

it("restores an installed mod's exact chat from history after restart, including the sidebar", async () => {
  const item = { ...base, id: "excalidraw:frames", phase: "installed" as const, installed: true };
  const thread = { ...chat, threadId: ThreadId.make("first-install") };
  const original = createModJobStore();
  const job = original.begin([item.id], [{ ...item, installed: false, phase: "idle" }])!;
  original.patch(job.id, (j) => ({
    ...j,
    chat: "ready",
    installChat: true,
    thread,
    status: "succeeded",
    items: j.items.map((row) => ({ ...row, phase: "installed", attemptId: "saved" })),
  }));
  const restored = createModJobStore();
  using _latest = vi.spyOn(modJobStore, "latestInstall").mockImplementation(restored.latestInstall);
  openModChat.mockClear();
  await using screen = await render(view(item));
  const link = screen.getByRole("button", { name: "View chat" });
  expect(link.query()).toBeNull();
  shells.set(thread.threadId, { archivedAt: null });
  await screen.rerender(view({ ...item }));
  await expect.element(link).toBeVisible();
  expect(openModChat).not.toHaveBeenCalled();
  await link.click();
  expect(openModChat).toHaveBeenCalledExactlyOnceWith(screen.router, thread, {
    progressFor: item.appId,
  });
  await screen.rerender(sidebar(item, 320));
  await expect.element(link).toBeVisible();
  await screen.rerender(view({ ...item, appId: "other" }));
  expect(link.query()).toBeNull();
  await screen.rerender(
    view({
      ...item,
      attempt: {
        requestedId: item.id,
        id: "new",
        phase: "activated",
        operation: "install",
      },
    }),
  );
  expect(link.query()).toBeNull();
  await screen.rerender(view({ ...item }));
  await expect.element(link).toBeVisible();
  shells.delete(thread.threadId);
  await link.click();
  expect(openModChat).toHaveBeenCalledTimes(1);
  for (const hidden of [
    { archivedAt: "2026-12-18" },
    { archivedAt: null, deletedAt: "2026-12-18" },
    { archivedAt: null, settledOverride: "settled" },
  ]) {
    shells.set(thread.threadId, hidden);
    await screen.rerender(view({ ...item }));
    expect(link.query()).toBeNull();
  }
  shells.set(thread.threadId, { archivedAt: null });
  rememberThreadLayout("local:first-install", { tabs: [], active: null, chat: true });
  markChatTabClosed("local:first-install");
  await screen.rerender(view({ ...item }));
  expect(link.query()).toBeNull();
});

it("never looks past a newer Get to a stale chat for an installed mod", async () => {
  const item = { ...base, id: "excalidraw:brush" };
  const thread = { ...chat, threadId: ThreadId.make("stale") };
  shells.set(thread.threadId, { archivedAt: null });
  const job = modJobStore.begin([item.id], [item])!;
  modJobStore.patch(job.id, (j) => ({
    ...j,
    chat: "ready",
    installChat: true,
    thread,
    createdAt: 1,
    status: "succeeded",
    items: j.items.map((row) => ({ ...row, phase: "installed" })),
  }));
  await using screen = await render(view({ ...item, installed: true, phase: "installed" }));
  const link = screen.getByRole("button", { name: "View chat" });
  await expect.element(link).toBeVisible();
  modJobStore.patch(job.id, (j) => ({ ...j, thread: { ...thread, environmentId: "other" } }));
  await expect.element(link).not.toBeInTheDocument();
  modJobStore.patch(job.id, (j) => ({ ...j, thread }));
  await expect.element(link).toBeVisible();
  const newer = modJobStore.begin([item.id], [item])!;
  await expect.element(link).not.toBeInTheDocument();
  for (const state of [
    { status: "cancelled" },
    { status: "failed" },
    { status: "succeeded", superseded: true },
    { status: "succeeded", installChat: false },
  ] as const) {
    await act(async () =>
      modJobStore.patch(newer.id, (j) => ({
        ...j,
        thread,
        chat: "ready",
        installChat: true,
        superseded: false,
        items: j.items.map((row) => ({ ...row, phase: "installed" })),
        ...state,
      })),
    );
    expect(link.query()).toBeNull();
  }
  modJobStore.patch(newer.id, (j) => ({ ...j, installChat: true }));
  await expect.element(link).toBeVisible();
  modJobStore.observe({ busy: false, items: [{ ...item, phase: "idle", installed: false }] });
  await expect.element(link).not.toBeInTheDocument();
});

it.each(["install", "update", "remove"] as const)(
  "offers Retry when MailCraft blocks %s",
  async (operation) => {
    saved.hasBackgroundAction.mockReturnValue(true);
    try {
      await using screen = await render(
        view({
          ...base,
          appId: "mailcraft",
          id: "mailcraft:split",
          name: "Split inbox",
          operation,
          phase: "failed",
          installed: operation !== "install",
          installChat: operation === "install",
          adaptationChat: chat,
          failure: { kind: "mailcraft-running" },
        }),
      );
      expect(screen.container.textContent).toContain(
        "Quit MailCraft first so it can save your work.",
      );
      expect(screen.getByRole("button", { name: /Retry/ }).query()).not.toBeNull();
    } finally {
      saved.hasBackgroundAction.mockReturnValue(false);
    }
  },
);
