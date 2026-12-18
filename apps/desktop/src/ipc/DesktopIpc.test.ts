import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { assert, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

vi.mock("electron", () => ({}));

import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopIpc from "./DesktopIpc.ts";
import {
  LAUNCHER_ENSURE_CHANNEL,
  LAUNCHER_REMOVE_CHANNEL,
  LAUNCHER_ROLLBACK_CHANNEL,
  LAUNCHER_STATUS_CHANNEL,
} from "./channels.ts";
import { installLauncherPackages } from "./methods/launcherPackages.ts";

it.effect("answers only the main window's top frame", () =>
  Effect.gen(function* () {
    const mainFrame = {};
    const invoke = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
    const sync = new Map<string, DesktopIpc.DesktopIpcSyncListener>();
    const ipc = yield* DesktopIpc.DesktopIpc.pipe(
      Effect.provide(
        DesktopIpc.layer({
          removeHandler: (channel) => void invoke.delete(channel),
          handle: (channel, listener) => void invoke.set(channel, listener),
          removeAllListeners: (channel) => void sync.delete(channel),
          on: (channel, listener) => void sync.set(channel, listener),
        }).pipe(
          Layer.provide(
            Layer.mock(ElectronWindow.ElectronWindow, {
              main: Effect.succeedSome({
                webContents: { id: 1, mainFrame },
              } as unknown as Electron.BrowserWindow),
            }),
          ),
        ),
      ),
    );
    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: "token",
        payload: Schema.Void,
        result: Schema.String,
        handler: () => Effect.succeed("secret"),
      }),
    );
    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: "self-authorized",
        authorizesSender: true,
        payload: Schema.Void,
        result: Schema.String,
        handler: () => Effect.succeed("handler decides"),
      }),
    );
    yield* ipc.handleSync({ channel: "token-sync", handler: () => Effect.succeed("secret") });

    const senders = {
      app: { sender: { id: 1 }, senderFrame: mainFrame },
      appSubframe: { sender: { id: 1 }, senderFrame: {} },
      previewGuest: { sender: { id: 2 }, senderFrame: {} },
    };
    const results: Record<string, unknown> = {};
    for (const [name, sender] of Object.entries(senders)) {
      const event = { ...sender, returnValue: "unset" as unknown };
      sync.get("token-sync")!(event);
      results[name] = [
        yield* Effect.promise(() =>
          Promise.resolve(invoke.get("token")!(sender, undefined)).catch(() => "rejected"),
        ),
        event.returnValue,
        yield* Effect.promise(() =>
          Promise.resolve(invoke.get("self-authorized")!(sender, undefined)).catch(
            () => "rejected",
          ),
        ),
      ];
    }
    assert.deepEqual(results, {
      app: ["secret", "secret", "handler decides"],
      appSubframe: ["rejected", undefined, "handler decides"],
      previewGuest: ["rejected", undefined, "handler decides"],
    });
  }),
);

it.effect("keeps package operations bound to the trusted desktop document", () =>
  Effect.gen(function* () {
    const handlers = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
    const ipc = DesktopIpc.make(
      {
        removeHandler: (channel) => void handlers.delete(channel),
        handle: (channel, listener) => void handlers.set(channel, listener),
        removeAllListeners: () => {},
        on: () => {},
      },
      () => Effect.succeed(true),
    );
    yield* installLauncherPackages("/unused", "t3code-dev://app").pipe(
      Effect.provideService(DesktopIpc.DesktopIpc, ipc),
    );
    const invoke = (channel: string, url: string, payload: unknown) =>
      Effect.promise(async () => {
        try {
          await handlers.get(channel)!({ sender: { id: 1 }, senderFrame: { url } }, payload);
          return "accepted";
        } catch (error) {
          return String(error);
        }
      });
    for (const url of [
      "t3code-dev://app.example/",
      "t3code-dev://figcraft.artcraft.invalid/",
      "https://app/",
    ]) {
      assert.include(
        yield* invoke(LAUNCHER_REMOVE_CHANNEL, url, "unknown"),
        "Untrusted launcher origin",
      );
      assert.include(
        yield* invoke(LAUNCHER_ENSURE_CHANNEL, url, { id: "unknown", frequency: "manual" }),
        "Untrusted launcher origin",
      );
      assert.include(
        yield* invoke(LAUNCHER_STATUS_CHANNEL, url, "figcraft"),
        "Untrusted launcher origin",
      );
      assert.include(
        yield* invoke(LAUNCHER_ROLLBACK_CHANNEL, url, { id: "unknown", expectedVersion: "1" }),
        "Untrusted launcher origin",
      );
    }
    assert.include(
      yield* invoke(LAUNCHER_REMOVE_CHANNEL, "t3code-dev://app/settings", "unknown"),
      "Unknown launcher package",
    );
    assert.include(
      yield* invoke(LAUNCHER_STATUS_CHANNEL, "t3code-dev://app/settings", "../bad"),
      "Unknown launcher package",
    );
    assert.include(
      yield* invoke(LAUNCHER_ROLLBACK_CHANNEL, "t3code-dev://app/settings", {
        id: "unknown",
        expectedVersion: "1",
      }),
      "Unknown launcher package",
    );
  }),
);
