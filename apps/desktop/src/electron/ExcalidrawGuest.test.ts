import type { WebContents } from "electron";
import * as NodeVM from "node:vm";
import { describe, expect, it, vi } from "vite-plus/test";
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

function drawingGuest(
  scene?: object,
  insert?: (input: { position: { clientX: number; clientY: number } }) => void,
  href = url,
  extra: object = {},
) {
  const ui = { hover: false, welcome: false, blocked: false, modal: false };
  const win = new EventTarget();
  const parent = { postMessage: vi.fn() };
  const port = { postMessage: vi.fn(), onmessage: (_event: { data: unknown }) => {} };
  const canvas = new EventTarget();
  const root = {
    focus: vi.fn(),
    querySelector: (selector: string) => (selector === "canvas" || ui.hover ? canvas : null),
    contains: () => true,
    dispatchEvent: vi.fn(),
  };
  const listeners: (() => void)[] = [];
  const editor = {
    scene,
    onChangeEmitter: { on: (callback: () => void) => listeners.push(callback) },
    excalidrawContainerRef: { current: root },
    state: {
      scrollX: 10,
      scrollY: -30,
      offsetLeft: 4,
      offsetTop: 6,
      zoom: { value: 2 },
      selectedElementIds: {} as Record<string, boolean>,
      selectedElementsAreBeingDragged: false,
    },
    addElementsFromPasteOrLibrary: insert,
    ...extra,
  };
  if (scene) Object.assign(root, { __reactFiber$fixture: { return: { stateNode: editor } } });
  const setData = vi.fn();
  const frames = { held: false, queue: [] as (() => void)[] };
  let intersect = (_entries: { isIntersecting: boolean }[]) => {};
  const page = {
    activeElement: root,
    hidden: false,
    elementFromPoint: (x: number) =>
      ui.blocked || (ui.welcome && x === 400) ? { closest: () => ui.welcome } : canvas,
    querySelector: (selector: string) => (selector === ".excalidraw" ? root : ui.modal ? {} : null),
  };
  NodeVM.runInNewContext(excalidrawGuestScript(origin, href)!, {
    structuredClone,
    window: Object.assign(win, { parent }),
    location: { href },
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
        intersect = callback;
        callback([{ isIntersecting: true }]);
      }
      observe() {}
    },
    requestAnimationFrame: (fn: () => void) => (frames.held ? frames.queue.push(fn) : fn()),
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
  const send = (token: string, expires = Number.MAX_SAFE_INTEGER, elements?: object[]) =>
    port.onmessage({
      data: {
        id: "request",
        type: "createContent",
        target: token,
        expires,
        elements: elements ?? [
          { type: "arrow", x: 150, y: 35, width: -125, height: 0, color: "#1900af" },
          { type: "text", x: 5, y: 10, width: 100, height: 25, color: "#000011", text: "<script>" },
        ],
      },
    });
  const change = () => listeners.forEach((callback) => callback());
  const reshow = () => intersect([{ isIntersecting: true }]);
  const flush = () => {
    frames.held = false;
    while (frames.queue.length) frames.queue.shift()!();
  };
  const outcome = () =>
    port.postMessage.mock.calls.findLast(([data]) => data.type === "editResult")?.[0];
  return {
    win,
    port,
    canvas,
    root,
    page,
    setData,
    target,
    send,
    ui,
    editor,
    change,
    frames,
    reshow,
    flush,
    outcome,
  };
}

it("invalidates queued inserts when a file replaces the scene even if the original returns", () => {
  const original = [{ id: "shared", x: 20 }];
  const other = [{ id: "shared", x: 80 }];
  let elements = original;
  let notify = () => {};
  const { target, send, setData, canvas } = drawingGuest({
    getNonDeletedElements: () => elements,
    onUpdate(callback: () => void) {
      notify = callback;
    },
  });
  canvas.addEventListener("paste", (event) => event.preventDefault());
  const queued = target();
  elements = other;
  notify();
  send(queued);
  const second = target();
  elements = original;
  notify();
  send(queued);
  send(second);
  expect(setData).not.toHaveBeenCalled();

  const fresh = target();
  notify();
  send(fresh);
  send(fresh);
  expect(setData).toHaveBeenCalledOnce();
});

it.each([url, "t3code-dev://excalidraw.artcraft.invalid/"])(
  "pins a unique anchor, clears blockers on the requested side and verifies the final scene on %s",
  (href) => {
    const arrow = {
      id: "link",
      type: "arrow",
      x: 486,
      y: 427,
      width: 128,
      height: 0,
      points: [
        [0, 0],
        [-128, 0],
      ],
    };
    const box = { id: "block", type: "rectangle", x: 380, y: 450, width: 90, height: 120 };
    const scene = [arrow, { ...box, id: "far", y: 618 }, box];
    const circle = { type: "ellipse", x: 350, y: 240, width: 40, height: 40, color: "#ff8800" };
    let snap = 0;
    const insert = vi.fn(
      ({ position: { clientX, clientY } }: { position: { clientX: number; clientY: number } }) => {
        scene.push({
          ...circle,
          id: "new",
          x: (clientX - 4) / 2 - 10 - 20 + snap,
          y: (clientY - 6) / 2 + 30 - 20,
        });
      },
    );
    const { port, canvas, editor, setData, target, frames, reshow, flush, outcome } = drawingGuest(
      { getNonDeletedElements: () => scene },
      insert,
      href,
    );
    canvas.addEventListener("paste", (event) => {
      event.preventDefault();
      const batch = JSON.parse(setData.mock.calls.at(-1)![1]);
      editor.addElementsFromPasteOrLibrary!(batch);
    });
    function send(side: string) {
      port.onmessage({
        data: {
          id: "request",
          type: "createContent",
          expires: Number.MAX_SAFE_INTEGER,
          target: target(),
          elements: [circle],
          placement: { anchor: "arrow", side },
        },
      });
      return port.postMessage.mock.calls.findLast(([m]) => m.type === "editResult")?.[0].ok;
    }
    for (const [side, x, y] of [
      ["below", 402, 770],
      ["above", 402, 355],
      ["left", 286, 407],
      ["right", 518, 407],
    ] as const) {
      expect(send(side)).toBe(true);
      expect(scene.pop()).toMatchObject({ x, y });
    }
    // A fresh target can arrive while a placed paste still waits for its frames.
    frames.held = true;
    send("below");
    reshow();
    send("below");
    expect(outcome()).toMatchObject({ ok: false, reason: "guest-pending" });
    flush();
    expect(outcome()).toEqual({ type: "editResult", id: "request", ok: true });
    expect(scene.pop()).toMatchObject({ x: 402, y: 770 });
    // Native consumption isn't success when the editor snaps off axis.
    snap = 10;
    expect(send("below")).toBe(false);
    expect(scene.pop()).toMatchObject({ x: 412, y: 770 });
    // Same array and object. No callback or trusted input rotated the token.
    arrow.y += 10;
    expect(send("below")).toBe(false);
    scene.push({ ...arrow, id: "other" });
    expect(send("below")).toBe(false);
    expect(insert).toHaveBeenCalledTimes(6);
  },
);

it("rejects stale and hidden boards, and only acknowledges a handled native paste", () => {
  const { win, port, canvas, root, page, setData, target, send, ui } = drawingGuest();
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
  ui.welcome = true;
  root.focus.mockClear();
  win.dispatchEvent(new Event("paste"));
  expect(root.focus).not.toHaveBeenCalled();
  ui.hover = true;
  win.dispatchEvent(new Event("paste"));
  expect(root.focus).toHaveBeenCalledOnce();
  ui.modal = true;
  win.dispatchEvent(new Event("paste"));
  expect(root.focus).toHaveBeenCalledOnce();
  ui.modal = false;
  send(target());
  expect(port.postMessage.mock.calls.at(-2)?.[0]).toMatchObject({ type: "editResult", ok: true });
  expect(setData).toHaveBeenCalledTimes(3);
  ui.modal = true;
  send(target());
  ui.modal = false;
  ui.blocked = true;
  send(target());
  ui.welcome = false;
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

it("names each create refusal with one bounded category and nothing else", () => {
  const { port, canvas, page, target, send, ui, reshow, outcome } = drawingGuest();
  const reason = () => outcome()?.reason;
  const initial = target();
  send(initial, 0);
  expect(reason()).toBe("guest-stale-target");
  send("wrong");
  expect(reason()).toBe("guest-stale-target");
  page.hidden = true;
  send(initial);
  expect(reason()).toBe("guest-unavailable");
  page.hidden = false;
  ui.modal = true;
  send(target());
  expect(reason()).toBe("guest-no-aim-modal");
  ui.modal = false;
  ui.blocked = true;
  send(target());
  expect(reason()).toBe("guest-no-aim-not-canvas");
  ui.blocked = false;
  send(target());
  expect(reason()).toBe("guest-paste-unhandled");
  let hideOnPaste = true;
  canvas.addEventListener("paste", (event) => {
    event.preventDefault();
    if (hideOnPaste) page.hidden = true;
  });
  send(target());
  expect(reason()).toBe("guest-unavailable");
  page.hidden = false;
  hideOnPaste = false;
  reshow();
  port.onmessage({
    data: {
      id: "request",
      type: "createContent",
      target: target(),
      expires: Number.MAX_SAFE_INTEGER,
      elements: [{ type: "ellipse", x: 0, y: 0, width: 40, height: 40 }],
      placement: { anchor: "missing", side: "below" },
    },
  });
  expect(reason()).toBe("guest-no-anchor");
  send(target());
  expect(outcome()).toEqual({ type: "editResult", id: "request", ok: true });
  for (const [data] of port.postMessage.mock.calls.filter(([m]) => m.type === "editResult")) {
    expect(Object.keys(data).toSorted()).toEqual(
      data.ok ? ["id", "ok", "type"] : ["id", "ok", "reason", "type"],
    );
  }
});

it("rotates the target when a measure replaces the scene array with identical content", () => {
  const elements = [{ id: "box", type: "rectangle", x: 20, y: 20, width: 90, height: 40 }];
  let scene = elements;
  let notify = () => {};
  const { canvas, target, send, outcome } = drawingGuest({
    getNonDeletedElements: () => scene,
    onUpdate(callback: () => void) {
      notify = callback;
    },
  });
  canvas.addEventListener("paste", (event) => event.preventDefault());
  const confirmed = target();
  scene = elements.map((element) => ({ ...element }));
  notify();
  expect(target()).not.toBe(confirmed);
  send(confirmed);
  expect(outcome()).toMatchObject({ ok: false, reason: "guest-stale-target" });
});

it("binds only unambiguous in-batch diagram nodes and their labels in one native paste", () => {
  const { send, target, setData } = drawingGuest();
  const left = { type: "rectangle", x: 0, y: 0, width: 100, height: 60, color: "#abcdee" };
  const right = { ...left, type: "ellipse", x: 200 };
  const arrow = { ...left, type: "arrow", x: 195, y: 30, width: -90, height: 0 };
  const label = {
    ...left,
    type: "text",
    text: "Start",
    x: 20,
    y: 18,
    width: 60,
    height: 25,
    color: "#111111",
  };
  const paste = (...items: object[]) => {
    send(target(), Number.MAX_SAFE_INTEGER, items);
    return JSON.parse(setData.mock.calls.at(-1)?.[1]).elements;
  };
  const down = { ...arrow, x: 50, y: 60, width: 0, height: 60 };
  const result = paste(label, arrow, left, right, { ...label, y: 100, x: 400 }, down, {
    ...left,
    y: 120,
  });
  expect(result).toHaveLength(6);
  const [link, box, oval, caption, branch, lower] = result;
  expect(setData).toHaveBeenCalledOnce();
  expect(box.id).toBeTruthy();
  expect(oval.id).toBeTruthy();
  expect(box.id).not.toBe(oval.id);
  expect(link).toMatchObject({
    type: "arrow",
    start: { id: oval.id },
    end: { id: box.id },
    points: [
      [0, 0],
      [-90, 0],
    ],
  });
  expect(branch).toMatchObject({ start: { id: box.id }, end: { id: lower.id } });
  expect(box.label).toEqual({ text: "Start", fontSize: 20, strokeColor: label.color });
  expect(caption).toMatchObject({ type: "text", y: 100 });
  for (const batch of [
    [arrow, left, label],
    [arrow, left, label, right, { ...left }],
    [{ ...arrow, y: 100 }, left, label, right],
    [{ ...arrow, x: 200, y: -5, width: -100 }, left, label, right],
    [{ ...arrow, x: 0, width: 100 }, left, label],
  ]) {
    const [free, shape, text] = paste(...batch);
    expect(free.start).toBeUndefined();
    expect(free.end).toBeUndefined();
    expect(shape.label).toBeUndefined();
    expect(text.type).toBe("text");
  }
  const [, ovalWithNote, , note] = paste(left, right, arrow, {
    ...label,
    x: 201,
    y: 1,
    width: 12,
    height: 10,
    text: "1",
  });
  expect(ovalWithNote.label).toBeUndefined();
  expect(note).toMatchObject({ type: "text", x: 201, y: 1 });
  const [node] = paste(left, right, arrow, label, { ...label, text: "Also" });
  expect(node.label).toBeUndefined();
});

it("keeps created text readable on the shapes it sits over and leaves readable colors alone", () => {
  const { send, target, setData } = drawingGuest();
  const paste = (...items: object[]) => {
    send(target(), Number.MAX_SAFE_INTEGER, items);
    return JSON.parse(setData.mock.calls.at(-1)?.[1]).elements;
  };
  const dark = "#1e1e1e";
  const box = (x: number, color = dark) => ({
    type: "rectangle",
    x,
    y: 100,
    width: 200,
    height: 100,
    color,
  });
  const word = (text: string, x: number, color = dark) => ({
    type: "text",
    text,
    x,
    y: 135,
    width: 100,
    height: 30,
    color,
  });
  const row = [100, 360, 620];
  const result = paste(
    ...row.map((x) => box(x)),
    ...["Plan", "Build", "Ship"].map((t, i) => word(t, row[i]! + 50)),
  );
  expect(result).toHaveLength(6);
  const [first, , , text] = result;
  expect(first).toMatchObject({ x: 100, y: 100, width: 200, height: 100, backgroundColor: dark });
  expect(result.slice(0, 3).every((e: { label?: unknown }) => !e.label)).toBe(true);
  expect(result.slice(3).map((e: { strokeColor: string }) => e.strokeColor)).toEqual(
    Array(3).fill("#ffffff"),
  );
  expect(text).toMatchObject({ text: "Plan", x: 150, y: 135 });

  const link = { type: "arrow", x: 200, y: 150, width: 100, height: 0, color: dark };
  const labelOn = (fill: string) =>
    paste(box(0, fill), box(300, fill), link, word("Go", 50)).find(
      (e: { label?: unknown }) => e.label,
    ).label.strokeColor;
  expect(labelOn(dark)).toBe("#ffffff");
  expect(labelOn("#fde68a")).toBe(dark);
  for (const fill of ["#f08c00", "#00ff00"]) {
    expect(labelOn(fill)).toBe("#000000");
    const loose = paste(box(0, fill), word("Go", 50)).find(
      (e: { type: string }) => e.type === "text",
    );
    expect(loose.strokeColor).toBe("#000000");
  }
  for (const fill of ["#1971c2", "#c92a2a", "#e03131"]) {
    expect(labelOn(fill)).toBe("#ffffff");
    const loose = paste(box(0, fill), word("Go", 50)).find(
      (e: { type: string }) => e.type === "text",
    );
    expect(loose.strokeColor).toBe("#ffffff");
  }

  const colors = paste(
    box(0, "#ffffff"),
    word("Red", 50, "#ff0000"),
    box(400),
    word("Gold", 450, "#fbbf24"),
  )
    .filter((e: { type: string }) => e.type === "text")
    .map((e: { strokeColor: string }) => e.strokeColor);
  expect(colors).toEqual(["#ff0000", "#fbbf24"]);
  const [alone] = paste(word("Free", 1000));
  expect(alone.strokeColor).toBe(dark);
});

it("connects arrows that stop short of a shape only as far as a drag would bind", () => {
  const { send, target, setData } = drawingGuest();
  const top = { type: "rectangle", x: 0, y: 0, width: 200, height: 70, color: "#abcdee" };
  const text = { ...top, type: "text", text: "Step", x: 50, y: 23, width: 100, height: 24 };
  const paste = (...items: object[]) => {
    send(target(), Number.MAX_SAFE_INTEGER, items);
    return JSON.parse(setData.mock.calls.at(-1)?.[1]).elements;
  };
  const arrow = (x: number, from: number, width: number, to: number) => {
    return { ...top, type: "arrow", x, y: from, width, height: to - from };
  };
  // Two labelled steps of one height, with an arrow drawn between two y positions.
  const flow = (height: number, pitch: number, from: number, to: number) => {
    const first = { ...top, height };
    const second = { ...first, y: pitch };
    const caption = { ...text, y: pitch + 23 };
    return paste(first, text, second, caption, arrow(100, from, 0, to));
  };

  // A 70px-tall shape reaches 17.5px. The binding keeps the drawn direction.
  for (const [from, to, source] of [
    [86, 154, 0],
    [154, 86, 1],
  ] as const) {
    const [first, second, link] = flow(70, 170, from, to);
    const ends = [first, second];
    expect(link.start).toEqual({ id: ends[source].id });
    expect(link.end).toEqual({ id: ends[1 - source].id });
    expect([first.label?.text, second.label?.text]).toEqual(["Step", "Step"]);
  }
  expect(flow(70, 170, 88, 152).at(-1).start).toBeUndefined();
  // A 200px-tall shape reaches the 32px ceiling.
  expect(flow(200, 300, 232, 268).at(-1).start).toBeDefined();
  expect(flow(200, 300, 233, 267).at(-1).start).toBeUndefined();
  // Ends drawn 40px from steps 60px apart cross over. Don't connect them backwards.
  const reversed = flow(70, 130, 110, 90).at(-1);
  expect(reversed.start).toBeUndefined();
  expect(reversed.end).toBeUndefined();

  // A shape the end touches wins over one that is merely within reach.
  const far = { ...top, x: 400 };
  const [touched, , aside, joined] = paste(top, { ...top, y: 90 }, far, arrow(200, 75, 200, 35));
  expect(joined).toMatchObject({ start: { id: touched.id }, end: { id: aside.id } });
  // Two shapes equally out of touch but within reach stay ambiguous.
  const between = paste(top, { ...top, y: 98 }, far, arrow(200, 85, 200, 45));
  expect(between.at(-1).start).toBeUndefined();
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
    // Managed conversion insets the points after calculating each link's gap.
    const inset = [
      [-0.5, 0],
      [-99.5, 0],
    ];
    const linked = {
      ...arrow,
      points: inset,
      startBinding: { elementId: "right" },
      endBinding: { elementId: "left" },
    };
    expect(paste([linked]).elements).toEqual([linked]);
    expect(paste([{ ...linked, customData: marker }]).elements[0].points).toEqual(
      href === url ? inset : arrow.points,
    );
    expect(paste([{ ...arrow, points: inset, customData: marker }]).elements[0].points).toEqual(
      inset,
    );
    windows.length = 0;
    expect(paste([{ ...box, customData: marker }])).toEqual({
      elements: [box],
      position: "cursor",
    });
  },
);

it("publishes the selected elements as a chip and clears it on deselect", () => {
  const elements = [
    { id: "box", type: "rectangle", x: 10, y: 20, width: 100, height: 50 },
    {
      id: "label",
      type: "text",
      x: 12,
      y: 22,
      width: 40,
      height: 20,
      text: "Login",
      containerId: "box",
    },
    { id: "line", type: "arrow", x: 200, y: 100, width: -50, height: 0 },
  ];
  const { port, editor, change, ui } = drawingGuest({
    getNonDeletedElements: () => elements,
    onUpdate() {},
  });
  const selections = () =>
    port.postMessage.mock.calls.map(([data]) => data).filter((data) => data.type === "selection");
  expect(selections().at(-1)).toMatchObject({ item: null });
  editor.state.selectedElementIds = { box: true };
  change();
  expect(selections().at(-1)).toEqual({
    type: "selection",
    item: {
      id: "box",
      documentId: "board",
      kind: "rectangle",
      title: "Rectangle \u00b7 'Login'",
      metadata: {
        count: 1,
        types: "rectangle",
        elementIds: "box",
        text: "Login",
        bounds: "10,20,100,50",
      },
    },
  });
  const count = selections().length;
  change();
  expect(selections()).toHaveLength(count);
  editor.state.selectedElementsAreBeingDragged = true;
  editor.state.selectedElementIds = { box: true, line: true };
  change();
  expect(selections()).toHaveLength(count);
  editor.state.selectedElementsAreBeingDragged = false;
  change();
  expect(selections().at(-1)?.item).toMatchObject({
    kind: "selection",
    title: "2 selected elements",
    metadata: {
      count: 2,
      types: "rectangle,arrow",
      elementIds: "box,line",
      bounds: "10,20,190,80",
    },
  });
  ui.hover = false;
  editor.state.selectedElementIds = {};
  change();
  expect(selections().at(-1)).toEqual({ type: "selection", item: null });
});

it("reads and edits existing elements and the background through the live editor", () => {
  type Item = Record<string, unknown> & { id: string; version: number };
  let elements: Item[] = [
    {
      id: "code",
      type: "rectangle",
      version: 1,
      strokeColor: "#000000",
      backgroundColor: "transparent",
      customData: { language: "ts", keep: 1 },
    },
    {
      id: "label",
      type: "text",
      version: 1,
      text: "old",
      originalText: "old",
      fontSize: 20,
      strokeColor: "#000000",
      backgroundColor: "transparent",
    },
  ];
  const state: Record<string, unknown> = { viewBackgroundColor: "#ffffff" };
  let live: Record<string, unknown> = state;
  const updateScene = vi.fn(
    (options: { elements?: Item[]; appState?: { viewBackgroundColor: string } }) => {
      if (options.elements) elements = options.elements;
      if (options.appState) Object.assign(live, options.appState);
    },
  );
  const { port, target, editor } = drawingGuest(
    { getNonDeletedElements: () => elements },
    () => {},
    url,
    { updateScene },
  );
  Object.assign(editor.state, state);
  live = editor.state;
  const token = target();
  const ask = (message: object) => {
    port.postMessage.mockClear();
    port.onmessage({
      data: {
        id: "r",
        target: token,
        expires: Number.MAX_SAFE_INTEGER,
        ...message,
      },
    });
    return port.postMessage.mock.calls.at(-1)?.[0];
  };

  expect(
    ask({ type: "updateElements", elements: [{ id: "missing", strokeColor: "#ff0000" }] }),
  ).toMatchObject({ ok: false });
  expect(ask({ type: "updateElements", elements: [{ id: "code", text: "x" }] })).toMatchObject({
    ok: false,
  });
  expect(updateScene).not.toHaveBeenCalled();

  expect(
    ask({
      type: "updateElements",
      elements: [
        { id: "code", backgroundColor: "#ffec99", customData: { language: "py" } },
        { id: "label", text: "new", strokeColor: "#e03131" },
      ],
    }),
  ).toMatchObject({ type: "editResult", ok: true });
  expect(updateScene).toHaveBeenCalledOnce();
  expect(elements[0]).toMatchObject({
    backgroundColor: "#ffec99",
    customData: { language: "py", keep: 1 },
    version: 2,
  });
  expect(elements[1]).toMatchObject({
    text: "new",
    originalText: "new",
    strokeColor: "#e03131",
    version: 2,
  });

  expect(ask({ type: "setBackground", color: "#f1f3f5" })).toMatchObject({ ok: true });
  expect(updateScene).toHaveBeenLastCalledWith(
    expect.objectContaining({ appState: { viewBackgroundColor: "#f1f3f5" } }),
  );

  const read = ask({ type: "readElements" });
  expect(read).toMatchObject({ ok: true, data: { available: true, background: "#f1f3f5" } });
  expect(read.data.elements[1]).toMatchObject({ id: "label", text: "new" });

  expect(ask({ type: "readElements", target: "stale" })).toMatchObject({ ok: false });
  expect(ask({ type: "readElements", expires: 0 })).toMatchObject({ ok: false });
});

describe("bound code windows", () => {
  type Item = Record<string, unknown> & { id: string; version: number };
  const windowPair = (n: string, text: string): Item[] => [
    {
      id: `rect-${n}`,
      type: "rectangle",
      version: 1,
      strokeColor: "#000000",
      backgroundColor: "#eeeeee",
      boundElements: [{ id: `text-${n}`, type: "text" }],
    },
    {
      id: `text-${n}`,
      type: "text",
      version: 1,
      containerId: `rect-${n}`,
      text,
      originalText: text,
      fontSize: 16,
      strokeColor: "#000000",
      backgroundColor: "transparent",
    },
  ];
  const setup = (initial: Item[]) => {
    let elements = initial;
    const updateScene = vi.fn((options: { elements?: Item[] }) => {
      if (options.elements) elements = options.elements;
    });
    const { port, target } = drawingGuest(
      { getNonDeletedElements: () => elements },
      () => {},
      url,
      { updateScene },
    );
    const token = target();
    const ask = (message: object) => {
      port.postMessage.mockClear();
      port.onmessage({
        data: { id: "r", target: token, expires: Number.MAX_SAFE_INTEGER, ...message },
      });
      return port.postMessage.mock.calls.at(-1)?.[0];
    };
    return { ask, updateScene, get: () => elements };
  };

  it("reads the text-to-container link and edits only the targeted bound text", () => {
    const s = setup([...windowPair("a", "const a = 1;"), ...windowPair("b", "const b = 2;")]);
    const read = s.ask({ type: "readElements" }).data.elements;
    expect(read.find((e: { id: string }) => e.id === "text-a")).toMatchObject({
      containerId: "rect-a",
      textLength: 12,
    });
    expect(read.find((e: { id: string }) => e.id === "rect-b")).toMatchObject({
      boundElements: [{ id: "text-b", type: "text" }],
    });

    expect(
      s.ask({ type: "updateElements", elements: [{ id: "text-b", text: "const b = 3;" }] }),
    ).toMatchObject({ ok: true });
    const after = s.get();
    expect(after.map((e) => e.version)).toEqual([1, 1, 1, 2]);
    expect(after[3]).toMatchObject({ text: "const b = 3;", containerId: "rect-b" });
    expect(after[1]).toMatchObject({ text: "const a = 1;" });
  });

  it("renames one passage in place with a single history entry", () => {
    const code = "function fetchUser() {\n  return db.get(id);\n}";
    const s = setup(windowPair("a", code));
    expect(
      s.ask({
        type: "updateElements",
        elements: [{ id: "text-a", find: "fetchUser", text: "fetchProfile" }],
      }),
    ).toMatchObject({ ok: true });
    expect(s.updateScene).toHaveBeenCalledOnce();
    expect(s.get()[1]).toMatchObject({
      text: "function fetchProfile() {\n  return db.get(id);\n}",
      originalText: "function fetchProfile() {\n  return db.get(id);\n}",
    });
  });

  it("refuses a find that is missing or repeated and leaves the text alone", () => {
    const code = "fetchUser(); fetchUser();";
    const s = setup(windowPair("a", code));
    for (const find of ["nope", "fetchUser"]) {
      expect(
        s.ask({
          type: "updateElements",
          elements: [{ id: "text-a", find, text: "fetchProfile" }],
        }),
      ).toMatchObject({ ok: false });
    }
    expect(
      s.ask({ type: "updateElements", elements: [{ id: "text-a", find: "fetchUser" }] }),
    ).toMatchObject({
      ok: false,
    });
    expect(s.updateScene).not.toHaveBeenCalled();
    expect(s.get()[1]).toMatchObject({ text: code });
  });

  it("still replaces the whole text when no find is given", () => {
    const s = setup(windowPair("a", "const a = 1;"));
    expect(
      s.ask({ type: "updateElements", elements: [{ id: "text-a", text: "const z = 9;" }] }),
    ).toMatchObject({ ok: true });
    expect(s.get()[1]).toMatchObject({ text: "const z = 9;" });
  });

  it("never overwrites text longer than a read can return", () => {
    const long = `${"x".repeat(10_000)}UNIQUE_SUFFIX`;
    const s = setup(windowPair("a", long));
    const read = s.ask({ type: "readElements" }).data.elements[1];
    expect(read).toMatchObject({ textTruncated: true, textLength: long.length });
    expect(read.text).not.toContain("UNIQUE_SUFFIX");

    expect(
      s.ask({ type: "updateElements", elements: [{ id: "text-a", text: "short" }] }),
    ).toMatchObject({ ok: false });
    expect(s.updateScene).not.toHaveBeenCalled();
    expect(s.get()[1]).toMatchObject({ text: long });

    // Style-only edits on the same long text are still allowed.
    expect(
      s.ask({ type: "updateElements", elements: [{ id: "text-a", strokeColor: "#ff0000" }] }),
    ).toMatchObject({ ok: true });
    expect(s.get()[1]).toMatchObject({ text: long, strokeColor: "#ff0000" });
  });
});

it("runs the native text controls on the requested label and commits one undoable edit", () => {
  const label = {
    id: "label",
    type: "text",
    text: "North",
    fontSize: 20,
    version: 1,
    containerId: "box",
  };
  const box = { id: "box", type: "rectangle", height: 35, version: 1 };
  const decoy = { ...label, id: "other", containerId: null };
  const elements = [box, label, decoy];
  const updateScene = vi.fn();
  const control = (key: string) => ({
    perform: vi.fn((items: typeof elements, state, value, app) => {
      expect(state.selectedElementIds).toEqual({ label: true });
      expect(state.editingTextElement).toBeNull();
      if (key === "fontSize") {
        const shape = app.scene.getContainerElement(label);
        shape.height = 55;
        shape.version++;
      }
      return {
        elements: items.map((item) => (item.id === label.id ? { ...item, [key]: value } : item)),
      };
    }),
  });
  const actions = {
    changeFontSize: control("fontSize"),
    changeTextAlign: control("textAlign"),
    changeVerticalAlign: control("verticalAlign"),
  };
  const { port, target, outcome, editor, change } = drawingGuest(
    { getNonDeletedElements: () => elements },
    undefined,
    url,
    { updateScene, actionManager: { actions } },
  );
  editor.state.selectedElementIds = { label: true };
  change();
  expect(port.postMessage.mock.calls.at(-1)?.[0].item.metadata).toMatchObject({
    elementIds: "label",
    fontSize: 20,
  });
  editor.state.selectedElementIds = { other: true };
  change();
  const ask = (edits: object[], board = target()) => {
    port.onmessage({
      data: {
        id: "request",
        type: "updateElements",
        target: board,
        expires: Number.MAX_SAFE_INTEGER,
        elements: edits,
      },
    });
    return outcome().ok;
  };
  const edit = { id: "label", fontSize: 36, textAlign: "right", verticalAlign: "bottom" };
  expect(ask([edit], "old-board")).toBe(false);
  expect(ask([edit, { id: "box", fontSize: 36 }])).toBe(false);
  expect(ask([{ id: "other", verticalAlign: "top" }])).toBe(false);
  expect(ask([{ id: "missing", fontSize: 28 }])).toBe(false);
  expect(updateScene).not.toHaveBeenCalled();
  expect(ask([edit])).toBe(true);
  expect(updateScene).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      captureUpdate: "IMMEDIATELY",
      elements: [expect.objectContaining({ height: 55 }), expect.objectContaining(edit), decoy],
    }),
  );
  expect(box.height).toBe(35);
  expect(label.fontSize).toBe(20);
});

it("lays out rewritten text the way a native edit does", () => {
  type Item = Record<string, unknown> & { id: string; version: number };
  const text = { fontSize: 20, lineHeight: 1.25, strokeColor: "#000000", version: 1 };
  let elements: Item[] = [
    { id: "box", type: "rectangle", x: 100, y: 100, width: 160, height: 80, version: 1 },
    { ...text, id: "label", type: "text", containerId: "box", text: "Box", originalText: "Box" },
    { ...text, id: "note", type: "text", x: 0, y: 300, width: 30, height: 25, text: "Hi" },
  ];
  const updateScene = vi.fn((options: { elements?: Item[] }) => {
    if (options.elements) elements = options.elements;
  });
  const { port, target, page } = drawingGuest(
    { getNonDeletedElements: () => elements },
    () => {},
    url,
    { updateScene },
  );
  // Each character is 10px wide in the editor's font.
  Object.assign(page, {
    createElement: () => ({
      getContext: () => ({
        font: "",
        measureText: (line: string) => ({ width: line.length * 10 }),
      }),
    }),
  });
  const ask = (elements: object[]) =>
    port.onmessage({
      data: {
        id: "r",
        type: "updateElements",
        target: target(),
        expires: Number.MAX_SAFE_INTEGER,
        elements,
      },
    });

  ask([
    { id: "label", text: "First line of the agent update\nThird" },
    { id: "note", text: "Loose\nlonger line" },
  ]);
  expect(updateScene).toHaveBeenCalledOnce();
  const [box, label, note] = elements;
  // The box's inner width is 150px, so the label wraps at 15 characters and the box grows.
  expect(label).toMatchObject({
    text: "First line of\nthe agent\nupdate\nThird",
    originalText: "First line of the agent update\nThird",
    width: 130,
    height: 100,
    x: 100 + 5 + (150 - 130) / 2,
    y: 105,
  });
  expect(box).toMatchObject({ height: 110, width: 160, version: 2 });
  expect(note).toMatchObject({ width: 110, height: 50 });

  // A read returns the unwrapped text, so writing it back adds no line breaks.
  port.onmessage({
    data: { id: "read", type: "readElements", target: target(), expires: Number.MAX_SAFE_INTEGER },
  });
  const read = port.postMessage.mock.calls.at(-1)?.[0].data.elements;
  expect(read[1]).toMatchObject({ text: "First line of the agent update\nThird", textLength: 36 });
});

describe("native code windows", () => {
  const windowElement = {
    type: "codeWindow",
    x: 40,
    y: 60,
    width: 420,
    height: 1,
    color: "#000000",
    codeWindow: { language: "rust", title: "main.rs", code: "fn main() {}" },
  };
  const setup = () => {
    const guest = drawingGuest({ getNonDeletedElements: () => [] });
    guest.canvas.addEventListener("paste", (event) => event.preventDefault());
    const results = () =>
      guest.port.postMessage.mock.calls.filter(([m]) => m.type === "editResult").map(([m]) => m.ok);
    const reasons = () =>
      guest.port.postMessage.mock.calls
        .filter(([m]) => m.type === "editResult")
        .map(([m]) => m.reason);
    return { ...guest, results, reasons };
  };
  const capability = (win: object, create: unknown) =>
    Object.assign(win, { __agentNativeCodeWindow: { version: 1, create } });

  it("calls the v10 capability with the exact arguments and reports success", async () => {
    const { win, send, target, port, results } = setup();
    const create = vi.fn(async () => ({ id: "rect", textId: "text" }));
    capability(win, create);
    send(target(), Number.MAX_SAFE_INTEGER, [windowElement]);
    await vi.waitFor(() => expect(results()).toEqual([true]));
    expect(create).toHaveBeenCalledExactlyOnceWith({
      language: "rust",
      title: "main.rs",
      code: "fn main() {}",
      x: 40,
      y: 60,
      width: 420,
    });
    expect(port.postMessage.mock.calls.findLast(([m]) => m.type === "canvas")?.[0]).toMatchObject({
      codeWindow: true,
    });
  });

  it("reports not applied when the board is hidden while the capability is still working", async () => {
    const { win, send, target, page, results, reasons } = setup();
    let finish: (v: object) => void = () => {};
    capability(
      win,
      vi.fn(() => new Promise((resolve) => (finish = resolve))),
    );
    send(target(), Number.MAX_SAFE_INTEGER, [windowElement]);
    page.hidden = true;
    finish({ id: "rect", textId: "text" });
    await vi.waitFor(() => expect(results()).toEqual([false]));
    expect(reasons()).toEqual(["guest-unavailable"]);
  });

  it("refuses honestly without the capability and creates no plain shapes", () => {
    const { send, target, setData, results, reasons, port } = setup();
    expect(port.postMessage.mock.calls.findLast(([m]) => m.type === "canvas")?.[0].codeWindow).toBe(
      false,
    );
    send(target(), Number.MAX_SAFE_INTEGER, [windowElement]);
    expect(results()).toEqual([false]);
    expect(reasons()).toEqual(["guest-unavailable"]);
    expect(setData).not.toHaveBeenCalled();
  });

  it("treats a failed or older capability as not applied and keeps normal shapes working", async () => {
    const { win, send, target, setData, results, reasons } = setup();
    capability(win, vi.fn().mockRejectedValue(new Error("nope")));
    send(target(), Number.MAX_SAFE_INTEGER, [windowElement]);
    await vi.waitFor(() => expect(results()).toEqual([false]));
    expect(setData).not.toHaveBeenCalled();
    Object.assign(win, { __agentNativeCodeWindow: { version: 2, create: vi.fn() } });
    send(target(), Number.MAX_SAFE_INTEGER, [windowElement]);
    expect(results()).toEqual([false, false]);
    expect(reasons()).toEqual(["unknown", "guest-unavailable"]);
    send(target());
    expect(setData).toHaveBeenCalledTimes(1);
  });
});

it("shrinks a box sized to its label when the agent shortens it, as a native edit does", () => {
  type Item = Record<string, unknown> & { id: string; version: number; height?: number };
  const label = (id: string, containerId: string) => ({
    id,
    type: "text",
    containerId,
    text: "Box",
    originalText: "Box",
    fontSize: 20,
    lineHeight: 1.25,
    height: 25,
    version: 1,
  });
  let elements: Item[] = [
    { id: "fitted", type: "rectangle", x: 0, y: 0, width: 160, height: 80, version: 1 },
    label("fitted-label", "fitted"),
    // Drawn taller than its label: a native edit keeps this height.
    { id: "drawn", type: "rectangle", x: 300, y: 0, width: 160, height: 80, version: 1 },
    label("drawn-label", "drawn"),
  ];
  const updateScene = vi.fn((options: { elements?: Item[] }) => {
    if (options.elements) elements = options.elements;
  });
  const { port, target, page } = drawingGuest(
    { getNonDeletedElements: () => elements },
    () => {},
    url,
    { updateScene },
  );
  Object.assign(page, {
    createElement: () => ({
      getContext: () => ({
        font: "",
        measureText: (line: string) => ({ width: line.length * 10 }),
      }),
    }),
  });
  const ask = (changes: object[]) =>
    port.onmessage({
      data: {
        id: "r",
        type: "updateElements",
        target: target(),
        expires: Number.MAX_SAFE_INTEGER,
        elements: changes,
      },
    });
  const height = (id: string) => elements.find((item) => item.id === id)?.height;

  ask([{ id: "fitted-label", text: "First line of the agent update\nThird" }]);
  expect(height("fitted")).toBe(110);
  ask([{ id: "fitted-label", text: "Third" }]);
  // One 25px line plus 5px padding above and below.
  expect(height("fitted")).toBe(35);
  expect(elements.find((item) => item.id === "fitted-label")).toMatchObject({ y: 5 });

  ask([{ id: "drawn-label", text: "Hi" }]);
  expect(height("drawn")).toBe(80);
});

it("refuses an agent edit to a label the person is typing in, and says why", () => {
  type Item = Record<string, unknown> & { id: string; version: number };
  let elements: Item[] = [
    { id: "box", type: "rectangle", x: 0, y: 0, width: 160, height: 80, version: 1 },
    {
      id: "label",
      type: "text",
      containerId: "box",
      text: "Start",
      originalText: "Start",
      version: 1,
    },
    { id: "other", type: "text", text: "Elsewhere", originalText: "Elsewhere", version: 1 },
  ];
  const updateScene = vi.fn((options: { elements?: Item[] }) => {
    if (options.elements) elements = options.elements;
  });
  const { port, target, editor } = drawingGuest(
    { getNonDeletedElements: () => elements },
    () => {},
    url,
    { updateScene },
  );
  const ask = (changes: object[]) => {
    port.onmessage({
      data: {
        id: "r",
        type: "updateElements",
        target: target(),
        expires: Number.MAX_SAFE_INTEGER,
        elements: changes,
      },
    });
    return port.postMessage.mock.calls.findLast(([data]) => data.type === "editResult")?.[0];
  };
  // Excalidraw's open text editor writes its own text back when it closes, so an edit applied
  // now would be reported as done and then silently replaced.
  Object.assign(editor.state, { editingTextElement: { id: "label", containerId: "box" } });
  for (const id of ["label", "box"])
    expect(
      ask([{ id, ...(id === "label" ? { text: "Agent" } : { strokeColor: "#ff0000" }) }]),
    ).toEqual({
      type: "editResult",
      id: "r",
      ok: false,
      reason: "guest-label-editing",
    });
  expect(updateScene).not.toHaveBeenCalled();
  expect(ask([{ id: "other", text: "Still editable" }])).toMatchObject({ ok: true });

  Object.assign(editor.state, { editingTextElement: null });
  expect(ask([{ id: "label", text: "Agent" }])).toMatchObject({ ok: true });
  expect(elements.find((item) => item.id === "label")).toMatchObject({ originalText: "Agent" });
});

it("announces a fingerprint of the board's elements that a reload of the same drawing repeats", () => {
  let elements: { id: string; type: string; version: number }[] = [
    { id: "box", type: "rectangle", version: 1 },
    { id: "note", type: "text", version: 1 },
  ];
  const latest = (guest: ReturnType<typeof drawingGuest>) =>
    guest.port.postMessage.mock.calls.findLast(([data]) => data.type === "canvas")?.[0].fingerprint;
  const first = drawingGuest({ getNonDeletedElements: () => elements }, () => {}, url, {});
  const again = drawingGuest({ getNonDeletedElements: () => [...elements] }, () => {}, url, {});
  const before = latest(first);
  expect(before).toMatch(/^2:[0-9a-f]+$/);
  expect(latest(again)).toBe(before);
  elements = [...elements, { id: "arrow", type: "arrow", version: 1 }];
  const other = drawingGuest({ getNonDeletedElements: () => elements }, () => {}, url, {});
  expect(latest(other)).not.toBe(before);
  const swapped = drawingGuest(
    {
      getNonDeletedElements: () => [
        { id: "other-box", type: "rectangle", version: 1 },
        { id: "other-note", type: "text", version: 1 },
      ],
    },
    () => {},
    url,
    {},
  );
  expect(latest(swapped)).toMatch(/^2:/);
  expect(latest(swapped)).not.toBe(before);
  const empty = drawingGuest({ getNonDeletedElements: () => [] }, () => {}, url, {});
  expect(latest(empty)).toMatch(/^0:/);
});

it("reloads a saved local drawing once its files finish saving", async () => {
  vi.useFakeTimers();
  try {
    const localUrl = "t3code-dev://excalidraw.artcraft.invalid/";
    const pending = [{ id: "img", type: "image", fileId: "f1", status: "pending", x: 0, y: 0 }];
    const saved = [{ id: "img", type: "image", fileId: "f1", status: "saved", x: 0, y: 0 }];
    let elements = pending;
    const store = new Map([["excalidraw", JSON.stringify(saved)]]);
    const click = vi.fn();
    const parent = { postMessage: vi.fn() };
    const root = {
      querySelector: (selector: string) => (selector === "canvas" ? {} : null),
    };
    const editor = {
      excalidrawContainerRef: { current: root },
      state: {},
      scene: { getNonDeletedElements: () => elements },
      updateScene: vi.fn(),
    };
    Object.assign(root, { __reactFiber$fixture: { return: { stateNode: editor } } });
    const win = Object.assign(new EventTarget(), { parent, setTimeout, clearTimeout });
    NodeVM.runInNewContext(excalidrawGuestScript(origin, localUrl)!, {
      structuredClone,
      window: win,
      location: { href: localUrl },
      document: {
        hidden: false,
        querySelector: (selector: string) => (selector === ".excalidraw" ? root : null),
        createElement: () => ({ click }),
      },
      localStorage: { getItem: (key: string) => store.get(key) ?? null },
      performance,
      crypto,
      IntersectionObserver: class {
        constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
          callback([{ isIntersecting: true }]);
        }
        observe() {}
      },
    });
    win.dispatchEvent(
      Object.assign(new Event("message"), {
        source: parent,
        origin,
        data: { channel: "excalidraw:reload-saved" },
      }),
    );
    await vi.advanceTimersByTimeAsync(600);
    expect(click).not.toHaveBeenCalled();
    elements = saved;
    await vi.advanceTimersByTimeAsync(600);
    expect(click).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("reloads a saved local drawing when the scene changes during the save wait", async () => {
  vi.useFakeTimers();
  try {
    const localUrl = "t3code-dev://excalidraw.artcraft.invalid/";
    const first = [{ id: "a", type: "rectangle", x: 0, y: 0 }];
    const second = [
      { id: "a", type: "rectangle", x: 0, y: 0 },
      { id: "b", type: "rectangle", x: 10, y: 0 },
    ];
    let elements = first;
    const store = new Map([["excalidraw", JSON.stringify(second)]]);
    const click = vi.fn();
    const parent = { postMessage: vi.fn() };
    const root = {
      querySelector: (selector: string) => (selector === "canvas" ? {} : null),
    };
    const editor = {
      excalidrawContainerRef: { current: root },
      state: {},
      scene: { getNonDeletedElements: () => elements },
      updateScene: vi.fn(),
    };
    Object.assign(root, { __reactFiber$fixture: { return: { stateNode: editor } } });
    const win = Object.assign(new EventTarget(), { parent, setTimeout, clearTimeout });
    NodeVM.runInNewContext(excalidrawGuestScript(origin, localUrl)!, {
      structuredClone,
      window: win,
      location: { href: localUrl },
      document: {
        hidden: false,
        querySelector: (selector: string) => (selector === ".excalidraw" ? root : null),
        createElement: () => ({ click }),
      },
      localStorage: { getItem: (key: string) => store.get(key) ?? null },
      performance,
      crypto,
      IntersectionObserver: class {
        constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
          callback([{ isIntersecting: true }]);
        }
        observe() {}
      },
    });
    win.dispatchEvent(
      Object.assign(new Event("message"), {
        source: parent,
        origin,
        data: { channel: "excalidraw:reload-saved" },
      }),
    );
    elements = second;
    await vi.advanceTimersByTimeAsync(600);
    expect(click).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(600);
    expect(click).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("stops waiting to reload a saved drawing at the fixed deadline even if editing lasts longer", async () => {
  vi.useFakeTimers();
  try {
    const localUrl = "t3code-dev://excalidraw.artcraft.invalid/";
    const saved = [{ id: "a", type: "rectangle", x: 0, y: 0 }];
    let focusing = true;
    const store = new Map([["excalidraw", JSON.stringify(saved)]]);
    const click = vi.fn();
    const parent = { postMessage: vi.fn() };
    const root = {
      querySelector: (selector: string) => (selector === "canvas" ? {} : null),
    };
    const editor = {
      excalidrawContainerRef: { current: root },
      state: {},
      scene: { getNonDeletedElements: () => saved },
      updateScene: vi.fn(),
    };
    Object.assign(root, { __reactFiber$fixture: { return: { stateNode: editor } } });
    const win = Object.assign(new EventTarget(), { parent, setTimeout, clearTimeout });
    NodeVM.runInNewContext(excalidrawGuestScript(origin, localUrl)!, {
      structuredClone,
      window: win,
      location: { href: localUrl },
      document: {
        hidden: false,
        querySelector: (selector: string) =>
          selector === ".excalidraw" ? root : selector.includes(":focus") && focusing ? {} : null,
        createElement: () => ({ click }),
      },
      localStorage: { getItem: (key: string) => store.get(key) ?? null },
      performance,
      crypto,
      IntersectionObserver: class {
        constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
          callback([{ isIntersecting: true }]);
        }
        observe() {}
      },
    });
    win.dispatchEvent(
      Object.assign(new Event("message"), {
        source: parent,
        origin,
        data: { channel: "excalidraw:reload-saved" },
      }),
    );
    await vi.advanceTimersByTimeAsync(12_000);
    focusing = false;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(click).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("keeps trying to reload a saved drawing while its save is still landing", async () => {
  vi.useFakeTimers();
  try {
    const localUrl = "t3code-dev://excalidraw.artcraft.invalid/";
    const saved = [{ id: "a", type: "rectangle", x: 0, y: 0 }];
    const store = new Map([["excalidraw", "[]"]]);
    const click = vi.fn();
    const parent = { postMessage: vi.fn() };
    const root = {
      querySelector: (selector: string) => (selector === "canvas" ? {} : null),
    };
    const editor = {
      excalidrawContainerRef: { current: root },
      state: {},
      scene: { getNonDeletedElements: () => saved },
      updateScene: vi.fn(),
    };
    Object.assign(root, { __reactFiber$fixture: { return: { stateNode: editor } } });
    const win = Object.assign(new EventTarget(), { parent, setTimeout, clearTimeout });
    NodeVM.runInNewContext(excalidrawGuestScript(origin, localUrl)!, {
      structuredClone,
      window: win,
      location: { href: localUrl },
      document: {
        hidden: false,
        querySelector: (selector: string) => (selector === ".excalidraw" ? root : null),
        createElement: () => ({ click }),
      },
      localStorage: { getItem: (key: string) => store.get(key) ?? null },
      performance,
      crypto,
      IntersectionObserver: class {
        constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
          callback([{ isIntersecting: true }]);
        }
        observe() {}
      },
    });
    win.dispatchEvent(
      Object.assign(new Event("message"), {
        source: parent,
        origin,
        data: { channel: "excalidraw:reload-saved" },
      }),
    );
    await vi.advanceTimersByTimeAsync(600);
    expect(click).not.toHaveBeenCalled();
    store.set("excalidraw", JSON.stringify(saved));
    await vi.advanceTimersByTimeAsync(600);
    expect(click).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("brings a created batch into view without zooming in, and zooms out only to fit a big one", () => {
  const scene: { id: string; x: number; y: number; width: number; height: number }[] = [
    { id: "old", x: 0, y: 0, width: 100, height: 80 },
  ];
  let count = 0;
  const insert = vi.fn(
    (options: { elements: { x: number; y: number; width: number; height: number }[] }) => {
      for (const element of options.elements) scene.push({ ...element, id: "new" + ++count });
    },
  );
  const scrollToContent = vi.fn();
  const root = { querySelector: () => ({}) };
  const editor = {
    excalidrawContainerRef: { current: root },
    state: {
      scrollX: 0,
      scrollY: 0,
      zoom: { value: 1 },
      offsetLeft: 0,
      offsetTop: 0,
      width: 800,
      height: 600,
    },
    scene: { getNonDeletedElements: () => scene },
    store: {},
    addElementsFromPasteOrLibrary: insert,
    scrollToContent,
  };
  Object.assign(root, { __reactFiber$fixture: { return: { stateNode: editor } } });
  NodeVM.runInNewContext(excalidrawGuestScript(origin, url)!, {
    window: Object.assign(new EventTarget(), { parent: { postMessage: vi.fn() } }),
    document: { querySelector: () => root, hidden: false },
    location: { href: url },
    crypto: { randomUUID: () => "fixture" },
    IntersectionObserver: class {
      observe() {}
    },
  });
  const marker = { drawingBatch: "fixture" };
  const paste = (box: { x: number; y: number; width: number; height: number }) =>
    (editor.addElementsFromPasteOrLibrary as (options: object) => void)({
      elements: [{ type: "rectangle", ...box, customData: marker }],
      position: "cursor",
    });
  // Lands inside the window: nothing moves.
  paste({ x: 200, y: 200, width: 100, height: 60 });
  expect(scrollToContent).not.toHaveBeenCalled();
  // Lands below the bottom edge: scrolled into view at the person's zoom.
  paste({ x: 200, y: 2000, width: 100, height: 60 });
  expect(scrollToContent).toHaveBeenCalledTimes(1);
  expect(scrollToContent.mock.calls[0]![0]).toEqual([expect.objectContaining({ id: "new2" })]);
  expect(scrollToContent.mock.calls[0]![1]).toMatchObject({ fitToViewport: false, maxZoom: 1 });
  // Bigger than the window: zoom out only as far as needed to fit, never in.
  paste({ x: 200, y: 3000, width: 2400, height: 1200 });
  expect(scrollToContent).toHaveBeenCalledTimes(2);
  expect(scrollToContent.mock.calls[1]![1]).toMatchObject({ fitToViewport: true, maxZoom: 1 });
  // Existing work is never moved.
  expect(scene[0]).toEqual({ id: "old", x: 0, y: 0, width: 100, height: 80 });
});

type Box = { x: number; y: number; width: number; height: number };
type Piece = Box & { type: string; [key: string]: unknown };
function batchFixture(sceneItems: Piece[], zoom = 1) {
  const scene = sceneItems.map((item, index) => ({ ...item, id: "old" + index }));
  const insert = vi.fn((options: { elements: Piece[] }) => {
    scene.push(...options.elements.map((item) => ({ ...item, id: "new" + scene.length })));
  });
  const updateScene = vi.fn();
  const scrollToContent = vi.fn();
  const root = { querySelector: () => ({}) };
  const editor = {
    excalidrawContainerRef: { current: root },
    state: {
      scrollX: 0,
      scrollY: 0,
      zoom: { value: zoom },
      offsetLeft: 0,
      offsetTop: 0,
      width: 1200,
      height: 800,
    },
    scene: { getNonDeletedElements: () => scene },
    store: {},
    addElementsFromPasteOrLibrary: insert,
    updateScene,
    scrollToContent,
  };
  Object.assign(root, { __reactFiber$fixture: { return: { stateNode: editor } } });
  NodeVM.runInNewContext(excalidrawGuestScript(origin, url)!, {
    window: Object.assign(new EventTarget(), { parent: { postMessage: vi.fn() } }),
    document: { querySelector: () => root, hidden: false },
    location: { href: url },
    crypto: { randomUUID: () => "fixture" },
    IntersectionObserver: class {
      observe() {}
    },
  });
  const paste = (elements: Piece[], tagged = true) => {
    const [first, ...rest] = elements;
    (editor.addElementsFromPasteOrLibrary as (options: object) => void)({
      elements: tagged
        ? [{ ...first, customData: { drawingBatch: "fixture" } }, ...rest]
        : elements,
      position: "cursor",
    });
    const placed = insert.mock.calls.at(-1)![0].elements;
    return placed.map((item) => ({ ...item, customData: undefined })) as unknown as Record<
      number,
      Piece
    >;
  };
  return { paste, insert, updateScene, scrollToContent, scene };
}

describe("a created card whose text runs past its edge", () => {
  const card = (x: number, fill: string): Piece => ({
    type: "rectangle",
    x,
    y: 300,
    width: 205,
    height: 105,
    backgroundColor: fill,
  });
  const lines = (x: number, text: string): Piece => ({
    type: "text",
    x: x + 12,
    y: 312,
    width: 180,
    height: 80,
    fontSize: 16,
    text,
    originalText: text,
    containerId: null,
  });
  const request = lines(
    0,
    "Request\n- Method: GET, POST, PUT, DELETE\n- Headers: Host, Accept, Cookie",
  );
  const response = lines(
    1000,
    "Response\n- Status: 200, 301, 404, 500\n- Headers: Content-Type, Set-Cookie",
  );

  it.each([
    ["light", "#a5d8ff", "#b2f2bb"],
    ["dark", "#1971c2", "#2f9e44"],
  ])(
    "widens each card to its longest whole line in %s mode, in one insert",
    (_mode, blue, green) => {
      const board = batchFixture([]);
      const out = board.paste([card(0, blue), request, card(1000, green), response]);
      expect(out[1]).toEqual({ ...request, customData: undefined });
      expect(out[3]).toEqual({ ...response, customData: undefined });
      expect(out[0]).toMatchObject({ x: 0, y: 300, height: 105 });
      expect(out[0]!.width).toBeGreaterThanOrEqual(
        12 + "- Method: GET, POST, PUT, DELETE".length * 16 * 0.6,
      );
      expect(out[2]!.width).toBeGreaterThan(205);
      expect(board.insert).toHaveBeenCalledTimes(1);
      expect(board.updateScene).not.toHaveBeenCalled();
    },
  );

  it("keeps a long token whole and never edits the text itself", () => {
    const token = "Authorization: Bearer-eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9-signature";
    const long = lines(0, "Token\n" + token);
    const out = batchFixture([]).paste([card(0, "#a5d8ff"), long]);
    expect(out[1]).toEqual({ ...long, customData: undefined });
    expect(out[0]!.width).toBeGreaterThanOrEqual(12 + token.length * 16 * 0.6);
  });

  it("reflows whole words inside the card when a neighbour blocks widening", () => {
    const next = { ...card(215, "#b2f2bb"), height: 60 };
    const short = { ...lines(215, "Response\nOK"), height: 40 };
    const board = batchFixture([]);
    const out = board.paste([card(0, "#a5d8ff"), request, next, short]);
    const text = out[1]!.text as string;
    expect(text.split(/\s+/)).toEqual((request.text as string).split(/\s+/));
    for (const line of text.split("\n")) expect(line.length * 16 * 0.6).toBeLessThanOrEqual(181);
    expect(text.split("\n")[0]).toBe("Request");
    expect(out[1]).toMatchObject({ x: request.x, y: request.y, fontSize: 16, containerId: null });
    expect(out[0]).toMatchObject({ x: 0, y: 300, width: 205 });
    expect(out[0]!.height).toBeGreaterThanOrEqual(text.split("\n").length * 16 * 1.25 + 12 + 8);
    expect(out[2]).toEqual({ ...next, customData: undefined });
    expect(out[3]).toEqual({ ...short, customData: undefined });
    expect(board.insert).toHaveBeenCalledTimes(1);
    expect(board.updateScene).not.toHaveBeenCalled();
  });

  it("tries smaller fonts until the reflowed card clears a footer below it", () => {
    const next = { ...card(215, "#b2f2bb"), height: 60 };
    const footer: Piece = { type: "text", x: 50, y: 410, width: 150, height: 20, text: "Footer" };
    const board = batchFixture([]);
    const out = board.paste([card(0, "#a5d8ff"), request, next, footer]);
    const text = out[1]!.text as string;
    expect(text.split(/\s+/)).toEqual((request.text as string).split(/\s+/));
    expect(out[1]!.fontSize).toBe(14);
    expect(out[0]!.y! + out[0]!.height).toBeLessThanOrEqual(410);
    expect(out[2]).toEqual({ ...next, customData: undefined });
    expect(out[3]).toEqual({ ...footer, customData: undefined });
    expect(board.insert).toHaveBeenCalledTimes(1);
    expect(board.updateScene).not.toHaveBeenCalled();
  });

  it("shrinks the font for one long unbroken word rather than splitting it", () => {
    const board = batchFixture([]);
    const token = "abcdefghijklmnopqrstuv";
    const out = board.paste([card(0, "#a5d8ff"), lines(0, "Key\n" + token), card(215, "#b2f2bb")]);
    expect(out[1]).toMatchObject({ fontSize: 13, text: "Key\n" + token });
    // A word that cannot fit even at the readable floor leaves the card exactly as sent.
    const huge = "abcdefghijklmnopqrstuvwxyzabcdefghijklmn";
    const same = batchFixture([]).paste([
      card(0, "#a5d8ff"),
      lines(0, "Key\n" + huge),
      card(215, "#b2f2bb"),
    ]);
    expect(same[1]).toEqual({ ...lines(0, "Key\n" + huge), customData: undefined });
    expect(same[0]!.width).toBe(205);
  });

  it("leaves a card untouched when its measured lines already fit", () => {
    const fits = { ...lines(0, "A\nB"), width: 400 };
    const out = batchFixture([]).paste([card(0, "#a5d8ff"), fits, card(215, "#b2f2bb")]);
    expect(out[0]!.width).toBe(205);
    expect(out[1]).toEqual({ ...fits, customData: undefined });
  });

  it("does not touch existing work, and never moves it", () => {
    const old = { type: "rectangle", x: 300, y: 300, width: 100, height: 100 } as Piece;
    const board = batchFixture([old]);
    const out = board.paste([card(0, "#a5d8ff"), request]);
    expect(out[0]!.width).toBe(205);
    expect(board.scene[0]).toMatchObject(old);
  });

  it.each([
    ["an unfilled shape", card(0, "transparent"), request],
    ["single-line text", card(0, "#a5d8ff"), lines(0, "A single very long line of text here")],
    ["label text bound to its shape", card(0, "#a5d8ff"), { ...request, containerId: "card" }],
  ])("leaves %s exactly as sent", (_name, shape, text) => {
    const out = batchFixture([]).paste([shape, text]);
    expect(out[0]).toEqual({ ...shape, customData: undefined });
    expect(out[1]).toEqual({ ...text, customData: undefined });
  });

  it("leaves a card with two texts, and a manual paste, as sent", () => {
    const second = { ...lines(0, "Note\nSecond text"), y: 350 };
    const out = batchFixture([]).paste([card(0, "#a5d8ff"), request, second]);
    expect(out[0]!.width).toBe(205);
    const manual = batchFixture([]).paste([card(0, "#a5d8ff"), request], false);
    expect(manual[0]!.width).toBe(205);
  });
});

describe("a batch placed where the person cannot see it", () => {
  it("frames a lone first batch on an empty board saved at 10% zoom", () => {
    const board = batchFixture([], 0.1);
    board.paste([{ type: "rectangle", x: 300, y: 300, width: 400, height: 200 }]);
    expect(board.scrollToContent).toHaveBeenCalledTimes(1);
    expect(board.scrollToContent.mock.calls[0]![1]).toMatchObject({
      fitToViewport: true,
      maxZoom: 1,
    });
  });

  it("scrolls a normal-zoom batch hidden under the bottom toolbar, and leaves a visible one", () => {
    const board = batchFixture([{ type: "rectangle", x: 0, y: 0, width: 100, height: 80 }]);
    board.paste([{ type: "rectangle", x: 300, y: 400, width: 200, height: 100 }]);
    expect(board.scrollToContent).not.toHaveBeenCalled();
    board.paste([{ type: "rectangle", x: 300, y: 720, width: 200, height: 60 }]);
    expect(board.scrollToContent).toHaveBeenCalledTimes(1);
    expect(board.scrollToContent.mock.calls[0]![1]).toMatchObject({
      fitToViewport: false,
      maxZoom: 1,
    });
  });
});

describe("a batch placed on a board saved zoomed far out", () => {
  it("zooms back in, up to 100%, to a readable fit instead of staying at 10%", () => {
    const board = batchFixture([{ type: "rectangle", x: 0, y: 0, width: 100, height: 80 }], 0.1);
    board.paste([{ type: "rectangle", x: 300, y: 300, width: 400, height: 200 }]);
    expect(board.scrollToContent).toHaveBeenCalledTimes(1);
    expect(board.scrollToContent.mock.calls[0]![1]).toMatchObject({
      fitToViewport: true,
      maxZoom: 1,
    });
  });
});

it("refuses an agent edit mid drag, resize or rotate, changes nothing, and applies once on release", () => {
  type Item = Record<string, unknown> & { id: string; version: number };
  let elements: Item[] = [
    { id: "box", type: "rectangle", x: 0, y: 0, width: 160, height: 80, version: 1 },
    { id: "note", type: "text", text: "Hi", originalText: "Hi", version: 1 },
  ];
  const updateScene = vi.fn((options: { elements?: Item[] }) => {
    if (options.elements) elements = options.elements;
  });
  const { port, target, editor } = drawingGuest(
    { getNonDeletedElements: () => elements },
    () => {},
    url,
    { updateScene },
  );
  const ask = (changes: object[]) => {
    port.onmessage({
      data: {
        id: "r",
        type: "updateElements",
        target: target(),
        expires: Number.MAX_SAFE_INTEGER,
        elements: changes,
      },
    });
    return port.postMessage.mock.calls.findLast(([data]) => data.type === "editResult")?.[0];
  };
  const before = JSON.stringify(elements);
  for (const gesture of [
    { selectedElementsAreBeingDragged: true },
    { isResizing: true },
    { isRotating: true },
    { newElement: { id: "drawing" } },
  ]) {
    Object.assign(editor.state, gesture);
    expect(ask([{ id: "box", strokeColor: "#ff0000" }])).toEqual({
      type: "editResult",
      id: "r",
      ok: false,
      reason: "guest-moving",
    });
    expect(updateScene).not.toHaveBeenCalled();
    expect(JSON.stringify(elements)).toBe(before);
    Object.assign(editor.state, {
      selectedElementsAreBeingDragged: false,
      isResizing: false,
      isRotating: false,
      newElement: null,
    });
  }
  // Released: the retry applies once, as one history entry.
  expect(ask([{ id: "box", strokeColor: "#ff0000" }])).toMatchObject({ ok: true });
  expect(updateScene).toHaveBeenCalledTimes(1);
  expect(updateScene).toHaveBeenCalledWith(
    expect.objectContaining({ captureUpdate: "IMMEDIATELY" }),
  );
  expect(elements.find((item) => item.id === "box")).toMatchObject({
    strokeColor: "#ff0000",
    version: 2,
  });
});

it("names why an element read or update was refused", () => {
  const { port, target } = drawingGuest({ getNonDeletedElements: () => [] }, () => {}, url, {
    updateScene: vi.fn(),
  });
  target();
  port.onmessage({
    data: {
      id: "r",
      type: "updateElements",
      target: "old",
      expires: Number.MAX_SAFE_INTEGER,
      elements: [],
    },
  });
  expect(port.postMessage.mock.calls.at(-1)?.[0]).toMatchObject({
    ok: false,
    reason: "guest-stale-target",
  });
});
