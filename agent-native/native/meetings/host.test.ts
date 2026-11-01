import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import { CaptureHelperHost } from "./host.ts";

const server = `
const net = require('node:net');
process.on('SIGTERM', () => {});
net.createServer(socket => {
  let data = '';
  socket.on('data', chunk => {
    data += chunk;
    let end;
    while ((end = data.indexOf('\\n')) >= 0) {
      const request = JSON.parse(data.slice(0, end));
      data = data.slice(end + 1);
      socket.write(JSON.stringify({jsonrpc:'2.0', id:request.id, result:{ready:true}}) + '\\n');
    }
  });
}).listen(process.argv[1]);
`;

NodeTest.test("stop escalates to SIGKILL for a helper that ignores SIGTERM", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "capture-shutdown-"));
  let child: NodeChildProcess.ChildProcess | undefined;
  const host = new CaptureHelperHost("unused", dir, {
    shutdownTimeoutMs: 100,
    spawn: (socket) => (child = NodeChildProcess.spawn(process.execPath, ["-e", server, socket])),
  });
  try {
    await host.request("health.ping", {});
    await host.stop();
    NodeAssert.equal(child?.signalCode, "SIGKILL");
    NodeAssert.deepEqual(await NodeFSP.readdir(dir), []);
  } finally {
    child?.kill("SIGKILL");
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});

NodeTest.test("unconfirmed exit rejects and preserves recording and socket directory", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "capture-unconfirmed-"));
  const recording = NodePath.join(dir, "recording.wav");
  await NodeFSP.writeFile(recording, "fixture");
  let child: NodeChildProcess.ChildProcess | undefined;
  let socketDirectory = "";
  let kill: NodeChildProcess.ChildProcess["kill"] | undefined;
  const host = new CaptureHelperHost("unused", dir, {
    shutdownTimeoutMs: 50,
    spawn: (socket) => {
      socketDirectory = NodePath.dirname(socket);
      return (child = NodeChildProcess.spawn(process.execPath, ["-e", server, socket]));
    },
  });
  try {
    await host.request("health.ping", {});
    NodeAssert.ok(child);
    kill = child.kill.bind(child);
    child.kill = () => true;
    await NodeAssert.rejects(host.stop(), /exit after SIGKILL/);
    NodeAssert.equal(await NodeFSP.readFile(recording, "utf8"), "fixture");
    NodeAssert.ok((await NodeFSP.stat(socketDirectory)).isDirectory());
  } finally {
    if (child && kill) {
      kill("SIGKILL");
      await new Promise<void>((resolve) => child!.once("exit", () => resolve()));
    }
    await NodeFSP.rm(dir, { recursive: true, force: true });
    if (socketDirectory) await NodeFSP.rm(socketDirectory, { recursive: true, force: true });
  }
});

NodeTest.test("long desktop profile paths still use a short private socket", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "capture-long-"));
  const profile = NodePath.join(root, "profile-" + "x".repeat(140));
  let socketPath = "";
  const host = new CaptureHelperHost("unused", profile, {
    shutdownTimeoutMs: 50,
    spawn(socket) {
      socketPath = socket;
      return NodeChildProcess.spawn(process.execPath, ["-e", server, socket], { stdio: "ignore" });
    },
  });
  try {
    await host.request("health.ping", {});
    NodeAssert.ok(Buffer.byteLength(socketPath) < 104);
    const mode = (await NodeFSP.stat(NodePath.dirname(socketPath))).mode & 0o777;
    NodeAssert.equal(mode, 0o700);
  } finally {
    await host.stop();
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});
