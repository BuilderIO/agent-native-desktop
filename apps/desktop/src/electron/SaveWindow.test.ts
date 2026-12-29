import * as NodeEvents from "node:events";
import { JSDOM } from "jsdom";
import { expect, it, vi } from "vite-plus/test";
import { holdOpenWindows, openSaveWindow } from "./SaveWindow.ts";

class FakeWindow extends NodeEvents.EventEmitter {
  focused = true;
  isFocused() {
    return this.focused;
  }
}

function page() {
  const { window } = new JSDOM(`<input type="file"><input type="checkbox">`, {
    runScripts: "outside-only",
  });
  const opened = vi.fn();
  // jsdom has no file window. A click nobody prevented is what makes Chromium open one.
  window.addEventListener("click", (event) => {
    if (!event.defaultPrevented) opened(event.target);
  });
  const detached = window.document.createElement("input");
  detached.type = "file";
  detached.addEventListener("click", () => opened(detached));
  const [field, checkbox] = window.document.querySelectorAll("input");
  return {
    frame: { executeJavaScript: async (code: string) => window.eval(code) as unknown },
    field: field!,
    checkbox: checkbox!,
    detached,
    opened,
  };
}

it("answers Open with a cancel while a Save window is up, and opens files again after", async () => {
  const { frame, field, checkbox, detached, opened } = page();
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

  field.click();
  detached.click();
  await Promise.resolve();
  expect(opened).not.toHaveBeenCalled();
  expect(cancelled.mock.calls).toEqual([[field], [detached]]);
  checkbox.click();
  expect(checkbox.checked).toBe(true);
  opened.mockClear();

  close();
  expect(await saved).toBe("saved");
  field.click();
  detached.click();
  expect(opened.mock.calls).toEqual([[field], [detached]]);
  expect(cancelled).toHaveBeenCalledTimes(2);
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
