// oxlint-disable effecttsgo/node-builtin-import -- Persist the bound loopback origin beside each app’s private browser profile.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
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
export async function bindAppGateway<T extends { close(): Promise<void> }>(
  root: string,
  start: (port: number) => Promise<T>,
) {
  let port = await savedPort(root);
  for (let attempt = 0; ; attempt++) {
    port ??= PORT_MIN + NodeCrypto.randomInt(PORT_SPAN);
    try {
      const gateway = await start(port);
      try {
        if (port !== (await savedPort(root))) await savePort(root, port);
      } catch (error) {
        await gateway.close();
        throw error;
      }
      return gateway;
    } catch (error) {
      if (!inUse(error) || attempt >= 20) throw error;
      port = undefined;
    }
  }
}
