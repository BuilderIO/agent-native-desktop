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

it.each(["scheduleCapture", "shouldCaptureIncrement"])(
  "records only handled keyboard moves on the focused hosted board via %s",
  (method) => {
    const capture = vi.fn();
    const item = { x: 0, y: 0 };
    type Input = {
      key: string;
      target: object;
      isTrusted: boolean;
      defaultPrevented?: boolean;
      repeat?: boolean;
    };
    const listeners = new Map<string, (event: Input) => void>();
    const root = {
      querySelector: () => ({}),
      addEventListener: (name: string, listener: (event: Input) => void) =>
        listeners.set(name, listener),
    };
    const editor = {
      excalidrawContainerRef: { current: root },
      state: { selectedElementIds: { rect: true } },
      scene: { getSelectedElements: () => [item] },
      store: { [method]: capture },
    };
    const page = {
      querySelector: (selector: string) => (selector === ".excalidraw" ? root : null),
      activeElement: root,
      hidden: false,
    };
    const location = { href: url };
    const install = (href: string) => {
      listeners.clear();
      location.href = href;
      NodeVM.runInNewContext(excalidrawGuestScript(origin, href)!, {
        window: Object.assign(new EventTarget(), { parent: { postMessage: vi.fn() } }),
        document: page,
        location,
        crypto,
        IntersectionObserver: class {
          constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
            callback([{ isIntersecting: true }]);
          }
          observe() {}
        },
      });
    };
    const arrow = { key: "ArrowRight", target: root, isTrusted: true };
    const down = (event: Input = arrow) => {
      const press = { ...event, defaultPrevented: false };
      listeners.get("keydown")?.(press);
      press.defaultPrevented = true;
    };
    const up = () => listeners.get("keyup")?.(arrow);
    install(url);
    down();
    item.x++;
    up();
    Object.assign(root, { __reactFiber$fixture: { return: { stateNode: editor } } });
    install("t3code-dev://excalidraw.artcraft.invalid/");
    down();
    item.x++;
    up();
    install(url);
    for (const event of [
      { ...arrow, isTrusted: false },
      { ...arrow, target: new EventTarget() },
    ]) {
      down(event);
      item.x++;
      up();
    }
    down();
    up();
    listeners.get("keydown")?.(arrow);
    item.x++;
    up();
    down();
    item.x++;
    listeners.get("blur")?.(arrow);
    up();
    down();
    item.x++;
    location.href += "#room=other";
    up();
    location.href = url;
    up();
    expect(capture).not.toHaveBeenCalled();

    down();
    item.x++;
    down({ ...arrow, repeat: true });
    item.x++;
    expect(capture).not.toHaveBeenCalled();
    up();
    up();
    expect(capture).toHaveBeenCalledOnce();
    down();
    item.x++;
    up();
    expect(capture).toHaveBeenCalledTimes(2);
  },
);

it.each([url, "t3code-dev://excalidraw.artcraft.invalid/"])(
  "keeps one-step and whole-stack shortcuts exclusive and shows export results on %s",
  (href) => {
    const win = Object.assign(new EventTarget(), { parent: { postMessage: vi.fn() } });
    const root = { querySelector: () => ({}), addEventListener: vi.fn() };
    const single = { keyTest: (event: Partial<KeyboardEvent>) => event.metaKey && !event.shiftKey };
    const all = { keyTest: (event: Partial<KeyboardEvent>) => event.metaKey && event.altKey };
    const actions = {
      sendBackward: single,
      bringForward: single,
      sendToBack: all,
      bringToFront: all,
    };
    const setToast = vi.fn();
    const editor = {
      excalidrawContainerRef: { current: root },
      actionManager: { actions },
      setToast,
    };
    Object.assign(root, { __reactFiber$fixture: { return: { stateNode: editor } } });
    NodeVM.runInNewContext(excalidrawGuestScript(origin, href)!, {
      window: win,
      document: { querySelector: () => root, hidden: false },
      location: { href },
      crypto,
      IntersectionObserver: class {
        constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
          callback([{ isIntersecting: true }]);
        }
        observe() {}
      },
    });
    for (const [one, stack] of [
      [actions.sendBackward, actions.sendToBack],
      [actions.bringForward, actions.bringToFront],
    ] as const) {
      for (const altKey of [true, false]) {
        const event = { metaKey: true, altKey };
        expect([one, stack].filter((action) => action.keyTest(event))).toEqual([
          altKey ? stack : one,
        ]);
      }
      expect(one.keyTest({ metaKey: true, shiftKey: true })).toBe(false);
    }
    expect(single.keyTest({ metaKey: true, altKey: true })).toBe(true);
    const result = (state: string, format: string) =>
      win.dispatchEvent(new CustomEvent("agentNative.imageExport", { detail: { state, format } }));
    result("pending", "PNG");
    result("completed", "unknown");
    expect(setToast).not.toHaveBeenCalled();
    result("completed", "PNG");
    result("cancelled", "SVG");
    result("interrupted", "SVG");
    expect(setToast.mock.calls.map(([toast]) => toast.message)).toEqual([
      "PNG saved.",
      "SVG export canceled.",
      "Couldn't save SVG. Try again.",
    ]);
  },
);

it.each([url, "t3code-dev://excalidraw.artcraft.invalid/"])(
  "positions generated batches in scene coordinates without covering existing work on %s",
  (href) => {
    const root = { querySelector: () => ({}) };
    const windows = [
      { x: 136, y: 125, width: 620, height: 210 },
      { x: 452, y: 423, width: 620, height: 210 },
    ];
    const insert = vi.fn();
    const editor = {
      excalidrawContainerRef: { current: root },
      state: { scrollX: -76, scrollY: 193, zoom: { value: 0.8 }, offsetLeft: 10, offsetTop: 5 },
      scene: { getNonDeletedElements: () => windows },
      store: {},
      addElementsFromPasteOrLibrary: insert,
    };
    Object.assign(root, { __reactFiber$fixture: { return: { stateNode: editor } } });
    NodeVM.runInNewContext(excalidrawGuestScript(origin, href)!, {
      window: Object.assign(new EventTarget(), { parent: { postMessage: vi.fn() } }),
      document: { querySelector: () => root, hidden: false },
      location: { href },
      crypto: { randomUUID: () => "fixture" },
      IntersectionObserver: class {
        observe() {}
      },
    });
    const heading = { type: "text", x: 100, y: 50, width: 165, height: 30 };
    const marker = { drawingBatch: "fixture" };
    const paste = (elements: object[]) => {
      editor.addElementsFromPasteOrLibrary({ elements, position: "cursor" });
      return insert.mock.calls.at(-1)?.[0];
    };
    const scene = ({ clientX, clientY }: { clientX: number; clientY: number }) => [
      Math.round((clientX - 10) / 0.8 + 76),
      Math.round((clientY - 5) / 0.8 - 193),
    ];
    const title = paste([{ ...heading, customData: marker }]);
    expect(title.elements).toEqual([heading]);
    expect(scene(title.position)).toEqual([183, 65]);

    // The backwards arrow extends to x=90, to the left of the box. The batch
    // center must include both endpoints and the editor must insert it once.
    const box = { type: "rectangle", x: 200, y: 165, width: 100, height: 80 };
    const arrow = {
      type: "arrow",
      x: 190,
      y: 205,
      width: 100,
      height: 0,
      points: [
        [0, 0],
        [-100, 0],
      ],
    };
    const group = paste([{ ...box, customData: marker }, arrow]);
    expect(scene(group.position)).toEqual([195, 53]);
    expect(group.elements).toEqual([box, arrow]);
    expect(insert).toHaveBeenCalledTimes(2);
    const manual = { ...box, customData: { drawingBatch: "outside" } };
    expect(paste([manual])).toEqual({ elements: [manual], position: "cursor" });
    windows.length = 0;
    expect(paste([{ ...box, customData: marker }])).toEqual({
      elements: [box],
      position: "cursor",
    });
  },
);
