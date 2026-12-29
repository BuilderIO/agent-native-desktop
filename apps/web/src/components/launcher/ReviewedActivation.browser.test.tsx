import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { act, fakeTimers, render } from "../../../test/render";
import { ReviewedActivation } from "./ReviewedActivation";
import { ReviewedAction } from "./ReviewedAction";
import { ModReopenNotice } from "./ModReopenNotice";
import type { ReviewedMod, ReviewedMods } from "./useReviewedMods";

const host = vi.hoisted(() => ({
  busy: false,
  tabs: [] as Array<{
    app: { id: string; name: string };
    url: string;
    pendingMods: ReadonlySet<string>;
    photo?: File;
  }>,
  source: vi.fn(),
  close: vi.fn(),
  restore: vi.fn(),
}));
vi.mock("./library", () => ({
  useLibrary: () => ({ tabs: host.tabs }),
  t3App: { id: "t3" },
  didReloadT3: vi.fn(),
  isLocalBuildId: (id: string) => id === "posthog" || id === "univer",
}));
vi.mock("./reopenEditor", () => ({
  reopenEditor: async (id: string) => {
    host.close(id);
    host.restore(id, true);
  },
}));
vi.mock("./sourceClient", () => ({ source: host.source }));
vi.mock("./modAppChat", () => ({ openModChat: vi.fn() }));
vi.mock("./reviewedGetQueue", () => ({
  subscribeToGets: () => () => {},
  hasPendingGets: () => host.busy,
}));

const id = "excalidraw:dark";
function view(pending: ReadonlySet<string>, { website = false, drawer = true, busy = false } = {}) {
  const app = { id: "excalidraw", name: "Excalidraw" };
  host.busy = busy;
  host.tabs = [
    {
      app,
      url: website
        ? "https://excalidraw.com/"
        : window.location.protocol + "//excalidraw.artcraft.invalid/",
      pendingMods: pending,
    },
  ];
  const item: ReviewedMod = {
    id,
    appId: app.id,
    name: "Fixed Dark Mode",
    description: "",
    installed: true,
    phase: "installed",
    canUndo: false,
    reopenRequired: pending.has(id),
  };
  const controller: ReviewedMods = {
    items: [item],
    busy,
    canRetry: false,
    install: vi.fn(),
    remove: vi.fn(),
    update: vi.fn(),
    undo: vi.fn(),
    retry: vi.fn(),
    cancel: vi.fn(),
    refresh: vi.fn(),
  };
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      {pending.size > 0 && <ReviewedActivation appId={app.id} pending={pending} />}
      {drawer && (
        <>
          <ModReopenNotice appId={app.id} items={controller.items} />
          <ReviewedAction item={item} controller={controller} />
        </>
      )}
    </GTProvider>
  );
}

it("offers manual Reopen immediately after cancelling a trial without refreshing the drawing", async () => {
  host.close.mockClear();
  host.restore.mockClear();
  await using screen = await render(view(new Set(["cancelled-trial"])));
  expect(screen.container.textContent).toContain("The cancelled mod may still be running.");
  expect(screen.container.textContent).not.toContain("Updates applied.");
  const reopen = screen.getByRole("button", { name: "Reopen" });
  expect(reopen.query()).not.toBeNull();
  expect(host.close).not.toHaveBeenCalled();
  await reopen.click();
  expect(host.restore).toHaveBeenCalledWith("excalidraw", true);
});

it("shows local refresh progress until the tab acknowledges the saved drawing", async () => {
  const pending = new Set([id]);
  await using screen = await render(view(pending));
  await expect
    .element(screen.getByRole("progressbar", { name: "Refreshing… Fixed Dark Mode" }))
    .toBeVisible();
  expect(screen.container.textContent).not.toMatch(/reopen|installed/i);
  expect(screen.getByRole("button").query()).toBeNull();
  await screen.rerender(view(new Set()));
  await expect.element(screen.getByText("Manage", { exact: true })).toBeVisible();
  expect(screen.getByRole("progressbar").query()).toBeNull();
  expect(host.source).not.toHaveBeenCalled();
});

it("allows the queue to drain and restores manual guidance if the guest never confirms", async () => {
  await using screen = await render(view(new Set()));
  using _clock = fakeTimers();
  const pending = new Set([id]);
  await screen.rerender(view(pending, { busy: true }));
  await act(() => {
    vi.advanceTimersByTime(10000);
  });
  expect(screen.container.textContent).not.toMatch(/reopen|installed/i);
  await screen.rerender(view(pending));
  await act(() => {
    vi.advanceTimersByTime(6000);
  });
  await screen.rerender(view(pending, { drawer: false }));
  await screen.rerender(view(pending));
  expect(screen.getByRole("progressbar").query()).not.toBeNull();
  await act(() => {
    vi.advanceTimersByTime(2001);
  });
  expect(screen.container.textContent).toContain("Updates applied. Reopen Excalidraw to use them.");
  expect(screen.container.textContent).toContain("Reopen to finish updating");
  expect(screen.getByRole("progressbar").query()).toBeNull();
  expect(host.source).not.toHaveBeenCalled();
  await screen.rerender(view(new Set()));
  expect(screen.container.textContent).toContain("Manage");
  expect(screen.container.textContent).not.toMatch(/reopen/i);
});

it("keeps the existing guidance for a website drawing", async () => {
  await using screen = await render(view(new Set([id]), { website: true }));
  await expect.element(screen.getByText("Reopen to finish updating")).toBeVisible();
  expect(screen.container.textContent).toContain("Updates applied.");
  expect(screen.getByRole("progressbar").query()).toBeNull();
});

it("reopens an app with unsaved mod changes from the notice", async () => {
  host.close.mockClear();
  host.restore.mockClear();
  await using screen = await render(view(new Set([id]), { drawer: true }));
  await screen.getByRole("button", { name: "Reopen" }).click();
  expect(host.close).toHaveBeenCalledWith("excalidraw");
  expect(host.restore).toHaveBeenCalledWith("excalidraw", true);
});

function buildFrame(dirty: boolean | undefined) {
  const frame = document.createElement("iframe");
  frame.hidden = true;
  frame.dataset.editorId = "posthog";
  frame.srcdoc = "<p>Other chat</p>";
  frame.src = window.location.origin;
  document.body.append(frame);
  const guest = frame.contentWindow!;
  const probe = vi.spyOn(guest, "postMessage").mockImplementation((message) => {
    if (dirty === undefined) return;
    window.dispatchEvent(
      new MessageEvent("message", {
        source: guest,
        origin: window.location.origin,
        data: { ...message, dirty },
      }),
    );
  });
  return {
    probe,
    [Symbol.dispose]() {
      probe.mockRestore();
      frame.remove();
    },
  };
}

it("leaves a declined trial running until the next wanted local build", async () => {
  using frame = buildFrame(false);
  const reload = vi.fn();
  host.busy = false;
  const build = (change: string) => (
    <ReviewedActivation appId="posthog" pending={new Set([change])} onReload={reload} />
  );
  await using screen = await render(build("cancelled-trial"));
  expect(frame.probe).not.toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();
  await screen.rerender(build("posthog:buttons"));
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
});

it("reloads PostHog once on its saved build after an automatic save", async () => {
  using frame = buildFrame(false);
  const reload = vi.fn();
  const pending = new Set(["posthog:buttons"]);
  host.busy = true;
  const posthog = () => <ReviewedActivation appId="posthog" pending={pending} onReload={reload} />;
  await using screen = await render(posthog());
  expect(reload).not.toHaveBeenCalled();
  host.busy = false;
  await screen.rerender(posthog());
  await screen.rerender(posthog());
  await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  expect(frame.probe).toHaveBeenCalledOnce();
  expect(host.source).not.toHaveBeenCalledWith({ action: "reopenT3" });
});

it.each([true, undefined])(
  "leaves the other chat’s hidden PostHog editor intact when dirty is %s",
  async (dirty) => {
    using _clock = fakeTimers();
    using frame = buildFrame(dirty);
    host.busy = false;
    const pending = new Set(["posthog:buttons"]);
    host.tabs = [{ app: { id: "posthog", name: "PostHog" }, url: "", pendingMods: pending }];
    const reload = vi.fn();
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <ReviewedActivation appId="posthog" pending={pending} onReload={reload} notice />
      </GTProvider>,
    );
    await expect.element(screen.getByRole("button", { name: "Reopen" })).toBeVisible();
    expect(frame.probe).toHaveBeenCalledOnce();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(450);
    });
    expect(reload).not.toHaveBeenCalled();
  },
);

it("offers Reopen on a tab the host cannot reload, without reloading it", async () => {
  host.close.mockClear();
  host.restore.mockClear();
  host.busy = false;
  const pending = new Set(["photocraft:source"]);
  host.tabs = [{ app: { id: "photocraft", name: "PhotoCraft" }, url: "", pendingMods: pending }];
  const reload = vi.fn();
  const tab = (notice: boolean) => (
    <GTProvider translations={{ en: {} }} locale="en">
      <ReviewedActivation appId="photocraft" pending={pending} onReload={reload} notice={notice} />
    </GTProvider>
  );
  await using screen = await render(tab(true));
  await expect
    .element(screen.getByText(/Updates applied\. Reopen PhotoCraft to use them\./))
    .toBeVisible();
  await screen.getByRole("button", { name: "Reopen" }).click();
  expect(host.close).toHaveBeenCalledWith("photocraft");
  expect(reload).not.toHaveBeenCalled();
  // The open Mods drawer shows its own Reopen.
  await screen.rerender(tab(false));
  expect(screen.getByRole("button").query()).toBeNull();
});

// A photo copy holds its only image in memory, so PhotoCraft's Reopen must never pick it.
it("reopens the named PhotoCraft tab, never a photo copy listed first", async () => {
  host.close.mockClear();
  host.busy = false;
  const pending = new Set(["photocraft:source"]);
  const photo = new File(["selection"], "Selection.png", { type: "image/png" });
  host.tabs = [
    { app: { id: "photo-copy-1", name: "Selection.png" }, url: "", pendingMods: pending, photo },
    { app: { id: "photocraft", name: "PhotoCraft" }, url: "", pendingMods: pending },
  ];
  const notice = (appId: string) => (
    <GTProvider translations={{ en: {} }} locale="en">
      <ModReopenNotice appId={appId} />
    </GTProvider>
  );
  await using screen = await render(notice("photocraft"));
  await screen.getByRole("button", { name: "Reopen" }).click();
  expect(host.close).toHaveBeenCalledWith("photocraft");
  expect(host.close).not.toHaveBeenCalledWith("photo-copy-1");
  // The copy itself gets the reminder, with no Reopen that would discard its image.
  await screen.rerender(notice("photo-copy-1"));
  await expect
    .element(screen.getByText(/Save your work, then close and reopen PhotoCraft/))
    .toBeVisible();
  expect(screen.getByRole("button").query()).toBeNull();
});

it("keeps a local web document untouched until the user chooses Reopen for a startup-only change", async () => {
  host.close.mockClear();
  host.busy = false;
  const pending = new Set(["host:paste-table"]);
  host.tabs = [{ app: { id: "stackedit", name: "StackEdit" }, url: "", pendingMods: pending }];
  const reload = vi.fn();
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ReviewedActivation appId="stackedit" pending={pending} onReload={reload} notice />
    </GTProvider>,
  );
  const reopen = screen.getByRole("button", { name: "Reopen" });
  await expect.element(reopen).toBeVisible();
  expect(reload).not.toHaveBeenCalled();
  expect(host.close).not.toHaveBeenCalled();
  await reopen.click();
  expect(host.close).toHaveBeenCalledExactlyOnceWith("stackedit");
});
