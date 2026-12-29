import * as NodeVM from "node:vm";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { excalidrawGuestScript } from "./ExcalidrawGuest.ts";

const shell = "t3code-dev://app";
const website = "https://excalidraw.com/";
const preview = "t3code-dev://excalidraw.artcraft.invalid/";

afterEach(() => {
  vi.useRealTimers();
});

function drawing(url: string, isLoading = false) {
  const changes = new EventTarget();
  const parent = { postMessage: vi.fn() };
  const frame = Object.assign(new EventTarget(), { parent, setTimeout, clearTimeout });
  const root = { querySelector: () => ({}) };
  const elements: Array<{ id: string; fileId?: string; type?: string; text?: string }> = [];
  const link = { click: vi.fn() };
  const storage = new Map<string, string>();
  const focus = { field: false };
  const insert = vi.fn((options: { elements: typeof elements }) =>
    elements.push(...options.elements),
  );
  const editor = {
    excalidrawContainerRef: { current: root },
    state: { isLoading, isResizing: false, editingTextElement: false },
    scene: {
      getNonDeletedElements: () => elements,
      onUpdate: (fn: () => void) => changes.addEventListener("scene", fn),
    },
    onChangeEmitter: {
      once: (fn: () => void) => changes.addEventListener("commit", fn, { once: true }),
    },
    files: { used: { id: "used" }, other: { id: "other" } },
    addElementsFromPasteOrLibrary: insert,
  };
  Object.assign(root, { __reactFiber$test: { return: { stateNode: editor } } });
  let visibility!: (entries: object[]) => void;
  NodeVM.runInNewContext(excalidrawGuestScript(shell, url)!, {
    window: frame,
    performance,
    location: { href: url },
    localStorage: { getItem: (key: string) => storage.get(key) ?? null },
    document: {
      querySelector: (selector: string) =>
        selector === ".excalidraw"
          ? root
          : focus.field && selector.includes("input:focus")
            ? {}
            : null,
      createElement: (tag: string) => (tag === "a" ? link : null),
    },
    crypto,
    IntersectionObserver: class {
      constructor(report: (entries: object[]) => void) {
        visibility = report;
        report([{ isIntersecting: true }]);
      }
      observe() {}
    },
  });
  function request(action: string, data?: unknown, origin = shell) {
    const port = { postMessage: vi.fn(), close: vi.fn() };
    frame.dispatchEvent(
      Object.assign(new Event("message"), {
        source: parent,
        origin,
        ports: [port],
        data: { channel: "excalidraw:preview", action, drawing: data },
      }),
    );
    return port.postMessage.mock.calls[0]?.[0];
  }
  function probe(origin = shell, channel = "excalidraw:preview-probe") {
    frame.dispatchEvent(
      Object.assign(new Event("message"), {
        source: parent,
        origin,
        data: { channel },
      }),
    );
  }
  return {
    elements,
    request,
    insert,
    state: editor.state,
    changes,
    frame,
    probe,
    link,
    storage,
    focus,
    show: (isIntersecting: boolean) => visibility([{ isIntersecting }]),
    announced: parent.postMessage,
  };
}

it("announces an empty staged board after loading commits without another probe or interaction", () => {
  const local = drawing(preview, true);
  local.announced.mockClear();
  local.changes.dispatchEvent(new Event("scene"));
  expect(local.announced).not.toHaveBeenCalled();
  local.state.isLoading = false;
  local.changes.dispatchEvent(new Event("commit"));
  expect(local.announced).toHaveBeenCalledExactlyOnceWith(
    { channel: "excalidraw:preview-ready" },
    shell,
  );
  local.changes.dispatchEvent(new Event("scene"));
  expect(local.announced).toHaveBeenCalledOnce();
  expect(local.request("empty")).toBe(true);
  expect(local.insert).not.toHaveBeenCalled();
});

it("answers a late readiness probe only for a ready board and its own shell", () => {
  const local = drawing(preview);
  const ready = { channel: "excalidraw:preview-ready" };
  expect(local.announced).toHaveBeenCalledWith(ready, shell);
  local.announced.mockClear();
  local.probe("https://other.invalid");
  local.state.isLoading = true;
  local.probe();
  expect(local.announced).not.toHaveBeenCalled();
  local.state.isLoading = false;
  local.probe();
  expect(local.announced).toHaveBeenCalledExactlyOnceWith(ready, shell);
});

it("copies the current website drawing only while the preview is still empty", () => {
  const original = drawing(website);
  const local = drawing(preview);
  const squares = [{ id: "first" }, { id: "second" }];
  expect(original.request("empty")).toBe(true);
  original.elements.push(...squares);
  expect(original.request("empty")).toBe("occupied");
  original.state.isLoading = true;
  expect(original.request("empty")).toBe(false);
  original.state.isLoading = false;
  expect(local.request("empty")).toBe(true);
  const snapshot = original.request("read");
  local.elements.push({ id: "drawn while waiting" });
  expect(local.request("insert", snapshot)).toBe("occupied");
  expect(local.insert).not.toHaveBeenCalled();
  expect(local.elements).toEqual([{ id: "drawn while waiting" }]);
  local.elements.pop();
  local.state.isLoading = true;
  expect(local.request("insert", snapshot)).toBe(false);
  local.state.isLoading = false;
  expect(local.request("insert", snapshot)).toBe(true);
  expect(local.request("insert", snapshot)).toBe("occupied");
  expect(local.insert).toHaveBeenCalledOnce();
  expect(local.elements).toEqual(squares);
  expect(original.elements).toEqual(squares);
});

it("allows only a shell-initiated website to local copy with referenced files", () => {
  const original = drawing(website);
  const local = drawing(preview);
  original.elements.push({ id: "photo", fileId: "missing" });
  expect(original.request("read")).toBe(false);
  original.elements[0] = { id: "photo", fileId: "used" };
  expect(original.request("read", undefined, "https://other.invalid")).toBeUndefined();
  const snapshot = original.request("read");
  expect(JSON.parse(snapshot).files).toEqual({ used: { id: "used" } });
  expect(original.request("insert", snapshot)).toBe(false);
  expect(local.request("read")).toBe(false);
  expect(local.request("insert", "malformed")).toBe(false);
  expect(local.elements).toEqual([]);
});

it("reopens only a fully saved local drawing in the same frame without a self referrer", () => {
  const channel = "excalidraw:reload-saved";
  const hosted = drawing(website);
  hosted.probe(shell, channel);
  expect(hosted.link.click).not.toHaveBeenCalled();
  const local = drawing(preview);
  const code = { id: "code", text: "first" };
  local.elements.push(code);
  local.storage.set("excalidraw", JSON.stringify(local.elements));
  local.probe("https://other.invalid", channel);
  code.text = "    edited during Get";
  local.probe(shell, channel);
  const line = { id: "connector", type: "arrow" };
  local.elements.push(line);
  local.storage.set("excalidraw", JSON.stringify([code, { ...line, lastCommittedPoint: null }]));
  local.state.isResizing = true;
  local.probe(shell, channel);
  local.state.isResizing = false;
  local.elements.push({ id: "upload", fileId: "pending" });
  local.storage.set(
    "excalidraw",
    JSON.stringify([code, { ...line, lastCommittedPoint: null }, local.elements[2]]),
  );
  local.probe(shell, channel);
  expect(local.link.click).not.toHaveBeenCalled();
  local.elements.pop();
  local.storage.set("excalidraw", JSON.stringify([code, { ...line, lastCommittedPoint: null }]));
  local.probe(shell, channel);
  expect(local.link).toMatchObject({
    href: preview,
    target: "_self",
    referrerPolicy: "no-referrer",
    rel: "noreferrer",
  });
  expect(local.link.click).toHaveBeenCalledOnce();
});

it("waits for the copied scene to reach storage and navigates only once", () => {
  vi.useFakeTimers();
  const local = drawing(preview);
  local.elements.push({ id: "copy" });
  local.probe(shell, "excalidraw:reload-saved");
  vi.advanceTimersByTime(300);
  expect(local.link.click).not.toHaveBeenCalled();
  local.storage.set("excalidraw", JSON.stringify(local.elements));
  vi.advanceTimersByTime(700);
  expect(local.link.click).toHaveBeenCalledOnce();
  local.probe(shell, "excalidraw:reload-saved");
  expect(local.link.click).toHaveBeenCalledOnce();
});

it("defers during typing and checks the completed edit after its save", () => {
  vi.useFakeTimers();
  const local = drawing(preview);
  local.state.editingTextElement = true;
  local.probe(shell, "excalidraw:reload-saved");
  vi.advanceTimersByTime(1000);
  expect(local.link.click).not.toHaveBeenCalled();
  local.elements.push({ id: "code", text: "    edited" });
  local.state.editingTextElement = false;
  vi.advanceTimersByTime(300);
  local.storage.set("excalidraw", JSON.stringify(local.elements));
  vi.advanceTimersByTime(1000);
  expect(local.link.click).toHaveBeenCalledOnce();
});

it("waits for loading, a pending file and a late save as long as nobody edits", () => {
  vi.useFakeTimers();
  const local = drawing(preview, true);
  const photo = { id: "photo", fileId: "used", status: "pending" };
  local.elements.push(photo);
  local.probe(shell, "excalidraw:reload-saved");
  vi.advanceTimersByTime(1000);
  local.state.isLoading = false;
  vi.advanceTimersByTime(1000);
  photo.status = "saved";
  vi.advanceTimersByTime(2000);
  expect(local.link.click).not.toHaveBeenCalled();
  local.storage.set("excalidraw", JSON.stringify(local.elements));
  vi.advanceTimersByTime(1000);
  expect(local.link.click).toHaveBeenCalledOnce();
});

it.each(["new edit", "shell abort", "page hide", "resize", "unsaved"])(
  "abandons a deferred navigation on %s",
  (reason) => {
    vi.useFakeTimers();
    const local = drawing(preview);
    local.elements.push({ id: "copy" });
    local.probe(shell, "excalidraw:reload-saved");
    if (reason === "new edit") local.elements.push({ id: "newer" });
    if (reason === "shell abort") local.probe(shell, "excalidraw:cancel-reload");
    if (reason === "page hide") local.frame.dispatchEvent(new Event("pagehide"));
    if (reason === "resize") local.state.isResizing = true;
    if (reason !== "unsaved") local.storage.set("excalidraw", JSON.stringify(local.elements));
    vi.advanceTimersByTime(reason === "unsaved" ? 6000 : 1000);
    local.state.isResizing = false;
    local.storage.set("excalidraw", JSON.stringify(local.elements));
    vi.advanceTimersByTime(6000);
    expect(local.link.click).not.toHaveBeenCalled();
  },
);

it("reloads once a field focused for longer than the save window loses focus", () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const local = drawing(preview);
  local.focus.field = true;
  local.probe(shell, "excalidraw:reload-saved");
  vi.advanceTimersByTime(20000);
  expect(local.link.click).not.toHaveBeenCalled();
  local.focus.field = false;
  vi.advanceTimersByTime(1000);
  expect(local.link.click).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("waits for a returning board to become visible before reloading a saved mod", () => {
  vi.useFakeTimers();
  const local = drawing(preview);
  local.show(false);
  local.probe(shell, "excalidraw:reload-saved");
  vi.advanceTimersByTime(200);
  expect(local.link.click).not.toHaveBeenCalled();
  local.show(true);
  vi.advanceTimersByTime(500);
  expect(local.link.click).toHaveBeenCalledOnce();
});

it("cancels a deferred reload and never reopens a board left hidden", () => {
  vi.useFakeTimers();
  for (const cancel of [true, false]) {
    const local = drawing(preview);
    local.show(false);
    local.probe(shell, "excalidraw:reload-saved");
    if (cancel) local.probe(shell, "excalidraw:cancel-reload");
    else vi.advanceTimersByTime(7000);
    local.show(true);
    vi.advanceTimersByTime(500);
    expect(local.link.click).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  }
});
