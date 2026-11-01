import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeNet from "node:net";
import { createDesktopBrowserBridge } from "./browserBridge.ts";
import { readVerifiedBootstrap } from "../chrome/native-host/install.ts";
import { connectBridge } from "../chrome/host/transport.ts";
import { HostBridge } from "../chrome/extension/src/host.ts";
import { AppRegistry, ApprovalQueue, CallerBroker } from "../runtime/core.ts";

const expected = {
  connection: { authority: "https://workspace.example", workspaceId: "w", kind: "hosted" as const },
  identity: {
    authority: "https://workspace.example",
    workspaceId: "w",
    principalId: "p",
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
NodeTest.test(
  "desktop owner installs only from its root approval and pairs the verified inventory",
  async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "browser-owner-"));
    const source = {
      resolve: async () => ({ status: "ok" as const, value: expected }),
      subscribe: () => () => {},
    };
    const approvals = new ApprovalQueue();
    const broker = new CallerBroker(
      source,
      new AppRegistry({
        read: async () => ({
          status: "ok",
          value: [{ id: "browser", uses: ["chrome.pair", "chrome.control"] }],
        }),
      }),
      approvals,
    );
    let selectedUrl = "https://workspace.example/";
    let grants = 0;
    const options = {
      source,
      credential: "fixture",
      expected,
      broker,
      approvals,
      install: {
        profileRoot: NodePath.join(directory, "profile"),
        stateDirectory: NodePath.join(directory, "state"),
        extensionId: "a".repeat(32),
        nodeExecutable: process.execPath,
        entryFile: NodePath.resolve("agent-native/chrome/native-host/entry.ts"),
      },
      readView: async () => ({
        status: "ok" as const,
        value: {
          chatPath: "/chat",
          apps: [{ id: "qa", name: "QA test", path: "/app", firstParty: true, capabilities: [] }],
        },
      }),
      readSelectedTarget: async () => ({
        status: "ok" as const,
        value: {
          tabId: 1,
          url: selectedUrl,
          origins: ["https://workspace.example"],
          title: "QA test",
        },
      }),
    };
    NodeAssert.equal(
      (await createDesktopBrowserBridge({ ...options, source: undefined })).status,
      "unavailable",
    );
    const started = await createDesktopBrowserBridge(options);
    NodeAssert.equal(started.status, "ok");
    if (started.status !== "ok") return;
    const owner = started.value;
    try {
      NodeAssert.deepEqual(await owner.getState(), {
        status: "available",
        enabled: false,
        extensionStatus: "unavailable",
      });
      const pending = await owner.pairing.prepare();
      NodeAssert.equal(pending.status, "ok");
      if (pending.status !== "ok") return;
      NodeAssert.equal(owner.pairing.list()[0]?.extensionId, options.install.extensionId);
      await NodeAssert.rejects(NodeFSP.stat(NodePath.join(directory, "state", "bootstrap.json")));
      NodeAssert.equal(await owner.pairing.decide(pending.value.id, true), "installed");
      const origin = `chrome-extension://${options.install.extensionId}/`;
      const config = await readVerifiedBootstrap(
        NodePath.join(directory, "state", "bootstrap.json"),
        origin,
      );
      const state: Record<string, unknown> = {};
      const bridge = new HostBridge({
        get: async () => state,
        set: async (value) => {
          Object.assign(state, value);
        },
        remove: async (keys) => {
          for (const key of typeof keys === "string" ? [keys] : keys) delete state[key];
        },
      });
      const connected = new Promise<void>((resolve) => {
        const off = owner.subscribe(async () => {
          if ((await owner.getState()).extensionStatus === "read-only") {
            off();
            resolve();
          }
        });
      });
      const socket = NodeNet.connect(config.endpoint.port, "127.0.0.1");
      const extension = {
        begin: bridge.begin.bind(bridge),
        accept: bridge.accept.bind(bridge),
        pushInventory: bridge.pushInventory.bind(bridge),
        revoke: bridge.revoke.bind(bridge),
        async control(payload: unknown) {
          if ((payload as { type?: string }).type === "grant") grants++;
          return null;
        },
      };
      await connectBridge(socket, origin, Buffer.from(config.endpoint.secret, "hex"), extension);
      await connected;
      NodeAssert.equal((state.workspaceState as any).inventory.apps[0].id, "qa");
      await owner.setEnabled(true);
      const approval = await owner.requestControl();
      NodeAssert.equal(approval.status, "ok");
      if (approval.status !== "ok") return;
      NodeAssert.equal(approvals.decide(approval.value.id, true).status, "ok");
      selectedUrl = "https://workspace.example/changed";
      await NodeAssert.rejects(owner.grantControl(approval.value.id), /Selected tab changed/);
      NodeAssert.equal(grants, 0);

      await owner.close();
      await new Promise<void>((resolve) =>
        socket.destroyed ? resolve() : socket.once("close", resolve),
      );
      NodeAssert.equal((await owner.getState()).status, "unavailable");
      const renewed = await createDesktopBrowserBridge(options);
      NodeAssert.equal(renewed.status, "ok");
      if (renewed.status === "ok") {
        try {
          const after = await readVerifiedBootstrap(
            NodePath.join(directory, "state", "bootstrap.json"),
            origin,
          );
          NodeAssert.deepEqual(after.installation, config.installation);
          NodeAssert.notEqual(after.endpoint.secret, config.endpoint.secret);
          NodeAssert.equal((await renewed.value.pairing.prepare()).status, "unavailable");
        } finally {
          await renewed.value.close();
        }
      }
    } finally {
      await owner.close();
    }
  },
);
