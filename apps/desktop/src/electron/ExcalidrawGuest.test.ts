// @effect-diagnostics nodeBuiltinImport:off -- Exercise the serialized guest in a separate context.
import type { WebContents } from "electron";
import * as NodeVM from "node:vm";
import { expect, it, vi } from "vite-plus/test";
import { allowDrawingCopy, excalidrawGuestScript } from "./ExcalidrawGuest.ts";

const origin = "t3code-dev://app";
const url = "https://excalidraw.com/";

it("only connects the stock root and this desktop's local edition", () => {
  expect(excalidrawGuestScript(origin, "t3code-dev://excalidraw.artcraft.invalid/")).toBeDefined();
  for (const other of [
    url + "#room=shared",
    url + "?file=shared",
    "https://excalidraw.com.example/",
    "t3code://excalidraw.artcraft.invalid/",
  ]) {
    expect(excalidrawGuestScript(origin, other)).toBeUndefined();
  }
});

it("rejects stale and hidden boards, and only acknowledges a handled native paste", () => {
  const win = new EventTarget();
  const parent = { postMessage: vi.fn() };
  const port = { postMessage: vi.fn(), onmessage: (_event: { data: unknown }) => {} };
  const canvas = new EventTarget();
  let hover = false;
  const root = {
    focus: vi.fn(),
    querySelector: (selector: string) => (selector === "canvas" || hover ? canvas : null),
    contains: () => true,
    dispatchEvent: vi.fn(),
  };
  const setData = vi.fn();
  let welcome = false;
  let blocked = false;
  let modal = false;
  const page = {
    activeElement: root,
    hidden: false,
    elementFromPoint: (x: number) =>
      blocked || (welcome && x === 400) ? { closest: () => welcome } : canvas,
    querySelector: (selector: string) => (selector === ".excalidraw" ? root : modal ? {} : null),
  };
  NodeVM.runInNewContext(excalidrawGuestScript(origin, url)!, {
    window: Object.assign(win, { parent }),
    location: { href: url },
    document: page,
    crypto,
    innerWidth: 800,
    innerHeight: 600,
    HTMLCanvasElement: EventTarget,
    ClipboardEvent: Event,
    PointerEvent: Event,
    KeyboardEvent: Event,
    DataTransfer: class {
      setData = setData;
    },
    IntersectionObserver: class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        callback([{ isIntersecting: true }]);
      }
      observe() {}
    },
    requestAnimationFrame: (fn: () => void) => fn(),
  });
  const connect = (from: string) =>
    win.dispatchEvent(
      Object.assign(new Event("message"), {
        source: parent,
        origin: from,
        ports: [port],
        data: { channel: "agent-native:editor" },
      }),
    );
  connect("https://untrusted.invalid");
  expect(port.postMessage).not.toHaveBeenCalled();
  connect(origin);
  const target = () =>
    port.postMessage.mock.calls.findLast(([data]) => data.type === "canvas")?.[0].target;
  const send = (token: string, expires = Number.MAX_SAFE_INTEGER) =>
    port.onmessage({
      data: {
        id: "request",
        type: "createContent",
        target: token,
        expires,
        elements: [
          { type: "arrow", x: 150, y: 35, width: -125, height: 0, color: "#1900af" },
          { type: "text", x: 5, y: 10, width: 100, height: 25, color: "#000011", text: "<script>" },
        ],
      },
    });
  const initial = target();
  send(initial, 0);
  page.hidden = true;
  send(initial);
  page.hidden = false;
  send("wrong");
  expect(setData).not.toHaveBeenCalled();
  send(initial);
  expect(port.postMessage.mock.calls.at(-2)?.[0]).toMatchObject({ type: "editResult", ok: false });
  send(initial);
  expect(setData).toHaveBeenCalledTimes(1);
  canvas.addEventListener("paste", (event) => event.preventDefault());
  send(target());
  expect(port.postMessage.mock.calls.at(-2)?.[0]).toMatchObject({ type: "editResult", ok: true });
  welcome = true;
  root.focus.mockClear();
  win.dispatchEvent(new Event("paste"));
  expect(root.focus).not.toHaveBeenCalled();
  hover = true;
  win.dispatchEvent(new Event("paste"));
  expect(root.focus).toHaveBeenCalledOnce();
  modal = true;
  win.dispatchEvent(new Event("paste"));
  expect(root.focus).toHaveBeenCalledOnce();
  modal = false;
  send(target());
  expect(port.postMessage.mock.calls.at(-2)?.[0]).toMatchObject({ type: "editResult", ok: true });
  expect(setData).toHaveBeenCalledTimes(3);
  modal = true;
  send(target());
  modal = false;
  blocked = true;
  send(target());
  welcome = false;
  send(target());
  expect(setData).toHaveBeenCalledTimes(3);
  expect(JSON.parse(setData.mock.calls.at(-1)?.[1])).toEqual({
    type: "excalidraw-api/clipboard",
    elements: [
      {
        type: "arrow",
        x: 150,
        y: 35,
        points: [
          [0, 0],
          [-125, 0],
        ],
        endArrowhead: "arrow",
        strokeColor: "#1900af",
      },
      { type: "text", x: 5, y: 10, fontSize: 20, strokeColor: "#000011", text: "<script>" },
    ],
  });
});

it("requires the direct focused drawing and fresh shell input throughout clipboard authorization", async () => {
  const executeJavaScript = vi.fn(async () => false);
  const mainFrame = { executeJavaScript };
  const frame = { url, parent: mainFrame };
  const contents = {
    mainFrame,
    focusedFrame: frame,
    isDestroyed: () => false,
    isFocused: () => true,
  };
  const allowed = () => allowDrawingCopy(contents as unknown as WebContents, url);
  expect(await allowed()).toBe(false);
  executeJavaScript.mockResolvedValue(true);
  expect(await allowed()).toBe(true);
  const pending = allowed();
  contents.focusedFrame = { ...frame };
  expect(await pending).toBe(false);
  contents.focusedFrame = { ...frame, parent: { executeJavaScript } };
  expect(await allowed()).toBe(false);
  contents.focusedFrame = { ...frame, url: "https://other.invalid/" };
  expect(await allowed()).toBe(false);
  contents.focusedFrame = frame;
  contents.isFocused = () => false;
  expect(await allowed()).toBe(false);
  expect(executeJavaScript).toHaveBeenCalledTimes(3);
});
