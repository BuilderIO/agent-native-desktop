// @effect-diagnostics nodeBuiltinImport:off -- One bounded request per local Unix socket.
import { resolveDesktopAppControlAddress } from "@t3tools/shared/desktopAppControl";
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";

export type DesktopReply = { readonly status: string; readonly [key: string]: unknown };
export type Progress = (message: string) => void;
export type DesktopHandler = (
  request: unknown,
  signal: AbortSignal,
  progress: Progress,
) => Promise<DesktopReply>;

async function endpoint(root: string, create: boolean) {
  const userId = process.getuid?.();
  if (userId === undefined) throw new Error("Local Desktop IPC requires Unix.");
  const { directory, address } = resolveDesktopAppControlAddress({
    stateDir: NodePath.join(await NodeFSP.realpath(root), "external-mcp"),
    platform: "darwin",
    userId,
    // GUI applications and stdio clients can inherit different TMPDIRs.
    tempDir: "/tmp",
    joinPath: NodePath.join,
  });
  if (!directory) throw new Error("Local Desktop IPC requires Unix.");
  if (create) await NodeFSP.mkdir(directory, { recursive: true, mode: 0o700 });
  const dir = await NodeFSP.lstat(directory);
  if (!dir.isDirectory() || dir.uid !== userId || (dir.mode & 0o077) !== 0)
    throw new Error("Unsafe local Desktop IPC directory.");
  if (!create) {
    const socket = await NodeFSP.lstat(address);
    if (!socket.isSocket() || socket.uid !== userId || (socket.mode & 0o077) !== 0)
      throw new Error("Unsafe local Desktop socket.");
  }
  return address;
}

function readLines(socket: NodeNet.Socket, limit: number, accept: (value: unknown) => void) {
  socket.setEncoding("utf8");
  let buffer = "";
  socket.on("data", (chunk) => {
    buffer += chunk;
    if (Buffer.byteLength(buffer) > limit) return socket.destroy();
    let end;
    while ((end = buffer.indexOf("\n")) >= 0) {
      try {
        accept(JSON.parse(buffer.slice(0, end)));
      } catch {
        socket.destroy();
        return;
      }
      buffer = buffer.slice(end + 1);
    }
  });
}

export async function listenDesktop(root: string, handle: DesktopHandler) {
  await NodeFSP.mkdir(root, { recursive: true, mode: 0o700 });
  const address = await endpoint(root, true);
  const sockets = new Set<NodeNet.Socket>();
  const server = NodeNet.createServer((socket) => {
    sockets.add(socket);
    const controller = new AbortController();
    const send = (value: unknown) => {
      if (!socket.destroyed) socket.write(JSON.stringify(value) + "\n");
    };
    socket.setTimeout(5000, () => socket.destroy());
    socket.on("error", () => socket.destroy());
    socket.on("close", () => {
      controller.abort();
      sockets.delete(socket);
    });
    let dispatched = false;
    readLines(socket, 4096, (request) => {
      if (dispatched) return socket.destroy();
      dispatched = true;
      socket.setTimeout(180_000);
      void handle(request, controller.signal, (progress) => send({ progress }))
        .then(send, () => send({ status: "operation_failed" }))
        .finally(() => socket.end());
    });
  });
  server.maxConnections = 12;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(address, () => resolve());
  });
  const close = () => {
    for (const socket of sockets) socket.destroy();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  };
  try {
    await NodeFSP.chmod(address, 0o600);
  } catch (error) {
    await close();
    throw error;
  }
  return close;
}

export async function callDesktop(
  root: string,
  request: unknown,
  signal: AbortSignal,
  progress: Progress,
): Promise<DesktopReply> {
  const unavailable = { status: "desktop_unavailable" };
  const address = await endpoint(root, false).catch(() => undefined);
  if (!address || signal.aborted) return unavailable;
  return new Promise((resolve) => {
    const socket = NodeNet.createConnection({ path: address, signal });
    socket.setTimeout(185_000, () => socket.destroy());
    socket.on("error", () => socket.destroy());
    socket.on("close", () => resolve(unavailable));
    socket.on("connect", () => socket.write(JSON.stringify(request) + "\n"));
    readLines(socket, 128 * 1024, (value) => {
      if (!value || typeof value !== "object") return socket.destroy();
      if ("progress" in value && typeof value.progress === "string")
        return progress(value.progress);
      if ("status" in value && typeof value.status === "string") resolve(value as DesktopReply);
      socket.destroy();
    });
  });
}
