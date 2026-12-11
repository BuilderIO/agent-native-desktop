import { expect, it, vi } from "vite-plus/test";

import { openAppWindow } from "./OpenAppWindow.ts";

const fakeWindow = ({ destroyed = false, loading = false } = {}) => {
  let finishLoad: (() => void) | undefined;
  const window = {
    isDestroyed: () => destroyed,
    webContents: {
      isLoadingMainFrame: () => loading,
      once: vi.fn((_event: "did-finish-load", listener: () => void) => {
        finishLoad = listener;
      }),
    },
  };
  return { window, finishLoad: () => finishLoad?.() };
};

it("creates and reveals the main window when a menubar action runs with every window closed", async () => {
  const created = fakeWindow({ loading: true });
  const revealOrCreate = vi.fn(async () => created.window);
  const open = vi.fn();
  const report = vi.fn();

  openAppWindow({ main: null, reveal: true, revealOrCreate, open, report });
  await vi.waitFor(() => expect(created.window.webContents.once).toHaveBeenCalled());

  expect(revealOrCreate).toHaveBeenCalledTimes(1);
  expect(open).not.toHaveBeenCalled();
  created.finishLoad();
  expect(open).toHaveBeenCalledWith(created.window);
  expect(report).not.toHaveBeenCalled();
});

it("treats a destroyed main window as closed", async () => {
  const created = fakeWindow();
  const open = vi.fn();
  openAppWindow({
    main: fakeWindow({ destroyed: true }).window,
    reveal: true,
    revealOrCreate: async () => created.window,
    open,
    report: vi.fn(),
  });
  await vi.waitFor(() => expect(open).toHaveBeenCalledWith(created.window));
});

it("opens the app in an existing window and brings it to the front", () => {
  const main = fakeWindow().window;
  const revealOrCreate = vi.fn(async () => main);
  const open = vi.fn();

  openAppWindow({ main, reveal: true, revealOrCreate, open, report: vi.fn() });

  expect(open).toHaveBeenCalledWith(main);
  expect(revealOrCreate).toHaveBeenCalledTimes(1);
});

it("keeps the screen when the caller asks not to reveal", () => {
  const main = fakeWindow().window;
  const revealOrCreate = vi.fn(async () => main);
  const open = vi.fn();

  openAppWindow({ main, reveal: false, revealOrCreate, open, report: vi.fn() });

  expect(open).toHaveBeenCalledWith(main);
  expect(revealOrCreate).not.toHaveBeenCalled();
  expect(() =>
    openAppWindow({ main: null, reveal: false, revealOrCreate, open, report: vi.fn() }),
  ).toThrow("Desktop window unavailable");
});

it("reports a window that could not be created", async () => {
  const report = vi.fn();
  openAppWindow({
    main: null,
    reveal: true,
    revealOrCreate: async () => {
      throw new Error("backend down");
    },
    open: vi.fn(),
    report,
  });
  await vi.waitFor(() => expect(report).toHaveBeenCalled());
});
