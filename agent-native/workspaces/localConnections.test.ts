import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeHttp from "node:http";
import { LocalConnections } from "./localConnections.ts";
import { WorkspaceService } from "./service.ts";
import { privateFileStorage } from "./host.ts";

NodeTest.test(
  "saved local connections use the W3 service and disappear on stop, including IPv6 and restart",
  async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "local-connection-"));
    await NodeFSP.mkdir(NodePath.join(root, ".agent-native"));
    let token = "first";
    const server = NodeHttp.createServer((req, res) => {
      if (req.headers.authorization !== `Bearer ${token}`) {
        res.writeHead(401).end();
        return;
      }
      const port = (server.address() as { port: number }).port;
      res.end(
        JSON.stringify({ apps: [{ id: "app", path: "/app", url: `http://[::1]:${port}/app` }] }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "::1", resolve));
    const file = NodePath.join(root, ".agent-native", "dev-gateway.json");
    const credential = () =>
      NodeFSP.writeFile(
        file,
        JSON.stringify({
          pid: process.pid,
          port: (server.address() as { port: number }).port,
          startedAt: "2026-11-01T12:00:00.000Z",
          token,
        }),
        { mode: 0o600 },
      );
    await credential();
    const locals = new LocalConnections(privateFileStorage(NodePath.join(root, "folders.json")));
    const service = await WorkspaceService.open(
      privateFileStorage(NodePath.join(root, "service.json")),
      locals,
      locals,
    );
    try {
      await locals.attach(service);
      NodeAssert.equal((await locals.add(root)).status, "ok");
      const connection = service.list()[0]!.connection;
      NodeAssert.match(connection.authority, /\[::1\]/);
      await service.refresh(connection);
      NodeAssert.equal(service.snapshot(connection).apps.length, 1);
      NodeAssert.match(service.snapshot(connection).apps[0]!.profileId!, /^anapp-local-/);
      await NodeFSP.unlink(file);
      await locals.retry();
      NodeAssert.equal(service.snapshot(connection).apps.length, 0);
      token = "rotated";
      await credential();
      await locals.retry();
      await service.refresh(connection);
      NodeAssert.equal(service.snapshot(connection).apps.length, 1);
      NodeAssert.equal(service.list().length, 1);
    } finally {
      service.dispose();
      locals.dispose();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  },
);

NodeTest.test("restoring saved folders never overwrites unvisited connections", async () => {
  const folders = ["/missing/local-one", "/missing/local-two"];
  let saves = 0;
  const locals = new LocalConnections({
    load: async () => JSON.stringify(folders),
    replace: async () => {
      saves++;
    },
  });
  const service = await WorkspaceService.open(
    { load: async () => null, replace: async () => {} },
    locals,
    locals,
  );
  try {
    await locals.attach(service);
    NodeAssert.equal(saves, 0);
  } finally {
    locals.dispose();
    service.dispose();
  }
});
