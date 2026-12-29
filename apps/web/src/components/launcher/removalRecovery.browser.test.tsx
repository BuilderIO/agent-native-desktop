import "~/index.css";
import {
  FLUSH_EDITORS_EVENT,
  protectedEditors,
  injectedDirtyEditors,
} from "@agent-native/shell/unsavedEditors";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { ToastProvider } from "../ui/toast";
import { commands, page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import {
  editors,
  isAppInstalled,
  liveTab,
  rememberNativeInstall,
  removalReceipt,
  removeEditor,
  restoreEditorTab,
  toggleMod,
} from "./library";
import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import { editorDirtyScript } from "../../../../desktop/src/electron/EditorDirtyGuest.ts";
import { figcraftTabsScript } from "../../../../desktop/src/electron/FigcraftTabs.ts";
import { EditorFrame } from "./FigcraftTabs";
import { wakeFrame } from "./editorDirty";
import { uninstallApp } from "./uninstall";
import { removeNativeMod } from "./removalRecovery";
import { manageInstalledApp, type runBackgroundAction } from "./backgroundAction";

const chat = vi.hoisted(() => ({
  run: { id: "run", userMessageId: "request", status: "running" },
  stopping: false,
}));
vi.mock("~/state/environments", async (original) => ({
  ...(await original<typeof import("~/state/environments")>()),
  readPrimaryEnvironmentId: () => "local",
}));
vi.mock("~/state/entities", async (original) => ({
  ...(await original<typeof import("~/state/entities")>()),
  readThreadShell: () => ({ source: { latestRunStopRequested: chat.stopping }, archivedAt: null }),
}));
vi.mock("~/state/threads", async (original) => {
  const { Atom } = await import("effect/reactivity");
  const actual = await original<typeof import("~/state/threads")>();
  return {
    ...actual,
    environmentThreadDetails: {
      ...actual.environmentThreadDetails,
      quietThreadAtom: () => Atom.make({ projection: { runs: [chat.run] } }),
    },
  };
});

const { source, remove, handoff, forget } = vi.hoisted(() => {
  const remove = vi.fn();
  vi.stubGlobal("launcherPackages", { remove });
  return { source: vi.fn(), remove, handoff: vi.fn<typeof runBackgroundAction>(), forget: vi.fn() };
});
vi.mock("./sourceClient", () => ({
  hasSource: true,
  hasT3: true,
  source,
  subscribeToT3Update: vi.fn(),
}));
const open = vi.hoisted(() => vi.fn());
vi.mock("./backgroundAction", async (original) => ({
  ...(await original<typeof import("./backgroundAction")>()),
  runBackgroundAction: handoff,
  openBackgroundAction: open,
}));
vi.mock("./reviewedGetQueue", () => ({
  hasPendingGets: () => false,
  subscribeToGets: () => () => {},
  forgetAppGets: forget,
}));
vi.unstubAllGlobals();

const app = editors.find((entry) => entry.id === "figcraft")!;

function Control({ done }: { done: () => void }) {
  return <button onClick={() => void uninstallApp(app).finally(done)}>Remove FigCraft</button>;
}

it.each([
  "deny",
  "clean",
  "partial",
  "blocked",
  "changed",
  "cancelled",
  "dirty",
  "edited",
  "stale",
] as const)(
  "honors the uninstall dialog and retains the right FigCraft receipt after %s",
  async (outcome) => {
    vi.clearAllMocks();
    rememberNativeInstall(app.id, "1");
    if (outcome === "clean") toggleMod(app.id, "agent-mentions", true);
    const receipt = removalReceipt(app.id);
    let installed = true;
    const sibling = { appId: "excalidraw", id: "other", installed: true, name: "Paste Table" };
    source.mockImplementation(async ({ action }) =>
      action === "reviewedList"
        ? {
            reviewedStatus: {
              items: [{ appId: app.id, id: "one", name: "Align layers", installed }, sibling],
              busy: false,
            },
          }
        : { dirty: outcome === "dirty" },
    );
    remove.mockImplementation(async (id) => {
      if (id !== app.id) throw new Error("Wrong app");
      if (outcome === "clean" || remove.mock.calls.length === 2) installed = false;
      else if (outcome !== "partial") throw new Error("Locked file /private/fixture");
    });
    handoff.mockImplementation(async ({ execute }) => {
      expect(isAppInstalled(app.id)).toBe(true);
      expect(forget).not.toHaveBeenCalled();
      if (outcome === "changed") rememberNativeInstall(app.id, "2");
      if (outcome === "blocked") return { status: "unavailable", message: "Offline" };
      const controller = new AbortController();
      if (outcome === "cancelled") controller.abort();
      return execute(controller.signal);
    });
    const finished = Promise.withResolvers<void>();
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <Control done={finished.resolve} />
        {(outcome === "edited" || outcome === "stale") && (
          <iframe
            title="Drawing"
            sandbox="allow-same-origin"
            data-editor-id={app.id}
            data-unsaved-changes="false"
          />
        )}
      </GTProvider>,
    );
    const failedFlush = (event: Event) => {
      (event as CustomEvent<{ pending: Promise<boolean>[] }>).detail.pending.push(
        Promise.resolve(false),
      );
    };
    try {
      await screen.getByRole("button", { name: "Remove FigCraft" }).click();
      const dialog = page.getByRole("alertdialog");
      if (outcome !== "dirty") {
        await dialog
          .getByText(outcome === "clean" ? "2 installed mods" : "1 installed mod")
          .click();
        if (outcome === "clean")
          await expect.element(dialog.getByText("Agent mentions for FigCraft")).toBeVisible();
        await expect.element(dialog.getByText("Align layers")).toBeVisible();
        await expect.element(dialog.getByText("Paste Table")).not.toBeInTheDocument();
      }
      if (outcome === "stale") window.addEventListener(FLUSH_EDITORS_EVENT, failedFlush);
      if (outcome === "edited") {
        const frame = screen.container.querySelector("iframe")!;
        frame.dataset.unsavedChanges = "true";
        frame.contentDocument!.body.textContent = "Unsaved drawing";
      }
      if (outcome !== "dirty")
        await dialog
          .getByRole("button", { name: outcome === "deny" ? "Cancel" : "Uninstall" })
          .click();
      await finished.promise;
      expect(dialog.elements()).toHaveLength(0);
      if (outcome === "edited") {
        const frame = screen.container.querySelector("iframe")!;
        expect(frame.contentDocument!.body.textContent).toBe("Unsaved drawing");
        expect(removalReceipt(app.id)).toBe(receipt);
      }
      const blocked =
        outcome === "deny" || outcome === "dirty" || outcome === "edited" || outcome === "stale";
      const removed = outcome === "clean" || outcome === "partial";
      expect(remove).toHaveBeenCalledTimes(blocked ? 0 : outcome === "partial" ? 2 : 1);
      expect(handoff).toHaveBeenCalledTimes(blocked || outcome === "clean" ? 0 : 1);
      expect(isAppInstalled(app.id)).toBe(!removed);
      expect(
        !!JSON.parse(localStorage.getItem("agent-native:launcher-library:v1")!).installed[app.id],
      ).toBe(!removed);
      expect(forget).toHaveBeenCalledTimes(removed ? 1 : 0);
      expect(installed).toBe(!removed);
      expect(sibling.installed).toBe(true);
    } finally {
      window.removeEventListener(FLUSH_EDITORS_EVENT, failedFlush);
      remove.mockResolvedValue(undefined);
      await removeEditor(app);
    }
  },
);

const figcraftUrl = `${location.protocol}//figcraft.artcraft.invalid/`;
const reportHidden = `<style>html { height: 100%; }</style><script>
  new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) parent.postMessage("hidden", "*");
  }).observe(document.documentElement);
</script>`;

// FigCraft's own page scripts on a stand-in engine that, like the real one, answers from its drawing loop.
const figcraftPage = [
  new URL(`${figcraftUrl}?control`),
  artcraftCatalog.find((entry) => entry.id === "figcraft")!.web!,
  location.origin,
] as const;
const figcraftGuest = `<!doctype html><body>${reportHidden}<script>
  const docs = [
    { id: 1, index: 0, name: "Drawing", dirty: false, active: true },
    { id: 2, index: 1, name: "Second", dirty: false, active: false },
  ];
  const drawn = (read) => new Promise((done) => requestAnimationFrame(() => done(read())));
  window.figcraft = {
    execute: () => drawn(() => docs.map((doc) => ({ ...doc }))),
    uiInspect: () => drawn(() => ({ home: false, presenting: false, viewOnly: null, presentTabs: [] })),
  };
  addEventListener("message", ({ data }) => {
    if (data === "edit") docs[1].dirty = true;
    if (data === "save") docs[1].dirty = false;
    if (data !== "stop") return;
    const notice = document.createElement("div");
    notice.id = "figcraft_stopped";
    document.body.append(notice);
  });
</script>${figcraftTabsScript(...figcraftPage)}${editorDirtyScript(...figcraftPage)}</body>`;

// Answers from its drawing loop, which Chromium pauses while the pane is hidden.
const drawingGuest = `<!doctype html><body>${reportHidden}<script>
  let dirty = false;
  let stopped = false;
  addEventListener("message", ({ data }) => {
    if (data === "edit") dirty = true;
    if (data === "stop") stopped = true;
    if (stopped || typeof data?.syncId !== "number") return;
    const { channel, syncId } = data;
    requestAnimationFrame(() => parent.postMessage({ channel, syncId, dirty }, "*"));
  });
</script></body>`;

const guestMessage = (matches: (data: unknown) => boolean) =>
  new Promise<void>((resolve) => {
    const listen = ({ data }: MessageEvent) => {
      if (!matches(data)) return;
      window.removeEventListener("message", listen);
      resolve();
    };
    window.addEventListener("message", listen);
  });

// The pinned page APIs answer on the editor's next draw. WordCraft's document-only
// commands reject on Home, where uiInspect still includes the whole document list.
it.each(
  artcraftCatalog.filter(
    (app) => injectedDirtyEditors.has(app.id) || app.id === "notecraft" || app.id === "photocraft",
  ),
)("checks a background $name on quit and restart", async ({ id, name, web }) => {
  // FilmCraft and EffectCraft use Web Locks and OPFS, which require a secure context.
  const entry = location.protocol + "//" + id + ".artcraft.invalid/";
  const url =
    id === "filmcraft" || id === "effectcraft" ? entry.replace(/^http:/, "https:") : entry;
  const served = id === "figcraft" ? url + "?control" : url;
  const bridge = editorDirtyScript(new URL(entry), web!, location.origin);
  const html = `<!doctype html><body>${reportHidden}<canvas id="${id}_canvas"></canvas><script>
      let dirty = false, stopped = false;
      const drawn = read => new Promise(resolve => requestAnimationFrame(() => resolve(read())));
      const docs = () => [{ dirty: false, active: true }, { dirty, active: false }];
      window.${id} = {
        uiInspect: () => drawn(() => ({documents: docs(), editor: null, dialog: null, scriptRunning: false, background: [],
          session: {documents: docs(), running: null}, focus: {keyboardInput: false}, closePrompt: null,
          opening: [], placing: [], dialogs: [], fileDialog: null,
          home: false, presenting: false, presentTabs: []})),
        request: method => drawn(() => method === "window.list" ? docs() : method === "session.inspect" ? {dirty} : null),
        execute: command => drawn(() => {
          if (command === "document.find") return {total: 1};
          if (command === "doc.list") return docs();
          if (command === "project.inspect" || command === "project.summary") return {dirty};
          return null;
        }),
        command: () => drawn(() => JSON.stringify({dirty, storage: "opfs"})),
      };
      addEventListener("beforeunload", event => { if (dirty && ["solidcraft", "pdfcraft", "mailcraft"].includes("${id}")) event.preventDefault() });
      addEventListener("message", event => {
        const data = event.data;
        if (data === "stop") stopped = true;
        if (data === "edit") {
          stopped = false;
          dirty = true;
          dispatchEvent(new Event("pointerdown"));
          dispatchEvent(new Event("pointerup"));
        }
        if (data === "held") document.body.dataset.agentNativeNotSaved = "";
        if (stopped) event.stopImmediatePropagation();
        else if (data.channel === "photocraft:dirty" || ("${id}" === "notecraft" && data.channel === "agent-native:dirty"))
          drawn(() => parent.postMessage({...data, dirty}, "*"));
      });
    </script>${bridge}</body>`;
  await commands.routeCrossSiteHtml(served, html);
  try {
    const view = (visible: boolean) => (
      <section className={visible ? "relative h-64" : "relative h-64 hidden"}>
        <EditorFrame
          editorId={id}
          name={name}
          url={url}
          unified={false}
          appearance={undefined}
          visible={visible}
        />
      </section>
    );
    await using screen = await render(view(true));
    const frame = screen.container.querySelector("iframe")!;
    const flush = async () => {
      const pending: Promise<boolean>[] = [];
      window.dispatchEvent(new CustomEvent(FLUSH_EDITORS_EVENT, { detail: { pending, frame } }));
      const synced = (await Promise.all(pending)).every(Boolean);
      expect(frame.closest("[data-answering]")).toBeNull();
      return protectedEditors({
        synced,
        frames: [{ id, title: name, unsaved: frame.dataset.unsavedChanges ?? null }],
      });
    };
    await vi.waitFor(async () => expect(await flush()).toEqual([]));
    const hidden = guestMessage((data) => data === "hidden");
    await screen.rerender(view(false));
    await hidden;
    expect(await flush()).toEqual([]);
    frame.contentWindow!.postMessage("stop", "*");
    expect(await flush()).toEqual([{ title: name, known: false }]);
    frame.contentWindow!.postMessage("edit", "*");
    if (["texturecraft", "materialcraft", "designcraft"].includes(id)) {
      expect(await flush()).toEqual([{ title: name, known: false }]);
      frame.contentWindow!.postMessage("held", "*");
    }
    expect(await flush()).toEqual([{ title: name, known: true }]);
  } finally {
    await commands.unrouteCrossSiteHtml(served);
  }
});

it("keeps clicks and focus out of a hidden pane while it answers", async () => {
  await using screen = await render(
    <>
      <input aria-label="Chat" />
      <section className="hidden">
        <button className="pointer-events-auto size-full">Reopen</button>
        <iframe title="Editor" sandbox="" srcDoc="<input autofocus>" />
      </section>
    </>,
  );
  const chatInput = screen.container.querySelector("input")!;
  const pane = screen.container.querySelector("section")!;
  chatInput.focus();
  const wake = wakeFrame(pane.querySelector("iframe")!);
  try {
    expect(pane.checkVisibility()).toBe(true);
    for (const target of pane.querySelectorAll<HTMLElement>("button, iframe")) {
      const { left, top, width, height } = target.getBoundingClientRect();
      expect(width * height).toBeGreaterThan(0);
      expect(
        pane.contains(document.elementFromPoint(left + width / 2, top + Math.min(height / 2, 50))),
      ).toBe(false);
      target.focus();
      expect(document.activeElement).toBe(chatInput);
    }
  } finally {
    wake.release();
  }
  expect(pane.checkVisibility()).toBe(false);
});

it.each([
  ["photocraft", "clean"],
  ["figcraft", "clean"],
  ["photocraft", "edit"],
  ["photocraft", "stop"],
  ["figcraft", "edit then stop"],
  ["figcraft", "edit, stop, then original tabs"],
  ["figcraft", "edit, stop, then unified tabs"],
  ["figcraft", "edit, then save in original tabs"],
] as const)("asks a hidden %s before uninstalling (%s)", async (id, state) => {
  vi.clearAllMocks();
  const target = editors.find((entry) => entry.id === id)!;
  const url = `${location.protocol}//${id}.artcraft.invalid/`;
  const served = id === "figcraft" ? `${url}?control` : url;
  await commands.routeCrossSiteHtml(served, id === "figcraft" ? figcraftGuest : drawingGuest);
  rememberNativeInstall(id, "1");
  let installed = true;
  source.mockImplementation(async ({ action }) =>
    action === "reviewedList"
      ? {
          reviewedStatus: { items: [{ appId: id, id: "one", name: "Align layers", installed }] },
        }
      : {},
  );
  remove.mockImplementation(async () => {
    installed = false;
  });
  let unified = id === "figcraft" && state !== "edit, stop, then unified tabs";
  const view = (visible: boolean) => (
    <GTProvider translations={{ en: {} }} locale="en">
      <ToastProvider>
        <section className={visible ? "relative h-64" : "relative h-64 hidden"}>
          <EditorFrame
            editorId={id}
            name={target.name}
            url={url}
            unified={unified}
            appearance={undefined}
            visible={visible}
          />
        </section>
      </ToastProvider>
    </GTProvider>
  );
  try {
    await using screen = await render(view(true));
    const frame = screen.container.querySelector("iframe")!;
    const flush = async () => {
      const pending: Promise<boolean>[] = [];
      window.dispatchEvent(new CustomEvent(FLUSH_EDITORS_EVENT, { detail: { pending } }));
      await Promise.all(pending);
    };
    await vi.waitFor(
      async () => {
        await flush();
        expect(frame.dataset.unsavedChanges).toBe("false");
      },
      { timeout: 5000 },
    );
    const switchTabs = async () => {
      unified = !unified;
      await screen.rerender(view(true));
    };
    if (state.startsWith("edit") && state !== "edit") {
      frame.contentWindow!.postMessage("edit", "*");
      await flush();
      await vi.waitFor(() => expect(frame.dataset.unsavedChanges).toBe("true"));
    }
    if (state.includes("stop") && id === "figcraft") {
      // Only the unified strip hears that the page stopped.
      const stopped = guestMessage((data) => (data as { documents?: unknown }).documents === null);
      frame.contentWindow!.postMessage("stop", "*");
      if (!unified) await switchTabs();
      await stopped;
      if (state === "edit, stop, then original tabs") await switchTabs();
    }
    if (state === "edit, then save in original tabs") {
      await switchTabs();
      expect(frame.dataset.unsavedChanges).toBe("true");
      frame.contentWindow!.postMessage("save", "*");
      await flush();
      expect(frame.dataset.unsavedChanges).toBe("false");
      await switchTabs();
      await vi.waitFor(() => expect(frame.dataset.unsavedChanges).toBe("false"));
    }
    const hidden = guestMessage((data) => data === "hidden");
    await screen.rerender(view(false));
    await hidden;
    if (state === "edit" || state === "stop") frame.contentWindow!.postMessage(state, "*");
    const heldStill: boolean[] = [];
    using checks = new DisposableStack();
    const onFlush = () => heldStill.push(frame.inert);
    window.addEventListener(FLUSH_EDITORS_EVENT, onFlush);
    checks.defer(() => window.removeEventListener(FLUSH_EDITORS_EVENT, onFlush));
    const done = uninstallApp(target);
    if (state === "edit" || (state.startsWith("edit") && state.includes("stop"))) {
      await expect
        .element(
          page.getByText(
            `You have unsaved changes in ${target.name}. Save them before uninstalling.`,
          ),
        )
        .toBeVisible();
      expect(await done).toBe("declined");
      expect(remove).not.toHaveBeenCalled();
      return;
    }
    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog).toBeVisible();
    expect(dialog.element().textContent.includes("couldn't check")).toBe(state === "stop");
    expect(frame.checkVisibility()).toBe(false);
    await dialog.getByRole("button", { name: "Uninstall", exact: true }).click();
    expect(await done).toBe("ok");
    // The last answer before removal must come from an editor that takes no more input.
    expect(heldStill).toEqual([false, true]);
    expect(remove).toHaveBeenCalledExactlyOnceWith(id);
  } finally {
    remove.mockResolvedValue(undefined);
    if (isAppInstalled(id)) await removeEditor(target);
    await commands.unrouteCrossSiteHtml(served);
  }
});

const chatRef = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("chat") };
const uninstall = {
  operation: "manageApp",
  target: "installed",
  action: "uninstall",
  app: app.id,
} as const;

it("rejects hidden, foreign, uninstalled and mod-scoped chat uninstalls before confirmation", async () => {
  vi.clearAllMocks();
  rememberNativeInstall(app.id, "1");
  const visible = () => true;
  try {
    const remote = { ...chatRef, environmentId: EnvironmentId.make("remote") };
    expect((await manageInstalledApp(remote, uninstall, visible)).status).toBe("unavailable");
    expect((await manageInstalledApp(chatRef, uninstall, () => false)).status).toBe("unavailable");
    expect(
      (await manageInstalledApp(chatRef, { ...uninstall, app: "excalidraw" }, visible)).status,
    ).toBe("unavailable");
    expect(
      (await manageInstalledApp(chatRef, { ...uninstall, modId: "align" }, visible)).status,
    ).toBe("unavailable");
    expect(source).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(handoff).not.toHaveBeenCalled();
    expect(isAppInstalled(app.id)).toBe(true);
  } finally {
    remove.mockResolvedValue(undefined);
    await removeEditor(app);
  }
});

it.each([
  "confirmed",
  "declined",
  "dirty",
  "hidden",
  "stopped",
  "superseded",
  "replaced",
  "failed",
] as const)("uninstalls only the confirmed app in the requesting chat (%s)", async (outcome) => {
  vi.clearAllMocks();
  chat.run.id = "run";
  chat.stopping = false;
  let visible = true;
  rememberNativeInstall(app.id, "1");
  const before = removalReceipt(app.id);
  let installed = true;
  source.mockImplementation(async ({ action }) =>
    action === "reviewedList"
      ? {
          reviewedStatus: {
            items: [{ appId: app.id, id: "align", name: "Align layers", installed }],
          },
        }
      : { dirty: outcome === "dirty" },
  );
  remove.mockImplementation(async () => {
    if (outcome === "failed") throw new Error("Locked file /private/fixture");
    installed = false;
  });
  try {
    const result = manageInstalledApp(chatRef, uninstall, () => visible);
    const dialog = page.getByRole("alertdialog");
    if (outcome !== "dirty") {
      await expect.element(dialog.getByText("Uninstall FigCraft?")).toBeVisible();
      await dialog.getByText("1 installed mod").click();
      await expect.element(dialog.getByText("Align layers")).toBeVisible();
    }
    expect(remove).not.toHaveBeenCalled();
    if (outcome === "confirmed") {
      const duplicate = await manageInstalledApp(chatRef, uninstall, () => true);
      expect(duplicate.status).toBe("busy");
      expect(page.getByRole("alertdialog").elements()).toHaveLength(1);
    }
    if (outcome === "hidden") visible = false;
    if (outcome === "stopped") chat.stopping = true;
    if (outcome === "superseded") chat.run.id = "later";
    if (outcome === "replaced") rememberNativeInstall(app.id, "1");
    if (outcome !== "dirty")
      await dialog
        .getByRole("button", { name: outcome === "declined" ? "Cancel" : "Uninstall" })
        .click();
    const receipt = await result;
    const success = outcome === "confirmed";
    expect(receipt.status).toBe(success ? "ok" : outcome === "failed" ? "failed" : "declined");
    expect(receipt.message).not.toContain("/private");
    if (success) expect(receipt.installed).toBe(false);
    expect(remove).toHaveBeenCalledTimes(success || outcome === "failed" ? 1 : 0);
    expect(handoff).not.toHaveBeenCalled();
    expect(forget).toHaveBeenCalledTimes(success ? 1 : 0);
    expect(isAppInstalled(app.id)).toBe(!success);
    expect(
      !!JSON.parse(localStorage.getItem("agent-native:launcher-library:v1")!).installed[app.id],
    ).toBe(!success);
    if (!success && outcome !== "replaced") expect(removalReceipt(app.id)).toBe(before);
    if (outcome === "replaced") expect(removalReceipt(app.id)).not.toBe(before);
  } finally {
    remove.mockResolvedValue(undefined);
    if (isAppInstalled(app.id)) await removeEditor(app);
  }
});

it.each(["host cleanup", "mod verification"])(
  "keeps a replacement receipt for the same version during %s",
  async (stage) => {
    vi.clearAllMocks();
    rememberNativeInstall(app.id, "1");
    const receipt = removalReceipt(app.id);
    remove.mockImplementation(async () => {
      if (stage === "host cleanup") rememberNativeInstall(app.id, "1");
    });
    const verify = vi.fn(async () => {
      rememberNativeInstall(app.id, "1");
      return true;
    });
    try {
      expect(await removeEditor(app, verify)).toBe(false);
      expect(remove).toHaveBeenCalledExactlyOnceWith(app.id);
      expect(verify).toHaveBeenCalledTimes(stage === "host cleanup" ? 0 : 1);
      expect(removalReceipt(app.id)).not.toBe(receipt);
      expect(removalReceipt(app.id)?.version).toBe("1");
      expect(
        JSON.parse(localStorage.getItem("agent-native:launcher-library:v1")!).installed[app.id],
      ).toEqual(removalReceipt(app.id));
    } finally {
      remove.mockResolvedValue(undefined);
      await removeEditor(app);
    }
  },
);

it("retries only the failed native choice and never runs a dismissed cleanup", async () => {
  const write = vi
    .fn()
    .mockRejectedValueOnce(new Error("unavailable"))
    .mockResolvedValue(undefined);
  handoff.mockImplementation(({ execute }) => execute(new AbortController().signal));
  await removeNativeMod("memos", "format", write);
  expect(write).toHaveBeenCalledTimes(2);
  expect(handoff).toHaveBeenLastCalledWith(
    expect.objectContaining({
      appId: "memos",
      modId: "format",
      action: "uninstall",
    }),
  );
  write.mockRejectedValueOnce(new Error("unavailable"));
  handoff.mockImplementation(({ execute }) => execute(AbortSignal.abort()));
  await removeNativeMod("memos", "format", write);
  expect(write).toHaveBeenCalledTimes(3);
});

it.each(["Cancel", "Dismiss notification"])(
  "opens recovery chat only on request and stops before another write on %s",
  async (stop) => {
    open.mockClear();
    const write = vi.fn().mockRejectedValue(new Error("Locked file /private/fixture"));
    const result = Promise.withResolvers<void>();
    handoff.mockImplementation(async ({ onThread, signal, execute }) => {
      onThread?.({ environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("repair") });
      await result.promise;
      return execute(signal!);
    });
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <ToastProvider>
          <button onClick={() => void removeNativeMod("memos", "format", write)}>
            Remove format
          </button>
        </ToastProvider>
      </GTProvider>,
    );
    try {
      await screen.getByRole("button", { name: "Remove format" }).click();
      const show = page.getByRole("button", { name: "Open in chat" });
      await expect.element(show).toBeVisible();
      expect(open).not.toHaveBeenCalled();
      expect(document.body.textContent).not.toContain("/private/");
      await show.click();
      await vi.waitFor(() =>
        expect(open).toHaveBeenCalledWith(
          { appId: "memos", modId: "format", action: "uninstall" },
          screen.router,
        ),
      );
      await page.getByRole("button", { name: stop, exact: true }).click();
      result.resolve();
      await expect.element(show).not.toBeInTheDocument();
      expect(write).toHaveBeenCalledOnce();
    } finally {
      result.resolve();
    }
  },
);

it.each([
  { mailcraftHasMail: true, changed: false },
  { mailcraftHasMail: undefined, changed: false },
  { mailcraftHasMail: false, changed: false },
  { mailcraftHasMail: false, changed: true },
])(
  "explains what stays when uninstalling MailCraft after restore (Mac mail: %s)",
  async ({ mailcraftHasMail, changed }) => {
    vi.clearAllMocks();
    const mail = editors.find((entry) => entry.id === "mailcraft")!;
    rememberNativeInstall(mail.id, "1");
    const status = {
      saved: false,
      mailcraftHasMail,
      reviewedStatus: {
        items: [{ id: "split", appId: mail.id, name: "Split inbox", installed: true }],
        busy: false,
      },
    };
    source.mockResolvedValue(status);
    if (!changed)
      remove.mockRejectedValueOnce(new Error("Quit MailCraft first so it can save your work."));
    try {
      const done = uninstallApp(mail);
      const dialog = page.getByRole("alertdialog");
      await expect.element(dialog).toBeVisible();
      const text = dialog.element().textContent;
      if (changed) source.mockResolvedValue({ ...status, mailcraftHasMail: true });
      await dialog.getByRole("button", { name: "Uninstall", exact: true }).click();
      expect(text).toContain("Your browser mailbox and chats stay.");
      expect(text?.includes("MailCraft for Mac")).toBe(mailcraftHasMail !== false);
      expect(text?.includes("Keychain")).toBe(mailcraftHasMail !== false);
      expect(await done).toBe(changed ? "declined" : "busy");
      if (changed) expect(remove).not.toHaveBeenCalled();
      expect(isAppInstalled(mail.id)).toBe(true);
      expect(handoff).not.toHaveBeenCalled();
    } finally {
      remove.mockResolvedValue(undefined);
      await removeEditor(mail);
    }
  },
);

const legacyWarning =
  "Quit OpenWhispr first, then uninstall it from Agent-Native. Keep “Launch at login” off in OpenWhispr. Starting at login opens it without the notes you keep in Agent-Native.";

const openWhisprWarning =
  "Quit OpenWhispr first, then uninstall it from Agent-Native. Keep “Launch at login” off in OpenWhispr.";

async function refusedRemoval(id: string, reason: string, expected: string, status: string) {
  const target = editors.find((entry) => entry.id === id)!;
  rememberNativeInstall(id, "1");
  restoreEditorTab(id, true);
  const pane = liveTab(id);
  expect(pane).toBeDefined();
  const receipt = removalReceipt(id);
  source.mockImplementation(async ({ action }) => {
    if (action === "nativeExternalRemove")
      throw new Error("Error invoking remote method 'desktop:launcher-source': Error: " + reason);
    return { nativeExternal: { id, installed: true, mods: [] } };
  });
  await using _screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ToastProvider>
        <ConfirmDialogHost />
      </ToastProvider>
    </GTProvider>,
  );
  try {
    const done = uninstallApp(target);
    const dialog = page.getByRole("alertdialog");
    await expect.element(dialog).toBeVisible();
    if (id === "openwhispr")
      expect(dialog.element().textContent).toContain(
        "OpenWhispr and its tools will be removed. Your notes, settings and models stay on this Mac.",
      );
    const content = dialog.element().textContent;
    expect(content?.includes("Launch on Startup")).toBe(id === "handy");
    if (id === "handy") {
      expect(content).toContain("history, settings, models and chats stay on this Mac");
      expect(content).toContain("turn off Launch on Startup in Handy’s Advanced settings first");
    }
    await dialog.getByRole("button", { name: "Uninstall", exact: true }).click();
    expect(await done).toBe(status);
    await expect.element(page.getByText(expected, { exact: true })).toBeVisible();
    expect(document.body.textContent).not.toContain("/private/");
    expect(liveTab(id)).toBe(pane);
    expect(removalReceipt(id)).toBe(receipt);
    expect(open).not.toHaveBeenCalled();
  } finally {
    source.mockResolvedValue({ nativeExternal: { id, installed: false, mods: [] } });
    await removeEditor(target);
  }
  expect(liveTab(id)).toBeUndefined();
}

it.each([
  ["openwhispr", legacyWarning, openWhisprWarning],
  ["openwhispr", openWhisprWarning, openWhisprWarning],
  [
    "openwhispr",
    "Quit the running isolated OpenWhispr instance before removing it.",
    openWhisprWarning,
  ],
  ["anarlog", "Quit Anarlog before removing it.", "Quit Anarlog, then uninstall it."],
  [
    "anarlog",
    "Quit the other copy of Anarlog before removing this one.",
    "Quit Anarlog, then uninstall it.",
  ],
  [
    "meetily",
    "Quit the running isolated Meetily Community instance before removing it.",
    "Quit Meetily Community, then uninstall it.",
  ],
  ["handy", "Quit Handy first, then try again in Agent-Native.", "Quit Handy, then uninstall it."],
])("keeps the %s pane open without AI recovery when busy: %s", async (id, reason, expected) => {
  vi.clearAllMocks();
  await refusedRemoval(id, reason, expected, "busy");
  expect(handoff).not.toHaveBeenCalled();
});

it.each(["unavailable", "rejected", "private"] as const)(
  "shows the uninstall failure without AI recovery (%s)",
  async (outcome) => {
    vi.clearAllMocks();
    if (outcome === "rejected") handoff.mockRejectedValueOnce(new Error("No provider"));
    else handoff.mockResolvedValueOnce({ status: "unavailable", message: "Offline" });
    const reason = "Could not check whether Anarlog is running.";
    await refusedRemoval(
      "anarlog",
      outcome === "private" ? "Locked file /private/fixture" : reason,
      outcome === "private" ? "Could not remove this app." : reason,
      outcome === "rejected" ? "failed" : "unavailable",
    );
    expect(handoff).toHaveBeenCalledOnce();
  },
);
