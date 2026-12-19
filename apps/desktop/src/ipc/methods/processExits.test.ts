import * as Effect from "effect/Effect";
import { beforeEach, expect, vi } from "vite-plus/test";
import { it } from "@effect/vitest";

const native = vi.hoisted(() => ({
  send: vi.fn(),
  listeners: new Map<string, (...args: Array<unknown>) => void>(),
}));
vi.mock("electron", () => ({
  app: {
    on: (event: string, listener: (...args: Array<unknown>) => void) =>
      native.listeners.set(event, listener),
    removeListener: (event: string) => native.listeners.delete(event),
  },
  BrowserWindow: {
    getAllWindows: () => [
      { isDestroyed: () => false, webContents: { isDestroyed: () => true, send: native.send } },
      { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: native.send } },
    ],
  },
}));

import * as ElectronApp from "../../electron/ElectronApp.ts";
import * as DesktopProcessExits from "../../telemetry/DesktopProcessExits.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import { installProcessExits } from "./processExits.ts";

beforeEach(() => {
  vi.clearAllMocks();
  native.listeners.clear();
  DesktopProcessExits.resetProcessExitsForTest();
});

it.effect("hands unexpected Electron exits to the renderer as closed pairs", () =>
  Effect.gen(function* () {
    const handlers = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* installProcessExits();
        const renderer = native.listeners.get("render-process-gone")!;
        renderer({}, {}, { reason: "clean-exit", exitCode: 0 });
        expect(native.send).not.toHaveBeenCalled();
        renderer({}, {}, { reason: "crashed", exitCode: 139 });
        native.listeners.get("child-process-gone")!(
          {},
          { type: "GPU", reason: "oom", name: "secret", serviceName: "secret", exitCode: 9 },
        );
        expect(native.send).toHaveBeenCalledTimes(2);
        expect(native.send).toHaveBeenCalledWith("desktop:process-exits-recorded");
        const drained = yield* Effect.promise(() =>
          Promise.resolve(
            handlers.get("desktop:drain-process-exits")!({ sender: { id: 1 } }, undefined),
          ),
        );
        expect(drained).toEqual([
          { source: "renderer_process_gone", errorCategory: "crashed" },
          { source: "gpu_process_gone", errorCategory: "oom" },
        ]);
        native.listeners.get("before-quit")!();
        renderer({}, {}, { reason: "killed", exitCode: 1 });
        expect(DesktopProcessExits.drainProcessExits()).toEqual([]);
      }),
    ).pipe(
      Effect.provide([
        ElectronApp.layer,
        DesktopIpc.layerTest({
          handle: (channel, handler) => {
            handlers.set(channel, handler);
          },
          removeHandler: (channel) => {
            handlers.delete(channel);
          },
          on: vi.fn(),
          removeAllListeners: vi.fn(),
        }),
      ]),
    );
    expect(native.listeners.size).toBe(0);
    expect(handlers.size).toBe(0);
  }),
);
