// @effect-diagnostics nodeBuiltinImport:off -- Real filesystem events exercise the Electron session adapter without opening a browser.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, vi } from "vite-plus/test";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { AppPresentation } from "./presentation.ts";
import { app, webContents } from "electron";
import * as NodeEvents from "node:events";
import {
  DESKTOP_WORKSPACES,
  resolveWorkspaceApps,
  DESKTOP_ORIGIN_ALLOWLIST,
} from "@agent-native/shell/appProfile";
import type { AppCustomizationStatus, EnvironmentId } from "@t3tools/contracts";

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return { app: new EventEmitter(), webContents: { getAllWebContents: () => [] } };
});
const entry = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries.find(
  (entry) => entry.catalogId === "mail-2",
);
if (!entry) throw new Error("Mail catalog entry missing");
const profileId = entry.profileId;
const environmentId = "local" as EnvironmentId;
const scope = JSON.stringify([environmentId, profileId]);

describe("local app presentation", () => {
  it.effect(
    "switches the existing session, restores selection, and follows a new build without a server",
    () =>
      Effect.promise(async () => {
        const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "app-presentation-"));
        const listeners = new Set<(event: unknown, method: string, params: unknown) => void>();
        let installed: (() => void) | undefined;
        let completed: ((value: string) => void) | undefined;
        const commands: string[] = [];
        const debuggerSession = {
          isAttached: () => true,
          on: (
            _event: string,
            listener: (event: unknown, method: string, params: unknown) => void,
          ) => {
            listeners.add(listener);
          },
          off: (
            _event: string,
            listener: (event: unknown, method: string, params: unknown) => void,
          ) => {
            listeners.delete(listener);
          },
          sendCommand: async (method: string, params?: Record<string, unknown>) => {
            commands.push(method);
            if (method === "Fetch.enable") installed?.();
            if (method === "Fetch.fulfillRequest" && typeof params?.body === "string")
              completed?.(Buffer.from(params.body, "base64").toString());
            if (method === "Fetch.continueRequest") completed?.("native network");
            return {};
          },
        };
        const session = {
          fetch: async () =>
            new Response(JSON.stringify({ gitSha: null }), {
              headers: { "content-type": "application/json" },
            }),
        } as unknown as Electron.Session;
        let rejectProbe: ((error: Error) => void) | undefined;
        const probe = new Promise<boolean>((_resolve, reject) => {
          rejectProbe = reject;
        });
        const events = new NodeEvents.EventEmitter();
        const guest = Object.assign(events, {
          session,
          debugger: debuggerSession,
          isDestroyed: () => false,
          getType: () => "webview",
          getURL: () => "https://beta.mail-2.agent-native.com/home",
          reload() {},
          executeJavaScript: () => probe,
        }) as unknown as Electron.WebContents;
        using _guests = vi.spyOn(webContents, "getAllWebContents").mockReturnValue([]);
        const render = (url = "https://beta.mail-2.agent-native.com/home") =>
          new Promise<string>((resolve) => {
            completed = resolve;
            for (const listener of listeners)
              listener({}, "Fetch.requestPaused", {
                requestId: "fixture-request",
                resourceType: "Document",
                request: { url, method: "GET", headers: { "sec-fetch-dest": "document" } },
              });
          });
        const errors: unknown[] = [];
        let owner = new AppPresentation(
          root,
          (error) => errors.push(error),
          () => {},
        );
        try {
          await NodeFSP.writeFile(NodePath.join(root, "environment-id"), environmentId);
          const directory = NodePath.join(root, "app-customizations", "mail-2");
          const first = NodePath.join(directory, "builds", "first");
          const second = NodePath.join(directory, "builds", "second");
          for (const [build, text] of [
            [first, "first client"],
            [second, "second client"],
          ] as const) {
            await NodeFSP.mkdir(build, { recursive: true });
            await NodeFSP.writeFile(NodePath.join(build, "index.html"), text);
          }
          const state: AppCustomizationStatus = {
            appId: "mail-2",
            phase: "ready",
            workspaceRoot: null,
            sourceRoot: null,
            projectId: null,
            baselineSha: "a".repeat(40),
            artifactPath: first,
            previousArtifactPath: null,
            error: null,
          };
          const write = async (state: AppCustomizationStatus) => {
            await NodeFSP.writeFile(NodePath.join(directory, "state.tmp"), JSON.stringify(state));
            await NodeFSP.rename(
              NodePath.join(directory, "state.tmp"),
              NodePath.join(directory, "state.json"),
            );
          };
          await write(state);
          app.emit("web-contents-created", {}, guest);
          await owner.restore(scope, session);
          expect(listeners.size).toBe(0);
          await owner.execute({ environmentId, profileId, operation: "mine" });
          _guests.mockReturnValue([guest]);
          await Promise.all([owner.attachGuest(guest), owner.attachGuest(guest)]);
          expect(listeners.size).toBe(1);
          expect(await render()).toBe("first client");
          expect(await render("https://beta.mail-2.agent-native.com/sign-in")).toBe(
            "native network",
          );
          const disabled = commands.filter((command) => command === "Fetch.disable").length;
          guest.emit("did-finish-load");
          guest.emit("did-start-navigation");
          rejectProbe?.(new Error("navigation replaced the old document"));
          await probe.catch(() => undefined);
          expect(commands.filter((command) => command === "Fetch.disable")).toHaveLength(disabled);
          await owner.execute({ environmentId, profileId, operation: "original" });
          expect(listeners.size).toBe(0);
          await owner.execute({ environmentId, profileId, operation: "mine" });
          owner.close();
          owner = new AppPresentation(
            root,
            (error) => errors.push(error),
            () => {},
          );
          await owner.restore(scope, session);
          expect(await owner.status(scope)).toEqual({ mode: "mine", error: null });
          expect(await render()).toBe("first client");
          const changed = new Promise<void>((resolve) => {
            installed = resolve;
          });
          await write({ ...state, artifactPath: second, previousArtifactPath: first });
          await changed;
          installed = undefined;
          expect(await render()).toBe("second client");
          await expect(
            owner.execute({
              environmentId: "remote" as EnvironmentId,
              profileId,
              operation: "mine",
            }),
          ).rejects.toThrow("local environment");
          expect(errors).toEqual([]);
        } finally {
          owner.close();
          await NodeFSP.rm(root, { recursive: true, force: true });
        }
      }),
  );
});
