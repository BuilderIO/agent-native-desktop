import { test } from "node:test";
import * as assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as http from "node:http";
import { LocalWorkspace } from "./local.ts";

test("local connection authenticates, rejects unsafe apps and drops on credential removal", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "workspace-local-"));
  const metadata = path.join(root, ".agent-native");
  await fs.mkdir(metadata);
  let unsafe = false;
  const server = http.createServer((req, res) => {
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
  const file = path.join(metadata, "dev-gateway.json");
  const port = (server.address() as { port: number }).port;
  await fs.writeFile(
    file,
    JSON.stringify({
      port,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      token: "test-token",
    }),
    { mode: 0o600 },
  );
  const local = new LocalWorkspace(root);
  try {
    const connected = await local.refresh();
    assert.equal(connected.status, "ok");
    if (connected.status !== "ok") return;
    assert.equal(
      (await local.read(connected.connection, connected.identity, new AbortController().signal))
        .status,
      "ok",
    );
    unsafe = true;
    assert.equal(
      (await local.read(connected.connection, connected.identity, new AbortController().signal))
        .status,
      "unreadable",
    );
    await fs.unlink(file);
    assert.equal((await local.refresh()).status, "unavailable");
    assert.equal(local.current(connected.connection).status, "unavailable");
  } finally {
    local.dispose();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("rejects symlinks, non-private files, dead processes and revoked tokens", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "workspace-local-"));
  const dir = path.join(root, ".agent-native");
  await fs.mkdir(dir);
  const file = path.join(dir, "dev-gateway.json");
  const server = http.createServer((_req, res) => res.writeHead(401).end());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const credential = {
    port,
    pid: process.pid,
    startedAt: new Date().toISOString(),
    token: "test-token",
  };
  const local = new LocalWorkspace(root);
  try {
    await fs.writeFile(file, JSON.stringify(credential), { mode: 0o644 });
    assert.equal((await local.refresh()).status, "unavailable");
    await fs.chmod(file, 0o600);
    const current = await local.refresh();
    assert.equal(current.status, "ok");
    if (current.status !== "ok") return;
    assert.equal(
      (await local.read(current.connection, current.identity, new AbortController().signal)).status,
      "unauthenticated",
    );
    assert.equal((await local.refresh()).status, "unavailable");
    await fs.writeFile(file, JSON.stringify({ ...credential, pid: 2147483647, token: "rotated" }));
    assert.equal((await local.refresh()).status, "unavailable");
    await fs.unlink(file);
    const target = path.join(root, "target");
    await fs.writeFile(target, JSON.stringify(credential), { mode: 0o600 });
    await fs.symlink(target, file);
    assert.equal((await local.refresh()).status, "unavailable");
  } finally {
    local.dispose();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(root, { recursive: true, force: true });
  }
});
