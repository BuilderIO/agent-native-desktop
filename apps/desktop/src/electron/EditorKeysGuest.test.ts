import * as NodeVM from "node:vm";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { editorKeysScript } from "./EditorKeysGuest.ts";

type Keys = { code: string; key?: string; metaKey?: boolean; shiftKey?: boolean; repeat?: boolean };
class Key extends Event {
  declare code: string;
  constructor(type: string, init: Keys) {
    super(type, { cancelable: true });
    const { code, key = code, metaKey = false, shiftKey = false, repeat = false } = init;
    Object.assign(this, { code, key, metaKey, shiftKey, repeat });
  }
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

// `page` lists what the editor gets: "+" for a press, "~" for a repeat, "-" for a release.
function mount(platform = "MacIntel") {
  const window = new EventTarget();
  const document = Object.assign(new EventTarget(), { hidden: false });
  document.dispatchEvent = (event) => window.dispatchEvent(event);
  NodeVM.runInNewContext(editorKeysScript("photocraft").slice(8, -9), {
    window,
    document,
    navigator: { platform },
    Node: EventTarget,
    KeyboardEvent: Key,
    setTimeout,
  });
  const page: string[] = [];
  window.addEventListener("keydown", (event) => {
    const { code, repeat } = event as Key & Keys;
    page.push((repeat ? "~" : "+") + code);
  });
  window.addEventListener("keyup", (event) => void page.push("-" + (event as Key).code));
  const send =
    (type: string) =>
    (code: string, init: Omit<Keys, "code"> = {}) =>
      void window.dispatchEvent(new Key(type, { code, ...init }));
  const down = send("keydown");
  const up = send("keyup");
  const cmd = { metaKey: true };
  return {
    window,
    down,
    up,
    cmd,
    cmdDown: () => down("MetaLeft", { key: "Meta", ...cmd }),
    cmdUp: (init: Omit<Keys, "code"> = {}) => up("MetaLeft", { key: "Meta", ...init }),
    read: () => page.splice(0).filter((entry) => !entry.includes("Meta")),
  };
}

it("releases S before the next Cmd+S when a save dialog took both releases", () => {
  const { cmdDown, down, cmd, read } = mount();
  for (let i = 0; i < 3; i++) {
    cmdDown();
    down("KeyS", cmd);
  }
  expect(read()).toEqual(["+KeyS", "-KeyS", "+KeyS", "-KeyS", "+KeyS"]);
});

it("counts each Z while Cmd stays down, and leaves repeats alone", () => {
  const { cmdDown, down, cmd, read } = mount();
  cmdDown();
  down("KeyZ", cmd);
  down("KeyZ", { ...cmd, repeat: true });
  down("KeyZ", { ...cmd, shiftKey: true });
  expect(read()).toEqual(["+KeyZ", "~KeyZ", "-KeyZ", "+KeyZ"]);
});

it("releases every shortcut key once after Cmd goes up", () => {
  const { cmdDown, cmdUp, down, up, cmd, read } = mount();
  cmdDown();
  down("KeyC", cmd);
  down("KeyV", cmd);
  cmdUp();
  expect(read()).toEqual(["+KeyC", "+KeyV"]);
  vi.runAllTimers();
  expect(read()).toEqual(["-KeyC", "-KeyV"]);
  up("KeyV");
  expect(read()).toEqual([]);
  down("KeyV");
  up("KeyV");
  expect(read()).toEqual(["+KeyV", "-KeyV"]);
});

it("leaves modifier keys to their real releases", () => {
  const { cmdDown, cmdUp, down, up, cmd, read } = mount();
  cmdDown();
  down("ShiftLeft", { key: "Shift", ...cmd, shiftKey: true });
  cmdUp();
  vi.runAllTimers();
  expect(read()).toEqual(["+ShiftLeft"]);
  up("ShiftLeft", { key: "Shift" });
  expect(read()).toEqual(["-ShiftLeft"]);
});

it("releases a shortcut key with the modifiers that are still down", () => {
  const { window, cmdDown, cmdUp, down, cmd } = mount();
  const modifiers: unknown[] = [];
  window.addEventListener("keyup", (event) => {
    const { code, metaKey, shiftKey } = event as Key & Keys;
    if (code === "KeyZ") modifiers.push({ metaKey, shiftKey });
  });
  cmdDown();
  down("KeyZ", { ...cmd, shiftKey: true });
  cmdUp({ shiftKey: true });
  vi.runAllTimers();
  cmdDown();
  down("KeyZ", cmd);
  cmdUp();
  cmdDown();
  vi.runAllTimers();
  expect(modifiers).toEqual([
    { metaKey: false, shiftKey: true },
    { metaKey: true, shiftKey: false },
  ]);
});

it("keeps to the real release of a key let go after Cmd or still held", () => {
  const { cmdDown, cmdUp, down, up, cmd, read } = mount();
  cmdDown();
  down("KeyS", cmd);
  cmdUp();
  up("KeyS");
  vi.runAllTimers();
  expect(read()).toEqual(["+KeyS", "-KeyS"]);

  cmdDown();
  down("ArrowRight", cmd);
  cmdUp();
  down("ArrowRight", { repeat: true });
  vi.runAllTimers();
  expect(read()).toEqual(["+ArrowRight", "~ArrowRight"]);
  up("ArrowRight");
  expect(read()).toEqual(["-ArrowRight"]);
});

it("releases a held shortcut when the page loses the keyboard or is clicked without Cmd", () => {
  const { window, cmdDown, down, cmd, read } = mount();
  cmdDown();
  down("KeyS", cmd);
  window.dispatchEvent(new Event("blur"));
  expect(read()).toEqual(["+KeyS", "-KeyS"]);
  cmdDown();
  down("KeyS", cmd);
  window.dispatchEvent(Object.assign(new Event("pointerdown"), cmd));
  expect(read()).toEqual(["+KeyS"]);
  window.dispatchEvent(Object.assign(new Event("pointerdown"), { metaKey: false }));
  expect(read()).toEqual(["-KeyS"]);
});

it("adds nothing to typing, to other systems or to other apps", () => {
  const { down, up, read } = mount();
  down("ShiftLeft", { shiftKey: true });
  down("KeyA", { shiftKey: true });
  down("KeyB");
  up("KeyA");
  up("KeyB");
  up("ShiftLeft");
  expect(read()).toEqual(["+ShiftLeft", "+KeyA", "+KeyB", "-KeyA", "-KeyB", "-ShiftLeft"]);
  const windows = mount("Win32");
  windows.down("KeyS", windows.cmd);
  windows.down("KeyS", windows.cmd);
  expect(windows.read()).toEqual(["+KeyS", "+KeyS"]);
  expect(editorKeysScript("excalidraw")).toBe("");
});
