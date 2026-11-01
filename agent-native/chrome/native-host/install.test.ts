import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import { CallerBroker, AppRegistry, ApprovalQueue } from "../../runtime/core.ts";
import {
  prepareNativeHostInstall,
  readVerifiedBootstrap,
  refreshNativeHostEndpoint,
} from "./install.ts";

NodeTest.test(
  "desktop approval gates exact-origin private installation and rejects tampering",
  async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "native-install-"));
    const context = {
      connection: {
        authority: "https://workspace.example",
        workspaceId: "w",
        kind: "hosted" as const,
      },
      identity: {
        authority: "https://workspace.example",
        workspaceId: "w",
        principalId: "user",
        epoch: "e",
        revocation: "r",
      },
      environmentId: "env",
      sessionId: "s",
      threadId: "t",
      runId: "run",
      target: "browser",
      generation: "g",
    };
    const approvals = new ApprovalQueue();
    const broker = new CallerBroker(
      { resolve: async () => ({ status: "ok", value: context }), subscribe: () => () => {} },
      new AppRegistry({
        read: async () => ({ status: "ok", value: [{ id: "browser", uses: ["chrome.pair"] }] }),
      }),
      approvals,
    );
    const runtime = { broker, approvals, shutdown: () => broker.dispose() };
    try {
      const options = {
        broker: runtime.broker,
        credential: "synthetic",
        approvalId: "forged",
        profileRoot: NodePath.join(directory, "profile"),
        stateDirectory: NodePath.join(directory, "state"),
        extensionId: "a".repeat(32),
        nodeExecutable: process.execPath,
        entryFile: NodePath.resolve("agent-native/chrome/native-host/entry.ts"),
        endpoint: { port: 12345, secret: Buffer.alloc(32, 1) },
      };
      const denied = await prepareNativeHostInstall(options);
      if (denied.status !== "ok") throw new Error("request unavailable");
      NodeAssert.deepEqual(await denied.value.install(), { status: "denied" });
      const pending = await prepareNativeHostInstall(options);
      if (pending.status !== "ok") throw new Error("approval unavailable");
      runtime.approvals.decide(pending.value.approval.id, true);
      const result = await pending.value.install();
      if (result.status !== "ok") throw new Error("install failed");
      const origin = `chrome-extension://${options.extensionId}/`;
      const config = await readVerifiedBootstrap(result.value.configPath, origin);
      NodeAssert.equal(config.extensionId, options.extensionId);
      await NodeAssert.rejects(
        readVerifiedBootstrap(
          result.value.configPath,
          "chrome-extension://" + "b".repeat(32) + "/",
        ),
      );
      const refreshed = await refreshNativeHostEndpoint(result.value.configPath, origin, {
        port: 23456,
        secret: Buffer.alloc(32, 2),
      });
      NodeAssert.deepEqual(refreshed.installation, config.installation);
      NodeAssert.equal(refreshed.manifestPath, config.manifestPath);
      NodeAssert.equal(refreshed.launcherPath, config.launcherPath);
      NodeAssert.deepEqual(refreshed.endpoint, {
        port: 23456,
        secret: Buffer.alloc(32, 2).toString("hex"),
      });
      NodeAssert.equal((await NodeFSP.stat(result.value.configPath)).mode & 0o777, 0o600);
      await NodeAssert.rejects(
        refreshNativeHostEndpoint(result.value.configPath, origin.slice(0, -1), {
          port: 42,
          secret: Buffer.alloc(32),
        }),
      );
      const manifestText = await NodeFSP.readFile(config.manifestPath, "utf8");
      await NodeFSP.writeFile(
        config.manifestPath,
        JSON.stringify({
          ...JSON.parse(manifestText),
          allowed_origins: ["chrome-extension://" + "b".repeat(32) + "/"],
        }),
      );
      await NodeAssert.rejects(
        refreshNativeHostEndpoint(result.value.configPath, origin, {
          port: 42,
          secret: Buffer.alloc(32),
        }),
      );
      NodeAssert.deepEqual(
        JSON.parse(await NodeFSP.readFile(result.value.configPath, "utf8")),
        refreshed,
      );
      await NodeFSP.writeFile(config.manifestPath, manifestText);
      const symlink = NodePath.join(NodePath.dirname(result.value.configPath), "link.json");
      await NodeFSP.symlink(result.value.configPath, symlink);
      await NodeAssert.rejects(
        refreshNativeHostEndpoint(symlink, origin, { port: 42, secret: Buffer.alloc(32) }),
      );
      await NodeFSP.chmod(result.value.configPath, 0o644);
      await NodeAssert.rejects(readVerifiedBootstrap(result.value.configPath, origin));
    } finally {
      runtime.shutdown();
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  },
);

NodeTest.test("post-write identity revocation rolls back only this installation", async () => {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "native-revoked-"));
  const profileRoot = NodePath.join(directory, "profile"),
    stateDirectory = NodePath.join(directory, "state");
  const manifest = NodePath.join(
    profileRoot,
    "NativeMessagingHosts",
    "com.agent_native.workspace_bridge.json",
  );
  const context = {
    connection: {
      authority: "https://workspace.example",
      workspaceId: "w",
      kind: "hosted" as const,
    },
    identity: {
      authority: "https://workspace.example",
      workspaceId: "w",
      principalId: "user",
      epoch: "e",
      revocation: "r",
    },
    environmentId: "env",
    sessionId: "s",
    threadId: "t",
    runId: "run",
    target: "browser",
    generation: "g",
  };
  const queue = new ApprovalQueue();
  const broker = new CallerBroker(
    {
      resolve: async () => {
        try {
          await NodeFSP.stat(manifest);
          return { status: "revoked" };
        } catch {
          return { status: "ok", value: context };
        }
      },
      subscribe: () => () => {},
    },
    new AppRegistry({
      read: async () => ({ status: "ok", value: [{ id: "browser", uses: ["chrome.pair"] }] }),
    }),
    queue,
  );
  try {
    await NodeFSP.mkdir(NodePath.join(profileRoot, "NativeMessagingHosts"), {
      recursive: true,
      mode: 0o700,
    });
    const legacy = NodePath.join(profileRoot, "NativeMessagingHosts", "qa-existing.json");
    await NodeFSP.writeFile(legacy, "keep");
    const pending = await prepareNativeHostInstall({
      broker,
      credential: "qa",
      profileRoot,
      stateDirectory,
      extensionId: "a".repeat(32),
      nodeExecutable: process.execPath,
      entryFile: NodePath.resolve("agent-native/chrome/native-host/entry.ts"),
      endpoint: { port: 12345, secret: Buffer.alloc(32, 1) },
    });
    if (pending.status !== "ok") throw new Error("No approval");
    queue.decide(pending.value.approval.id, true);
    NodeAssert.deepEqual(await pending.value.install(), { status: "revoked" });
    await NodeAssert.rejects(NodeFSP.stat(manifest));
    await NodeAssert.rejects(NodeFSP.stat(NodePath.join(stateDirectory, "bootstrap.json")));
    NodeAssert.equal(await NodeFSP.readFile(legacy, "utf8"), "keep");
  } finally {
    broker.dispose();
    await NodeFSP.rm(directory, { recursive: true, force: true });
  }
});
