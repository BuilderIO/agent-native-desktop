// @effect-diagnostics nodeBuiltinImport:off -- Real filesystem events exercise the Electron session adapter without opening a browser.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, vi } from "vite-plus/test";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { AppPresentation } from "./presentation.ts";
import {
  DESKTOP_WORKSPACES,
  resolveWorkspaceApps,
  DESKTOP_ORIGIN_ALLOWLIST,
} from "@agent-native/shell/appProfile";
import type { AppCustomizationStatus, EnvironmentId } from "@t3tools/contracts";

vi.mock("electron", () => ({
  app: { on() {}, removeListener() {} },
  webContents: { getAllWebContents: () => [] },
}));
const entry = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries.find(
  (entry) => entry.catalogId === "mail-2",
);
if (!entry) throw new Error("Mail catalog entry missing");
const profileId = entry.profileId;
const environmentId = "local" as EnvironmentId;
const scope = JSON.stringify([environmentId, profileId]);
const document = () =>
  new Request("https://beta.mail-2.agent-native.com/home", {
    headers: { "sec-fetch-dest": "document" },
  });

describe("local app presentation", () => {
  it.effect(
    "switches the existing session, restores selection, and follows a new build without a server",
    () =>
      Effect.promise(async () => {
        const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "app-presentation-"));
        const handlers = new Map<string, (request: Request) => Promise<Response>>();
        let installed: (() => void) | undefined;
        const session = {
          protocol: {
            isProtocolHandled: async (_scheme: string) => true,
            handle: (scheme: string, handler: (request: Request) => Promise<Response>) => {
              handlers.set(scheme, handler);
              installed?.();
            },
            unhandle: (scheme: string) => {
              if (!handlers.delete(scheme)) throw new Error("Failed to unhandle protocol");
            },
          },
          fetch: async (
            _request: Request | string,
            options: { bypassCustomProtocolHandlers?: boolean },
          ) => {
            expect(options.bypassCustomProtocolHandlers).toBe(true);
            return new Response(JSON.stringify({ gitSha: null }), {
              headers: { "content-type": "application/json" },
            });
          },
        } as unknown as Electron.Session;
        const render = async () => {
          const handler = handlers.get("https");
          if (!handler) throw new Error("Custom presentation not installed");
          return (await handler(document())).text();
        };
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
          await owner.restore(scope, session);
          expect(handlers.size).toBe(0);
          await owner.execute({ environmentId, profileId, operation: "mine" });
          expect(await render()).toBe("first client");
          await owner.execute({ environmentId, profileId, operation: "original" });
          expect(handlers.size).toBe(0);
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
