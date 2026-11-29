import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as Scope from "effect/Scope";

import { hermesGatewayIsRunning, makeHermesGateway } from "./hermesGateway.ts";

// A stand-in for `hermes gateway run|status|stop` that keeps its pid and the route it started
// under in the data root, the way the real gateway holds the environment it was started with.
const fakeHermes = `#!${process.execPath}
const fs = require("node:fs");
const home = process.env.HERMES_HOME;
const file = (name) => home + "/" + name;
const alive = () => {
  try { process.kill(Number(fs.readFileSync(file("gateway.pid"), "utf8")), 0); return true; }
  catch { return false; }
};
const [, , group, verb] = process.argv;
if (group !== "gateway") process.exit(2);
if (verb === "run") {
  if (process.env.FAKE_GATEWAY_EXIT_AT_START) process.exit(3);
  fs.writeFileSync(file("gateway.pid"), String(process.pid));
  fs.writeFileSync(file("gateway.key"), process.env.ANTHROPIC_API_KEY ?? "none");
  const stop = () => { fs.rmSync(file("gateway.pid"), { force: true }); process.exit(0); };
  process.on("SIGTERM", stop);
  setInterval(() => {}, 1000);
} else if (verb === "status") {
  console.log(alive() ? "✓ Gateway is running (PID: 1)" : "✗ Gateway is not running");
} else if (verb === "stop") {
  if (alive()) process.kill(Number(fs.readFileSync(file("gateway.pid"), "utf8")), "SIGTERM");
  console.log("✓ Stopped gateway for this profile");
} else process.exit(2);
`;

const withGateway = <A, E>(
  run: (input: {
    readonly hermes: string;
    readonly home: string;
    readonly read: (name: string) => Effect.Effect<string, never, FileSystem.FileSystem>;
    readonly env: (key: string, extra?: NodeJS.ProcessEnv) => NodeJS.ProcessEnv;
  }) => Effect.Effect<A, E, FileSystem.FileSystem | Scope.Scope>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "hermes-gateway-" });
    const home = path.join(dir, "home");
    yield* fs.makeDirectory(home, { recursive: true });
    const hermes = path.join(dir, "hermes");
    yield* fs.writeFileString(hermes, fakeHermes, { mode: 0o755 });
    return yield* run({
      hermes,
      home,
      read: (name) => fs.readFileString(path.join(home, name)).pipe(Effect.orElseSucceed(() => "")),
      env: (key, extra) => ({
        PATH: process.env.PATH,
        HERMES_HOME: home,
        ANTHROPIC_API_KEY: key,
        ...extra,
      }),
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.effect(
  "starts the gateway under the route it is given and leaves it alone for the same route",
  () =>
    withGateway(({ hermes, home, read, env }) =>
      Effect.gen(function* () {
        const gateway = makeHermesGateway();
        yield* Effect.addFinalizer(() =>
          Effect.promise(() => gateway.stop(hermes, home, env("x"))),
        );
        const first = yield* Effect.promise(() =>
          gateway.ensure({ command: hermes, home, env: env("bearer-one"), key: "one" }),
        );
        assert.deepStrictEqual(first, { state: "running", key: "one", restarted: true });
        assert.strictEqual(yield* read("gateway.key"), "bearer-one");
        const pid = yield* read("gateway.pid");

        const again = yield* Effect.promise(() =>
          gateway.ensure({ command: hermes, home, env: env("bearer-one"), key: "one" }),
        );
        assert.deepStrictEqual(again, { state: "running", key: "one", restarted: false });
        assert.strictEqual(yield* read("gateway.pid"), pid);
        assert.strictEqual(gateway.runningKey(), "one");
      }),
    ),
);

it.effect("replaces a gateway started under an older route when the route changes", () =>
  withGateway(({ hermes, home, read, env }) =>
    Effect.gen(function* () {
      const gateway = makeHermesGateway();
      yield* Effect.addFinalizer(() => Effect.promise(() => gateway.stop(hermes, home, env("x"))));
      yield* Effect.promise(() =>
        gateway.ensure({ command: hermes, home, env: env("bearer-one"), key: "one" }),
      );
      const oldPid = yield* read("gateway.pid");

      const next = yield* Effect.promise(() =>
        gateway.ensure({ command: hermes, home, env: env("bearer-two"), key: "two" }),
      );
      assert.deepStrictEqual(next, { state: "running", key: "two", restarted: true });
      assert.strictEqual(yield* read("gateway.key"), "bearer-two");
      assert.notStrictEqual(yield* read("gateway.pid"), oldPid);
      assert.isFalse(
        yield* Effect.sync(() => {
          try {
            process.kill(Number(oldPid), 0);
            return true;
          } catch {
            return false;
          }
        }),
      );
    }),
  ),
);

it.effect("ends a gateway someone else started on the same data root before starting its own", () =>
  withGateway(({ hermes, home, read, env }) =>
    Effect.gen(function* () {
      const gateway = makeHermesGateway();
      yield* Effect.addFinalizer(() => Effect.promise(() => gateway.stop(hermes, home, env("x"))));
      // A `hermes acp` viewer's own gateway, started with no route.
      const strayEnv = env("no-route");
      const other = makeHermesGateway();
      yield* Effect.promise(() =>
        other.ensure({ command: hermes, home, env: strayEnv, key: "stray" }),
      );
      assert.strictEqual(yield* read("gateway.key"), "no-route");

      yield* Effect.promise(() =>
        gateway.ensure({ command: hermes, home, env: env("bearer-one"), key: "one" }),
      );
      assert.strictEqual(yield* read("gateway.key"), "bearer-one");
      assert.isTrue(yield* Effect.promise(() => hermesGatewayIsRunning(hermes, env("x"))));
    }),
  ),
);

it.effect("reports a gateway that exits while starting instead of waiting for it", () =>
  withGateway(({ hermes, home, env }) =>
    Effect.gen(function* () {
      const gateway = makeHermesGateway();
      const outcome = yield* Effect.promise(() =>
        gateway.ensure({
          command: hermes,
          home,
          env: env("bearer", { FAKE_GATEWAY_EXIT_AT_START: "1" }),
          key: "one",
          readyTimeoutMs: 10_000,
        }),
      );
      assert.strictEqual(outcome.state, "failed");
      assert.isNull(gateway.runningKey());
    }),
  ),
);
