import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { LocalNativeHost, localAudioDeclarations } from "./host.ts";
import { localAudioInput } from "./client.ts";
import { parseAudioInputState, type AudioInputState } from "../audio/owner.ts";
import { LocalWorkspace } from "../../workspaces/local.ts";
import type { Connection, Identity } from "../../workspaces/service.ts";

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
  async (context) => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "mic-app-"));
    const stateDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "mic-state-"));
    await NodeFSP.mkdir(NodePath.join(root, ".agent-native"), { mode: 0o700 });
    let declared = true;
    let enabled = false;
    let approvals = 0;
    const connection: Connection = {
      authority: "http://127.0.0.1:1",
      workspaceId: "fixture-workspace",
      kind: "local-private",
    };
    const identity: Identity = {
      authority: connection.authority,
      workspaceId: connection.workspaceId,
      principalId: "uid:fixture",
      epoch: "fixture-epoch",
      revocation: "fixture-epoch",
    };
    context.mock.method(LocalWorkspace.prototype, "refresh", async () => ({
      status: "ok",
      connection,
      identity,
    }));
    context.mock.method(LocalWorkspace.prototype, "read", async () => ({
      status: "ok",
      value: {
        apps: [
          {
            id: "mic",
            path: "/mic",
            url: "http://127.0.0.1:1/mic",
            name: "Personal mic",
            ...(declared ? { native: { uses: ["audio.input@1"] } } : {}),
          },
        ],
      },
    }));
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
      await NodeFSP.rm(root, { recursive: true });
      await NodeFSP.rm(stateDir, { recursive: true });
    }
  },
);
