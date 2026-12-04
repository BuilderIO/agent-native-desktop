import * as NodeEvents from "node:events";
import type { BrowserWindow } from "electron";
import { expect, it, vi } from "vite-plus/test";

import { observeMeetingWindowFocus } from "./MeetingWindowFocus.ts";

it("observes the main window from before creation through replacement without waiting", () => {
  const app = new NodeEvents.EventEmitter();
  const getMainWindow = vi.fn<() => BrowserWindow | null>(() => null);
  const changed = vi.fn();
  const stop = observeMeetingWindowFocus(app, getMainWindow, changed);
  expect(getMainWindow).not.toHaveBeenCalled();

  const first = {} as BrowserWindow;
  const replacement = {} as BrowserWindow;
  getMainWindow.mockReturnValue(first);
  app.emit("browser-window-focus", {}, first);
  app.emit("browser-window-blur", {}, first);
  getMainWindow.mockReturnValue(replacement);
  app.emit("browser-window-focus", {}, first);
  app.emit("browser-window-focus", {}, replacement);
  expect(changed.mock.calls).toEqual([[true], [false], [true]]);

  stop();
  app.emit("browser-window-blur", {}, replacement);
  expect(changed).toHaveBeenCalledTimes(3);
});
