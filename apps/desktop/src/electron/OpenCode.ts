// @effect-diagnostics nodeBuiltinImport:off -- Only the managed runtime is removable. The profile holds the person's sessions and connections.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { createAppTab } from "./AppTab.ts";
import { startOpenCodeGateway } from "./OpenCodeGateway.ts";
import { startOpenCodeServer } from "./OpenCodeRuntime.ts";

export interface OpenCodeFrontendEdition {
  readonly dir: string;
  readonly id: string;
  readonly preview: boolean;
  readonly version?: string;
}

export interface CreateOpenCodeOptions {
  readonly activeFrontendDist?: () => Promise<OpenCodeFrontendEdition | undefined>;
}

export function createOpenCode(root: string, options?: CreateOpenCodeOptions) {
  return createAppTab({
    id: "opencode",
    start: async (signal) => {
      const server = await startOpenCodeServer(root, signal);
      try {
        const edition = await options?.activeFrontendDist?.().catch(() => undefined);
        signal.throwIfAborted();
        const gateway = await startOpenCodeGateway({
          upstream: server.origin,
          password: server.password,
          ...(edition ? { dist: edition.dir } : {}),
        }).catch((error) => {
          // A damaged edition falls back to the stock app. Anything else is a real failure.
          if (!edition) throw error;
          return startOpenCodeGateway({ upstream: server.origin, password: server.password });
        });
        if (signal.aborted) {
          await gateway.close();
          signal.throwIfAborted();
        }
        return {
          origin: gateway.origin,
          url: gateway.url,
          version: edition?.version ?? server.version,
          exited: server.exited,
          stop: async () => {
            await Promise.allSettled([gateway.close(), server.stop()]);
          },
        };
      } catch (error) {
        await server.stop();
        throw error;
      }
    },
    remove: () => NodeFSP.rm(NodePath.join(root, "runtime"), { recursive: true, force: true }),
  });
}
