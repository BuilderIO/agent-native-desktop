import * as Effect from "effect/Effect";
import { it as effectIt } from "@effect/vitest";
import { describe, expect, vi } from "vite-plus/test";
import { createRootRuntime } from "@agent-native/runtime/root";
import type { CallerContext, Result } from "@agent-native/runtime/core";
import { createPairingOwner, type PendingNativeHostInstall } from "@agent-native/runtime/pairing";
import { WorkspaceService } from "@agent-native/workspaces/service";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as Channels from "../channels.ts";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import { installAgentNativeRuntime } from "./agentNativeRuntime.ts";
import {
  appOriginForProfile,
  connectedWorkspaceId,
  encodeAppProfileId,
  DESKTOP_ORIGIN_ALLOWLIST,
} from "@agent-native/shell/appProfile";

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
    host: {
      runtime: ReturnType<typeof createRootRuntime>;
      chromePairing: ReturnType<typeof createPairingOwner>;
    },
  ) => Promise<void>,
  options: {
    readonly runtime?: ReturnType<typeof createRootRuntime>;
    readonly browserSettings?: NonNullable<
      Parameters<typeof installAgentNativeRuntime>[0]
    >["browserSettings"];
    readonly scopedBrowserSettings?: NonNullable<
      Parameters<typeof installAgentNativeRuntime>[0]
    >["scopedBrowserSettings"];
    readonly window?: Electron.BrowserWindow;
    readonly prepareChromePairing?: (
      runtime: ReturnType<typeof createRootRuntime>,
    ) => Promise<Result<PendingNativeHostInstall>>;
  } = {},
) {
  return Effect.scoped(
    Effect.gen(function* () {
      const listeners = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
      const removed: string[] = [];
      const service = yield* Effect.promise(makeWorkspaceService);
      const ipc = DesktopIpc.make(
        {
          removeHandler: (channel) => {
            removed.push(channel);
            listeners.delete(channel);
          },
          handle: (channel, listener) => {
            listeners.set(channel, listener);
          },
          removeAllListeners: () => {},
          on: () => {},
        },
        // The handlers under test check their own sender.
        () => Effect.succeed(true),
      );
      const owner = options.window ?? win;
      const env = {
        path: { join: (...parts: string[]) => parts.join("/") },
        stateDir: "/not-used",
        resourcesPath: "/not-used/resources",
      } as DesktopEnvironment.DesktopEnvironment["Service"];
      const hostRuntime = yield* installAgentNativeRuntime({
        ...(options.runtime ? { runtime: options.runtime } : {}),
        ...(options.prepareChromePairing
          ? { prepareChromePairing: options.prepareChromePairing }
          : {}),
        workspaces: service,
        ...(options.browserSettings ? { browserSettings: options.browserSettings } : {}),
        ...(options.scopedBrowserSettings
          ? { scopedBrowserSettings: options.scopedBrowserSettings }
          : {}),
      }).pipe(
        Effect.provideService(DesktopIpc.DesktopIpc, ipc),
        Effect.provideService(DesktopEnvironment.DesktopEnvironment, env),
        Effect.provideService(ElectronWindow.ElectronWindow, {
          main: Effect.succeedSome(owner),
        } as ElectronWindow.ElectronWindow["Service"]),
      );
      yield* Effect.promise(() =>
        run(
          async (channel, event, raw) => await listeners.get(channel)!(event, raw),
          listeners,
          hostRuntime,
        ),
      );
      expect(removed).toContain(Channels.NATIVE_APPROVALS_LIST_CHANNEL);
      expect(removed).toContain(Channels.NATIVE_APPROVALS_DECIDE_CHANNEL);
    }),
  );
}

effectIt.effect("limits hosted workspace discovery and registration to the trusted shell", () =>
  withIpc(async (invoke) => {
    using fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ name: "Dispatch" }), {
        headers: { "content-type": "application/json" },
      }),
    );
    for (const spoof of [
      { sender: { id: 44 }, senderFrame: iframe },
      { sender: { id: 45 }, senderFrame: frame },
    ]) {
      await expect(
        invoke(Channels.HOSTED_WORKSPACES_PROBE_CHANNEL, spoof, "https://work.example"),
      ).rejects.toThrow();
      await expect(invoke(Channels.HOSTED_WORKSPACES_SYNC_CHANNEL, spoof, [])).rejects.toThrow();
    }
    expect(fetch).not.toHaveBeenCalled();
    await expect(
      invoke(
        Channels.HOSTED_WORKSPACES_PROBE_CHANNEL,
        valid,
        "https://person:password@work.example",
      ),
    ).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
    expect(
      await invoke(Channels.HOSTED_WORKSPACES_PROBE_CHANNEL, valid, "https://work.example"),
    ).toEqual({ name: "Dispatch" });
    expect(fetch).toHaveBeenCalledWith(
      "https://work.example/.well-known/agent-card.json",
      expect.objectContaining({ credentials: "omit", redirect: "error" }),
    );
    const origin = "https://work.example";
    const workspaceId = connectedWorkspaceId(origin);
    const profileId = encodeAppProfileId(workspaceId, "mail-2");
    const workspace = {
      origin,
      workspaceId,
      displayName: "Team",
      apps: [
        {
          appId: "mail-2",
          displayName: "Mail",
          origin,
          startPath: "/mail-2",
          capabilities: ["preview"],
          source: "workspace-app",
        },
      ],
    };
    try {
      await invoke(Channels.HOSTED_WORKSPACES_SYNC_CHANNEL, valid, [workspace]);
      expect(appOriginForProfile(profileId)).toBe(origin);
      expect(DESKTOP_ORIGIN_ALLOWLIST.origins).toContain(origin);
      await expect(
        invoke(Channels.HOSTED_WORKSPACES_SYNC_CHANNEL, valid, [
          { ...workspace, apps: [{ ...workspace.apps[0], origin: "https://other.example" }] },
        ]),
      ).rejects.toThrow();
      expect(appOriginForProfile(profileId)).toBe(origin);
    } finally {
      await invoke(Channels.HOSTED_WORKSPACES_SYNC_CHANNEL, valid, []);
    }
    expect(DESKTOP_ORIGIN_ALLOWLIST.origins).not.toContain(origin);
    expect(() => appOriginForProfile(profileId)).toThrow();
  }),
);

function makePairingRuntime() {
  return createRootRuntime({
    source: {
      resolve: async (credential) =>
        credential === "trusted-pairing-credential"
          ? { status: "ok", value: caller }
          : { status: "unauthenticated" },
      subscribe: () => () => {},
    },
    declarations: {
      read: async () => ({
        status: "ok",
        value: [{ id: caller.target, uses: ["chrome.pair"] }],
      }),
    },
  });
}

async function preparePairing(
  runtime: ReturnType<typeof createRootRuntime>,
  onInstall: (context: CallerContext) => void,
): Promise<Result<PendingNativeHostInstall>> {
  const requested = await runtime.broker.request("trusted-pairing-credential", "chrome.pair");
  if (requested.status !== "ok") return requested;
  return {
    status: "ok",
    value: Object.freeze({
      approval: requested.value,
      extensionId: "abcdefghijklmnopabcdefghijklmnop",
      profileRoot: "/private/owned-browser-profile",
      install: () =>
        runtime.broker.execute(
          "trusted-pairing-credential",
          "chrome.pair",
          requested.value.id,
          async (context) => {
            onInstall(context);
            return { extensionId: "abcdefghijklmnopabcdefghijklmnop" };
          },
        ),
    }),
  };
}

describe("agent-native runtime IPC", () => {
  effectIt.effect("approved Chrome pairing invokes the exact host pending install once", () =>
    Effect.gen(function* () {
      const installedFor: CallerContext[] = [];
      const runtime = makePairingRuntime();
      yield* withIpc(
        async (invoke, _listeners, host) => {
          // Preparation is available only on the host-side object, never through renderer IPC.
          const prepared = await host.chromePairing.prepare();
          expect(prepared.status).toBe("ok");
          if (prepared.status !== "ok") return;
          const rows = await invoke(Channels.NATIVE_APPROVALS_LIST_CHANNEL, valid, undefined);
          expect(rows).toEqual([
            expect.objectContaining({
              id: prepared.value.id,
              capability: "chrome.pair",
              extensionId: "abcdefghijklmnopabcdefghijklmnop",
              profileRoot: "/private/owned-browser-profile",
            }),
          ]);

          await expect(
            invoke(
              Channels.NATIVE_APPROVALS_DECIDE_CHANNEL,
              { sender: { id: 45 }, senderFrame: frame },
              {
                id: prepared.value.id,
                approve: true,
              },
            ),
          ).rejects.toThrow();
          expect(installedFor).toEqual([]);

          expect(
            await invoke(Channels.NATIVE_APPROVALS_DECIDE_CHANNEL, valid, {
              id: prepared.value.id,
              approve: true,
            }),
          ).toEqual({ status: "ok", value: undefined });
          expect(installedFor).toEqual([caller]);
          expect(
            await invoke(Channels.NATIVE_APPROVALS_DECIDE_CHANNEL, valid, {
              id: prepared.value.id,
              approve: true,
            }),
          ).toMatchObject({ status: "invalid" });
          expect(installedFor).toEqual([caller]);
        },
        {
          runtime,
          prepareChromePairing: (root) =>
            preparePairing(root, (context) => installedFor.push(context)),
        },
      );
      runtime.shutdown();
    }),
  );

  effectIt.effect("denied Chrome pairing never invokes its retained install", () =>
    Effect.gen(function* () {
      let installs = 0;
      const runtime = makePairingRuntime();
      yield* withIpc(
        async (invoke, _listeners, host) => {
          const prepared = await host.chromePairing.prepare();
          expect(prepared.status).toBe("ok");
          if (prepared.status !== "ok") return;
          expect(
            await invoke(Channels.NATIVE_APPROVALS_DECIDE_CHANNEL, valid, {
              id: prepared.value.id,
              approve: false,
            }),
          ).toEqual({ status: "ok", value: undefined });
          expect(installs).toBe(0);
          expect(await host.chromePairing.decide(prepared.value.id, true)).toBe("missing");
        },
        { runtime, prepareChromePairing: (root) => preparePairing(root, () => installs++) },
      );
      runtime.shutdown();
    }),
  );

  effectIt.effect("orphan chrome.pair approval cannot be accepted through generic IPC", () =>
    Effect.gen(function* () {
      const runtime = makePairingRuntime();
      const orphan = yield* Effect.promise(() =>
        runtime.broker.request("trusted-pairing-credential", "chrome.pair"),
      );
      expect(orphan.status).toBe("ok");
      if (orphan.status !== "ok") return;
      yield* withIpc(
        async (invoke) => {
          const rows = await invoke(Channels.NATIVE_APPROVALS_LIST_CHANNEL, valid, undefined);
          expect(rows).toEqual([
            expect.objectContaining({ id: orphan.value.id, capability: "chrome.pair" }),
          ]);
          if (!Array.isArray(rows)) throw new Error("Expected an approval list");
          expect(rows[0]).not.toHaveProperty("extensionId");
          expect(
            await invoke(Channels.NATIVE_APPROVALS_DECIDE_CHANNEL, valid, {
              id: orphan.value.id,
              approve: true,
            }),
          ).toMatchObject({ status: "invalid" });
          expect(runtime.approvals.list()).toContainEqual(orphan.value);
        },
        { runtime },
      );
      runtime.shutdown();
    }),
  );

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

describe("browser control IPC", () => {
  effectIt.effect("requires the exact root frame and a host acknowledgement", () =>
    withIpc(
      async (invoke) => {
        expect(await invoke(Channels.BROWSER_CONTROL_GET_CHANNEL, valid)).toEqual({
          status: "available",
          enabled: false,
          extensionStatus: "read-only",
        });
        await expect(
          invoke(
            Channels.BROWSER_CONTROL_SET_CHANNEL,
            { sender: { id: 44 }, senderFrame: iframe },
            true,
          ),
        ).rejects.toThrow();
        expect(await invoke(Channels.BROWSER_CONTROL_SET_CHANNEL, valid, true)).toEqual({
          status: "available",
          enabled: true,
          extensionStatus: "connected",
        });
        await expect(
          invoke(Channels.BROWSER_CONTROL_SET_CHANNEL, valid, { enabled: true, target: "forged" }),
        ).rejects.toThrow();
      },
      {
        runtime: makePairingRuntime(),
        browserSettings: {
          getState: async () => ({
            status: "available",
            enabled: false,
            extensionStatus: "read-only",
          }),
          setEnabled: async (enabled) => ({
            status: "available",
            enabled,
            extensionStatus: enabled ? "connected" : "read-only",
          }),
        },
      },
    ),
  );
  effectIt.effect("remains unavailable without provisioned owners", () =>
    withIpc(
      async (invoke) => {
        expect(await invoke(Channels.BROWSER_CONTROL_GET_CHANNEL, valid)).toEqual({
          status: "unavailable",
        });
        expect(await invoke(Channels.BROWSER_CONTROL_SET_CHANNEL, valid, true)).toEqual({
          status: "unavailable",
        });
      },
      { runtime: makePairingRuntime() },
    ),
  );
});

describe("scoped browser control IPC", () => {
  effectIt.effect("bounds opt-in to trusted root boolean payloads", () =>
    withIpc(
      async (invoke) => {
        expect(await invoke(Channels.SCOPED_BROWSER_CONTROL_GET_CHANNEL, valid)).toEqual({
          status: "available",
          enabled: false,
          extensionStatus: "read-only",
        });
        await expect(
          invoke(
            Channels.SCOPED_BROWSER_CONTROL_SET_CHANNEL,
            { sender: { id: 44 }, senderFrame: iframe },
            true,
          ),
        ).rejects.toThrow();
        await expect(
          invoke(Channels.SCOPED_BROWSER_CONTROL_SET_CHANNEL, valid, { enabled: true, tabId: 9 }),
        ).rejects.toThrow();
        expect(await invoke(Channels.SCOPED_BROWSER_CONTROL_SET_CHANNEL, valid, true)).toEqual({
          status: "available",
          enabled: true,
          extensionStatus: "connected",
        });
      },
      {
        runtime: makePairingRuntime(),
        scopedBrowserSettings: {
          getState: async () => ({
            status: "available",
            enabled: false,
            extensionStatus: "read-only",
          }),
          setEnabled: async (enabled) => ({
            status: "available",
            enabled,
            extensionStatus: enabled ? "connected" : "read-only",
          }),
        },
      },
    ),
  );
});
