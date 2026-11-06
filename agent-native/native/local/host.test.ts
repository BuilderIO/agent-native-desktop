import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeHttp from "node:http";
import { LocalNativeHost, localAudioDeclarations } from "./host.ts";
import { localAudioInput } from "./client.ts";
import { parseAudioInputState, type AudioInputState } from "../audio/owner.ts";

NodeTest.test("local native manifests cannot request unreviewed or malformed capabilities", () => {
  NodeAssert.deepEqual(
    localAudioDeclarations(
      { apps: [{ id: "mic", native: { uses: ["audio.input@1"] } }] },
      "/private",
    ),
    [{ folder: "/private", appId: "mic", name: "mic" }],
  );
  NodeAssert.throws(
    () =>
      localAudioDeclarations(
        { apps: [{ id: "mic", native: { uses: ["capture.audio@1"] } }] },
        "/private",
      ),
    /not supported/,
  );
  NodeAssert.throws(
    () =>
      localAudioDeclarations(
        { apps: [{ id: "mic", native: { uses: ["arbitrary.exec"] } }] },
        "/private",
      ),
    /Invalid native manifest/,
  );
  NodeAssert.throws(
    () => parseAudioInputState({ enabled: true, locked: true }),
    /Invalid native audio status/,
  );
});

NodeTest.test(
  "private local app grants support agent and UI actions, persist, revoke, and fail closed on declaration changes",
  async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "mic-app-"));
    const stateDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "mic-state-"));
    await NodeFSP.mkdir(NodePath.join(root, ".agent-native"), { mode: 0o700 });
    let declared = true;
    let enabled = false;
    let approvals = 0;
    const snapshot = (): AudioInputState => ({
      enabled,
      locked: enabled,
      inputId: 1,
      input: "Built-in mic",
      devices: [{ id: 1, name: "Built-in mic", builtIn: true }],
      error: null,
    });
    const audio = {
      async request(_action: string, value?: boolean) {
        if (value !== undefined) enabled = value;
        return snapshot();
      },
      async close() {},
    };
    const server = NodeHttp.createServer((req, res) => {
      if (req.headers.authorization !== "Bearer fixture-token") {
        res.writeHead(401).end();
        return;
      }
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          apps: [
            {
              id: "mic",
              path: "/mic",
              url: `http://127.0.0.1:${port}/mic`,
              name: "Personal mic",
              ...(declared ? { native: { uses: ["audio.input@1"] } } : {}),
            },
          ],
        }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing fixture port");
    const port = address.port;
    await NodeFSP.writeFile(
      NodePath.join(root, ".agent-native/dev-gateway.json"),
      JSON.stringify({
        port,
        pid: process.pid,
        startedAt: "2026-11-04T12:00:00.000Z",
        token: "fixture-token",
      }),
      { mode: 0o600 },
    );
    let host = new LocalNativeHost({
      stateDir,
      executable: "/unused",
      approve: async () => {
        approvals++;
        return true;
      },
      onState() {},
      audio,
    });
    try {
      await host.start();
      await host.attach(root);
      await NodeAssert.rejects(localAudioInput(root, "mic", "status"), /ENOENT/);
      await host.attach(root, true);
      NodeAssert.equal(approvals, 1);
      const firstBridge = await NodeFSP.readFile(
        NodePath.join(root, ".agent-native/native-bridge.json"),
        "utf8",
      );
      await host.attach(root);
      NodeAssert.equal(
        await NodeFSP.readFile(NodePath.join(root, ".agent-native/native-bridge.json"), "utf8"),
        firstBridge,
      );
      NodeAssert.equal(
        (await NodeFSP.stat(NodePath.join(root, ".agent-native/native-bridge.json"))).mode & 0o777,
        0o600,
      );
      await NodeAssert.rejects(localAudioInput(root, "other-app", "set-enabled", true), /denied/);
      NodeAssert.equal((await localAudioInput(root, "mic", "set-enabled", true)).locked, true);
      await host.toggle();
      NodeAssert.equal((await localAudioInput(root, "mic", "status")).enabled, false);
      await localAudioInput(root, "mic", "set-enabled", true);
      await host.close();
      host = new LocalNativeHost({
        stateDir,
        executable: "/unused",
        approve: async () => {
          throw new Error("Must not prompt again");
        },
        onState() {},
        audio,
      });
      await host.start();
      await host.attach(root);
      NodeAssert.equal((await localAudioInput(root, "mic", "status")).locked, true);
      declared = false;
      await NodeAssert.rejects(
        localAudioInput(root, "mic", "set-enabled", true),
        /no longer declared/,
      );
      NodeAssert.equal(enabled, false);
      declared = true;
      await host.revoke();
      await NodeAssert.rejects(localAudioInput(root, "mic", "status"), /ENOENT/);
      NodeAssert.equal(
        JSON.parse(await NodeFSP.readFile(NodePath.join(stateDir, "local-native.json"), "utf8"))
          .grants.length,
        0,
      );
    } finally {
      await host.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await NodeFSP.rm(root, { recursive: true });
      await NodeFSP.rm(stateDir, { recursive: true });
    }
  },
);
