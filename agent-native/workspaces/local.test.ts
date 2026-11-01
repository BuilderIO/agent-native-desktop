import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeHttp from "node:http";
import { LocalWorkspace } from "./local.ts";

NodeTest.test(
  "local connection authenticates, rejects unsafe apps and drops on credential removal",
  async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "workspace-local-"));
    const metadata = NodePath.join(root, ".agent-native");
    await NodeFSP.mkdir(metadata);
    let unsafe = false;
    const server = NodeHttp.createServer((req, res) => {
      if (req.headers.authorization !== "Bearer test-token") {
        res.writeHead(401).end();
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          apps: [
            {
              id: "one",
              path: "/one",
              url: unsafe
                ? "https://example.test/one"
                : `http://127.0.0.1:${(server.address() as { port: number }).port}/one`,
            },
          ],
        }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const file = NodePath.join(metadata, "dev-gateway.json");
    const port = (server.address() as { port: number }).port;
    await NodeFSP.writeFile(
      file,
      JSON.stringify({
        port,
        pid: process.pid,
        startedAt: "2026-11-01T12:00:00.000Z",
        token: "test-token",
      }),
      { mode: 0o600 },
    );
    const local = new LocalWorkspace(root);
    try {
      const connected = await local.refresh();
      NodeAssert.equal(connected.status, "ok");
      if (connected.status !== "ok") return;
      NodeAssert.equal(
        (await local.read(connected.connection, connected.identity, new AbortController().signal))
          .status,
        "ok",
      );
      unsafe = true;
      NodeAssert.equal(
        (await local.read(connected.connection, connected.identity, new AbortController().signal))
          .status,
        "unreadable",
      );
      await NodeFSP.unlink(file);
      NodeAssert.equal((await local.refresh()).status, "unavailable");
      NodeAssert.equal(local.current(connected.connection).status, "unavailable");
    } finally {
      local.dispose();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "rejects symlinks, non-private files, dead processes and revoked tokens",
  async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "workspace-local-"));
    const dir = NodePath.join(root, ".agent-native");
    await NodeFSP.mkdir(dir);
    const file = NodePath.join(dir, "dev-gateway.json");
    const server = NodeHttp.createServer((_req, res) => res.writeHead(401).end());
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const credential = {
      port,
      pid: process.pid,
      startedAt: "2026-11-01T12:00:00.000Z",
      token: "test-token",
    };
    const local = new LocalWorkspace(root);
    try {
      await NodeFSP.writeFile(file, JSON.stringify(credential), { mode: 0o644 });
      NodeAssert.equal((await local.refresh()).status, "unavailable");
      await NodeFSP.chmod(file, 0o600);
      const current = await local.refresh();
      NodeAssert.equal(current.status, "ok");
      if (current.status !== "ok") return;
      NodeAssert.equal(
        (await local.read(current.connection, current.identity, new AbortController().signal))
          .status,
        "unauthenticated",
      );
      NodeAssert.equal((await local.refresh()).status, "unavailable");
      await NodeFSP.writeFile(
        file,
        JSON.stringify({ ...credential, pid: 2147483647, token: "rotated" }),
      );
      NodeAssert.equal((await local.refresh()).status, "unavailable");
      await NodeFSP.unlink(file);
      const target = NodePath.join(root, "target");
      await NodeFSP.writeFile(target, JSON.stringify(credential), { mode: 0o600 });
      await NodeFSP.symlink(target, file);
      NodeAssert.equal((await local.refresh()).status, "unavailable");
    } finally {
      local.dispose();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  },
);
