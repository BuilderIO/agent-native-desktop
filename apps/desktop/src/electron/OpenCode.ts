// oxlint-disable effecttsgo/node-builtin-import -- Only the managed runtime is removable. The profile holds the person's sessions and connections.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { bindAppGateway } from "./AppGateway.ts";
import { createAppTab } from "./AppTab.ts";
import {
  OPEN_CODE_TOKEN_HEADER,
  startOpenCodeGateway,
  type OpenCodeGatewayOptions,
} from "./OpenCodeGateway.ts";
import { startOpenCodeServer } from "./OpenCodeRuntime.ts";

export interface OpenCodeFrontendEdition {
  readonly dir: string;
  readonly id: string;
  readonly preview: boolean;
  readonly version?: string;
}

export interface CreateOpenCodeOptions {
  readonly onFallback?: () => void;
  readonly activeFrontendDist?: () => Promise<OpenCodeFrontendEdition | undefined>;
}

function bindGateway(root: string, options: Omit<OpenCodeGatewayOptions, "port">) {
  return bindAppGateway(root, (port) => startOpenCodeGateway({ ...options, port }));
}

export function createOpenCode(root: string, options?: CreateOpenCodeOptions) {
  return createAppTab({
    id: "opencode",
    start: async (signal) => {
      const server = await startOpenCodeServer(root, signal);
      try {
        const edition = await options?.activeFrontendDist?.();
        let version = edition?.version ?? server.version;
        signal.throwIfAborted();
        const token = NodeCrypto.randomBytes(32).toString("base64url");
        // The browser store needs its folder to exist.
        const storage = NodePath.join(root, "web");
        await NodeFSP.mkdir(storage, { recursive: true, mode: 0o700 });
        const gateway = await bindGateway(root, {
          upstream: server.origin,
          password: server.password,
          token,
          ...(edition ? { dist: edition.dir } : {}),
        }).catch((error) => {
          // A damaged edition falls back to the stock app. Anything else is a real failure.
          if (!edition || edition.preview) throw error;
          options?.onFallback?.();
          version = server.version;
          return bindGateway(root, {
            upstream: server.origin,
            password: server.password,
            token,
          });
        });
        if (signal.aborted) {
          await gateway.close();
          signal.throwIfAborted();
        }
        return {
          origin: gateway.origin,
          url: gateway.url,
          version,
          exited: server.exited,
          guest: {
            storage,
            headers: { [OPEN_CODE_TOKEN_HEADER]: token },
          },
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
