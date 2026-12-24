// Temporary proof: runs the server's own git and device checks on a real Mac.
import * as NodeChildProcess from "node:child_process";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NetService from "@t3tools/shared/Net";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpClient } from "effect/http";
import * as ServerConfig from "../src/config.ts";
import * as LocalDeviceHost from "../src/device/LocalDeviceHost.ts";
import * as ProcessRunner from "../src/processRunner.ts";

const [project, restore] = process.argv.slice(2);
const status = Effect.gen(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;
  const out = yield* runner.run({ command: "git", args: ["status", "--short", "--branch"], cwd: project! }).pipe(Effect.result);
  const value: any = out;
  if (value._tag === "Success") return `exit ${value.success.code} ${JSON.stringify(value.success.stdout + value.success.stderr)}`;
  return `${value.failure._tag} resolved=${value.failure.resolvedCommand} cause=${value.failure.cause?.reason?._tag}`;
});
const main = Effect.gen(function* () {
  console.log("git status:", yield* status);
  const host = yield* LocalDeviceHost.make();
  console.log("devices:", JSON.stringify((yield* host.summary).platforms));
  if (restore) {
    NodeChildProcess.execFileSync("/bin/bash", [restore], { stdio: "inherit" });
    const start = Date.now();
    for (;;) {
      const now = yield* status;
      if (now.startsWith("exit 0") || Date.now() - start > 45_000) {
        console.log(`tools back, git status after ${Date.now() - start} ms:`, now);
        break;
      }
      yield* Effect.sleep("500 millis");
    }
  }
});
const base = Layer.mergeAll(NodeServices.layer);
await Effect.runPromise(
  main.pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(ProcessRunner.layer, NetService.layer, ServerConfig.layerTest(project!, { prefix: "apple-tools-" })).pipe(Layer.provideMerge(base)),
    ),
    Effect.provideService(HttpClient.HttpClient, HttpClient.make(() => Effect.die(new Error("no network")))),
  ) as Effect.Effect<void>,
);
process.exit(0);
