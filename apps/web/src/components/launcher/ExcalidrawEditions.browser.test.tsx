import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { ExcalidrawEditions } from "./ExcalidrawEditions";

const mocks = vi.hoisted(() => ({
  status: vi.fn(),
  updated: vi.fn(),
  settled: vi.fn(),
  busy: vi.fn(),
  empty: vi.fn(),
  copy: vi.fn(),
  confirm: vi.fn(),
}));

vi.mock("~/confirmDialog", () => ({ requestConfirmDialog: mocks.confirm }));

vi.mock("./library", () => ({ setTabEdition: mocks.updated, settleTabMods: mocks.settled }));
vi.mock("./sourceClient", () => ({ source: mocks.status }));
vi.mock("./reviewedGetQueue", () => ({
  subscribeToGets: () => () => {},
  hasPendingGets: mocks.busy,
}));
vi.mock("./drawingPreview", async (original) => ({
  ...(await original<typeof import("./drawingPreview")>()),
  drawingIsEmpty: (...args: unknown[]) => mocks.empty(...args) ?? true,
  copyWebsiteDrawing: (...args: unknown[]) => mocks.copy(...args),
}));
vi.mock("./FigcraftTabs", () => ({
  // Keep a real WindowProxy without loading the editor over the network.
  EditorFrame: ({ url }: { url: string }) => (
    <iframe sandbox="allow-same-origin" title="Excalidraw" src={url} srcDoc="<main>local</main>" />
  ),
}));

async function handOff(copied: unknown) {
  const origin = location.protocol + "//excalidraw.artcraft.invalid";
  const url = origin + "/";
  mocks.busy.mockReset().mockReturnValue(false);
  mocks.updated.mockReset();
  mocks.confirm.mockReset();
  mocks.empty.mockReset().mockResolvedValue("occupied");
  mocks.copy.mockReset().mockResolvedValue(copied);
  mocks.status.mockReset().mockResolvedValue({ editionUrl: url, saved: true, activeVersion: "2" });
  const screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ExcalidrawEditions url="https://excalidraw.com/" edition={0} visible />
    </GTProvider>,
  );
  const frame = () =>
    [...screen.container.querySelectorAll("iframe")].find((item) => item.src === url);
  await vi.waitFor(() => expect(frame()?.contentDocument?.body.textContent).toBe("local"));
  window.dispatchEvent(
    new MessageEvent("message", {
      origin,
      source: frame()!.contentWindow,
      data: { channel: "excalidraw:preview-ready" },
    }),
  );
  await vi.waitFor(() => expect(mocks.copy).toHaveBeenCalled());
  return { screen, url };
}

it("copies the website drawing into the empty local board and switches with no prompt", async () => {
  const { screen, url } = await handOff(true);
  await using _screen = screen;
  await vi.waitFor(() =>
    expect(mocks.updated).toHaveBeenCalledExactlyOnceWith("excalidraw", url, "2", true),
  );
  expect(mocks.copy.mock.calls[0]![2]).toBeUndefined();
  expect(mocks.confirm).not.toHaveBeenCalled();
});

it("keeps the website visible and replaces nothing when the local board has work", async () => {
  const { screen } = await handOff("occupied");
  await using _screen = screen;
  await vi.waitFor(() => expect(mocks.copy).toHaveBeenCalledTimes(1));
  expect(mocks.updated).not.toHaveBeenCalled();
  expect(mocks.confirm).not.toHaveBeenCalled();
});

it("keeps the tried drawing open after declining Reopen on Cancel", async () => {
  const url = location.protocol + "//excalidraw.artcraft.invalid/";
  mocks.busy.mockReset().mockReturnValue(true);
  mocks.updated.mockReset();
  mocks.status.mockReset().mockResolvedValue({ editionUrl: url, saved: true, activeVersion: "3" });
  const pending = new Set(["cancelled-trial"]);
  const view = (visible: boolean) => (
    <GTProvider translations={{ en: {} }} locale="en">
      <ExcalidrawEditions url={url} edition={0} visible={visible} pending={pending} />
    </GTProvider>
  );
  await using screen = await render(view(true));
  const frame = screen.container.querySelector("iframe")!;
  await vi.waitFor(() => expect(frame.contentDocument?.body.textContent).toBe("local"));
  using post = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
  mocks.busy.mockReturnValue(false);
  await screen.rerender(view(true));
  await screen.rerender(view(false));
  await screen.rerender(view(true));
  expect(post).not.toHaveBeenCalledWith({ channel: "excalidraw:reload-saved" }, url.slice(0, -1));
  expect(mocks.updated).not.toHaveBeenCalled();
  expect(screen.container.querySelector("iframe")).toBe(frame);
});

it("refreshes an occupied local editor once after Get and waits for the new guest", async () => {
  const origin = location.protocol + "//excalidraw.artcraft.invalid";
  const url = origin + "/";
  const saved = { editionUrl: url, saved: true, activeVersion: "0.18.1" };
  mocks.busy.mockReset().mockReturnValue(true);
  mocks.updated.mockReset();
  mocks.status.mockReset().mockResolvedValue(saved);
  const pending = new Set(["dark"]);
  const view = (visible: boolean, changes = pending) => (
    <GTProvider translations={{ en: {} }} locale="en">
      <ExcalidrawEditions url={url} edition={0} visible={visible} pending={changes} />
    </GTProvider>
  );
  await using screen = await render(view(true));
  const frame = screen.container.querySelector("iframe")!;
  await vi.waitFor(() => expect(frame.contentDocument?.body.textContent).toBe("local"));
  const guest = frame.contentWindow!;
  using post = vi.spyOn(guest, "postMessage").mockImplementation(() => {});
  mocks.busy.mockReturnValue(false);
  await screen.rerender(view(false));
  expect(mocks.status).not.toHaveBeenCalled();
  mocks.status.mockResolvedValueOnce({ ...saved, preview: true });
  await screen.rerender(view(true));
  await vi.waitFor(() => expect(mocks.status).toHaveBeenCalledOnce());
  expect(post).not.toHaveBeenCalled();
  await screen.rerender(view(true, new Set(["dark", "code"])));
  await vi.waitFor(() =>
    expect(post).toHaveBeenCalledWith({ channel: "excalidraw:reload-saved" }, origin),
  );
  expect(post).toHaveBeenCalledOnce();
  await screen.rerender(view(false));
  expect(post).toHaveBeenLastCalledWith({ channel: "excalidraw:cancel-reload" }, origin);
  frame.dispatchEvent(new Event("load"));
  expect(post).toHaveBeenCalledTimes(2);
  await screen.rerender(view(true));
  await vi.waitFor(() =>
    expect(post).toHaveBeenLastCalledWith({ channel: "excalidraw:reload-saved" }, origin),
  );
  const ready = (source: Window, from = origin) =>
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: from,
        source,
        data: { channel: "excalidraw:preview-ready" },
      }),
    );
  ready(guest);
  expect(mocks.updated).not.toHaveBeenCalled();
  frame.dispatchEvent(new Event("load"));
  expect(post).toHaveBeenLastCalledWith({ channel: "excalidraw:preview-probe" }, origin);
  ready(window);
  ready(guest, "https://excalidraw.com");
  expect(mocks.updated).not.toHaveBeenCalled();
  ready(guest);
  ready(guest);
  expect(mocks.updated).toHaveBeenCalledExactlyOnceWith(
    "excalidraw",
    url,
    "0.18.1",
    true,
    expect.any(Set),
  );
});

it("moves a website tab to the saved local edition without pending mods", async () => {
  const origin = location.protocol + "//excalidraw.artcraft.invalid";
  const url = origin + "/";
  mocks.busy.mockReset().mockReturnValue(false);
  mocks.updated.mockReset();
  mocks.empty.mockReset();
  mocks.status.mockReset().mockResolvedValue({ editionUrl: url, saved: true, activeVersion: "2" });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ExcalidrawEditions url="https://excalidraw.com/" edition={0} visible />
    </GTProvider>,
  );
  const frame = () =>
    [...screen.container.querySelectorAll("iframe")].find((item) => item.src === url);
  await vi.waitFor(() => expect(frame()?.contentDocument?.body.textContent).toBe("local"));
  window.dispatchEvent(
    new MessageEvent("message", {
      origin,
      source: frame()!.contentWindow,
      data: { channel: "excalidraw:preview-ready" },
    }),
  );
  await vi.waitFor(() =>
    expect(mocks.updated).toHaveBeenCalledExactlyOnceWith("excalidraw", url, "2", true),
  );
});

it("waits for an in-flight build before staging the local edition from the website tab", async () => {
  const origin = location.protocol + "//excalidraw.artcraft.invalid";
  const url = origin + "/";
  mocks.busy.mockReset().mockReturnValue(false);
  mocks.updated.mockReset();
  mocks.empty.mockReset();
  mocks.status
    .mockReset()
    .mockResolvedValueOnce({ editionUrl: url, saved: true, activeVersion: "2", building: true })
    .mockResolvedValue({ editionUrl: url, saved: true, activeVersion: "3" });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ExcalidrawEditions url="https://excalidraw.com/" edition={0} visible />
    </GTProvider>,
  );
  const frame = () =>
    [...screen.container.querySelectorAll("iframe")].find((item) => item.src === url);
  expect(frame()).toBeUndefined();
  await vi.waitFor(() => expect(frame()?.contentDocument?.body.textContent).toBe("local"), {
    timeout: 3000,
  });
  window.dispatchEvent(
    new MessageEvent("message", {
      origin,
      source: frame()!.contentWindow,
      data: { channel: "excalidraw:preview-ready" },
    }),
  );
  await vi.waitFor(() =>
    expect(mocks.updated).toHaveBeenCalledExactlyOnceWith("excalidraw", url, "3", true),
  );
  expect(mocks.status.mock.calls.length).toBeGreaterThan(1);
});

it("asks again while the host is still building and then reloads the saved edition", async () => {
  const origin = location.protocol + "//excalidraw.artcraft.invalid";
  const url = origin + "/";
  const saved = { editionUrl: url, saved: true, activeVersion: "3" };
  mocks.busy.mockReset().mockReturnValue(false);
  mocks.updated.mockReset();
  mocks.status
    .mockReset()
    .mockResolvedValueOnce({ ...saved, building: true })
    .mockResolvedValue(saved);
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ExcalidrawEditions url={url} edition={0} visible pending={new Set(["code"])} />
    </GTProvider>,
  );
  const frame = screen.container.querySelector("iframe")!;
  await vi.waitFor(() => expect(frame.contentDocument?.body.textContent).toBe("local"));
  using post = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
  await vi.waitFor(() =>
    expect(post).toHaveBeenCalledWith({ channel: "excalidraw:reload-saved" }, origin),
  );
  expect(mocks.status.mock.calls.length).toBeGreaterThan(1);
});

it("counts a reloaded frame's changes as loaded even when a quick Get cancels the wait", async () => {
  const origin = location.protocol + "//excalidraw.artcraft.invalid";
  const url = origin + "/";
  mocks.busy.mockReset().mockReturnValue(false);
  mocks.updated.mockReset();
  mocks.settled.mockReset();
  mocks.status.mockReset().mockResolvedValue({ editionUrl: url, saved: true, activeVersion: "3" });
  const pending = new Set(["code"]);
  const view = (changes = pending) => (
    <GTProvider translations={{ en: {} }} locale="en">
      <ExcalidrawEditions url={url} edition={0} visible pending={changes} />
    </GTProvider>
  );
  mocks.busy.mockReturnValue(true);
  await using screen = await render(view(new Set(["code", "dark"])));
  const frame = screen.container.querySelector("iframe")!;
  await vi.waitFor(() => expect(frame.contentDocument?.body.textContent).toBe("local"));
  using post = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
  mocks.busy.mockReturnValue(false);
  await screen.rerender(view(new Set(["code", "dark"])));
  await vi.waitFor(() =>
    expect(post).toHaveBeenCalledWith({ channel: "excalidraw:reload-saved" }, origin),
  );
  // The frame loads the saved edition, then the next Get starts before it reports ready.
  frame.dispatchEvent(new Event("load"));
  expect(mocks.settled).not.toHaveBeenCalled();
  mocks.busy.mockReturnValue(true);
  await screen.rerender(view(new Set(["code", "dark"])));
  expect(mocks.settled).toHaveBeenCalledExactlyOnceWith("excalidraw", new Set(["code", "dark"]));
  expect(mocks.updated).not.toHaveBeenCalled();
});

it("counts a Remove's reload as loaded when its frame loads after a quick Get cancelled the wait", async () => {
  const origin = location.protocol + "//excalidraw.artcraft.invalid";
  const url = origin + "/";
  mocks.busy.mockReset().mockReturnValue(true);
  mocks.updated.mockReset();
  mocks.settled.mockReset();
  mocks.status.mockReset().mockResolvedValue({ editionUrl: url, saved: true, activeVersion: "3" });
  const view = (changes: ReadonlySet<string>) => (
    <GTProvider translations={{ en: {} }} locale="en">
      <ExcalidrawEditions url={url} edition={0} visible pending={changes} />
    </GTProvider>
  );
  const removed = new Set(["code"]);
  await using screen = await render(view(removed));
  const frame = screen.container.querySelector("iframe")!;
  await vi.waitFor(() => expect(frame.contentDocument?.body.textContent).toBe("local"));
  using post = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
  mocks.busy.mockReturnValue(false);
  await screen.rerender(view(removed));
  await vi.waitFor(() =>
    expect(post).toHaveBeenCalledWith({ channel: "excalidraw:reload-saved" }, origin),
  );
  // The guest accepted the reload and is navigating when Get starts, before the frame's load event.
  window.dispatchEvent(
    new MessageEvent("message", {
      origin,
      source: frame.contentWindow,
      data: { channel: "excalidraw:reload-started" },
    }),
  );
  mocks.busy.mockReturnValue(true);
  await screen.rerender(view(removed));
  expect(post).toHaveBeenLastCalledWith({ channel: "excalidraw:cancel-reload" }, origin);
  expect(mocks.settled).not.toHaveBeenCalled();
  // The guest had already navigated, so the frame now runs the Remove's edition.
  frame.dispatchEvent(new Event("load"));
  expect(mocks.settled).toHaveBeenCalledExactlyOnceWith("excalidraw", removed);
  expect(mocks.updated).not.toHaveBeenCalled();
});

it("stops listening for a reload the guest declined, so a later load settles nothing", async () => {
  const origin = location.protocol + "//excalidraw.artcraft.invalid";
  const url = origin + "/";
  mocks.busy.mockReset().mockReturnValue(true);
  mocks.updated.mockReset();
  mocks.settled.mockReset();
  mocks.status.mockReset().mockResolvedValue({ editionUrl: url, saved: true, activeVersion: "3" });
  const view = (changes: ReadonlySet<string>) => (
    <GTProvider translations={{ en: {} }} locale="en">
      <ExcalidrawEditions url={url} edition={0} visible pending={changes} />
    </GTProvider>
  );
  const pending = new Set(["code"]);
  await using screen = await render(view(pending));
  const frame = screen.container.querySelector("iframe")!;
  await vi.waitFor(() => expect(frame.contentDocument?.body.textContent).toBe("local"));
  using post = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
  mocks.busy.mockReturnValue(false);
  await screen.rerender(view(pending));
  await vi.waitFor(() =>
    expect(post).toHaveBeenCalledWith({ channel: "excalidraw:reload-saved" }, origin),
  );
  // An unsaved guest never announces a reload. Get cancels the wait.
  mocks.busy.mockReturnValue(true);
  await screen.rerender(view(pending));
  // A later load of this frame (Cmd+R, crash recovery) is not this reload.
  frame.dispatchEvent(new Event("load"));
  expect(mocks.settled).not.toHaveBeenCalled();
  expect(mocks.updated).not.toHaveBeenCalled();
});

it("checks for a website drawing before asking and reads it only with consent", async () => {
  const { copyWebsiteDrawing } =
    await vi.importActual<typeof import("./drawingPreview")>("./drawingPreview");
  const url = location.protocol + "//excalidraw.artcraft.invalid/";
  await using screen = await render(
    <>
      <iframe
        sandbox="allow-same-origin"
        title="Website"
        src="https://excalidraw.com/"
        srcDoc="<main></main>"
      />
      <iframe sandbox="allow-same-origin" title="Local" src={url} srcDoc="<main></main>" />
    </>,
  );
  const [website, local] = screen.container.querySelectorAll("iframe");
  const confirm = vi.fn(async () => false);
  let state: true | "occupied" | false = true;
  let visible = true;
  const announceReady = () =>
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: url.slice(0, -1),
        source: local!.contentWindow,
        data: { channel: "excalidraw:preview-ready" },
      }),
    );
  function answer(frame: HTMLIFrameElement, result: () => boolean | "occupied") {
    return vi
      .spyOn(frame.contentWindow!, "postMessage")
      .mockImplementation(
        (
          message: { action: string; channel: string; drawing?: string },
          origin: unknown,
          ports?: Transferable[],
        ) => {
          expect(origin).toBe(frame.src.slice(0, -1));
          if (message.channel === "excalidraw:preview-probe") {
            expect(frame).toBe(local);
            if (visible) announceReady();
            return;
          }
          const drawing = JSON.stringify({ elements: [{ id: "rectangle" }] });
          if (message.action === "read" && frame === website)
            return (ports![0] as MessagePort).postMessage(drawing, []);
          if (message.action === "insert" && frame === local)
            return (ports![0] as MessagePort).postMessage(
              visible && message.drawing === drawing,
              [],
            );
          expect(message.action).toBe("empty");
          (ports![0] as MessagePort).postMessage(result(), []);
        },
      );
  }
  using _website = answer(website!, () => state);
  using _local = answer(local!, () => visible);
  const copy = () => copyWebsiteDrawing(website!, local!, confirm);
  expect(await copy()).toBe("empty");
  state = false;
  expect(await copy()).toBe(false);
  expect(confirm).not.toHaveBeenCalled();
  state = "occupied";
  expect(await copy()).toBeUndefined();
  expect(confirm).toHaveBeenCalledOnce();
  visible = false;
  confirm.mockResolvedValueOnce(true);
  _local.mockClear();
  _website.mockClear();
  const pendingCopy = copy();
  expect(_local).toHaveBeenCalledExactlyOnceWith(
    { channel: "excalidraw:preview-probe" },
    url.slice(0, -1),
  );
  expect(_website).not.toHaveBeenCalled();
  visible = true;
  announceReady();
  expect(await pendingCopy).toBe(true);
});
