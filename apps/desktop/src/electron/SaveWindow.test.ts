import * as NodeEvents from "node:events";
import * as NodeVM from "node:vm";
import { expect, it, vi } from "vite-plus/test";
import { holdOpenWindows, openSaveWindow } from "./SaveWindow.ts";

class FakeWindow extends NodeEvents.EventEmitter {
  focused = true;
  isFocused() {
    return this.focused;
  }
}

function page() {
  const opened = vi.fn();
  const window = new EventTarget();
  class HTMLElement extends EventTarget {
    connected = true;
    type = "file";
    // An element in the page reaches the window's listeners first. A detached one never does.
    click() {
      const event = new Event("click", { cancelable: true });
      Object.defineProperty(event, "composedPath", { value: () => [this] });
      if (this.connected) window.dispatchEvent(event);
      if (!event.defaultPrevented) opened(this);
    }
  }
  class HTMLInputElement extends HTMLElement {}
  const context = NodeVM.createContext({
    window,
    HTMLElement,
    HTMLInputElement,
    Event,
    queueMicrotask,
  });
  return {
    frame: {
      executeJavaScript: async (code: string): Promise<unknown> =>
        NodeVM.runInContext(code, context),
    },
    // A person's click never calls the element's own click().
    press: (input: HTMLElement) => HTMLElement.prototype.click.call(input),
    field: new HTMLInputElement(),
    checkbox: Object.assign(new HTMLInputElement(), { type: "checkbox" }),
    detached: Object.assign(new HTMLInputElement(), { connected: false }),
    opened,
  };
}

it("answers Open with a cancel while a Save window is up, and opens files again after", async () => {
  const { frame, press, field, checkbox, detached, opened } = page();
  const cancelled = vi.fn();
  for (const input of [field, detached]) {
    input.addEventListener("cancel", () => cancelled(input));
  }
  const shown = vi.fn();
  let close = () => {};
  const saved = openSaveWindow(
    new FakeWindow(),
    { mainFrame: { framesInSubtree: [frame] } },
    () => {
      shown();
      return new Promise<string>((resolve) => {
        close = () => resolve("saved");
      });
    },
  );
  await vi.waitFor(() => expect(shown).toHaveBeenCalled());

  press(field);
  field.click();
  detached.click();
  await Promise.resolve();
  expect(opened).not.toHaveBeenCalled();
  expect(cancelled.mock.calls).toEqual([[field], [field], [detached]]);
  checkbox.click();
  expect(opened.mock.calls).toEqual([[checkbox]]);
  opened.mockClear();

  close();
  expect(await saved).toBe("saved");
  press(field);
  detached.click();
  expect(opened.mock.calls).toEqual([[field], [detached]]);
  expect(cancelled).toHaveBeenCalledTimes(3);
});

it("keeps Open away until the last of two overlapping saves ends", async () => {
  const { frame, field, opened } = page();
  const contents = { mainFrame: { framesInSubtree: [frame] } };
  const first = await holdOpenWindows(contents);
  const second = await holdOpenWindows(contents);
  first();
  field.click();
  expect(opened).not.toHaveBeenCalled();
  second();
  field.click();
  expect(opened).toHaveBeenCalledOnce();
});

it("lets an Open window that was already on its way finish before the Save window", async () => {
  const owner = new FakeWindow();
  const show = vi.fn(async () => "saved");
  const saved = openSaveWindow(owner, {}, show, {
    hold: async () => {
      queueMicrotask(() => (owner.focused = false)); // The Open window attaches.
      return () => {};
    },
  });
  await vi.waitFor(() => expect(owner.listenerCount("focus")).toBe(1));
  owner.emit("focus"); // Switching apps and back.
  await Promise.resolve();
  expect(show).not.toHaveBeenCalled();

  owner.focused = true;
  expect(await saved).toBe("saved");
  expect(show).toHaveBeenCalledOnce();
});

it("still opens the Save window when a page is too busy to answer", async () => {
  const stuck = { executeJavaScript: () => new Promise<never>(() => {}) };
  const contents = { mainFrame: { framesInSubtree: [stuck] } };
  expect(await openSaveWindow(new FakeWindow(), contents, async () => "saved")).toBe("saved");
});
