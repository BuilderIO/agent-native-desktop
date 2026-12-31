import "~/index.css";
import { hasAdvancedAction, runAdvancedAction } from "./customModAdvanced";
import { RevokedMods } from "./RevokedMods";
import { appViewContextForSend } from "~/lib/appViewContext";
import { attachEditorBridge, createVisibleContent, editorForSend } from "./editorBridge";
import { GTProvider } from "gt-react";
import { useEffect, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { captureVisibleApp } from "../preview/captureVisibleApp";

const mocks = vi.hoisted(() => {
  vi.stubGlobal("launcherPackages", {
    ensure: async (id: string) => ({
      url: `${location.protocol}//${id}.artcraft.invalid/`,
      version: "1.0.0",
      checkedAt: 1,
    }),
  });
  return {
    source: vi.fn(async (_request: Record<string, unknown>) => ({}) as Record<string, unknown>),
    confirm: vi.fn(async (_message: string) => true),
    toastAdd: vi.fn(),
    mountCount: {} as Record<string, number>,
    batchApp: "",
  };
});

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useLocation: () => true,
}));
vi.mock("~/state/environments", async (original) => ({
  ...(await original<typeof import("~/state/environments")>()),
  readPrimaryEnvironmentId: () => "local",
}));
vi.mock("~/confirmDialog", async (original) => ({
  ...(await original<typeof import("~/confirmDialog")>()),
  requestConfirmDialog: mocks.confirm,
}));
vi.mock("./publication", async (original) => ({
  ...(await original<typeof import("./publication")>()),
  submitPublication: async (request: Record<string, unknown>) =>
    (await mocks.source(request)).receipt,
}));
vi.mock("~/hooks/useTheme", async (original) => ({
  ...(await original<typeof import("~/hooks/useTheme")>()),
  useRenderedAppearance: () => "light",
  getRenderedAppearance: () => "light",
  subscribeRenderedAppearance: () => () => {},
}));
vi.mock("~/lib/appLauncher", async (original) => ({
  ...(await original<typeof import("~/lib/appLauncher")>()),
  isLauncherIndex: () => true,
  LauncherSideChatContext: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("../ui/toast", async (original) => ({
  ...(await original<typeof import("../ui/toast")>()),
  toastManager: { add: mocks.toastAdd },
}));
vi.mock("./sourceClient", async (original) => ({
  ...(await original<typeof import("./sourceClient")>()),
  hasSource: true,
  hasT3: true,
  source: mocks.source,
  subscribeToTabStop: () => () => {},
}));
vi.mock("./useSourceChat", () => ({
  useSourceChat: () => vi.fn(async () => {}),
}));
// The test frames are about:blank and cannot run the guest paint reporter. Let them answer it,
// as a real guest does; a silent guest settles unverified (see framePaint.test.ts).
vi.mock("@t3tools/shared/framePaint", async (original) => ({
  ...(await original<typeof import("@t3tools/shared/framePaint")>()),
  onFramePainted: (_frame: HTMLIFrameElement, _origin: string, painted: (ok: boolean) => void) => {
    const timer = setTimeout(() => painted(true), 0);
    return () => clearTimeout(timer);
  },
}));
vi.mock("./ModReopenNotice", async (original) => {
  const actual = await original<typeof import("./ModReopenNotice")>();
  return {
    ...actual,
    ModReopenNotice: (props: React.ComponentProps<typeof actual.ModReopenNotice>) =>
      props.appId === mocks.batchApp ? (
        <actual.ModBatchNotice
          entries={[
            { id: "first", name: "First mod", state: "installed", link: "First mod" },
            { id: "second", name: "Second mod", state: "installing", link: "Second mod" },
          ]}
        />
      ) : (
        <actual.ModReopenNotice {...props} />
      ),
  };
});
vi.mock("./FigcraftTabs", async (original) => {
  const actual = await original<typeof import("./FigcraftTabs")>();
  return {
    ...actual,
    EditorFrame: (props: React.ComponentProps<typeof actual.EditorFrame>) => {
      const { editorId, url } = props;
      const [draft, setDraft] = useState("");
      useEffect(() => {
        mocks.mountCount[editorId] = (mocks.mountCount[editorId] ?? 0) + 1;
      }, [editorId]);
      return (
        <div data-testid={props.suspended ? undefined : `frame-${editorId}`} data-url={url}>
          <div className="relative min-h-16">
            <actual.EditorFrame {...props} url="about:blank" appearance={undefined} />
          </div>
          <input
            aria-label={props.suspended ? undefined : `${editorId} unsaved board`}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
        </div>
      );
    },
  };
});

import { SourceTurnStatus } from "./SourceTurnStatus";
import { rememberSourceDraft } from "./sourceTurn";
import first from "./gallery/figcraft-1.webp";
import second from "./gallery/figcraft-2.webp";
import replacement from "./gallery/figcraft-3.webp";
import {
  acquire,
  browserMailbox,
  closeEditor,
  editors,
  editionTabs,
  framePainted,
  liveTab,
  noteGuestVerified,
  noteModChanges,
  restoreEditorTab,
  showModListing,
  toggleDrawer,
  setEditor,
  setTabEdition,
  t3App,
} from "./library";
import { reloadApp } from "./appRestarts";
import {
  applyWorkspaceAppMode,
  currentWorkspaceAppMode,
  hideWorkspaceApp,
} from "@agent-native/shell";
import { LauncherSurface } from "./LauncherSurface";
import { personalAction } from "./personalLibrary";
import { ListingAccountBack, useLauncherPresentation } from "./ListingAccount";

const samplePatch = [
  "diff --git a/packages/excalidraw/components/Actions.tsx b/packages/excalidraw/components/Actions.tsx",
  "--- a/packages/excalidraw/components/Actions.tsx",
  "+++ b/packages/excalidraw/components/Actions.tsx",
  "@@ -1 +1 @@",
  '-export const mode = "stock";',
  '+export const mode = "code-window";',
  "",
].join("\n");

const advanced = (appId: string, action: "latest" | "review" | "restore") =>
  vi.waitFor(() => expect(runAdvancedAction(appId, action)).toBe(true));
const lent = (appId: string, action: "latest" | "review" | "restore") =>
  vi.waitFor(() => expect(hasAdvancedAction(appId, action)).toBe(true));

it("keeps T3 running when removal is declined or work is active", async () => {
  vi.clearAllMocks();
  const mod = { app: "t3", title: "Sidebar", sha: "e".repeat(64), latest: true };
  mocks.source.mockImplementation(async ({ action }) =>
    action === "modRevoked"
      ? { revoked: [mod] }
      : action === "rollback"
        ? { reopenBlocked: true }
        : {},
  );
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <RevokedMods appId="t3" />
    </GTProvider>,
  );
  const remove = screen.getByRole("button", { name: "Remove mod" });
  mocks.confirm.mockResolvedValueOnce(false);
  await remove.click();
  await vi.waitFor(() => expect(mocks.confirm).toHaveBeenCalledOnce());
  expect(mocks.source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "rollback" }));
  await remove.click();
  await expect.element(screen.getByText(/Finish active work/)).toBeVisible();
  await expect.element(remove).toBeEnabled();
});

it("offers removal in the app pane when a kept mod prevents reopening the board", async () => {
  vi.clearAllMocks();
  const app = editors.find((item) => item.id === "excalidraw")!;
  const mod = { app: app.id, title: "Board colors", sha: "e".repeat(64), latest: true };
  let removed = false;
  mocks.source.mockImplementation(async (request) => {
    if (request.action === "editorRollback") removed = true;
    return request.action === "modRevoked" && !removed ? { revoked: [mod] } : {};
  });
  await acquire(app, "open");
  setEditor(app.id, true);
  try {
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <div className="h-screen">
          <LauncherSurface>
            <RevokedMods />
          </LauncherSurface>
        </div>
      </GTProvider>,
    );
    const pane = screen.getByRole("region", { name: "Editor" });
    await expect.element(pane.getByText(/Board colors was blocked/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Remove mod" }).all()).toHaveLength(1);
    mocks.source.mockClear();
    await pane.getByRole("button", { name: "Remove mod" }).click();
    await expect.element(pane.getByText(/Board colors was blocked/)).not.toBeInTheDocument();
    expect(mocks.source).toHaveBeenCalledWith({
      action: "editorRollback",
      id: app.id,
      reviewedDigest: mod.sha,
    });
    await vi.waitFor(() =>
      expect(mocks.source).toHaveBeenCalledWith({ action: "editorStatus", id: app.id }),
    );
  } finally {
    closeEditor(app.id);
  }
});

it("keeps a pending drawing when New tab covers the unchanged board and spends it once after Escape", async () => {
  vi.clearAllMocks();
  mocks.source.mockResolvedValue({});
  const app = editors.find((item) => item.id === "excalidraw")!;
  await acquire(app, "open");
  setEditor(app.id, true);
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <div className="h-screen">
        <LauncherSurface>
          <div>home</div>
        </LauncherSurface>
      </div>
    </GTProvider>,
  );
  const guest = screen.container.querySelector<HTMLIFrameElement>(
    '[data-testid="frame-excalidraw"] iframe',
  )!.contentWindow!;
  const sent: unknown[] = [];
  let port: MessagePort | undefined;
  guest.postMessage = (_msg: unknown, _origin?: unknown, ports?: Transferable[]) => {
    if (!(ports?.[0] instanceof MessagePort)) return;
    port = ports[0];
    port.onmessage = ({ data }) => {
      sent.push(data);
      port?.postMessage({ type: "editResult", id: data.id, ok: true }, []);
    };
  };
  const origin = "https://excalidraw.com";
  const detach = attachEditorBridge(guest, app.id, app.name, origin + "/")!;
  const prepare = () => {
    const context = appViewContextForSend("Draw a box", null, "test", new Set(), {
      editor: editorForSend("thread", "local"),
    });
    context?.markDelivered();
    return (context?.record.payload as { createTarget?: string } | undefined)?.createTarget;
  };
  const draw = (target: string, confirm = false) =>
    createVisibleContent(
      {
        operation: "createContent",
        target,
        confirm,
        elements: [{ type: "rectangle", x: 10, y: 10, width: 100, height: 80, color: "#123456" }],
      },
      "thread",
      "local",
      () => true,
    ).then((result) => result.applied);
  const decision = Promise.withResolvers<boolean>();
  try {
    window.dispatchEvent(
      new MessageEvent("message", { source: guest, origin, data: { channel: "excalidraw:ready" } }),
    );
    port!.postMessage({ type: "canvas", target: "12345678-abcd-4000-8012-123456789012" }, []);
    const draft = screen.getByLabelText("excalidraw unsaved board");
    await draft.fill("unsaved sketch");
    await vi.waitFor(() => expect(prepare()).toBeTruthy());
    const asked = prepare()!;
    mocks.confirm.mockReturnValueOnce(decision.promise);
    const pending = draw(asked, true);
    expect(mocks.confirm).toHaveBeenCalledOnce();
    await screen.getByRole("button", { name: "New tab", exact: true }).click();
    const picker = screen.getByTestId("app-pane-picker");
    await expect.element(picker).toBeVisible();
    await expect.element(picker.getByRole("textbox")).toHaveFocus();
    expect(prepare()).toBeUndefined();
    await userEvent.keyboard("{Escape}");
    await expect.element(picker).not.toBeInTheDocument();
    await expect.element(screen.getByTitle("Excalidraw", { exact: true })).toHaveFocus();
    decision.resolve(true);
    expect(await pending).toBe(true);
    expect(await draw(asked)).toBe(false);
    expect(sent).toHaveLength(1);
    await expect.element(draft).toHaveValue("unsaved sketch");
    const fresh = prepare()!;
    expect(await draw(fresh)).toBe(true);
    expect(await draw(fresh)).toBe(false);
    expect(sent).toHaveLength(2);
  } finally {
    decision.resolve(false);
    detach();
    port?.close();
    closeEditor(app.id);
  }
});

it("keeps a drawing on failed status, declined reopen and a late answer for a replaced tab", async () => {
  vi.clearAllMocks();
  mocks.source.mockResolvedValue({});
  const app = editors.find((entry) => entry.id === "excalidraw")!;
  await acquire(app, "open");
  setEditor(app.id, true);
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <div className="h-screen">
        <LauncherSurface>
          <div>home</div>
        </LauncherSurface>
      </div>
    </GTProvider>,
  );
  const board = screen.getByLabelText("excalidraw unsaved board");
  const reload = () => reloadApp(app.id, () => true);
  try {
    await board.fill("unsaved sketch");
    let fail = true;
    let local = false;
    mocks.source.mockImplementation(async ({ action }) => {
      if (action !== "editorStatus") return {};
      if (fail) throw new Error("offline");
      return local ? { editionUrl: "t3code://excalidraw.artcraft.invalid/" } : {};
    });
    expect(await reload()).toBe("failed");
    fail = false;
    const frame = screen.container.querySelector<HTMLIFrameElement>(
      'iframe[data-editor-id="excalidraw"]',
    )!;
    // The guest that is on screen answered that it painted.
    const shown = liveTab(app.id)!.url;
    noteGuestVerified(app.id, shown);
    frame.dataset.unsavedChanges = "true";
    mocks.confirm.mockResolvedValue(false);
    expect(await reload()).toBe("declined");
    frame.removeAttribute("data-unsaved-changes");
    expect(await reload()).toBe("declined");
    local = true;
    expect(await reload()).toBe("declined");
    // A reload that was declined or blocked left that same guest running, still verified.
    expect(framePainted(app.id, shown)).toBe(true);
    await expect.element(board).toHaveValue("unsaved sketch");
    const answer = Promise.withResolvers<boolean>();
    mocks.confirm.mockReturnValueOnce(answer.promise);
    const request = reload();
    await vi.waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(4));
    closeEditor(app.id);
    mocks.source.mockResolvedValue({});
    await acquire(app, "open");
    setEditor(app.id, true);
    await board.fill("replacement drawing");
    answer.resolve(true);
    expect(await request).toBe("blocked");
    await expect.element(board).toHaveValue("replacement drawing");
    mocks.confirm.mockResolvedValueOnce(true);
    mocks.source.mockImplementation(async ({ action }) =>
      action === "editorStatus" ? { editionUrl: "t3code://excalidraw.artcraft.invalid/" } : {},
    );
    const approved = reload();
    await expect.element(board).toHaveValue("");
    // The test frame uses about:blank. Deliver its load explicitly after the edition switch.
    const next = screen.container.querySelector('[data-testid="frame-excalidraw"] iframe')!;
    expect(next).not.toBe(frame);
    next.dispatchEvent(new Event("load"));
    expect(await approved).toBe("reopened");
  } finally {
    mocks.confirm.mockReset().mockResolvedValue(true);
    closeEditor(app.id);
  }
});

it.each(["filmcraft", "photocraft"])(
  "keeps the %s menu below the opaque install queue as it expands",
  async (id) => {
    const app = editors.find((entry) => entry.id === id)!;
    mocks.source.mockResolvedValue({});
    await acquire(app, "open");
    setEditor(id, true);
    mocks.batchApp = id;
    try {
      await using screen = await render(
        <GTProvider translations={{ en: {} }} locale="en">
          <div className="h-screen">
            <LauncherSurface>
              <div>home</div>
            </LauncherSurface>
          </div>
        </GTProvider>,
      );
      noteModChanges([{ appId: id, id: "first", update: true }]);
      await expect.element(screen.getByText("Installing 2 of 2")).toBeVisible();
      const frame = screen.getByTestId(`frame-${id}`).element();
      const card = screen.container.querySelector("[data-mod-notice]")!;
      const pixel = document.createElement("canvas").getContext("2d")!;
      pixel.fillStyle = getComputedStyle(card).backgroundColor;
      pixel.fillRect(0, 0, 1, 1);
      expect(pixel.getImageData(0, 0, 1, 1).data[3]).toBe(255);
      const clear = () =>
        expect(frame.getBoundingClientRect().top).toBeGreaterThanOrEqual(
          card.getBoundingClientRect().bottom,
        );
      clear();
      await screen.getByRole("button", { name: "Show mods" }).click();
      await expect.element(screen.getByText("Second mod")).toBeVisible();
      clear();
    } finally {
      mocks.batchApp = "";
      closeEditor(id);
    }
  },
);

it("reserves space above the native app view for Reopen until the tab refreshes", async () => {
  const app = editors.find((entry) => entry.id === "hyperframes")!;
  mocks.source.mockImplementation(async ({ action }) =>
    action === "open" ? { version: "1" } : action === "close" ? { closed: true } : {},
  );
  await acquire(app, "open");
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <div className="h-screen">
        <LauncherSurface>
          <div>home</div>
        </LauncherSurface>
      </div>
    </GTProvider>,
  );
  try {
    const slot = () =>
      screen.container.querySelector('[data-style-tab="hyperframes"] .size-full.overflow-auto')!;
    const initial = slot().getBoundingClientRect();
    noteModChanges([{ appId: app.id, id: "cancelled-trial", update: true }]);
    const button = screen.getByRole("button", { name: "Reopen", exact: true });
    await expect.element(button).toBeVisible();
    const bounds = slot().getBoundingClientRect();
    expect(bounds.height).toBeGreaterThan(0);
    expect(bounds.top).toBeGreaterThanOrEqual(button.element().getBoundingClientRect().bottom);
    expect(bounds.bottom).toBeCloseTo(initial.bottom);
    expect(await reloadApp(app.id, () => true)).toBe("reopened");
    await expect.element(button).not.toBeInTheDocument();
    expect(slot().getBoundingClientRect().height).toBeCloseTo(initial.height);
  } finally {
    closeEditor(app.id);
  }
});

it("reports a placed app tab and propagates a failed host open", async () => {
  vi.clearAllMocks();
  const app = editors.find((entry) => entry.id === "hyperframes")!;
  let fail = "";
  mocks.source.mockImplementation(async ({ action }) => {
    if (action === fail) throw new Error("host failure");
    if (action === "close") return { closed: true };
    if (action !== "open") return {};
    return { version: "1" };
  });
  await acquire(app, "open");
  await using _screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <div className="h-screen">
        <LauncherSurface>
          <div>home</div>
        </LauncherSurface>
      </div>
    </GTProvider>,
  );
  try {
    expect(await reloadApp(app.id, () => true)).toBe("reopened");
    fail = "close";
    expect(await reloadApp(app.id, () => true)).toBe("failed");
    fail = "open";
    expect(await reloadApp(app.id, () => true)).toBe("failed");
  } finally {
    closeEditor(app.id);
  }
});

it("preserves the live Excalidraw board across status errors, declined origin switches, retry after export, and rollback without touching sibling tabs", async () => {
  vi.clearAllMocks();
  mocks.mountCount = {};
  const button = (name: string) => page.getByRole("button", { name, exact: true });

  const excalidraw = editors.find((app) => app.id === "excalidraw")!;
  const sibling = editors.find(
    (app) => !app.web && app.url.startsWith("https://") && app.id !== "excalidraw",
  )!;
  expect(sibling).toBeDefined();

  let activeEditionUrl: string | undefined;
  let saved = false;
  let previewing = false;
  let failNextReloadStatus = false;
  let previewCalls = 0;
  const build = Promise.withResolvers<void>();

  mocks.source.mockImplementation(async (request) => {
    if (request.id !== "excalidraw") {
      return {
        prepared: false,
        saved: false,
        canRollback: false,
        preview: false,
        previewing: false,
      };
    }
    switch (request.action) {
      case "editorStatus":
        if (failNextReloadStatus) {
          failNextReloadStatus = false;
          throw new Error("Transient IPC disconnect");
        }
        return {
          prepared: true,
          saved,
          canRollback: saved,
          preview: previewing,
          previewing,
          coldBuild: false,
          version: "0.18.1",
          ...(activeEditionUrl ? { editionUrl: activeEditionUrl, activeVersion: "0.18.1" } : {}),
        };
      case "editorReview":
        return { patch: previewing || saved ? "" : samplePatch };
      case "editorPreview":
        previewCalls += 1;
        await build.promise;
        previewing = true;
        activeEditionUrl = "t3code://excalidraw.artcraft.invalid/";
        return {
          prepared: true,
          saved,
          canRollback: saved,
          preview: true,
          previewing: true,
          coldBuild: false,
          editionId: "edition-1",
          version: "0.18.1",
          editionUrl: activeEditionUrl,
          activeVersion: "0.18.1",
        };
      case "editorSave":
        previewing = false;
        saved = true;
        activeEditionUrl = "t3code://excalidraw.artcraft.invalid/";
        return {
          prepared: true,
          saved: true,
          canRollback: true,
          preview: false,
          previewing: false,
          version: "0.18.1",
          editionUrl: activeEditionUrl,
          activeVersion: "0.18.1",
        };
      case "editorRollback":
        previewing = false;
        saved = false;
        activeEditionUrl = undefined;
        return {
          prepared: true,
          saved: false,
          canRollback: false,
          preview: false,
          previewing: false,
          version: "0.18.1",
        };
      default:
        return {};
    }
  });

  // Open sibling tab first, then Excalidraw on hosted fallback.
  await acquire(sibling, "open");
  await acquire(excalidraw, "open");

  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <div className="h-screen">
        <LauncherSurface>
          <div>home</div>
        </LauncherSurface>
      </div>
    </GTProvider>,
  );

  try {
    expect(mocks.mountCount[sibling.id]).toBe(1);
    expect(mocks.mountCount.excalidraw).toBe(1);

    // Type unsaved content on the live hosted Excalidraw board.
    const boardInput = page.getByLabelText("excalidraw unsaved board");
    await boardInput.fill("unsaved hosted sketch");
    await expect.element(boardInput).toHaveValue("unsaved hosted sketch");

    // 1. Build preview succeeds, but reloadEdition's editorStatus fails transiently.
    // The live board MUST NOT unmount or lose unsaved text, and Retry switch must appear.
    await advanced("excalidraw", "review");
    await expect.element(button("Build preview")).toBeVisible();
    failNextReloadStatus = true;
    await button("Build preview").click();
    await vi.waitFor(() => expect(previewCalls).toBe(1));
    await button("Mods").click();
    await boardInput.fill("two squares drawn during build");
    build.resolve();
    await button("Mods").click();
    await button("Custom mods").click();
    await expect.element(button("Retry switch")).toBeVisible();
    expect(previewCalls).toBe(1);
    expect(mocks.mountCount.excalidraw).toBe(1);
    expect(mocks.mountCount[sibling.id]).toBe(1);
    await expect.element(boardInput).toHaveValue("two squares drawn during build");
    expect(
      screen.container.querySelector('[data-testid="frame-excalidraw"]')?.getAttribute("data-url"),
    ).toBe("https://excalidraw.com/");

    // 2. Retry switch -> user declines origin confirmation to export first.
    // Live board MUST remain mounted with unsaved text intact, and explicit "Switch to local edition" appears.
    mocks.confirm.mockResolvedValueOnce(false);
    await button("Retry switch").click();
    await expect.element(button("Switch to local edition")).toBeVisible();
    expect(mocks.mountCount.excalidraw).toBe(1);
    expect(mocks.mountCount[sibling.id]).toBe(1);
    await expect.element(boardInput).toHaveValue("two squares drawn during build");
    expect(
      screen.container.querySelector('[data-testid="frame-excalidraw"]')?.getAttribute("data-url"),
    ).toBe("https://excalidraw.com/");

    // 3. After exporting, user clicks "Switch to local edition" and confirms.
    // Switches to local origin WITHOUT triggering a second build, leaving sibling FigCraft untouched.
    mocks.confirm.mockResolvedValueOnce(true);
    await button("Switch to local edition").click();
    await vi.waitFor(() =>
      expect(
        screen.container
          .querySelector('[data-testid="frame-excalidraw"]')
          ?.getAttribute("data-url"),
      ).toBe("t3code://excalidraw.artcraft.invalid/"),
    );
    expect(previewCalls).toBe(1);
    expect(mocks.mountCount.excalidraw).toBe(2);
    expect(mocks.mountCount[sibling.id]).toBe(1);

    await button("Mods").click();
    await boardInput.fill("local edits");
    await chooseEdition("Website drawing");
    await expect.element(boardInput).toHaveValue("two squares drawn during build");
    await chooseEdition("Local edition");
    await expect.element(boardInput).toHaveValue("local edits");
    expect(mocks.mountCount.excalidraw).toBe(2);
    expect(previewCalls).toBe(1);

    // Keep the local build (same origin -> no prompt, updates cleanly).
    await button("Mods").click();
    await button("Custom mods").click();
    await button("Keep").click();
    await lent("excalidraw", "restore");
    const mountsAfterKeep = mocks.mountCount.excalidraw!;

    // Type unsaved content on the live local Excalidraw board.
    await button("Mods").click();
    const localInput = page.getByLabelText("excalidraw unsaved board");
    await localInput.fill("unsaved local code window");
    await expect.element(localInput).toHaveValue("unsaved local code window");

    // 4. Roll back on backend (confirm rollback = true), then DECLINE switching back to website.
    // Live local board MUST remain mounted with unsaved text intact, and "Switch to website" appears.
    await button("Mods").click();
    await button("Custom mods").click();
    mocks.confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await advanced("excalidraw", "restore");
    await expect.element(button("Switch to website")).toBeVisible();
    expect(mocks.mountCount.excalidraw).toBe(mountsAfterKeep);
    expect(mocks.mountCount[sibling.id]).toBe(1);
    await expect.element(localInput).toHaveValue("unsaved local code window");
    expect(
      screen.container.querySelector('[data-testid="frame-excalidraw"]')?.getAttribute("data-url"),
    ).toBe("t3code://excalidraw.artcraft.invalid/");

    // 5. After exporting local board, click "Switch to website" and approve.
    mocks.confirm.mockResolvedValueOnce(true);
    await button("Switch to website").click();
    await vi.waitFor(() =>
      expect(
        screen.container
          .querySelector('[data-testid="frame-excalidraw"]')
          ?.getAttribute("data-url"),
      ).toBe("https://excalidraw.com/"),
    );
    expect(previewCalls).toBe(1);
    expect(mocks.mountCount[sibling.id]).toBe(1);
    await button("Mods").click();
    await expect.element(boardInput).toHaveValue("two squares drawn during build");
  } finally {
    build.resolve();
    closeEditor("excalidraw");
    closeEditor(sibling.id);
  }
});

it("shows Excalidraw-appropriate source folder guidance instead of Rust crate copy on review failure", async () => {
  vi.clearAllMocks();
  const excalidraw = editors.find((app) => app.id === "excalidraw")!;

  mocks.source.mockImplementation(async (request) => {
    if (request.action === "editorStatus") {
      return {
        prepared: true,
        saved: false,
        canRollback: false,
        preview: false,
        previewing: false,
      };
    }
    if (request.action === "editorReview") {
      throw new Error("Blocked path package.json");
    }
    return {};
  });

  await acquire(excalidraw, "open");
  toggleDrawer();

  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <LauncherSurface>
        <div>home</div>
      </LauncherSurface>
    </GTProvider>,
  );

  try {
    await advanced("excalidraw", "review");
    await expect
      .element(screen.getByText(/Keep edits inside the allowed Excalidraw source folders/))
      .toBeVisible();
    expect(screen.container.textContent).not.toContain("crate");
  } finally {
    closeEditor("excalidraw");
  }
});

it("reloads HyperFrames Studio via close/open AppTab lifecycle without a website-origin prompt", async () => {
  vi.clearAllMocks();
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const hyperframes = editors.find((app) => app.id === "hyperframes")!;
  const actions: string[] = [];
  let previewing = false;
  let saved = false;

  mocks.source.mockImplementation(async (request) => {
    if (request.id === "hyperframes" && typeof request.action === "string") {
      actions.push(request.action);
    }
    if (request.action === "open" && request.id === "hyperframes") {
      return { version: "0.10.42" };
    }
    if (request.action === "close" && request.id === "hyperframes") {
      return { closed: true };
    }
    if (request.action === "bounds") return {};
    if (request.action === "editorStatus" && request.id === "hyperframes") {
      return {
        prepared: true,
        saved,
        canRollback: saved,
        preview: previewing,
        previewing,
        version: "0.10.42",
        revision: "929059f380980ee733dcf44edc1784ac25eabab1",
      };
    }
    if (request.action === "editorReview" && request.id === "hyperframes") {
      return { patch: "diff --git a/packages/studio/src/a.ts b/packages/studio/src/a.ts\n" };
    }
    if (request.action === "editorPreview" && request.id === "hyperframes") {
      previewing = true;
      return {
        prepared: true,
        saved,
        canRollback: saved,
        preview: true,
        previewing: true,
        editionId: "edition-hf1234",
      };
    }
    if (request.action === "editorSave" && request.id === "hyperframes") {
      previewing = false;
      saved = true;
      return {
        prepared: true,
        saved: true,
        canRollback: true,
        preview: false,
        previewing: false,
      };
    }
    return {};
  });

  await acquire(hyperframes, "open");
  toggleDrawer();

  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <div className="h-screen">
        <LauncherSurface>
          <div>home</div>
        </LauncherSurface>
      </div>
    </GTProvider>,
  );

  try {
    expect(screen.container.querySelector('[data-style-controls="hyperframes"]')).not.toBeNull();
    await advanced("hyperframes", "review");
    await button("Build preview").click();
    await expect.element(button("Keep")).toBeVisible();
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(actions.filter((a) => a === "close").length).toBeGreaterThanOrEqual(1);
    expect(actions.filter((a) => a === "open").length).toBeGreaterThanOrEqual(2);

    await button("Keep").click();
    await lent("hyperframes", "restore");
    expect(mocks.confirm).not.toHaveBeenCalled();
  } finally {
    closeEditor("hyperframes");
  }
});

it("lends Advanced actions to the ... menu before the Mods drawer is ever opened", async () => {
  vi.clearAllMocks();
  const hyperframes = editors.find((app) => app.id === "hyperframes")!;
  mocks.source.mockImplementation(async (request) => {
    if (request.action === "open" && request.id === "hyperframes") return { version: "0.10.42" };
    if (request.action === "editorStatus" && request.id === "hyperframes")
      return { prepared: true, saved: true, canRollback: true, version: "0.10.42" };
    if (request.action === "editorReview") return { patch: "diff --git a/a.ts b/a.ts\n" };
    return {};
  });
  await acquire(hyperframes, "open");
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <LauncherSurface>
        <div>home</div>
      </LauncherSurface>
    </GTProvider>,
  );
  try {
    // Cold, drawer never opened.
    await lent("hyperframes", "review");
    await lent("hyperframes", "restore");
    await advanced("hyperframes", "review");
    await vi.waitFor(() =>
      expect(mocks.source).toHaveBeenCalledWith(
        expect.objectContaining({ action: "editorReview" }),
      ),
    );
    // Review opens the drawer so the result is visible.
    await expect.element(screen.getByRole("button", { name: "Build preview" })).toBeVisible();
    // Opening and closing Mods keeps them, and so does switching away and back.
    toggleDrawer();
    await lent("hyperframes", "review");
    setEditor(null);
    setEditor("hyperframes");
    await lent("hyperframes", "restore");
  } finally {
    closeEditor("hyperframes");
  }
});

it("keeps the editor chat pane resizable by keyboard within its limits and remembers the width", async () => {
  await page.viewport(1180, 800);
  vi.clearAllMocks();
  const key = "agent-native:launcher-chat-width:v1";
  const previous = localStorage.getItem(key);
  localStorage.removeItem(key);
  const board = editors.find((app) => app.id === "excalidraw")!;
  await acquire(board, "open");
  setEditor("excalidraw", true);

  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <LauncherSurface>
        <div>home</div>
      </LauncherSurface>
    </GTProvider>,
  );

  try {
    const pane = () => screen.container.querySelector<HTMLElement>("[data-app-split-chat]")!;
    const handle = page.getByRole("separator", { name: "Resize chat" });
    const width = () => Math.round(pane().getBoundingClientRect().width);
    // The editor keeps at least 320px, so the chat never grows over it.
    const limit = () => Math.max(300, Math.min(640, pane().parentElement!.clientWidth - 320));
    await expect.element(handle).toBeVisible();
    // The same resize cursor as the sidebar divider, so both dividers read alike.
    expect(getComputedStyle(handle.element()).cursor).toBe("ew-resize");
    // A mouse six pixels inside the chat pane should still grab the divider.
    const bounds = pane().getBoundingClientRect();
    const x = pane().dataset.chatEdge === "right" ? bounds.left + 6 : bounds.right - 6;
    expect(document.elementFromPoint(x, bounds.top + bounds.height / 2)).toBe(handle.element());
    const start = width();
    expect(start).toBeGreaterThanOrEqual(300);
    expect(start).toBeLessThanOrEqual(limit());

    handle.element().focus();
    await userEvent.keyboard("{ArrowRight}");
    await vi.waitFor(() => expect(width()).toBe(Math.min(start + 16, limit())));

    await userEvent.keyboard("{Home}");
    await vi.waitFor(() => expect(width()).toBe(300));
    await userEvent.keyboard("{ArrowLeft}");
    expect(width()).toBe(300);

    await userEvent.keyboard("{End}");
    await vi.waitFor(() => expect(width()).toBe(limit()));
    expect(Number(localStorage.getItem(key))).toBe(width());
  } finally {
    closeEditor("excalidraw");
    if (previous === null) localStorage.removeItem(key);
    else localStorage.setItem(key, previous);
  }
});

it.each([true, false])(
  "opens a generated listing in the same chat and refreshes on refinement (prepared=%s)",
  async (prepared) => {
    vi.clearAllMocks();
    const app = editors.find((entry) => entry.id === "excalidraw")!;
    const workspace = "/fixture/source";
    await page.viewport(1180, 800);
    let title = "";
    let image = first;
    let incomplete = true;
    let checks = 0;
    mocks.source.mockImplementation(async (request) => {
      if (request.action === "captureView" && request.id === app.id)
        return {
          capture: { ok: true, dataUrl: "data:image/png;base64,AAAA", width: 64, height: 64 },
        };
      if (request.action === "sourceDraft") {
        checks++;
        return {
          draftDigest: "",
          hasProposal: !!title,
          proposalStamp: title && title + image + incomplete,
          proposalIncomplete: incomplete,
        };
      }
      if (request.action === "modProposal" && !title) throw new Error("Listing removed");
      if (request.action === "modProposal" && request.listingEdit)
        title = (request.listingEdit as { title: string }).title;
      if (request.action === "modProposal" && incomplete)
        return {
          incompleteMod: {
            listing: {
              title,
              summary: "Switch between light and dark boards.",
              extras: { icon: "🌙" },
              tags: ["theme", "contrast"],
              screenshots: [first],
            },
            missingScreenshots: [2],
          },
        };
      if (request.action === "modProposal")
        return {
          proposalStamp: title + image + incomplete,
          proposalDigest: (title === "Focus mode" ? "a" : image === first ? "b" : "c").repeat(64),
          destination: { account: "a".repeat(64), repo: "example/mods" },
          modDraft: {
            mod: { app: app.id, base: "a".repeat(40), patch: "-initial\n+focused" },
            listing: {
              title,
              summary: "Keep only the selected panel in view.",
              extras: { icon: title === "Focus mode" ? "🎯" : "🔎" },
              tags: [],
              screenshots: title === "Focus mode" ? [first, second] : [second, image],
            },
          },
        };
      return {};
    });
    await acquire(app, "open");
    setEditor(app.id, true, prepared ? null : { source: workspace });
    const view = (messageId: string) => (
      <GTProvider translations={{ en: {} }} locale="en">
        <div className="h-screen w-screen bg-background text-foreground">
          <LauncherSurface>
            <SourceTurnStatus
              workspace={prepared ? "/fixture/chat" : workspace}
              messageId={messageId}
              pending={false}
              settled
              failed={false}
            />
          </LauncherSurface>
        </div>
      </GTProvider>
    );
    try {
      async function requestListing(messageId: string) {
        await rememberSourceDraft(
          workspace,
          messageId,
          prepared ? app.id : undefined,
          undefined,
          undefined,
          true,
        );
      }
      await requestListing("first-tile");
      title = "Board theme";
      await using screen = await render(view("first-tile"));
      const board = page.getByLabelText("excalidraw unsaved board");
      await board.fill("unsaved sketch");
      const review = screen.getByRole("button", { name: "Review mod listing" });
      await expect.element(review).toBeVisible();
      await expect.element(board).toBeVisible();
      expect(screen.getByRole("region", { name: "Listing" }).query()).toBeNull();
      await expect(captureVisibleApp(() => true)).resolves.toMatchObject({ data: "AAAA" });
      await review.click();
      const partial = screen.getByRole("region", { name: "Listing" });
      await expect.element(partial).toMatchTextContent("Add screenshot 2 before publishing.");
      await expect(captureVisibleApp(() => true)).resolves.toEqual({});
      await expect.element(partial).toMatchTextContent("Switch between light and dark boards.");
      await expect.element(partial).toMatchTextContent("theme · contrast");
      await expect.element(partial).toMatchTextContent("🌙");
      await expect
        .element(partial.getByRole("img", { name: /Board theme/ }).first())
        .toHaveAttribute("src", first);
      expect(partial.getByRole("button", { name: /Export|Publish|Submit/ }).query()).toBeNull();
      await rememberSourceDraft(workspace, "rename", prepared ? app.id : undefined);
      title = "Board colors";
      await screen.rerender(view("rename"));
      await expect.element(partial.getByText("Board colors", { exact: true })).toBeVisible();
      await expect.element(partial).toMatchTextContent("Add screenshot 2 before publishing.");
      await partial.getByRole("button", { name: "Back to app" }).click();
      await expect.element(board).toBeVisible();
      await expect.element(board).toHaveValue("unsaved sketch");
      await expect(captureVisibleApp(() => true)).resolves.toMatchObject({ data: "AAAA" });
      // The agent may finish the screenshots without explicitly opening the listing.
      await rememberSourceDraft(workspace, "one", prepared ? app.id : undefined);
      incomplete = false;
      title = "Focus mode";
      await screen.rerender(view("one"));
      await expect.element(screen.getByText("Focus mode", { exact: true })).toBeVisible();
      const publish = partial.getByRole("button", { name: "Publish on GitHub" });
      const exportZip = partial.getByRole("button", { name: "Export ZIP" });
      await expect.element(publish).toBeVisible();
      await expect.element(exportZip).toBeVisible();
      await expect
        .element(partial.getByRole("img", { name: /screenshot 2 of 2/ }).first())
        .toHaveAttribute("src", second);
      await requestListing("retake");
      incomplete = true;
      await screen.rerender(view("retake"));
      await expect.element(partial).toMatchTextContent("Add screenshot 2 before publishing.");
      expect(partial.getByRole("img", { name: /screenshot 2 of 2/ }).query()).toBeNull();
      expect(publish.query()).toBeNull();
      expect(exportZip.query()).toBeNull();
      await requestListing("two");
      incomplete = false;
      title = "Focus panel";
      // app_open_publish_mod can show the listing before the agent finishes speaking.
      showModListing(workspace, "two", prepared ? app.id : undefined);
      await partial.getByRole("button", { name: "Edit details" }).click();
      const name = partial.getByRole("textbox", { name: "Name" });
      const description = partial.getByRole("textbox", { name: "Description" });
      await name.fill("My unsaved title");
      await description.fill("My unsaved description");
      const before = checks;
      await screen.rerender(view("two"));
      await vi.waitFor(() => expect(checks).toBeGreaterThan(before));
      await expect.element(name).toHaveValue("My unsaved title");
      await expect.element(description).toHaveValue("My unsaved description");
      await requestListing("newer");
      title = "Focus panel updated";
      await screen.rerender(view("newer"));
      await expect.element(name).toHaveValue("My unsaved title");
      await partial.getByRole("button", { name: "Cancel" }).click();
      await expect.element(partial.getByText(title, { exact: true })).toBeVisible();
      await requestListing("revert");
      title = "Focus panel";
      await screen.rerender(view("revert"));
      await expect.element(publish).toBeVisible();
      await expect.element(exportZip).toBeVisible();
      const listing = screen.getByRole("article", { name: "Focus panel" });
      await expect.element(listing.getByText("Focus panel", { exact: true })).toBeVisible();
      await expect.element(listing).toMatchTextContent("🔎");
      const reopen = screen.getByRole("button", { name: "Review mod listing" });
      expect(reopen.query()).toBeNull();
      await expect
        .element(screen.getByRole("img", { name: "Focus panel screenshot 1 of 2" }).first())
        .toHaveAttribute("src", second);
      await requestListing("image-only");
      image = replacement;
      await screen.rerender(view("image-only"));
      await expect
        .element(screen.getByRole("img", { name: "Focus panel screenshot 2 of 2" }).first())
        .toHaveAttribute("src", replacement);
      expect(mocks.source).not.toHaveBeenCalledWith(
        expect.objectContaining({ action: "modSubmit" }),
      );
      await screen.getByRole("button", { name: "Close listing" }).click();
      await expect.element(screen.getByRole("region", { name: "Listing" })).not.toBeInTheDocument();
      await screen.rerender(<div />);
      await screen.rerender(view("image-only"));
      await expect.element(reopen).toBeVisible();
      expect(partial.query()).toBeNull();
      await reopen.click();
      await expect.element(screen.getByText("Focus panel", { exact: true })).toBeVisible();
      expect(reopen.query()).toBeNull();
      expect(mocks.source).not.toHaveBeenCalledWith(
        expect.objectContaining({ action: "modSubmit" }),
      );
      await partial.getByRole("button", { name: "Edit details" }).click();
      await name.fill("My saved title");
      await partial.getByRole("button", { name: "Save details" }).click();
      await expect.element(partial.getByText("My saved title", { exact: true })).toBeVisible();
      await partial.getByRole("button", { name: "Close listing" }).click();
      await screen.rerender(<div />);
      await screen.rerender(view("image-only"));
      await expect.element(reopen).toBeVisible();
      await requestListing("next");
      title = "Newer version";
      await screen.rerender(view("next"));
      await expect.element(partial.getByText(title, { exact: true })).toBeVisible();
      await requestListing("removed");
      title = "";
      await screen.rerender(view("removed"));
      await expect.element(partial).toMatchTextContent("Listing removed");
      expect(publish.query()).toBeNull();
      await screen.getByRole("button", { name: "Close listing" }).click();
      if (prepared) {
        await rememberSourceDraft(workspace, "ordinary", app.id);
        title = "Changed outside this request";
        await screen.rerender(view("ordinary"));
        await expect
          .element(screen.getByRole("button", { name: "Review mod listing" }))
          .toBeVisible();
        expect(screen.getByRole("region", { name: "Listing" }).query()).toBeNull();
      }
    } finally {
      closeEditor(app.id);
    }
  },
);

it.each([t3App, ...editors.filter((app) => app.id === "hyperframes")])(
  "hides the $name native view for New tab and restores it on Escape",
  async (app) => {
    vi.clearAllMocks();
    const bounds: unknown[] = [];
    mocks.source.mockImplementation(async (request) => {
      if (request.action === "bounds") bounds.push(request.rect);
      return { version: "1.0.0" };
    });
    await acquire(app, app.id === "t3" ? "get" : "open");
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <div className="h-screen">
          <LauncherSurface>
            <div>home</div>
          </LauncherSurface>
        </div>
      </GTProvider>,
    );
    try {
      const plus = screen.getByRole("button", { name: "New tab", exact: true });
      const picker = screen.getByTestId("app-pane-picker");
      await vi.waitFor(() => expect(bounds.at(-1)).toMatchObject({ width: expect.any(Number) }));
      const original = bounds.at(-1);
      for (let attempt = 0; attempt < 2; attempt++) {
        await plus.click();
        await expect.element(picker).toBeVisible();
        expect(bounds.at(-1)).toBeNull();
        await userEvent.keyboard("{Escape}");
        await expect.element(picker).not.toBeInTheDocument();
        await vi.waitFor(() => expect(bounds.at(-1)).toEqual(original));
      }
    } finally {
      closeEditor(app.id);
    }
  },
);

async function chooseEdition(name: string) {
  await page.getByRole("button", { name: "Drawing options", exact: true }).click();
  await page.getByRole("menuitemradio", { name, exact: true }).click();
}

it("keeps the cold local board mounted and contacts the website only on request", async () => {
  const { ExcalidrawEditions } = await import("./ExcalidrawEditions");
  const { ExcalidrawEditionMenu } = await import("./excalidrawEditionControls");
  const local = "t3code://excalidraw.artcraft.invalid/";
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <div className="relative z-10 w-fit">
        <ExcalidrawEditionMenu />
      </div>
      <ExcalidrawEditions url={local} edition={1} visible />
    </GTProvider>,
  );
  const board = page.getByLabelText("excalidraw unsaved board");
  expect(screen.container.querySelectorAll("iframe")).toHaveLength(1);
  await board.fill("edited local Code window");
  await page.getByRole("button", { name: "Drawing options", exact: true }).click();
  expect(page.getByRole("menuitem", { name: "Copy website drawing" }).query()).toBeNull();
  await page.getByRole("menuitemradio", { name: "Website drawing", exact: true }).click();
  await expect.element(board).toHaveValue("");
  await board.fill("hosted rectangle");
  await chooseEdition("Local edition");
  await expect.element(board).toHaveValue("edited local Code window");
  await page.getByRole("button", { name: "Drawing options", exact: true }).click();
  await expect
    .element(page.getByRole("menuitem", { name: "Copy website drawing", exact: true }))
    .toBeEnabled();
  await page.getByRole("menuitemradio", { name: "Website drawing", exact: true }).click();
  await expect.element(board).toHaveValue("hosted rectangle");
  expect(screen.container.querySelectorAll("iframe")).toHaveLength(2);
});

it.each([
  { chat: false, label: "keeps the chat sidebar closed" },
  { chat: true, label: "restores the split chat" },
])(
  "shows a launching placeholder in the saved layout while a saved app starts and $label",
  async ({ chat }) => {
    vi.clearAllMocks();
    // A remembered chat width keeps the split steady, as in a real window.
    localStorage.setItem("agent-native:launcher-chat-width:v1", "300");
    const start = Promise.withResolvers<void>();
    let hold = false;
    mocks.source.mockImplementation(async (request) => {
      if (request.action === "open") {
        if (hold) await start.promise;
        return { version: "1" };
      }
      if (request.action === "editorPrepare") return { workspace: "/w" };
      if (request.action === "editorStatus") return { editionUrl: "about:blank", version: "1" };
      return {};
    });
    // The app was opened once before, so a cold return only has its saved layout.
    await acquire(t3App, "open");
    closeEditor(t3App.id);
    hold = true;
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <div className="h-screen">
          <LauncherSurface>
            <div>home</div>
          </LauncherSurface>
        </div>
      </GTProvider>,
    );
    restoreEditorTab(t3App.id, chat);
    await expect.element(page.getByText(`Launching ${t3App.name}…`)).toBeVisible();
    expect(screen.container.querySelector(`[data-app-launching="${t3App.id}"]`)).not.toBeNull();
    expect(screen.container.querySelector('[data-app-split-chat="true"]')).not.toBeNull();
    const home = page.getByText("home");
    if (chat) await expect.element(home).toBeVisible();
    else await expect.element(home).not.toBeVisible();

    const editor = () =>
      screen.container.querySelector<HTMLElement>('section[aria-label="Editor"]')!;
    const width = editor().getBoundingClientRect().width;
    start.resolve();
    await vi.waitFor(() =>
      expect(screen.container.querySelector("[data-app-launching]")).toBeNull(),
    );
    expect(editor().getBoundingClientRect().width).toBe(width);
    expect(screen.container.querySelector('[data-app-split-chat="true"]')).not.toBeNull();
    if (chat) await expect.element(home).toBeVisible();
    else await expect.element(home).not.toBeVisible();
    localStorage.removeItem("agent-native:launcher-chat-width:v1");
    closeEditor(t3App.id);
  },
);

it("combines VS Code editing and Store actions in one options menu", async () => {
  vi.clearAllMocks();
  const app = editors.find((entry) => entry.id === "code-server")!;
  mocks.source.mockImplementation(async ({ action }) =>
    action === "open" ? { version: "1" } : {},
  );
  await acquire(app, "open");
  await using _screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <div className="h-screen">
        <LauncherSurface>
          <div>home</div>
        </LauncherSurface>
      </div>
    </GTProvider>,
  );
  try {
    await expect.element(page.getByRole("button", { name: /Open folder|Folder:/ })).toBeVisible();
    const options = page.getByRole("button", { name: "App options", exact: true });
    expect(options.elements()).toHaveLength(1);
    await options.click();
    await expect
      .element(page.getByRole("menuitem", { name: /Edit with agent|Hide chat/ }))
      .toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: /Uninstall/ })).toBeVisible();
    await userEvent.keyboard("{Escape}");
  } finally {
    closeEditor("code-server");
  }
});

it("keeps the VS Code (OSS) pane when a second folder is picked while the first restart is still starting", async () => {
  vi.clearAllMocks();
  const codeServer = editors.find((app) => app.id === "code-server")!;
  // Mirrors the host: closing an app aborts a start that is still in flight.
  type Start = {
    promise: Promise<Record<string, unknown>>;
    release: () => void;
    abort: () => void;
  };
  let session: Start | undefined;
  let hold = false;
  let picks = 0;
  let aborted = 0;
  const starts: Start[] = [];
  mocks.source.mockImplementation(async (request) => {
    if (request.action === "codeServerStatus") return {};
    if (request.action === "codeServerPickProject") {
      picks += 1;
      return { cancelled: false, path: "/work/project" };
    }
    if (request.id !== "code-server") return {};
    if (request.action === "close") {
      session?.abort();
      session = undefined;
      return { closed: true };
    }
    if (request.action === "open") {
      if (session) return session.promise;
      let settled = false;
      let release = () => {};
      let abort = () => {};
      const promise = new Promise<Record<string, unknown>>((resolve, reject) => {
        release = () => {
          settled = true;
          resolve({ version: "4.150.0" });
        };
        abort = () => {
          if (settled) return;
          settled = true;
          aborted += 1;
          reject(new Error("Could not start VS Code (OSS). Try again."));
        };
      });
      const start = { promise, release, abort };
      session = start;
      if (hold) starts.push(start);
      else release();
      return promise;
    }
    return {};
  });
  await acquire(codeServer, "open");
  await using _screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <div className="h-screen">
        <LauncherSurface>
          <div>home</div>
        </LauncherSurface>
      </div>
    </GTProvider>,
  );
  try {
    const folder = () => page.getByRole("button", { name: /Open folder|Folder:/ });
    await expect.element(folder()).toBeVisible();
    hold = true;
    await folder().click();
    await vi.waitFor(() => expect(starts).toHaveLength(1));
    // The second pick lands while the first restart is still starting.
    await folder().click();
    await vi.waitFor(() => expect(picks).toBe(2));
    starts[0]!.release();
    await vi.waitFor(() => expect(starts).toHaveLength(2));
    starts[1]!.release();
    await expect.element(folder()).toBeVisible();
    expect(aborted).toBe(0);
  } finally {
    closeEditor("code-server");
  }
});

it("keeps the VS Code (OSS) pane when a bounds update fails with App is closed during a restart", async () => {
  vi.clearAllMocks();
  const codeServer = editors.find((app) => app.id === "code-server")!;
  let live = false;
  let hold = false;
  const opens: Array<() => void> = [];
  mocks.source.mockImplementation(async (request) => {
    if (request.action === "codeServerStatus") return {};
    if (request.action === "codeServerPickProject") {
      return { cancelled: false, path: "/work/project" };
    }
    if (request.id !== "code-server") return {};
    if (request.action === "close") {
      live = false;
      return { closed: true };
    }
    if (request.action === "open") {
      if (hold) {
        await new Promise<void>((resolve) => opens.push(resolve));
      }
      live = true;
      return { version: "4.150.0" };
    }
    if (request.action === "bounds") {
      // Mirrors the host: a closed app refuses placement.
      if (!live && request.rect) throw new Error("App is closed.");
      return {};
    }
    return {};
  });
  await acquire(codeServer, "open");
  await using _screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <div className="h-screen">
        <LauncherSurface>
          <div>home</div>
        </LauncherSurface>
      </div>
    </GTProvider>,
  );
  const folder = () => page.getByRole("button", { name: /Open folder|Folder:/ });
  try {
    await expect.element(folder()).toBeVisible();
    await vi.waitFor(() => expect(live).toBe(true));
    hold = true;
    await folder().click();
    await vi.waitFor(() => expect(opens).toHaveLength(1));
    // A toast, menu or dialog opens and closes during the restart, so the shell re-places the view.
    const overlay = document.createElement("div");
    overlay.setAttribute("role", "dialog");
    overlay.textContent = "overlay";
    document.body.append(overlay);
    await vi.waitFor(() =>
      expect(
        mocks.source.mock.calls.some(
          ([request]) => request.action === "bounds" && request.rect === null,
        ),
      ).toBe(true),
    );
    overlay.remove();
    await vi.waitFor(() =>
      expect(
        mocks.source.mock.calls.filter(([request]) => request.action === "bounds" && request.rect)
          .length,
      ).toBeGreaterThan(0),
    );
    hold = false;
    opens[0]!();
    await vi.waitFor(() => expect(live).toBe(true));
    // The failed placement did not stop the app, so the folder controls are still there.
    await expect.element(folder()).toBeVisible();
  } finally {
    closeEditor("code-server");
  }
});

it("does not prompt again or hide Retry when two switches start close together", async () => {
  vi.clearAllMocks();
  mocks.mountCount = {};
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const excalidraw = editors.find((app) => app.id === "excalidraw")!;
  const localUrl = "t3code://excalidraw.artcraft.invalid/";
  let previewing = false;
  let failNextReloadStatus = false;
  let previewCalls = 0;
  const build = Promise.withResolvers<void>();
  mocks.source.mockImplementation(async (request) => {
    if (request.id !== "excalidraw") return {};
    switch (request.action) {
      case "editorStatus":
        if (failNextReloadStatus) {
          failNextReloadStatus = false;
          throw new Error("Transient IPC disconnect");
        }
        return {
          prepared: true,
          saved: false,
          canRollback: false,
          preview: previewing,
          previewing,
          coldBuild: false,
          version: "0.18.1",
          ...(previewing ? { editionUrl: localUrl, activeVersion: "0.18.1" } : {}),
        };
      case "editorReview":
        return { patch: previewing ? "" : samplePatch };
      case "editorPreview":
        previewCalls += 1;
        await build.promise;
        previewing = true;
        return {
          prepared: true,
          saved: false,
          canRollback: false,
          preview: true,
          previewing: true,
          coldBuild: false,
          editionId: "edition-1",
          version: "0.18.1",
          editionUrl: localUrl,
          activeVersion: "0.18.1",
        };
      default:
        return {};
    }
  });
  await acquire(excalidraw, "open");
  toggleDrawer();
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <div className="h-screen">
        <LauncherSurface>
          <div>home</div>
        </LauncherSurface>
      </div>
    </GTProvider>,
  );
  const frameUrl = () =>
    screen.container.querySelector('[data-testid="frame-excalidraw"]')?.getAttribute("data-url");
  try {
    await advanced("excalidraw", "review");
    await expect.element(button("Build preview")).toBeVisible();
    failNextReloadStatus = true;
    await button("Build preview").click();
    await vi.waitFor(() => expect(previewCalls).toBe(1));
    build.resolve();
    await expect.element(button("Retry switch")).toBeVisible();
    // The first switch waits on the person's answer while a second one is requested.
    const answer = Promise.withResolvers<boolean>();
    mocks.confirm.mockReturnValueOnce(answer.promise);
    await button("Retry switch").click();
    await vi.waitFor(() => expect(mocks.confirm).toHaveBeenCalledOnce());
    await button("Retry switch").click();
    answer.resolve(true);
    await vi.waitFor(() => expect(frameUrl()).toBe(localUrl));
    // The queued switch sees the tab already on the local edition: no second prompt.
    await vi.waitFor(() =>
      expect(
        mocks.source.mock.calls.filter(([r]) => r.action === "editorStatus").length,
      ).toBeGreaterThanOrEqual(3),
    );
    expect(mocks.confirm).toHaveBeenCalledOnce();
    await expect.element(button("Retry switch")).not.toBeInTheDocument();
    await expect.element(button("Switch to local edition")).not.toBeInTheDocument();
  } finally {
    closeEditor("excalidraw");
  }
});

it("keeps Restore original reachable when opening a blocked browser mailbox", async () => {
  vi.clearAllMocks();
  const app = editors.find((entry) => entry.id === "mailcraft")!;
  let blocked = true;
  const sha = "d".repeat(64);
  mocks.confirm.mockResolvedValue(true);
  mocks.source.mockImplementation(async (request) => {
    if (
      request.action === "editorRollback" &&
      request.checkpointId === "original" &&
      request.reviewedDigest === sha
    )
      blocked = false;
    if (request.action === "modRevoked")
      return {
        revoked: blocked
          ? [{ app: app.id, browser: true, title: "Layout", sha, latest: false }]
          : [],
      };
    return { nativeReady: true, prepared: true, activeVersion: "0.19.0" };
  });
  await acquire(app, "open");
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <div className="h-screen">
        <LauncherSurface>
          <div>home</div>
        </LauncherSurface>
      </div>
    </GTProvider>,
  );
  try {
    await expect.element(screen.getByText(/Layout was blocked/)).toBeVisible();
    await browserMailbox();
    expect(liveTab(app.id)?.url).toBeFalsy();
    await screen.getByRole("button", { name: "Restore original" }).click();
    await expect.element(screen.getByText(/Layout was blocked/)).not.toBeInTheDocument();
    await browserMailbox();
    await expect.element(page.getByLabelText("mailcraft unsaved board")).toBeVisible();
    expect(editionTabs(app.id)).toHaveLength(0);
  } finally {
    closeEditor(app.id);
  }
});

it.each(["at open", "while open"])(
  "offers Restore original for a browser mailbox blocked %s without a Mac install",
  async (when) => {
    vi.clearAllMocks();
    const app = editors.find((entry) => entry.id === "mailcraft")!;
    const sha = "d".repeat(64);
    let blocked = when === "at open";
    mocks.confirm.mockResolvedValue(true);
    mocks.source.mockImplementation(async (request) => {
      if (
        request.action === "editorRollback" &&
        request.id === app.id &&
        request.checkpointId === "original" &&
        request.reviewedDigest === sha
      ) {
        blocked = false;
        return { blockedBeforeOpen: when === "at open" };
      }
      if (request.action === "modRevoked")
        return {
          revoked: [
            { app: app.id, sha: "e".repeat(64), title: "Mac only", latest: true },
            ...(blocked
              ? [{ app: app.id, sha, title: "Layout", latest: false, browser: true }]
              : []),
          ],
        };
      return { nativeReady: false, prepared: true };
    });
    await acquire(app, "open");
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <div className="h-screen">
          <LauncherSurface>
            <div>home</div>
          </LauncherSurface>
        </div>
      </GTProvider>,
    );
    try {
      const draft = page.getByLabelText("mailcraft unsaved board");
      await expect.element(draft).toBeVisible();
      expect(editionTabs(app.id)).toHaveLength(0);
      const frame = () => screen.container.querySelector('[data-testid="frame-mailcraft"] iframe');
      const before = frame();
      expect(before).toBeTruthy();
      if (!blocked) {
        await draft.fill("Unsent message");
        blocked = true;
        window.dispatchEvent(new Event("focus"));
      }
      await expect.element(screen.getByText(/Layout was blocked/)).toBeVisible();
      await expect.element(screen.getByText(/Mac only was blocked/)).not.toBeInTheDocument();
      await screen.getByRole("button", { name: "Restore original" }).click();
      await vi.waitFor(() => expect(blocked).toBe(false));
      await expect.element(screen.getByText(/Layout was blocked/)).not.toBeInTheDocument();
      if (when === "while open") {
        expect(frame()).toBe(before);
        await expect.element(draft).toHaveValue("Unsent message");
      } else {
        await vi.waitFor(() => expect(frame()).not.toBe(before));
        await expect.element(draft).toBeVisible();
      }
    } finally {
      closeEditor(app.id);
    }
  },
);

it("keeps an unsaved browser draft mounted when rolling back MailCraft for Mac", async () => {
  vi.clearAllMocks();
  const app = editors.find((entry) => entry.id === "mailcraft")!;
  const url = "https://mailcraft.artcraft.invalid/";
  let rolledBack = false;
  mocks.source.mockImplementation(async ({ action }) => {
    if (action === "editorRollback") rolledBack = true;
    return { nativeReady: true, prepared: true, canRollback: !rolledBack, activeVersion: "0.19.0" };
  });
  await acquire(app, "open");
  setTabEdition(app.id, url);
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <div className="h-screen">
        <LauncherSurface>
          <div>home</div>
        </LauncherSurface>
      </div>
    </GTProvider>,
  );
  try {
    const frame = () => screen.container.querySelector('[data-testid="frame-mailcraft"] iframe');
    const original = frame();
    expect(original).toBeTruthy();
    const draft = page.getByLabelText("mailcraft unsaved board");
    await draft.fill("Unsent message");
    await advanced(app.id, "restore");
    await vi.waitFor(() => expect(rolledBack).toBe(true));
    await vi.waitFor(() => expect(hasAdvancedAction(app.id, "restore")).toBe(false));
    expect(liveTab(app.id)?.url).toBe(url);
    expect(editionTabs(app.id)).toHaveLength(0);
    noteModChanges([{ appId: app.id, id: "mailcraft-split-inbox", update: true }]);
    expect(liveTab(app.id)?.pendingMods?.size ?? 0).toBe(0);
    expect(frame()).toBe(original);
    await expect.element(draft).toHaveValue("Unsent message");
  } finally {
    closeEditor(app.id);
  }
});

it.each(["figcraft", "notecraft", "gridcraft", "pdfcraft", "excalidraw"] as const)(
  "asks before reloading an open %s editor with unsaved work on Remove mod and offers Reopen when declined",
  async (id) => {
    vi.clearAllMocks();
    mocks.mountCount = {};
    const app = editors.find((item) => item.id === id)!;
    const localUrl = `${location.protocol}//${id}.artcraft.invalid/`;
    const mod = { app: id, title: "Withdrawn mod", sha: "e".repeat(64), latest: true };
    let removed = false;
    mocks.source.mockImplementation(async (request) => {
      if (request.action === "editorRollback") removed = true;
      if (request.action === "modRevoked") return removed ? { revoked: [] } : { revoked: [mod] };
      if (request.action === "editorStatus" && id === "excalidraw") {
        return { editionUrl: localUrl, saved: true, version: "0.18.1", activeVersion: "0.18.1" };
      }
      return {};
    });
    await acquire(app, "open");
    if (id === "excalidraw") setTabEdition(id, localUrl, "0.18.1");
    setEditor(id, true);
    try {
      await using screen = await render(
        <GTProvider translations={{ en: {} }} locale="en">
          <div className="h-screen">
            <LauncherSurface>
              <RevokedMods />
            </LauncherSurface>
          </div>
        </GTProvider>,
      );
      const pane = screen.getByRole("region", { name: "Editor" });
      const board = screen.getByLabelText(`${id} unsaved board`);
      await board.fill("unsaved edits");
      await expect.element(pane.getByText(/Withdrawn mod was blocked/)).toBeVisible();
      const mountsBefore = mocks.mountCount[id]!;
      mocks.confirm.mockResolvedValueOnce(false);
      await pane.getByRole("button", { name: "Remove mod" }).click();
      await expect.element(pane.getByText(/Withdrawn mod was blocked/)).not.toBeInTheDocument();
      await vi.waitFor(() => expect(mocks.confirm).toHaveBeenCalledOnce());
      expect(mocks.mountCount[id]).toBe(mountsBefore);
      await expect.element(board).toHaveValue("unsaved edits");
      const reopen = pane.getByRole("button", { name: "Reopen", exact: true });
      await expect.element(reopen).toBeVisible();
      mocks.confirm.mockResolvedValueOnce(true);
      await reopen.click();
      await vi.waitFor(() => expect(mocks.mountCount[id]).toBe(mountsBefore + 1));
      await expect.element(reopen).not.toBeInTheDocument();
    } finally {
      mocks.confirm.mockReset().mockResolvedValue(true);
      closeEditor(id);
    }
  },
);

it("lets a blocked PhotoCraft pane reopen after Remove mod even when no renderer answers the dirty probe", async () => {
  vi.clearAllMocks();
  mocks.mountCount = {};
  const app = editors.find((item) => item.id === "photocraft")!;
  const firstMod = { app: app.id, title: "Blocked filter", sha: "a".repeat(64), latest: true };
  const secondMod = { app: app.id, title: "Second filter", sha: "b".repeat(64), latest: true };
  let activeMod: typeof firstMod | null = firstMod;
  mocks.source.mockImplementation(async (request) => {
    if (request.action === "editorRollback") activeMod = null;
    if (request.action === "modRevoked") return { revoked: activeMod ? [activeMod] : [] };
    return {};
  });
  await acquire(app, "open");
  setEditor(app.id, true);
  try {
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <div className="h-screen">
          <LauncherSurface>
            <RevokedMods />
          </LauncherSurface>
        </div>
      </GTProvider>,
    );
    const pane = screen.getByRole("region", { name: "Editor" });
    const board = screen.getByLabelText("photocraft unsaved board");
    await board.fill("unsaved photo");
    await expect.element(pane.getByText(/Blocked filter was blocked/)).toBeVisible();
    // Declining keeps unsaved work intact and leaves a working Reopen button.
    mocks.confirm.mockResolvedValueOnce(false);
    await pane.getByRole("button", { name: "Remove mod" }).click();
    await expect.element(pane.getByText(/Blocked filter was blocked/)).not.toBeInTheDocument();
    await vi.waitFor(() => expect(mocks.confirm).toHaveBeenCalledOnce());
    expect(mocks.mountCount.photocraft).toBe(1);
    await expect.element(board).toHaveValue("unsaved photo");
    const reopen = pane.getByRole("button", { name: "Reopen", exact: true });
    await expect.element(reopen).toBeVisible();
    mocks.confirm.mockResolvedValueOnce(true);
    await reopen.click();
    await vi.waitFor(() => expect(mocks.mountCount.photocraft).toBe(2));
    await expect.element(reopen).not.toBeInTheDocument();
    // Accepting reloads the blocked pane right away without leaving Reopen behind.
    activeMod = secondMod;
    window.dispatchEvent(new Event("launcher-mods-changed"));
    await expect.element(pane.getByText(/Second filter was blocked/)).toBeVisible();
    mocks.confirm.mockResolvedValueOnce(true);
    await pane.getByRole("button", { name: "Remove mod" }).click();
    await expect.element(pane.getByText(/Second filter was blocked/)).not.toBeInTheDocument();
    await vi.waitFor(() => expect(mocks.mountCount.photocraft).toBe(3));
    expect(reopen.query()).toBeNull();
  } finally {
    mocks.confirm.mockReset().mockResolvedValue(true);
    closeEditor(app.id);
  }
});

function AccountSelection() {
  const { workspaceApp: selected, signingIn, editorChatOpen } = useLauncherPresentation();
  return signingIn && !editorChatOpen && selected ? (
    <>
      <div
        data-sidebar-state="collapsed"
        style={{ "--workspace-titlebar-content-left": "142px" } as React.CSSProperties}
      >
        <ListingAccountBack />
      </div>
      <span>{selected.catalogId}</span>
    </>
  ) : null;
}

// A listing whose version is its title, with loads that a test can hold back and release late.
async function openListing(
  name: string,
  approved = false,
  signedOut = false,
  stale?: { dirty: boolean },
) {
  vi.clearAllMocks();
  const app = editors.find((entry) => entry.id === "excalidraw")!;
  // The launcher remembers shown versions per workspace for the whole session.
  const workspace = `/fixture/listing-${name}`;
  const listing = { title: "", signedOut, hold: false, held: [] as Array<() => void> };
  const digest = (title: string) => title.charCodeAt(0).toString(16).repeat(32);
  const proposal = (title: string) => ({
    proposalStamp: title,
    proposalDigest: digest(title),
    destination: { account: "b".repeat(64), repo: "author/mods", path: "mods/buttons" },
    receipt: { id: "receipt", status: approved && title === "Original" ? "approved" : "rejected" },
    modDraft: {
      mod: { app: app.id, base: "a".repeat(40), patch: "-initial\n+focused" },
      listing: { title, summary: "One panel.", extras: { icon: "🎯" }, tags: [], screenshots: [] },
    },
  });
  mocks.source.mockImplementation(async (request) => {
    if (request.action === "sourceDraft")
      return { draftDigest: "", hasProposal: !!listing.title, proposalStamp: listing.title };
    if (stale && request.action === "editorStatus")
      return { prepared: true, saved: true, updatePending: true };
    if (stale && request.action === "editorReview")
      return { patch: stale.dirty ? samplePatch : "" };
    if (request.action !== "modProposal") return {};
    if (stale) return { updatePending: true };
    if (!listing.title) throw new Error("Listing removed");
    const edit = request.listingEdit as { title: string } | undefined;
    if (edit) {
      if (request.reviewedDigest !== digest(listing.title)) throw new Error("Listing changed.");
      listing.title = edit.title;
    }
    const result = proposal(listing.title);
    if (listing.signedOut)
      return {
        ...result,
        receipt: undefined,
        destination: undefined,
        signInRequired: "store",
        receiptError: "Sign in to Agent Native to submit your listing.",
      };
    if (!listing.hold) return result;
    const late = Promise.withResolvers<Record<string, unknown>>();
    listing.held.push(() => late.resolve(result));
    return late.promise;
  });
  await page.viewport(1180, 800);
  await acquire(app, "open");
  setEditor(app.id, true, { source: workspace });
  await rememberSourceDraft(workspace, "listing");
  listing.title = "Original";
  const view = (visit: number) => (
    <GTProvider translations={{ en: {} }} locale="en">
      <div className="h-screen w-screen bg-background text-foreground">
        <LauncherSurface>
          {signedOut && <AccountSelection />}
          <SourceTurnStatus
            key={visit}
            workspace={workspace}
            messageId="listing"
            pending={false}
            settled
            failed={false}
          />
        </LauncherSurface>
      </div>
    </GTProvider>
  );
  const screen = await render(view(0));
  const pane = screen.getByRole("region", { name: "Listing" });
  const shows = (title: string) =>
    expect.element(pane.getByRole("article", { name: title })).toBeVisible();
  if (!stale) await shows("Original");
  return { screen, view, pane, shows, listing, workspace, digest };
}

it.each([
  ["Publish on GitHub", "modPublish"],
  ["Export ZIP", "modExportZip"],
  ["Withdraw", "modWithdraw"],
] as const)(
  "holds listing refreshes during %s and shows only the new listing's status",
  async (label, action) => {
    const { screen, pane, listing, workspace, shows } = await openListing(action, true);
    await using _screen = screen;
    const pending = Promise.withResolvers<Record<string, unknown>>();
    const button = pane.getByRole("button", { name: new RegExp(label + "$") });
    mocks.source.mockImplementationOnce(() => pending.promise);
    await button.click();
    await vi.waitFor(() =>
      expect(mocks.source).toHaveBeenCalledWith(expect.objectContaining({ action })),
    );
    listing.title = "Changed";
    showModListing(workspace, "listing");
    await page.viewport(1179, 800);
    await expect.element(button).toBeDisabled();
    await expect.element(pane.getByRole("button", { name: "Edit details" })).toBeDisabled();
    await shows("Original");
    pending.resolve({
      receipt: {
        id: "receipt",
        repo: "author/mods",
        status: action === "modWithdraw" ? "withdrawn" : "approved",
      },
    });
    await shows("Changed");
    await expect.element(pane.getByText("Rejected", { exact: true })).toBeVisible();
    expect(pane.getByText("Published", { exact: true }).query()).toBeNull();
  },
);

it("shows the Dispatch account instead of the split editor and returns to the same listing", async () => {
  const { screen, pane, shows, listing } = await openListing("account", true, true);
  await using _screen = screen;
  const previousMode = currentWorkspaceAppMode();
  try {
    applyWorkspaceAppMode("panel");
    const original = pane.element();
    await pane.getByRole("button", { name: "Sign in" }).click();
    await expect.element(screen.getByText("dispatch", { exact: true })).toBeVisible();
    expect(original).not.toBeVisible();
    const back = screen.getByRole("button", { name: "Back to app" });
    const header = back.element().parentElement!;
    expect(getComputedStyle(header).paddingLeft).toBe("142px");
    listing.signedOut = false;
    await back.click();
    await expect.element(pane.getByRole("button", { name: /Publish on GitHub$/ })).toBeEnabled();
    expect(currentWorkspaceAppMode()).toBe("panel");
    await shows("Original");
    expect(pane.element()).toBe(original);
    expect(screen.getByText("dispatch", { exact: true }).query()).toBeNull();
  } finally {
    hideWorkspaceApp();
    applyWorkspaceAppMode(previousMode);
    closeEditor("excalidraw");
  }
});

it("hides Withdraw after a failed save until the edit form closes", async () => {
  const { screen, pane, listing, shows } = await openListing("failed-edit", true);
  await using _screen = screen;
  await pane.getByRole("button", { name: "Edit details" }).click();
  listing.title = "Changed";
  await pane.getByRole("button", { name: "Save details" }).click();
  await expect.element(pane.getByRole("alert")).toHaveTextContent("Listing changed.");
  expect(pane.getByRole("button", { name: "Withdraw" }).query()).toBeNull();
  await pane.getByRole("button", { name: "Cancel" }).click();
  await shows("Changed");
});

it("clears a visible listing created and removed in the same turn", async () => {
  const { screen, pane, listing, view } = await openListing("created-and-removed");
  await using _screen = screen;
  listing.title = "";
  await screen.rerender(view(1));
  await expect.element(pane).toMatchTextContent("Listing removed");
});

it("ignores older listing reads once editing or a newer read starts", async () => {
  const { screen, pane, shows, listing, workspace, digest } = await openListing("reads");
  await using _screen = screen;
  listing.hold = true;
  listing.title = "Newer";
  showModListing(workspace, "listing");
  await vi.waitFor(() => expect(listing.held).toHaveLength(1));
  await pane.getByRole("button", { name: "Edit details" }).click();
  const name = pane.getByRole("textbox", { name: "Name" });
  await name.fill("Mine");
  listing.held[0]!();
  await pane.getByRole("button", { name: "Save details" }).click();
  // The form still saves against the version it was opened on, so newer data survives.
  expect(mocks.source).toHaveBeenCalledWith(
    expect.objectContaining({ listingEdit: expect.anything(), reviewedDigest: digest("Original") }),
  );
  await expect.element(pane.getByRole("alert")).toHaveTextContent("Listing changed.");
  await expect.element(name).toHaveValue("Mine");

  listing.hold = false;
  await pane.getByRole("button", { name: "Cancel" }).click();
  await shows("Newer");

  listing.hold = true;
  await pane.getByRole("button", { name: "Refresh" }).click();
  await vi.waitFor(() => expect(listing.held).toHaveLength(2));
  listing.hold = false;
  listing.title = "Latest";
  showModListing(workspace, "listing");
  await shows("Latest");
  listing.held[1]!();
  await page.viewport(1179, 800);
  await shows("Latest");
});

it("keeps a saved listing closed after reviewing it again", async () => {
  const { screen, view, pane, shows } = await openListing("reopen");
  await using _screen = screen;
  await pane.getByRole("button", { name: "Edit details" }).click();
  await pane.getByRole("textbox", { name: "Name" }).fill("Saved");
  await pane.getByRole("button", { name: "Save details" }).click();
  await shows("Saved");
  await pane.getByRole("button", { name: "Close listing" }).click();
  const review = screen.getByRole("button", { name: "Review mod listing" });
  await review.click();
  await shows("Saved");
  await pane.getByRole("button", { name: "Close listing" }).click();
  // Returning to the thread checks the turn again.
  await screen.rerender(view(1));
  await expect.element(review).toBeVisible();
  expect(pane.query()).toBeNull();
});

it.each(["figcraft", "photocraft"])(
  "reopens a blocked first document in %s without asking to save a blank pane",
  async (id) => {
    vi.clearAllMocks();
    mocks.mountCount = {};
    const app = editors.find((item) => item.id === id)!;
    let removed = false;
    mocks.source.mockImplementation(async (request) => {
      if (request.action === "editorRollback") {
        removed = true;
        return { blockedBeforeOpen: true };
      }
      return request.action === "modRevoked" && !removed
        ? { revoked: [{ app: app.id, title: "Hidden", sha: "b".repeat(64), latest: true }] }
        : {};
    });
    await acquire(app, "open");
    setEditor(app.id, true);
    try {
      await using screen = await render(
        <GTProvider translations={{ en: {} }} locale="en">
          <div className="h-screen">
            <LauncherSurface>
              <RevokedMods />
            </LauncherSurface>
          </div>
        </GTProvider>,
      );
      const pane = screen.getByRole("region", { name: "Editor" });
      await expect.element(pane.getByText(/Hidden was blocked/)).toBeVisible();
      const before = mocks.mountCount[app.id]!;
      await pane.getByRole("button", { name: "Remove mod" }).click();
      await vi.waitFor(() => expect(mocks.mountCount[app.id]).toBe(before + 1));
      expect(mocks.confirm).not.toHaveBeenCalled();
    } finally {
      closeEditor(app.id);
    }
  },
);
it("refreshes the Installed warning when an edition change makes the mod removable", async () => {
  vi.clearAllMocks();
  let latest = false;
  mocks.source.mockImplementation(async () => ({
    revoked: [{ app: "figcraft", title: "Shape", sha: "b".repeat(64), latest }],
  }));
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <RevokedMods />
    </GTProvider>,
  );
  await expect.element(screen.getByText(/Shape was blocked/)).toBeVisible();
  await expect.element(screen.getByText(/Choose Original in History/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Remove mod" }).all()).toHaveLength(0);
  latest = true;
  window.dispatchEvent(new Event("launcher-source-updated"));
  await vi.waitFor(() =>
    expect(screen.getByRole("button", { name: "Remove mod" }).all()).toHaveLength(1),
  );
});

it("points a blocked MailCraft stack straight to Original instead of Undo", async () => {
  vi.clearAllMocks();
  mocks.source.mockImplementation(async () => ({
    revoked: [{ app: "mailcraft", title: "Compact", sha: "b".repeat(64), latest: false }],
  }));
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <RevokedMods />
    </GTProvider>,
  );
  await expect.element(screen.getByText(/Compact was blocked/)).toBeVisible();
  expect(screen.getByText(/Undo later changes/).all()).toHaveLength(0);
  await expect.element(screen.getByText(/Choose Original in History/)).toBeVisible();
});

it("offers Restore original for a buried mod in browser MailCraft without changing the Mac version", async () => {
  vi.clearAllMocks();
  const sha = "f".repeat(64);
  let removed = false;
  mocks.confirm.mockResolvedValue(true);
  mocks.source.mockImplementation(async (request) => {
    if (request.action === "editorRollback") removed = true;
    return removed
      ? {}
      : { revoked: [{ app: "mailcraft", browser: true, title: "Layout", sha, latest: false }] };
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <RevokedMods />
    </GTProvider>,
  );
  await screen.getByRole("button", { name: "Restore original" }).click();
  await vi.waitFor(() =>
    expect(mocks.source).toHaveBeenCalledWith({
      action: "editorRollback",
      id: "mailcraft",
      reviewedDigest: sha,
      checkpointId: "original",
    }),
  );
  await expect.element(screen.getByText(/Layout was blocked/)).not.toBeInTheDocument();
});

it("protects unsaved work when a trial ends in another window", async () => {
  vi.clearAllMocks();
  const app = editors.find((item) => item.id === "figcraft")!;
  mocks.source.mockImplementation(async () => ({}));
  mocks.confirm.mockResolvedValueOnce(false);
  await acquire(app, "open");
  setEditor(app.id, true);
  const other = new BroadcastChannel("launcher-trial-ended");
  try {
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <div className="h-screen">
          <LauncherSurface>
            <RevokedMods />
          </LauncherSurface>
        </div>
      </GTProvider>,
    );
    await expect.element(screen.getByRole("region", { name: "Editor" })).toBeVisible();
    const before = mocks.mountCount[app.id];
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel only supports same-origin messages.
    other.postMessage(app.id);
    await vi.waitFor(() => expect(mocks.confirm).toHaveBeenCalledOnce());
    expect(mocks.mountCount[app.id]).toBe(before);
    await expect.element(screen.getByRole("button", { name: "Reopen", exact: true })).toBeVisible();
  } finally {
    other.close();
    closeEditor(app.id);
  }
});

it.each([true, false])(
  "opens the update steps from a stale listing and preserves edits (dirty %s)",
  async (dirty) => {
    const { screen, pane } = await openListing("stale-" + dirty, false, false, { dirty });
    await using _screen = screen;
    await pane.getByRole("button", { name: "Update Excalidraw" }).click();
    await expect.element(pane).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: dirty ? "Build preview" : "Update and replay" }))
      .toBeVisible();
    expect(
      mocks.source.mock.calls.some(([req]) =>
        ["editorDiscard", "editorUpgrade", "modPublish"].includes(String(req.action)),
      ),
    ).toBe(false);
  },
);
it.each([true, false])(
  "returns from signed-out sync to the same unsaved drawing (split %s)",
  async (split) => {
    vi.clearAllMocks();
    mocks.source.mockImplementation(async (request) =>
      request.action === "personalApps" ? { personal: { status: "signed-out" } } : {},
    );
    const app = editors.find((entry) => entry.id === "excalidraw")!;
    const prior = currentWorkspaceAppMode();
    await acquire(app, "open");
    setEditor(app.id, split);
    try {
      applyWorkspaceAppMode("panel");
      await using screen = await render(
        <GTProvider translations={{ en: {} }} locale="en">
          <div className="h-screen w-screen">
            <LauncherSurface>
              <AccountSelection />
            </LauncherSurface>
          </div>
        </GTProvider>,
      );
      const draft = screen.getByRole("textbox", { name: "excalidraw unsaved board" });
      await draft.fill("Keep these lines");
      const original = draft.element();
      await personalAction(app, "install");
      await expect.element(screen.getByText("dispatch", { exact: true })).toBeVisible();
      expect(original).not.toBeVisible();
      await screen.getByRole("button", { name: "Back to app" }).click();
      await expect.element(draft).toBeVisible();
      expect(draft.element()).toBe(original);
      await expect.element(draft).toHaveValue("Keep these lines");
      expect(currentWorkspaceAppMode()).toBe("panel");
    } finally {
      hideWorkspaceApp();
      applyWorkspaceAppMode(prior);
      closeEditor(app.id);
    }
  },
);
