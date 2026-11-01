import * as Effect from "effect/Effect";
import { it as effectIt } from "@effect/vitest";
import { describe, expect } from "vite-plus/test";
import { createRootRuntime } from "@agent-native/runtime/root";
import type { CallerContext } from "@agent-native/runtime/core";
import { WorkspaceService } from "@agent-native/workspaces/service";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as Channels from "../channels.ts";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import { installAgentNativeRuntime } from "./agentNativeRuntime.ts";

const frame = {} as Electron.WebFrameMain;
const iframe = {} as Electron.WebFrameMain;
const win = {
  isDestroyed: () => false,
  webContents: { id: 44, mainFrame: frame, isDestroyed: () => false },
} as Electron.BrowserWindow;
const valid = { sender: { id: 44 }, senderFrame: frame };
const caller: CallerContext = {
  connection: { authority: "https://example.test", workspaceId: "workspace", kind: "hosted" },
  identity: {
    authority: "https://example.test",
    workspaceId: "workspace",
    principalId: "person",
    epoch: "epoch",
    revocation: "revocation",
  },
  environmentId: "environment",
  sessionId: "session",
  threadId: "thread",
  runId: "run",
  target: "app",
  generation: "generation",
};

function makeWorkspaceService() {
  const state = { value: null as string | null };
  const storage = {
    load: async () => state.value,
    replace: async (value: string) => {
      state.value = value;
    },
  };
  return WorkspaceService.open(
    storage,
    {
      current: () => ({ status: "ok" as const, value: caller.identity }),
      subscribe: () => () => {},
    },
    {
      read: async () => ({
        status: "ok" as const,
        value: { apps: [{ id: "app", path: "/", url: "https://example.test/" }] },
      }),
    },
  );
}

function withIpc(
  run: (
    invoke: (
      channel: string,
      event: DesktopIpc.DesktopIpcInvokeEvent,
      raw?: unknown,
    ) => Promise<unknown>,
    listeners: Map<string, DesktopIpc.DesktopIpcHandleListener>,
  ) => Promise<void>,
  options: {
    readonly runtime?: ReturnType<typeof createRootRuntime>;
    readonly window?: Electron.BrowserWindow;
  } = {},
) {
  return Effect.scoped(
    Effect.gen(function* () {
      const listeners = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
      const removed: string[] = [];
      const service = yield* Effect.promise(makeWorkspaceService);
      const ipc = DesktopIpc.make({
        removeHandler: (channel) => {
          removed.push(channel);
          listeners.delete(channel);
        },
        handle: (channel, listener) => {
          listeners.set(channel, listener);
        },
        removeAllListeners: () => {},
        on: () => {},
      });
      const owner = options.window ?? win;
      const env = {
        path: { join: (...parts: string[]) => parts.join("/") },
        stateDir: "/not-used",
      } as DesktopEnvironment.DesktopEnvironment["Service"];
      yield* installAgentNativeRuntime({
        ...(options.runtime ? { runtime: options.runtime } : {}),
        workspaces: service,
      }).pipe(
        Effect.provideService(DesktopIpc.DesktopIpc, ipc),
        Effect.provideService(DesktopEnvironment.DesktopEnvironment, env),
        Effect.provideService(ElectronWindow.ElectronWindow, {
          main: Effect.succeedSome(owner),
        } as ElectronWindow.ElectronWindow["Service"]),
      );
      yield* Effect.promise(() =>
        run(async (channel, event, raw) => await listeners.get(channel)!(event, raw), listeners),
      );
      expect(removed).toContain(Channels.NATIVE_APPROVALS_LIST_CHANNEL);
      expect(removed).toContain(Channels.NATIVE_APPROVALS_DECIDE_CHANNEL);
    }),
  );
}

describe("agent-native runtime IPC", () => {
  effectIt.effect("approves through IPC and executes the broker grant once", () =>
    Effect.gen(function* () {
      let current = true;
      let trustChanged!: (affected: (context: CallerContext) => boolean) => void;
      const runtime = createRootRuntime({
        source: {
          resolve: async () => (current ? { status: "ok", value: caller } : { status: "revoked" }),
          subscribe: (listener) => {
            trustChanged = listener;
            return () => {};
          },
        },
        declarations: {
          read: async () => ({ status: "ok", value: [{ id: "app", uses: ["native.test"] }] }),
        },
      });
      const request = yield* Effect.promise(() =>
        runtime.broker.request("credential", "native.test"),
      );
      expect(request.status).toBe("ok");
      if (request.status !== "ok") return;
      let calls = 0;
      yield* withIpc(
        async (invoke) => {
          const list = await invoke(Channels.NATIVE_APPROVALS_LIST_CHANNEL, valid, undefined);
          expect(list).toEqual([
            expect.objectContaining({ id: request.value.id, capability: "native.test" }),
          ]);
          expect(
            await invoke(Channels.NATIVE_APPROVALS_DECIDE_CHANNEL, valid, {
              id: request.value.id,
              approve: true,
            }),
          ).toEqual({ status: "ok", value: undefined });
          const execute = () =>
            runtime.broker.execute(
              "credential",
              "native.test",
              request.value.id,
              async (_context, signal) => {
                expect(signal.aborted).toBe(false);
                calls++;
                return "done";
              },
            );
          expect(await execute()).toEqual({ status: "ok", value: "done" });
          expect((await execute()).status).not.toBe("ok");
          expect(calls).toBe(1);
          const denied = await runtime.broker.request("credential", "native.test");
          expect(denied.status).toBe("ok");
          if (denied.status === "ok") {
            expect(
              await invoke(Channels.NATIVE_APPROVALS_DECIDE_CHANNEL, valid, {
                id: denied.value.id,
                approve: false,
              }),
            ).toEqual({ status: "ok", value: undefined });
            expect(
              (
                await runtime.broker.execute(
                  "credential",
                  "native.test",
                  denied.value.id,
                  async () => {
                    calls++;
                  },
                )
              ).status,
            ).toBe("denied");
          }
          expect(calls).toBe(1);
          const revoked = await runtime.broker.request("credential", "native.test");
          expect(revoked.status).toBe("ok");
          current = false;
          trustChanged(() => true);
          if (revoked.status === "ok")
            expect(
              await invoke(Channels.NATIVE_APPROVALS_DECIDE_CHANNEL, valid, {
                id: revoked.value.id,
                approve: true,
              }),
            ).toEqual({ status: "invalid" });
        },
        { runtime },
      );
      expect(runtime.approvals.list()).toEqual([]);
      expect(
        yield* Effect.promise(() => runtime.broker.request("credential", "native.test")),
      ).toMatchObject({ status: "unavailable" });
    }),
  );

  effectIt.effect("rejects malformed payloads and every untrusted frame or sender", () =>
    withIpc(async (invoke) => {
      const requests: Array<[string, unknown, DesktopIpc.DesktopIpcInvokeEvent]> = [
        [Channels.NATIVE_APPROVALS_DECIDE_CHANNEL, { id: 3, approve: true }, valid],
        [Channels.NATIVE_APPROVALS_DECIDE_CHANNEL, { id: "id", approve: "yes" }, valid],
        [Channels.NATIVE_APPROVALS_LIST_CHANNEL, undefined, { sender: { id: 44 } }],
        [
          Channels.NATIVE_APPROVALS_LIST_CHANNEL,
          undefined,
          { sender: { id: 45 }, senderFrame: frame },
        ],
        [
          Channels.NATIVE_APPROVALS_LIST_CHANNEL,
          undefined,
          { sender: { id: 44 }, senderFrame: iframe },
        ],
      ];
      for (const [channel, payload, event] of requests)
        await expect(invoke(channel, event, payload)).rejects.toThrow();
    }),
  );

  effectIt.effect("rejects calls after the main window is destroyed", () =>
    withIpc(
      async (invoke) => {
        await expect(
          invoke(Channels.NATIVE_APPROVALS_LIST_CHANNEL, valid, undefined),
        ).rejects.toThrow();
      },
      { window: { ...win, isDestroyed: () => true } as Electron.BrowserWindow },
    ),
  );

  effectIt.effect("denies and clears approvals on shutdown", () =>
    Effect.gen(function* () {
      const runtime = createRootRuntime({
        source: {
          resolve: async () => ({ status: "ok", value: caller }),
          subscribe: () => () => {},
        },
        declarations: {
          read: async () => ({ status: "ok", value: [{ id: "app", uses: ["native.test"] }] }),
        },
      });
      const request = yield* Effect.promise(() =>
        runtime.broker.request("credential", "native.test"),
      );
      expect(request.status).toBe("ok");
      if (request.status !== "ok") return;
      yield* withIpc(async () => {}, { runtime });
      expect(runtime.approvals.list()).toEqual([]);
      expect(runtime.approvals.decide(request.value.id, true)).toEqual({ status: "unavailable" });
    }),
  );

  effectIt.effect("aborts broker work when the IPC scope closes", () =>
    Effect.gen(function* () {
      const runtime = createRootRuntime({
        source: {
          resolve: async () => ({ status: "ok", value: caller }),
          subscribe: () => () => {},
        },
        declarations: {
          read: async () => ({ status: "ok", value: [{ id: "app", uses: ["native.test"] }] }),
        },
      });
      const approval = yield* Effect.promise(() =>
        runtime.broker.request("credential", "native.test"),
      );
      expect(approval.status).toBe("ok");
      if (approval.status !== "ok") return;
      runtime.approvals.decide(approval.value.id, true);
      let execution!: Promise<unknown>;
      let markStarted!: () => void;
      let aborted = false;
      const started = new Promise<void>((resolve) => {
        markStarted = resolve;
      });
      yield* withIpc(
        async () => {
          execution = runtime.broker.execute(
            "credential",
            "native.test",
            approval.value.id,
            (_context, signal) =>
              new Promise((resolve) => {
                markStarted();
                signal.addEventListener(
                  "abort",
                  () => {
                    aborted = signal.aborted;
                    resolve(undefined);
                  },
                  { once: true },
                );
              }),
          );
          await started;
        },
        { runtime },
      );
      expect(yield* Effect.promise(() => execution)).toMatchObject({ status: "revoked" });
      expect(aborted).toBe(true);
    }),
  );
});
