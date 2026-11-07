import * as Effect from "effect/Effect";
import { it as effectIt } from "@effect/vitest";
import { describe, expect, vi } from "vite-plus/test";
import { WorkspaceService } from "@agent-native/workspaces/service";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import { installAgentNativeRuntime } from "./agentNativeRuntime.ts";

vi.mock("electron", () => ({
  app: { on() {}, removeListener() {} },
  webContents: { getAllWebContents: () => [] },
}));

const frame = {} as Electron.WebFrameMain;
const iframe = {} as Electron.WebFrameMain;
const connection = {
  authority: "https://workspace.example",
  workspaceId: "w1",
  kind: "hosted" as const,
};
const identity = {
  authority: connection.authority,
  workspaceId: "w1",
  principalId: "p1",
  epoch: "e1",
  revocation: "r1",
};

describe("workspace IPC integration", () => {
  effectIt.effect(
    "uses the real workspace service, validates callers, and unregisters subscriptions on scope close",
    () =>
      Effect.gen(function* () {
        let persisted: string | null = JSON.stringify({
          version: 1,
          metadata: [{ connection, label: "Workspace" }],
          selections: {},
        });
        let notifyIdentity!: () => void;
        let unsubscribed = 0;
        const listeners = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
        const removed: string[] = [];
        const messages: string[] = [];
        let destroyed = false;
        const window = {
          isDestroyed: () => destroyed,
          webContents: {
            id: 87,
            mainFrame: frame,
            isDestroyed: () => false,
            send: (channel: string) => messages.push(channel),
          },
        } as unknown as Electron.BrowserWindow;
        const service = yield* Effect.promise(() =>
          WorkspaceService.open(
            {
              load: async () => persisted,
              replace: async (value) => {
                persisted = value;
              },
            },
            {
              current: () => ({ status: "ok" as const, value: identity }),
              subscribe: (listener) => {
                notifyIdentity = listener;
                return () => {
                  unsubscribed++;
                };
              },
            },
            {
              read: async () => ({
                status: "ok" as const,
                value: {
                  apps: [
                    { id: "app-a", path: "/a", url: "https://workspace.example/a" },
                    { id: "app-b", path: "/b", url: "https://workspace.example/b" },
                  ],
                },
              }),
            },
          ),
        );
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
        const env = {
          path: { join: (...parts: string[]) => parts.join("/") },
          stateDir: "/not-used",
          resourcesPath: "/not-used",
        } as DesktopEnvironment.DesktopEnvironment["Service"];
        const invoke = (channel: string, event: DesktopIpc.DesktopIpcInvokeEvent, raw?: unknown) =>
          listeners.get(channel)!(event, raw);
        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* installAgentNativeRuntime({ workspaces: service }).pipe(
              Effect.provideService(DesktopIpc.DesktopIpc, ipc),
              Effect.provideService(DesktopEnvironment.DesktopEnvironment, env),
              Effect.provideService(ElectronWindow.ElectronWindow, {
                main: Effect.succeedSome(window),
              } as ElectronWindow.ElectronWindow["Service"]),
            );
            yield* Effect.promise(async () => {
              const event = { sender: { id: 87 }, senderFrame: frame };
              expect(await invoke("desktop:workspace-list", event, undefined)).toEqual([
                { connection, label: "Workspace" },
              ]);
              expect(await invoke("desktop:workspace-snapshot", event, connection)).toMatchObject({
                status: "ok",
                apps: [{ id: "app-a" }, { id: "app-b" }],
                selected: null,
              });
              expect(
                await invoke("desktop:workspace-select", event, { connection, appId: "app-b" }),
              ).toEqual({ status: "ok", value: undefined });
              expect(persisted).not.toBeNull();
              expect(
                await invoke("desktop:workspace-select", event, { connection, appId: "missing" }),
              ).toEqual({ status: "unavailable" });
              await expect(
                invoke("desktop:workspace-snapshot", event, { ...connection, workspaceId: 3 }),
              ).rejects.toThrow();
              for (const spoof of [
                { sender: { id: 87 } },
                { sender: { id: 88 }, senderFrame: frame },
                { sender: { id: 87 }, senderFrame: iframe },
              ])
                await expect(invoke("desktop:workspace-list", spoof, undefined)).rejects.toThrow();
              for (const spoof of [
                { sender: { id: 88 }, senderFrame: frame },
                { sender: { id: 87 }, senderFrame: iframe },
              ])
                await expect(
                  invoke("desktop:app-presentation", spoof, {
                    environmentId: "local",
                    profileId: "app",
                    operation: "mine",
                  }),
                ).rejects.toThrow();
              notifyIdentity();
              expect(messages).toContain("desktop:workspace-changed");
              destroyed = true;
              await expect(invoke("desktop:workspace-list", event, undefined)).rejects.toThrow();
            });
          }),
        );
        expect(unsubscribed).toBe(1);
        expect(removed).toContain("desktop:workspace-list");
        expect(removed).toContain("desktop:workspace-snapshot");
        expect(removed).toContain("desktop:workspace-select");
        expect(persisted).toContain("app-b");
        service.dispose();
      }),
  );
});
