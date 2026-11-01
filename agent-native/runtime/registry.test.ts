import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import { createCompiledAppRegistry } from "./registry.ts";
import { createRootRuntime } from "./root.ts";
import type { CallerContext } from "./core.ts";

const context: CallerContext = {
  connection: { authority: "https://workspace.example", workspaceId: "w", kind: "hosted" },
  identity: {
    authority: "https://workspace.example",
    workspaceId: "w",
    principalId: "p",
    epoch: "1",
    revocation: "1",
  },
  environmentId: "e",
  sessionId: "s",
  threadId: "t",
  runId: "r",
  target: "voice",
  generation: "1",
};
NodeTest.test(
  "compiled registry validates original declarations and isolates mutable copies",
  async () => {
    const registry = createCompiledAppRegistry([
      {
        id: "voice",
        name: "Voice",
        manifest: { uses: ["capture.audio@1"], chrome: [{ id: "reserved", version: "1" }] },
      },
    ]);
    const rows = await registry.nativeApps.list();
    NodeAssert.equal("chrome" in rows[0]!.manifest, false);
    rows[0]!.manifest.uses.length = 0;
    const declarations = await registry.declarations.read(context);
    NodeAssert.equal(declarations.status, "ok");
    if (declarations.status === "ok")
      NodeAssert.deepEqual(declarations.value[0]?.uses, ["capture.audio@1"]);
    NodeAssert.throws(() =>
      createCompiledAppRegistry([
        { id: "x", name: "X", manifest: { uses: [] } },
        { id: "x", name: "X", manifest: { uses: [] } },
      ]),
    );
  },
);
NodeTest.test(
  "compiled declarations alone cannot establish a caller or approve execution",
  async () => {
    const runtime = createRootRuntime({
      compiledApps: [{ id: "voice", name: "Voice", manifest: { uses: ["capture.audio@1"] } }],
    });
    NodeAssert.deepEqual(await runtime.broker.request("forged", "capture.audio@1"), {
      status: "unavailable",
    });
    NodeAssert.deepEqual(runtime.approvals.list(), []);
    NodeAssert.deepEqual(runtime.approvals.decide("forged", true), { status: "invalid" });
    runtime.shutdown();
    NodeAssert.deepEqual(await runtime.broker.request("forged", "capture.audio@1"), {
      status: "unavailable",
    });
  },
);
