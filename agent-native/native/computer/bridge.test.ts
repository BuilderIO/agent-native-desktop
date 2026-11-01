import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, vi } from "vitest";
import { createComputerHandlers, createComputerTransport } from "./bridge.ts";
import type { CallerContext } from "../../runtime/core.ts";
const context: CallerContext = {
  connection: { authority: "https://example.test", workspaceId: "w", kind: "hosted" },
  identity: {
    authority: "https://example.test",
    workspaceId: "w",
    principalId: "u",
    epoch: "1",
    revocation: "1",
  },
  environmentId: "e",
  sessionId: "s",
  threadId: "t",
  runId: "r",
  target: "app",
  generation: "1",
};
const signal = new AbortController().signal;
const result = {
  content: [{ type: "text", text: JSON.stringify({ matches: [{ index: 4 }] }) }],
  isError: false,
};
function fixture() {
  const call = vi.fn().mockResolvedValue(result);
  const policy = vi.fn().mockResolvedValue({ app: "com.example.target", scopeVersion: "v1" });
  const handlers = createComputerHandlers({ transport: { call, close() {} }, policy });
  return { call, policy, handlers };
}
it("binds query and one control to the approved app, context and observed index", async () => {
  const f = fixture();
  const observed = await f.handlers["computer.observe@1"](context, signal, {
    kind: "query",
    text: "Save",
  });
  expect(f.call).toHaveBeenCalledWith("query", { app: "com.example.target", text: "Save" }, signal);
  await f.handlers["computer.control@1"](context, signal, {
    kind: "click",
    snapshotId: observed.snapshotId,
    elementIndex: "4",
  });
  expect(f.call).toHaveBeenLastCalledWith(
    "click",
    { app: "com.example.target", element_index: "4" },
    signal,
  );
  await expect(
    f.handlers["computer.control@1"](context, signal, {
      kind: "click",
      snapshotId: observed.snapshotId,
      elementIndex: "4",
    }),
  ).rejects.toThrow(/stale/);
});
it("rejects unobserved indexes, different contexts and untrusted arguments", async () => {
  for (const input of [
    { kind: "click", elementIndex: "5" },
    { kind: "click", elementIndex: "4", otherContext: true },
  ]) {
    const f = fixture();
    const observed = await f.handlers["computer.observe@1"](context, signal, {
      kind: "query",
      role: "button",
    });
    await expect(
      f.handlers["computer.control@1"](context, signal, {
        ...input,
        snapshotId: observed.snapshotId,
      }),
    ).rejects.toThrow();
    expect(f.call).toHaveBeenCalledTimes(1);
  }
  const f = fixture();
  const observed = await f.handlers["computer.observe@1"](context, signal, {
    kind: "query",
    text: "Save",
  });
  await expect(
    f.handlers["computer.control@1"]({ ...context, runId: "other" }, signal, {
      kind: "click",
      snapshotId: observed.snapshotId,
      elementIndex: "4",
    }),
  ).rejects.toThrow();
});
it("fails closed on denial, revoked calls and malformed query output", async () => {
  const f = fixture();
  f.policy.mockRejectedValueOnce(new Error("denied"));
  await expect(
    f.handlers["computer.observe@1"](context, signal, { kind: "query", text: "x" }),
  ).rejects.toThrow("denied");
  expect(f.call).not.toHaveBeenCalled();
  const abort = new AbortController();
  abort.abort();
  await expect(
    f.handlers["computer.observe@1"](context, abort.signal, { kind: "query", text: "x" }),
  ).rejects.toThrow(/revoked/);
  f.call.mockResolvedValueOnce({ isError: true, content: [] });
  await expect(
    f.handlers["computer.observe@1"](context, signal, { kind: "query", text: "x" }),
  ).rejects.toThrow(/Invalid/);
});

it("requires the real broker declaration and one-use approval", async () => {
  const { AppRegistry, ApprovalQueue, CallerBroker } = await import("../../runtime/core.ts");
  const source = {
    resolve: async () => ({ status: "ok" as const, value: context }),
    subscribe: () => () => {},
  };
  const declarations = {
    read: async () => ({
      status: "ok" as const,
      value: [{ id: "app", uses: ["computer.observe@1"] }],
    }),
  };
  const approvals = new ApprovalQueue();
  const broker = new CallerBroker(source, new AppRegistry(declarations), approvals);
  const f = fixture();
  const denied = await broker.execute("credential", "computer.observe@1", "none", (c, s) =>
    f.handlers["computer.observe@1"](c, s, { kind: "query", text: "Save" }),
  );
  expect(denied.status).toBe("denied");
  expect(f.call).not.toHaveBeenCalled();
  const request = await broker.request("credential", "computer.observe@1");
  expect(request.status).toBe("ok");
  if (request.status !== "ok") throw new Error("missing approval");
  approvals.decide(request.value.id, true);
  const run = () =>
    broker.execute("credential", "computer.observe@1", request.value.id, (c, s) =>
      f.handlers["computer.observe@1"](c, s, { kind: "query", text: "Save" }),
    );
  expect((await run()).status).toBe("ok");
  expect((await run()).status).toBe("denied");
  expect(f.call).toHaveBeenCalledTimes(1);
  expect((await broker.request("credential", "computer.control@1")).status).toBe("undeclared");
  broker.dispose();
});

it("subprocess enforces safety flags and abort terminates a pending request", async () => {
  const transport = createComputerTransport({
    executable: new URL("./fixtures/fake-helper.cjs", import.meta.url).pathname,
    configFile: "/tmp/test-config",
    timeoutMs: 5000,
  });
  const first = await transport.call("query", { text: "hello" }, signal);
  expect(first).toMatchObject({ safe: true, name: "query" });
  const abort = new AbortController();
  const pending = transport.call("query", { hang: true }, abort.signal);
  await Promise.resolve();
  abort.abort();
  await expect(pending).rejects.toThrow();
  await expect(transport.call("query", {}, signal)).rejects.toThrow();
  transport.close();
});

it("does not pass inherited secrets or unsafe OCU settings to the helper", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "computer-env-test-"));
  const executable = NodePath.join(dir, "helper.cjs");
  const configFile = NodePath.join(dir, "config.json");
  await NodeFSP.writeFile(
    executable,
    `#!${process.execPath}
const readline = require("node:readline");
readline.createInterface({input:process.stdin}).on("line", line => {
  const req = JSON.parse(line); if (!req.id) return;
  const env = process.env;
  const result = req.method === "initialize" ? {protocolVersion:"2025-03-26"} : {
    secretPresent: Object.hasOwn(env, "COMPUTER_TEST_SECRET"),
    unsafePresent: Object.hasOwn(env, "OPEN_COMPUTER_USE_ENABLE_LOCKED_USE"),
    home: env.HOME, path: env.PATH, config: env.OPEN_COMPUTER_USE_CONFIG_FILE,
    proxy: env.OPEN_COMPUTER_USE_DISABLE_APP_AGENT_PROXY,
    cursor: env.OPEN_COMPUTER_USE_VISUAL_CURSOR, readBack: env.OPEN_COMPUTER_USE_ACTION_READ_BACK
  };
  process.stdout.write(JSON.stringify({jsonrpc:"2.0", id:req.id, result}) + "\\n");
});
`,
    { mode: 0o700 },
  );
  vi.stubEnv("COMPUTER_TEST_SECRET", "synthetic-secret");
  vi.stubEnv("OPEN_COMPUTER_USE_ENABLE_LOCKED_USE", "1");
  const transport = createComputerTransport({ executable, configFile });
  try {
    const result = await transport.call("query", {}, signal);
    expect(result).toMatchObject({
      secretPresent: false,
      unsafePresent: false,
      home: dir,
      config: configFile,
      proxy: "1",
      cursor: "off",
      readBack: "0",
    });
    expect(result).toHaveProperty("path", expect.stringContaining("/usr/bin"));
    expect(result).toHaveProperty(
      "path",
      expect.stringContaining(NodePath.dirname(process.execPath)),
    );
  } finally {
    transport.close();
    vi.unstubAllEnvs();
    await NodeFSP.rm(dir, { recursive: true, force: true });
  }
});
