import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { RunLeaseBroker, type RunContext } from "./broker.ts";
import { startGateway } from "./transport.ts";

const context = (workspaceId: string): RunContext => ({
  authority: "https://example.test",
  workspaceId,
  accountId: "account",
  accountEpoch: "1",
  sessionId: `session-${workspaceId}`,
  runId: `run-${workspaceId}`,
  target: "builder",
  revocation: "1",
});
NodeTest.test(
  "authenticated active sessions forward independently and revoke on cancellation or account change",
  async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "gateway-test-"));
    const locator = NodePath.join(dir, "locator.json");
    const a = context("a"),
      b = context("b");
    const current = new Map([
      [a.sessionId, a],
      [b.sessionId, b],
    ]);
    const listeners = new Set<() => void>();
    const broker = new RunLeaseBroker({
      current: (c) => current.get(c.sessionId) ?? null,
      subscribe: (f) => {
        listeners.add(f);
        return () => listeners.delete(f);
      },
    });
    let started!: () => void;
    const pending = new Promise<void>((r) => {
      started = r;
    });
    const seen: string[] = [];
    const gateway = await startGateway(locator, broker, {
      resolve: async (auth) =>
        auth === "Bearer session-a"
          ? (current.get(a.sessionId) ?? null)
          : auth === "Bearer session-b"
            ? (current.get(b.sessionId) ?? null)
            : null,
      forward: async (c, body, signal) => {
        seen.push(`${c.runId}:${new TextDecoder().decode(body)}`);
        if (c.workspaceId === "a") {
          started();
          await new Promise<void>((resolve) =>
            signal.addEventListener("abort", () => resolve(), { once: true }),
          );
          return new Response("late");
        }
        return new Response(c.workspaceId);
      },
    });
    const send = (token: string, body = "message") =>
      fetch(`${gateway.origin}/messages`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body,
      });
    try {
      NodeAssert.equal((await NodeFSP.stat(locator)).mode & 0o777, 0o600);
      NodeAssert.deepEqual(JSON.parse(await NodeFSP.readFile(locator, "utf8")), {
        version: 1,
        origin: gateway.origin,
      });
      NodeAssert.equal((await send("invalid")).status, 503);
      const running = send("session-a");
      await pending;
      NodeAssert.equal(await (await send("session-b", "other")).text(), "b");
      current.delete(a.sessionId);
      for (const listener of listeners) listener();
      NodeAssert.equal((await running).status, 503);
      current.set(a.sessionId, a);
      let resumed!: () => void;
      const startedAgain = new Promise<void>((r) => {
        resumed = r;
      });
      started = resumed;
      const runningAgain = send("session-a");
      await startedAgain;
      current.set(a.sessionId, { ...a, accountEpoch: "2" });
      for (const listener of listeners) listener();
      NodeAssert.equal((await runningAgain).status, 503);
      NodeAssert.equal(await (await send("session-b")).text(), "b");
      NodeAssert.deepEqual(seen, [
        "run-a:message",
        "run-b:other",
        "run-a:message",
        "run-b:message",
      ]);
    } finally {
      await gateway.close();
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
    NodeAssert.equal(listeners.size, 0);
  },
);
