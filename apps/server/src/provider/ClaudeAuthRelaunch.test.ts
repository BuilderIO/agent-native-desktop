// @effect-diagnostics nodeBuiltinImport:off - EventEmitter and PassThrough emulate a child process in unit tests.
import * as NodeEvents from "node:events";
import * as NodeStream from "node:stream";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { type ProviderAuthState, ProviderInstanceId } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { vi } from "vite-plus/test";

import { makeClaudeAuthController, type ClaudeAuthChildProcess } from "./ClaudeAuth.ts";

class FakeChildProcess extends NodeEvents.EventEmitter implements ClaudeAuthChildProcess {
  readonly stdout = new NodeStream.PassThrough();
  readonly stderr = new NodeStream.PassThrough();
  readonly stdin = new NodeStream.PassThrough();
  killed = false;

  kill(): boolean {
    this.killed = true;
    return true;
  }
}

const URL_LINE = "visit: https://claude.com/cai/oauth/authorize?state=xyz\n";
const instanceId = ProviderInstanceId.make("claudeAgent");

type Controller = Effect.Success<ReturnType<typeof makeClaudeAuthController>>;

const stateWhere = (controller: Controller, phase: ProviderAuthState["phase"]) =>
  controller.subscribe("session").pipe(
    Stream.filter((state) => state.phase === phase),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );

const currentState = (controller: Controller) =>
  controller.subscribe("session").pipe(Stream.runHead, Effect.map(Option.getOrThrow));

/** A fresh scope per boot, so closing it is what server shutdown does to the controller. */
const boot = Effect.fn("boot")(function* (authChanges: Ref.Ref<number>) {
  const scope = yield* Scope.make();
  const children: Array<FakeChildProcess> = [];
  const controller = yield* makeClaudeAuthController({
    instanceId,
    resolveBinaryPath: Effect.succeed("claude"),
    environment: {},
    onAuthChanged: Ref.update(authChanges, (count) => count + 1),
    spawn: () => {
      const child = new FakeChildProcess();
      children.push(child);
      return child;
    },
  }).pipe(Scope.provide(scope));
  return { controller, children, shutdown: Scope.close(scope, Exit.void) };
});

const fakeLoginTimers = Effect.acquireRelease(
  Effect.sync(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })),
  () => Effect.sync(() => vi.useRealTimers()),
);

/** Starts an attempt that has printed its link, then ends it the named way. */
const runAttempt = Effect.fn("runAttempt")(function* (
  running: Effect.Success<ReturnType<typeof boot>>,
  ending: "cancelled" | "exited non-zero" | "timed out" | "still waiting" | "still verifying",
) {
  const { controller, children } = running;
  const flowId = (yield* controller.start("session")).flowId!;
  const child = children.at(-1)!;
  child.stdout.write(URL_LINE);
  yield* stateWhere(controller, "waiting");
  switch (ending) {
    case "cancelled":
      yield* controller.cancel("session", flowId);
      break;
    case "exited non-zero":
      child.emit("exit", 1, null);
      yield* stateWhere(controller, "failed");
      break;
    case "timed out":
      vi.advanceTimersByTime(10 * 60_000);
      yield* stateWhere(controller, "failed");
      break;
    case "still waiting":
      break;
    case "still verifying":
      yield* controller.complete("session", { flowId, callbackUrl: "code#state" });
      break;
  }
  return { flowId, child };
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("ClaudeAuth relaunch", (it) => {
  it.effect.each([
    "cancelled",
    "exited non-zero",
    "timed out",
    "still waiting",
    "still verifying",
  ] as const)("starts idle and retries after an attempt that %s", (ending) =>
    Effect.gen(function* () {
      yield* fakeLoginTimers;
      const authChanges = yield* Ref.make(0);
      const first = yield* boot(authChanges);
      const attempt = yield* runAttempt(first, ending);
      yield* first.shutdown;
      assert.isTrue(attempt.child.killed || ending === "exited non-zero");

      const second = yield* boot(authChanges);
      // A dying child from before the relaunch must not move the new controller.
      attempt.child.stdout.write(URL_LINE);
      attempt.child.emit("exit", 0, null);
      assert.deepStrictEqual(yield* currentState(second.controller), {
        instanceId,
        phase: "idle",
        flowId: null,
        authorizationUrl: null,
        expiresAt: null,
        message: null,
        interaction: null,
        credentialOwner: "provider",
      });
      const stale = yield* second.controller
        .complete("session", { flowId: attempt.flowId, callbackUrl: "code#state" })
        .pipe(Effect.flip);
      assert.include(stale.detail, "no longer active");

      const retried = yield* second.controller.start("session");
      assert.strictEqual(retried.phase, "starting");
      assert.notStrictEqual(retried.flowId, attempt.flowId);
      assert.strictEqual(second.children.length, 1);
      assert.strictEqual(yield* Ref.get(authChanges), 0);
      yield* second.shutdown;
    }).pipe(Effect.scoped),
  );

  it.effect.each(["cancelled", "exited non-zero", "timed out"] as const)(
    "retries without a relaunch after an attempt that %s",
    (ending) =>
      Effect.gen(function* () {
        yield* fakeLoginTimers;
        const running = yield* boot(yield* Ref.make(0));
        const attempt = yield* runAttempt(running, ending);
        const retried = yield* running.controller.start("session");
        assert.strictEqual(retried.phase, "starting");
        assert.notStrictEqual(retried.flowId, attempt.flowId);
        assert.strictEqual(running.children.length, 2);
        yield* running.shutdown;
      }).pipe(Effect.scoped),
  );

  // Mobile draws its code box from `authorizationUrl` in any phase.
  it.effect.each(["exited non-zero", "timed out"] as const)(
    "stops publishing the sign-in link once an attempt %s",
    (ending) =>
      Effect.gen(function* () {
        yield* fakeLoginTimers;
        const running = yield* boot(yield* Ref.make(0));
        yield* runAttempt(running, ending);
        assert.isNull((yield* currentState(running.controller)).authorizationUrl);
        yield* running.shutdown;
      }).pipe(Effect.scoped),
  );

  it.effect(
    "cancels post-callback stopSessions and auth refresh when the provider restarts mid-drain",
    () =>
      Effect.gen(function* () {
        const authChanges = yield* Ref.make(0);
        const entered = yield* Deferred.make<void>();
        const interrupted = yield* Deferred.make<void>();
        const first = yield* boot(authChanges);
        const started = yield* first.controller.start(
          "session",
          Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
          ),
        );
        const child = first.children.at(-1)!;
        child.stdout.write(URL_LINE);
        yield* stateWhere(first.controller, "waiting");
        yield* first.controller.complete("session", {
          flowId: started.flowId!,
          callbackUrl: "code#state",
        });

        child.emit("exit", 0, null);
        yield* Deferred.await(entered);
        // Provider restarts while the retired controller is still draining old sessions.
        yield* first.shutdown;
        yield* Deferred.await(interrupted).pipe(Effect.timeout("2 seconds"));

        const second = yield* boot(authChanges);
        assert.strictEqual((yield* currentState(second.controller)).phase, "idle");
        assert.strictEqual(yield* Ref.get(authChanges), 0);
        const stale = yield* second.controller
          .complete("session", { flowId: started.flowId!, callbackUrl: "code#state" })
          .pipe(Effect.flip);
        assert.include(stale.detail, "no longer active");
        yield* second.shutdown;
      }).pipe(Effect.scoped),
  );
});
