import * as NodeNet from "node:net";
import type * as NodeStream from "node:stream";
import { connectBridge } from "../host/transport.ts";
import { createNativeRelay } from "./relay.ts";
import type { Installation } from "../protocol/native-auth.ts";

/** Dependencies originate from the desktop-owned installer and runtime, never extension messages. */
export async function runRelayBootstrap(options: {
  suppliedOrigin?: string;
  verifiedExtensionId: string;
  verifyHostOwnership(origin: string): Promise<boolean>;
  /** Supplies a host-owned endpoint and 32-byte secret after selecting the verified run. */
  selectVerifiedEndpoint(origin: string): Promise<{ port: number; secret: Buffer } | null>;
  installation: Installation;
  input: NodeStream.Readable;
  output: NodeStream.Writable;
}): Promise<"closed" | "unavailable"> {
  const id = options.verifiedExtensionId;
  if (!/^[a-p]{32}$/.test(id)) return "unavailable";
  const origin = `chrome-extension://${id}/`;
  if (options.suppliedOrigin !== origin && options.suppliedOrigin !== origin.slice(0, -1))
    return "unavailable";
  if (!(await options.verifyHostOwnership(origin))) return "unavailable";
  const endpoint = await options.selectVerifiedEndpoint(origin);
  if (
    !endpoint ||
    !Number.isInteger(endpoint.port) ||
    endpoint.port < 1 ||
    endpoint.port > 65535 ||
    endpoint.secret.length !== 32
  )
    return "unavailable";
  const relay = await createNativeRelay(options.input, options.output, options.installation);
  const socket = NodeNet.connect(endpoint.port, "127.0.0.1");
  const done = new Promise<void>((resolve) => {
    void relay.terminated().then(() => {
      socket.destroy();
      resolve();
    });
    socket.once("close", resolve);
    options.input.once("close", () => {
      socket.destroy();
      resolve();
    });
    options.input.once("end", () => {
      socket.destroy();
      resolve();
    });
    options.input.once("error", () => {
      socket.destroy();
      resolve();
    });
  });
  try {
    await connectBridge(socket, origin, endpoint.secret, relay.bridge);
    await done;
    return "closed";
  } catch {
    return "unavailable";
  } finally {
    socket.destroy();
    await relay.bridge.revoke();
    relay.close();
  }
}
