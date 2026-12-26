import "~/index.css";
import "~/components/ChatView";
import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { createMemoryHistory } from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import {
  cancelGuestFrameFocus,
  fulfillGuestFrameFocus,
  hasPendingGuestFrameFocus,
} from "@agent-native/shell/workspaceAppFocus";
import { confirmDialogsFor } from "~/confirmDialog";

const readConfirmDialogState = () => confirmDialogsFor(window).read();
const respondToConfirmDialog = (confirmed: boolean) => {
  const queue = confirmDialogsFor(window);
  queue.respond(queue.read(), confirmed);
};
const completeConfirmDialogClose = () => {
  const queue = confirmDialogsFor(window);
  queue.completeClose(queue.read());
};
import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { useLauncherThreads } from "~/launcherThreadTabs";
import { getRouter } from "~/router";
import { waitForProject } from "~/state/entities";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  dispatchedCommands,
  installFakeEnvironment,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";
import { appThread } from "./appThread";
import { readThreadLayout, rememberThreadLayout } from "~/appChatStore";
import { showThreadTab } from "~/launcherThreadTabs";
import {
  acquire,
  rememberNativeInstall,
  activeEditor,
  closeEditor,
  editors,
  liveTab,
  noteModChanges,
  openPhotoCopy,
  setEditor,
} from "./library";
import { reopenEditor } from "./reopenEditor";
import { GTProvider } from "gt-react";
import { ModReopenNotice } from "./ModReopenNotice";
import type { ReviewedMod } from "./useReviewedMods";

vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);
const project = { environmentId: ENVIRONMENT_ID, id: PROJECT_ID };
const starts = vi.hoisted(() => ({ count: 0 }));
vi.mock("~/hooks/useScratchProject", async (original) => ({
  ...(await original<typeof import("~/hooks/useScratchProject")>()),
  useScratchProject: () => ({
    scratchEnvironmentId: () => ENVIRONMENT_ID,
    scratchWorkspaceRootFor: () => null,
    openScratchProject: async () => {
      starts.count++;
      return project;
    },
  }),
}));
vi.mock("./sourceClient", async (original) => ({
  ...(await original<typeof import("./sourceClient")>()),
  hasT3: true,
  hasSource: true,
  source: vi.fn(async () => ({})),
}));
// Passes through, so a test can await the Reopen the notice started.
vi.mock("./reopenEditor", async (original) => {
  const actual = await original<typeof import("./reopenEditor")>();
  return { ...actual, reopenEditor: vi.fn(actual.reopenEditor) };
});
vi.hoisted(() => {
  vi.stubGlobal("launcherPackages", {
    ensure: async (id: string) => ({
      url: location.protocol + "//" + id + ".artcraft.invalid/",
      version: "0.24.6",
      checkedAt: 1,
    }),
  });
});
const figcraft = vi.hoisted(() => ({ saved: false }));
vi.mock("./FigcraftTabs", async (original) => ({
  ...(await original<typeof import("./FigcraftTabs")>()),
  figcraftSaved: async () => figcraft.saved,
  EditorFrame: ({ editorId }: { editorId: string }) => <div data-guest={editorId} />,
}));

// Answers the Reopen confirmation the way the user would.
async function answer(confirm: boolean) {
  await vi.waitFor(() => expect(readConfirmDialogState().status).toBe("confirming"));
  await act(async () => {
    respondToConfirmDialog(confirm);
    completeConfirmDialogClose();
  });
}

// Reopening an editor to apply a mod, started from the Store, must return to the chat the drawing
// was already in. Home would start a new thread.
it("returns to the editor's own chat after Reopen from the Store", async () => {
  using _environment = installFakeEnvironment([], { providers: [], acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const creates = () => dispatchedCommands().filter((command) => command.type === "thread.create");
  const board = editors.find((app) => app.id === "excalidraw")!;
  try {
    const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false });
    const scratch = await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
    const ref = await appThread(scratch, "editor:excalidraw", board.name, null);
    rememberNativeInstall(board.id, "hosted");
    await acquire({ ...board, url: "about:blank" }, "open");
    showThreadTab(scopedThreadKey(ref), "editor:excalidraw", true, board.name);
    await router.navigate({ to: "/$environmentId/$threadId", params: ref });
    // The user opens the Store, then reopens the drawing from its notice.
    await router.navigate({ to: "/", search: {} });
    const reopened = reopenEditor(board.id, board.name, router, () => "required");
    await answer(true);
    await reopened;
    await vi.waitFor(() => expect(router.state.location.pathname).toContain(ref.threadId));
    await vi.waitFor(() => expect(activeEditor()).toBe(board.id));
    expect(creates()).toHaveLength(1);
  } finally {
    closeEditor(board.id);
    setEditor(null);
    useLauncherThreads.setState(new Map(), true);
  }
});

it("starts the editor's first chat after Reopen when it has none yet", async () => {
  using _environment = installFakeEnvironment([], { providers: [], acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const board = editors.find((app) => app.id === "excalidraw")!;
  try {
    const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false });
    await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
    rememberNativeInstall(board.id, "hosted");
    await acquire({ ...board, url: "about:blank" }, "open");
    const reopened = reopenEditor(board.id, board.name, router, () => "required");
    await answer(true);
    await reopened;
    await vi.waitFor(() =>
      expect(router.state.location.pathname).toContain("/environment-render/"),
    );
    await vi.waitFor(() => expect(activeEditor()).toBe(board.id));
  } finally {
    closeEditor(board.id);
    setEditor(null);
    useLauncherThreads.setState(new Map(), true);
  }
});

it("keeps the other tabs of a saved chat strip when reopening one editor", async () => {
  using _environment = installFakeEnvironment([], { providers: [], acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const board = editors.find((app) => app.id === "excalidraw")!;
  try {
    const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false });
    const scratch = await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
    const ref = await appThread(scratch, "editor:excalidraw", board.name, null);
    const key = scopedThreadKey(ref);
    // Only the saved layout remembers this strip, as after a restart.
    rememberThreadLayout(key, {
      tabs: ["editor:photocraft", "editor:excalidraw"],
      active: "editor:excalidraw",
      chat: true,
    });
    useLauncherThreads.setState(new Map(), true);
    rememberNativeInstall(board.id, "hosted");
    await acquire({ ...board, url: "about:blank" }, "open");
    const reopened = reopenEditor(board.id, board.name, router, () => "required");
    await answer(true);
    await reopened;
    await vi.waitFor(() => expect(router.state.location.pathname).toContain(ref.threadId));
    expect(useLauncherThreads.getState().get(key)?.tabs).toEqual([
      "editor:photocraft",
      "editor:excalidraw",
    ]);
    expect(readThreadLayout(key)?.tabs).toEqual(["editor:photocraft", "editor:excalidraw"]);
  } finally {
    closeEditor(board.id);
    setEditor(null);
    useLauncherThreads.setState(new Map(), true);
  }
});

async function mount() {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  const app = await render(<AppRoot router={router} />, { router: false });
  await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
  return { router, app };
}

function cleanup(...ids: string[]) {
  for (const id of ids) closeEditor(id);
  setEditor(null);
  figcraft.saved = false;
  useLauncherThreads.setState(new Map(), true);
}

const photo = editors.find((app) => app.id === "photocraft")!;

// Reopen closes the live guest, so work it cannot vouch for as saved needs an explicit yes.
it("asks before reopening an editor with unknown unsaved work, and Cancel keeps it", async () => {
  using _environment = installFakeEnvironment([], { providers: [], acceptCommands: true });
  try {
    const { router, app } = await mount();
    await using _app = app;
    await acquire({ ...photo, url: "about:blank" }, "open");
    noteModChanges([{ appId: "photocraft", id: "alignment-grid" }]);
    const live = liveTab("photocraft");
    expect(live?.pendingMods?.size).toBe(1);
    const cancelled = reopenEditor("photocraft", "PhotoCraft", router);
    await vi.waitFor(() => expect(readConfirmDialogState().status).toBe("confirming"));
    expect(readConfirmDialogState()).toMatchObject({
      message: expect.stringContaining("PhotoCraft"),
    });
    await userEvent.keyboard("{Escape}");
    await cancelled;
    await act(async () => completeConfirmDialogClose());
    expect(liveTab("photocraft")).toBe(live);
    expect(activeEditor()).toBe("photocraft");
    const confirmed = reopenEditor("photocraft", "PhotoCraft", router);
    await answer(true);
    await confirmed;
    await vi.waitFor(() => expect(liveTab("photocraft")).toBeDefined());
    expect(liveTab("photocraft")).not.toBe(live);
    expect(liveTab("photocraft")?.pendingMods?.size ?? 0).toBe(0);
  } finally {
    cleanup("photocraft");
  }
});

// A photo copy holds its only image in memory: reopening PhotoCraft must leave it alone.
it("reopens PhotoCraft without closing an open photo copy", async () => {
  using _environment = installFakeEnvironment([], { providers: [], acceptCommands: true });
  let copy = "";
  try {
    const { router, app } = await mount();
    await using _app = app;
    setEditor("figcraft");
    const file = new File(["selection"], "Selection.png", { type: "image/png" });
    await openPhotoCopy(file);
    copy = activeEditor()!;
    expect(copy).toMatch(/^photo-copy-/);
    await acquire({ ...photo, url: "about:blank" }, "open");
    noteModChanges([{ appId: "photocraft", id: "alignment-grid" }]);
    expect(liveTab(copy)?.pendingMods?.size).toBe(1);
    await reopenEditor(copy, "PhotoCraft", router, () => "required");
    expect(readConfirmDialogState().status).toBe("idle");
    expect(liveTab(copy)?.photo).toBe(file);
    const reopened = reopenEditor("photocraft", "PhotoCraft", router);
    await answer(true);
    await reopened;
    await vi.waitFor(() => expect(liveTab("photocraft")?.pendingMods?.size ?? 0).toBe(0));
    expect(liveTab(copy)?.photo).toBe(file);
    expect(liveTab(copy)?.pendingMods?.size).toBe(1);
  } finally {
    cleanup(...(copy ? [copy] : []), "photocraft");
  }
});

it("reopens without asking when the editor reports every document saved", async () => {
  using _environment = installFakeEnvironment([], { providers: [], acceptCommands: true });
  const fig = editors.find((app) => app.id === "figcraft")!;
  try {
    const { router, app } = await mount();
    await using _app = app;
    await acquire({ ...fig, url: "about:blank" }, "open");
    noteModChanges([{ appId: "figcraft", id: "alignment-grid" }]);
    const live = liveTab("figcraft");
    figcraft.saved = true;
    await reopenEditor("figcraft", fig.name, router);
    expect(readConfirmDialogState().status).toBe("idle");
    await vi.waitFor(() => expect(liveTab("figcraft")).toBeDefined());
    expect(liveTab("figcraft")).not.toBe(live);
    await vi.waitFor(() => expect(activeEditor()).toBe("figcraft"));
  } finally {
    cleanup("figcraft");
  }
});

// The Store's notice for a reviewed change that needs PhotoCraft reopened, with no edit in the tab.
const reviewed = (reopenRequired: boolean): ReviewedMod => ({
  id: "photocraft:grid",
  appId: "photocraft",
  name: "Grid",
  description: "",
  installed: true,
  phase: "installed",
  canUndo: true,
  reopenRequired,
});
const notice = (item: ReviewedMod) => (
  <GTProvider translations={{ en: {} }} locale="en">
    <ModReopenNotice appId="photocraft" items={[item]} />
  </GTProvider>
);

// A Reopen confirmed for a change that was undone while the dialog was open must not close the tab.
it("keeps the tab when the change is undone while Reopen is being confirmed", async () => {
  using _environment = installFakeEnvironment([], { providers: [], acceptCommands: true });
  try {
    const { app } = await mount();
    await using _app = app;
    await acquire({ ...photo, url: "about:blank" }, "open");
    const live = liveTab("photocraft");
    await using screen = await render(notice(reviewed(true)));
    await screen.getByRole("button", { name: "Reopen" }).click();
    await vi.waitFor(() => expect(readConfirmDialogState().status).toBe("confirming"));
    await screen.rerender(notice(reviewed(false)));
    await answer(true);
    await vi.mocked(reopenEditor).mock.results.at(-1)?.value;
    expect(liveTab("photocraft")).toBe(live);
  } finally {
    cleanup("photocraft");
  }
});

// The tab the user confirmed for is gone; a new one under the same id was never asked about.
it("keeps a tab reopened under the same id while Reopen was being confirmed", async () => {
  using _environment = installFakeEnvironment([], { providers: [], acceptCommands: true });
  try {
    const { app } = await mount();
    await using _app = app;
    await acquire({ ...photo, url: "about:blank" }, "open");
    await using screen = await render(notice(reviewed(true)));
    await screen.getByRole("button", { name: "Reopen" }).click();
    await vi.waitFor(() => expect(readConfirmDialogState().status).toBe("confirming"));
    closeEditor("photocraft");
    await acquire({ ...photo, url: "about:blank" }, "open");
    const replacement = liveTab("photocraft");
    expect(replacement).toBeDefined();
    await answer(true);
    await vi.mocked(reopenEditor).mock.results.at(-1)?.value;
    expect(liveTab("photocraft")).toBe(replacement);
  } finally {
    cleanup("photocraft");
  }
});

it("reopens for a reviewed change that is still pending after the confirmation", async () => {
  using _environment = installFakeEnvironment([], { providers: [], acceptCommands: true });
  try {
    const { app } = await mount();
    await using _app = app;
    await acquire({ ...photo, url: "about:blank" }, "open");
    const live = liveTab("photocraft");
    await using screen = await render(notice(reviewed(true)));
    await screen.getByRole("button", { name: "Reopen" }).click();
    await answer(true);
    await vi.waitFor(() => expect(liveTab("photocraft")).toBeDefined());
    await vi.waitFor(() => expect(liveTab("photocraft")).not.toBe(live));
  } finally {
    cleanup("photocraft");
  }
});

// PhotoCraft answers the host's `photocraft:dirty` probe: clean for its Home screen or a saved
// file, dirty for an untitled drawing, and no answer at all when it cannot say.
async function withReopenClicked(
  dirty: boolean | undefined,
  check: (run: {
    live: ReturnType<typeof liveTab>;
    probe: { mock: { calls: unknown[][] } };
    frame: HTMLIFrameElement;
    settle: () => Promise<unknown>;
  }) => Promise<void>,
) {
  using _environment = installFakeEnvironment([], { providers: [], acceptCommands: true });
  const url = URL.createObjectURL(new Blob(["<body>Unsaved work</body>"], { type: "text/html" }));
  try {
    const { app } = await mount();
    await using _app = app;
    await acquire({ ...photo, url: "about:blank" }, "open");
    const live = liveTab("photocraft");
    await using screen = await render(
      <>
        {notice(reviewed(true))}
        <iframe
          sandbox="allow-same-origin"
          title="PhotoCraft"
          data-editor-id="photocraft"
          src={url}
        />
      </>,
    );
    const frame = screen.container.querySelector("iframe")!;
    await vi.waitFor(() => expect(frame.contentDocument?.body.textContent).toBe("Unsaved work"));
    const probe = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation((message) => {
      if (dirty !== undefined)
        window.dispatchEvent(
          new MessageEvent("message", {
            source: frame.contentWindow,
            origin: location.origin,
            data: { ...message, dirty },
          }),
        );
    });
    await screen.getByRole("button", { name: "Reopen" }).click();
    await check({
      live,
      probe,
      frame,
      settle: async () => vi.mocked(reopenEditor).mock.results.at(-1)?.value,
    });
  } finally {
    URL.revokeObjectURL(url);
    cleanup("photocraft");
  }
}

it.each([
  ["a clean Home screen", false],
  ["a saved file", false],
])("reopens PhotoCraft with one click and no prompt for %s", async (_, dirty) => {
  await withReopenClicked(dirty, async ({ live, probe, settle }) => {
    await settle();
    expect(probe).toHaveBeenCalledWith(
      { channel: "photocraft:dirty", syncId: expect.any(Number) },
      location.origin,
    );
    expect(readConfirmDialogState().status).toBe("idle");
    await vi.waitFor(() => expect(liveTab("photocraft")).toBeDefined());
    expect(liveTab("photocraft")).not.toBe(live);
  });
});

it.each([
  ["an untitled drawing", true],
  ["a probe PhotoCraft does not answer", undefined],
])("asks before reopening PhotoCraft with %s, and Cancel keeps it", async (_, dirty) => {
  await withReopenClicked(dirty, async ({ live, frame, settle }) => {
    const original = frame.contentDocument;
    await vi.waitFor(() => expect(readConfirmDialogState().status).toBe("confirming"));
    await userEvent.keyboard("{Escape}");
    await settle();
    await act(async () => completeConfirmDialogClose());
    expect(liveTab("photocraft")).toBe(live);
    expect(frame.contentDocument).toBe(original);
    expect(readConfirmDialogState().status).toBe("idle");
  });
});

it("reopens PhotoCraft with unsaved work once the user confirms", async () => {
  await withReopenClicked(true, async ({ live, settle }) => {
    await answer(true);
    await settle();
    await vi.waitFor(() => expect(liveTab("photocraft")).toBeDefined());
    expect(liveTab("photocraft")).not.toBe(live);
  });
});

it("keeps focus in the chat when clicked during a slow saved check", async () => {
  using _environment = installFakeEnvironment([], { providers: [], acceptCommands: true });
  const url = URL.createObjectURL(
    new Blob(["<!doctype html><body>Saved work</body>"], { type: "text/html" }),
  );
  try {
    const { app } = await mount();
    await using _app = app;
    await acquire({ ...photo, url: "about:blank" }, "open");
    const live = liveTab("photocraft");
    await using screen = await render(
      <>
        {notice(reviewed(true))}
        <div data-testid="composer-editor" tabIndex={0}>
          Chat
        </div>
        <iframe
          sandbox="allow-same-origin"
          title="PhotoCraft"
          data-editor-id="photocraft"
          src={url}
        />
      </>,
    );
    const frame = screen.container.querySelector("iframe")!;
    const composer = screen.container.querySelector<HTMLElement>("[data-testid=composer-editor]")!;
    await vi.waitFor(() => expect(frame.contentDocument?.body.textContent).toBe("Saved work"));
    let sawPendingBeforeChat = false;
    let sawActiveDuringCheck = false;
    let sawPendingAfterChat = true;
    vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation((message) => {
      sawPendingBeforeChat = hasPendingGuestFrameFocus("photocraft");
      composer.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      composer.focus();
      sawActiveDuringCheck = document.activeElement === composer;
      sawPendingAfterChat = hasPendingGuestFrameFocus();
      queueMicrotask(() => {
        window.dispatchEvent(
          new MessageEvent("message", {
            source: frame.contentWindow,
            origin: location.origin,
            data: { ...message, dirty: false },
          }),
        );
      });
    });
    await screen.getByRole("button", { name: "Reopen" }).click();
    await vi.mocked(reopenEditor).mock.results.at(-1)?.value;
    expect(sawPendingBeforeChat).toBe(true);
    expect(sawActiveDuringCheck).toBe(true);
    expect(sawPendingAfterChat).toBe(false);
    expect(readConfirmDialogState().status).toBe("idle");
    await vi.waitFor(() => expect(liveTab("photocraft")).toBeDefined());
    expect(liveTab("photocraft")).not.toBe(live);
    expect(hasPendingGuestFrameFocus()).toBe(false);
    expect(fulfillGuestFrameFocus("photocraft", frame, "load")).toBe(false);
    expect(document.activeElement).toBe(composer);
  } finally {
    cancelGuestFrameFocus();
    URL.revokeObjectURL(url);
    cleanup("photocraft");
  }
});
