// @effect-diagnostics nodeBuiltinImport:off -- Only the managed runtime is removable. The profile holds the person's sessions and connections.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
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
  readonly activeFrontendDist?: () => Promise<OpenCodeFrontendEdition | undefined>;
}

// The page keeps drafts and review progress under its origin, port included. The origin stays
// the same across launches, so the port is chosen once and kept with the profile. Below the
// range the system hands to outgoing connections, so nothing else takes it while the app is closed.
const PORT_FILE = "gateway-port";
const PORT_MIN = 20_000;
const PORT_SPAN = 25_000;

async function savedPort(root: string) {
  const port = Number(
    await NodeFSP.readFile(NodePath.join(root, PORT_FILE), "utf8").catch(() => ""),
  );
  return Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : undefined;
}

async function savePort(root: string, port: number) {
  const file = NodePath.join(root, PORT_FILE);
  const temp = `${file}.${NodeCrypto.randomUUID()}.tmp`;
  await NodeFSP.writeFile(temp, String(port), { mode: 0o600 });
  await NodeFSP.rename(temp, file);
}

const inUse = (error: unknown) =>
  (error as NodeJS.ErrnoException | undefined)?.code === "EADDRINUSE";

// The persistent browser storage only ever loads an origin this process has just bound.
// A port someone else holds is skipped, never loaded, and the profile moves to a fresh one.
async function bindGateway(root: string, options: Omit<OpenCodeGatewayOptions, "port">) {
  let port = await savedPort(root);
  for (let attempt = 0; ; attempt++) {
    port ??= PORT_MIN + NodeCrypto.randomInt(PORT_SPAN);
    try {
      const gateway = await startOpenCodeGateway({ ...options, port });
      if (port !== (await savedPort(root))) await savePort(root, port);
      return gateway;
    } catch (error) {
      if (!inUse(error) || attempt >= 20) throw error;
      port = undefined;
    }
  }
}

export function createOpenCode(root: string, options?: CreateOpenCodeOptions) {
  return createAppTab({
    id: "opencode",
    start: async (signal) => {
      const server = await startOpenCodeServer(root, signal);
      try {
        const edition = await options?.activeFrontendDist?.().catch(() => undefined);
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
          if (!edition) throw error;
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
          version: edition?.version ?? server.version,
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
