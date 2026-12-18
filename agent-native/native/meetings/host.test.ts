import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import { CaptureHelperHost, sweepOrphanedCaptureHelpers } from "./host.ts";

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

// A capture that must survive a whole meeting cannot be ended by one line the host cannot read. The socket also
// carries the level stream, so a single unreadable frame used to destroy it, kill the helper and stop the recording
// mid-call (bars frozen, warning badge). Each line is independent JSON: report it and keep the stream.
const noisyServer = `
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
      if (request.method === 'noisy') {
        socket.write(JSON.stringify({jsonrpc:'2.0', method:'capture.audio.level', params:{source:'microphone', level:0.5}}) + '\\n');
        socket.write('this is not json\\n');
        socket.write(JSON.stringify({jsonrpc:'2.0', method:'capture.audio.level', params:{source:'microphone', level:0.75}}) + '\\n');
      }
      socket.write(JSON.stringify({jsonrpc:'2.0', id:request.id, result:{ready:true}}) + '\\n');
    }
  });
}).listen(process.argv[1]);
`;

NodeTest.test("one unreadable frame is reported and the capture keeps running", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "capture-noisy-"));
  let child: NodeChildProcess.ChildProcess | undefined;
  const levels: unknown[] = [];
  const rejected: unknown[] = [];
  const host = new CaptureHelperHost("unused", dir, {
    spawn: (socket) =>
      (child = NodeChildProcess.spawn(process.execPath, ["-e", noisyServer, socket])),
  });
  try {
    let bothArrived: () => void = () => {};
    const both = new Promise<void>((resolve) => {
      bothArrived = resolve;
    });
    host.on("capture.audio.level", (params) => {
      levels.push(params);
      if (levels.length >= 2) bothArrived();
    });
    host.on("protocol-error", (report) => rejected.push(report));
    await host.request("health.ping", {});
    await host.request("noisy", {});
    // The milestone is the second level frame itself, not a clock: the bad line sits between the two, so
    // reaching the second proves the stream survived it.
    await both;
    NodeAssert.deepEqual(
      levels.map((level) => (level as { level: number }).level),
      [0.5, 0.75],
      "the frame after the unreadable one still arrives",
    );
    NodeAssert.equal(rejected.length, 1, "and the unreadable frame is reported once");
    NodeAssert.match(JSON.stringify(rejected[0]), /not JSON/);
    NodeAssert.equal(child?.exitCode, null, "the helper is not killed");
    NodeAssert.equal(child?.signalCode, null);
    // The host still answers, i.e. the socket was not torn down.
    await host.request("health.ping", {});
  } finally {
    await host.stop().catch(() => {});
    child?.kill("SIGKILL");
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});

NodeTest.test("startup sweep stops adopted helpers and leaves owned ones running", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "capture-orphans-"));
  const helper = NodePath.join(dir, "agent-native-capture-helper");
  await NodeFSP.symlink("/bin/sleep", helper);
  const owned = NodeChildProcess.spawn(helper, ["30"], { stdio: "ignore" });
  const ownedPid = owned.pid ?? -1;
  const orphan = Number(
    NodeChildProcess.execFileSync("/bin/sh", ["-c", `"$0" 30 >/dev/null 2>&1 & echo $!`, helper], {
      encoding: "utf8",
    }).trim(),
  );
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  let swept = false;
  try {
    NodeAssert.ok(alive(orphan));
    const stopped = sweepOrphanedCaptureHelpers();
    swept = stopped.includes(orphan);
    NodeAssert.ok(swept);
    NodeAssert.ok(!stopped.includes(ownedPid));
    NodeAssert.ok(alive(ownedPid));
  } finally {
    owned.kill("SIGKILL");
    if (!swept && alive(orphan)) process.kill(orphan, "SIGKILL");
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});
