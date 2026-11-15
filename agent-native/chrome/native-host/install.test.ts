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

const authority = {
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

function makeRuntime(now: () => number = Date.now, ttlMs = 60_000) {
  const approvals = new ApprovalQueue(now, ttlMs);
  const broker = new CallerBroker(
    { resolve: async () => ({ status: "ok", value: authority }), subscribe: () => () => {} },
    new AppRegistry({
      read: async () => ({ status: "ok", value: [{ id: "browser", uses: ["chrome.pair"] }] }),
    }),
    approvals,
  );
  return { approvals, broker, shutdown: () => broker.dispose() };
}

function optionsFor(
  directory: string,
  broker: CallerBroker,
): Parameters<typeof prepareNativeHostInstall>[0] {
  return {
    broker,
    credential: "synthetic",
    profileRoot: NodePath.join(directory, "profile"),
    stateDirectory: NodePath.join(directory, "state"),
    extensionId: "a".repeat(32),
    nodeExecutable: process.execPath,
    entryFile: NodePath.resolve("agent-native/chrome/native-host/entry.ts"),
    endpoint: { port: 12345, secret: Buffer.alloc(32, 1) },
  };
}

async function authorize(
  runtime: ReturnType<typeof makeRuntime>,
  options: ReturnType<typeof optionsFor>,
) {
  const prepared = await prepareNativeHostInstall({ ...options, broker: runtime.broker });
  if (prepared.status !== "ok") throw new Error("Approval unavailable");
  runtime.approvals.decide(prepared.value.approval.id, true);
  return { pending: prepared.value, result: await prepared.value.install() };
}

async function contents(options: ReturnType<typeof optionsFor>) {
  return Promise.all([
    NodeFSP.readFile(NodePath.join(options.stateDirectory, "bootstrap.json"), "utf8"),
    NodeFSP.readFile(NodePath.join(options.stateDirectory, "native-host"), "utf8"),
    NodeFSP.readFile(
      NodePath.join(
        options.profileRoot,
        "NativeMessagingHosts",
        "com.agent_native.workspace_bridge.json",
      ),
      "utf8",
    ),
  ]);
}

NodeTest.test(
  "user-owned Chrome directories permit pairing without replacing another host",
  async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "native-profile-"));
    const runtime = makeRuntime();
    const options = optionsFor(directory, runtime.broker);
    const hosts = NodePath.join(options.profileRoot, "NativeMessagingHosts");
    try {
      await NodeFSP.mkdir(hosts, { recursive: true, mode: 0o755 });
      await NodeFSP.chmod(options.profileRoot, 0o755);
      await NodeFSP.chmod(hosts, 0o755);
      const manifest = NodePath.join(hosts, "com.agent_native.workspace_bridge.json");
      await NodeFSP.writeFile(manifest, "existing owner", { mode: 0o600 });
      const pending = await prepareNativeHostInstall(options);
      if (pending.status !== "ok") throw new Error("No approval");
      runtime.approvals.decide(pending.value.approval.id, true);
      await NodeAssert.rejects(pending.value.install());
      NodeAssert.equal(await NodeFSP.readFile(manifest, "utf8"), "existing owner");
      await NodeFSP.unlink(manifest);
      const { result } = await authorize(runtime, options);
      NodeAssert.equal(result.status, "ok");
      await NodeFSP.chmod(hosts, 0o777);
      await NodeAssert.rejects(
        readVerifiedBootstrap(
          NodePath.join(options.stateDirectory, "bootstrap.json"),
          `chrome-extension://${options.extensionId}/`,
        ),
      );
    } finally {
      runtime.shutdown();
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  },
);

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

NodeTest.test(
  "approved renewal preserves the installation key and atomically commits a fresh endpoint",
  async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "native-renew-"));
    const runtime = makeRuntime();
    const options = optionsFor(directory, runtime.broker);
    try {
      const initial = await authorize(runtime, options);
      if (initial.result.status !== "ok") throw new Error("Initial install failed");
      const origin = `chrome-extension://${options.extensionId}/`;
      const before = await readVerifiedBootstrap(initial.result.value.configPath, origin);
      const unrelated = NodePath.join(
        options.profileRoot,
        "NativeMessagingHosts",
        "qa-owned-by-someone-else.json",
      );
      await NodeFSP.writeFile(unrelated, "leave unchanged", { mode: 0o600 });

      const renewed = await authorize(runtime, {
        ...options,
        renew: true,
        entryFile: `${options.entryFile}.renewed`,
        endpoint: { port: 23456, secret: Buffer.alloc(32, 2) },
      });
      if (renewed.result.status !== "ok") throw new Error("Renewal failed");
      const after = await readVerifiedBootstrap(renewed.result.value.configPath, origin);
      NodeAssert.deepEqual(after.installation, before.installation);
      NodeAssert.equal(after.configPath, before.configPath);
      NodeAssert.equal(after.profileRoot, options.profileRoot);
      NodeAssert.equal(after.stateDirectory, options.stateDirectory);
      NodeAssert.deepEqual(after.endpoint, {
        port: 23456,
        secret: Buffer.alloc(32, 2).toString("hex"),
      });
      NodeAssert.notEqual(after.launcherHash, before.launcherHash);
      NodeAssert.equal(after.manifestPath, before.manifestPath);
      NodeAssert.equal(after.launcherPath, before.launcherPath);
      NodeAssert.equal(await NodeFSP.readFile(unrelated, "utf8"), "leave unchanged");

      const stableContents = await contents(options);
      const collision = await prepareNativeHostInstall(options);
      if (collision.status !== "ok") throw new Error("Collision approval unavailable");
      runtime.approvals.decide(collision.value.approval.id, true);
      await NodeAssert.rejects(collision.value.install());
      NodeAssert.deepEqual(await contents(options), stableContents);

      const legacyConfig = JSON.parse(stableContents[0]!) as Record<string, unknown>;
      delete legacyConfig.configPath;
      delete legacyConfig.profileRoot;
      delete legacyConfig.stateDirectory;
      await NodeFSP.writeFile(
        NodePath.join(options.stateDirectory, "bootstrap.json"),
        JSON.stringify(legacyConfig),
        { mode: 0o600 },
      );
      const legacy = await readVerifiedBootstrap(
        NodePath.join(options.stateDirectory, "bootstrap.json"),
        origin,
      );
      NodeAssert.equal(legacy.installation.key, before.installation.key);
      NodeAssert.equal(legacy.profileRoot, options.profileRoot);
    } finally {
      runtime.shutdown();
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "denied, expired, wrong-origin, wrong-profile, and symlink renewal attempts do not write",
  async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "native-renew-deny-"));
    let now = 1_000;
    const runtime = makeRuntime(() => now, 10);
    const options = optionsFor(directory, runtime.broker);
    try {
      const initial = await authorize(runtime, options);
      if (initial.result.status !== "ok") throw new Error("Initial install failed");
      const initialContents = await contents(options);
      const renewOptions = {
        ...options,
        renew: true,
        endpoint: { port: 23456, secret: Buffer.alloc(32, 2) },
      };

      const denied = await prepareNativeHostInstall(renewOptions);
      if (denied.status !== "ok") throw new Error("Denied-case approval unavailable");
      runtime.approvals.decide(denied.value.approval.id, false);
      NodeAssert.deepEqual(await denied.value.install(), { status: "denied" });
      NodeAssert.deepEqual(await contents(options), initialContents);

      const expired = await prepareNativeHostInstall(renewOptions);
      if (expired.status !== "ok") throw new Error("Expired-case approval unavailable");
      now += 11;
      NodeAssert.deepEqual(await expired.value.install(), { status: "expired" });
      NodeAssert.deepEqual(await contents(options), initialContents);

      const wrongOriginOptions = { ...renewOptions, extensionId: "b".repeat(32) };
      const wrongOrigin = await prepareNativeHostInstall(wrongOriginOptions);
      if (wrongOrigin.status !== "ok") throw new Error("Wrong-origin approval unavailable");
      runtime.approvals.decide(wrongOrigin.value.approval.id, true);
      await NodeAssert.rejects(wrongOrigin.value.install());
      NodeAssert.deepEqual(await contents(options), initialContents);

      const wrongProfileRoot = NodePath.join(directory, "other-profile");
      await NodeFSP.mkdir(NodePath.join(wrongProfileRoot, "NativeMessagingHosts"), {
        recursive: true,
        mode: 0o700,
      });
      const wrongProfile = await prepareNativeHostInstall({
        ...renewOptions,
        profileRoot: wrongProfileRoot,
      });
      if (wrongProfile.status !== "ok") throw new Error("Wrong-profile approval unavailable");
      runtime.approvals.decide(wrongProfile.value.approval.id, true);
      await NodeAssert.rejects(wrongProfile.value.install());
      NodeAssert.deepEqual(await contents(options), initialContents);
      NodeAssert.deepEqual(
        await NodeFSP.readdir(NodePath.join(wrongProfileRoot, "NativeMessagingHosts")),
        [],
      );

      const hostDirectory = NodePath.join(options.profileRoot, "NativeMessagingHosts");
      const savedDirectory = NodePath.join(directory, "saved-host-directory");
      await NodeFSP.rename(hostDirectory, savedDirectory);
      await NodeFSP.symlink(savedDirectory, hostDirectory);
      const symlinkRenewal = await prepareNativeHostInstall(renewOptions);
      if (symlinkRenewal.status !== "ok") throw new Error("Symlink-case approval unavailable");
      runtime.approvals.decide(symlinkRenewal.value.approval.id, true);
      await NodeAssert.rejects(symlinkRenewal.value.install());
      NodeAssert.equal((await NodeFSP.lstat(hostDirectory)).isSymbolicLink(), true);
      NodeAssert.deepEqual(
        [
          await NodeFSP.readFile(NodePath.join(options.stateDirectory, "bootstrap.json"), "utf8"),
          await NodeFSP.readFile(NodePath.join(options.stateDirectory, "native-host"), "utf8"),
          await NodeFSP.readFile(
            NodePath.join(savedDirectory, "com.agent_native.workspace_bridge.json"),
            "utf8",
          ),
        ],
        initialContents,
      );
    } finally {
      runtime.shutdown();
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "post-write renewal revocation restores the prior installation by content guard",
  async () => {
    const directory = await NodeFSP.mkdtemp(
      NodePath.join(NodeOS.tmpdir(), "native-renew-revoked-"),
    );
    const profileRoot = NodePath.join(directory, "profile");
    const stateDirectory = NodePath.join(directory, "state");
    const launcherPath = NodePath.join(stateDirectory, "native-host");
    const approvals = new ApprovalQueue();
    const broker = new CallerBroker(
      {
        resolve: async () => {
          try {
            const launcher = await NodeFSP.readFile(launcherPath, "utf8");
            if (launcher.includes("entry.ts.renewed")) return { status: "revoked" };
          } catch {
            // Initial install has no launcher yet.
          }
          return { status: "ok", value: authority };
        },
        subscribe: () => () => {},
      },
      new AppRegistry({
        read: async () => ({ status: "ok", value: [{ id: "browser", uses: ["chrome.pair"] }] }),
      }),
      approvals,
    );
    const options = {
      broker,
      credential: "synthetic",
      profileRoot,
      stateDirectory,
      extensionId: "a".repeat(32),
      nodeExecutable: process.execPath,
      entryFile: NodePath.resolve("agent-native/chrome/native-host/entry.ts"),
      endpoint: { port: 12345, secret: Buffer.alloc(32, 1) },
    };
    try {
      const initial = await authorize(
        { approvals, broker, shutdown: () => broker.dispose() },
        options,
      );
      if (initial.result.status !== "ok") throw new Error("Initial install failed");
      const oldContents = await contents(options);

      const renewal = await prepareNativeHostInstall({
        ...options,
        renew: true,
        entryFile: `${options.entryFile}.renewed`,
        endpoint: { port: 23456, secret: Buffer.alloc(32, 2) },
      });
      if (renewal.status !== "ok") throw new Error("Renewal approval unavailable");
      approvals.decide(renewal.value.approval.id, true);
      NodeAssert.deepEqual(await renewal.value.install(), { status: "revoked" });
      NodeAssert.deepEqual(await contents(options), oldContents);
      const current = await readVerifiedBootstrap(
        NodePath.join(stateDirectory, "bootstrap.json"),
        `chrome-extension://${options.extensionId}/`,
      );
      NodeAssert.equal(current.endpoint.port, 12345);
      NodeAssert.equal(current.installation.id, initial.result.value.installationId);
    } finally {
      broker.dispose();
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  },
);
