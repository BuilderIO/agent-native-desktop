// @effect-diagnostics nodeBuiltinImport:off - EventEmitter and PassThrough emulate a child process in unit tests.
import * as NodeEvents from "node:events";
import * as NodeStream from "node:stream";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import {
  extractClaudeAuthUrl,
  makeClaudeAuthController,
  type ClaudeAuthChildProcess,
  type ClaudeAuthSpawn,
} from "./ClaudeAuth.ts";

class FakeChildProcess extends NodeEvents.EventEmitter implements ClaudeAuthChildProcess {
  readonly stdout = new NodeStream.PassThrough();
  readonly stderr = new NodeStream.PassThrough();
  readonly stdin = new NodeStream.PassThrough();
  killed = false;
  written = "";

  constructor() {
    super();
    this.stdin.on("data", (chunk: Buffer) => {
      this.written += chunk.toString("utf8");
    });
  }

  kill(): boolean {
    this.killed = true;
    return true;
  }
}

describe("extractClaudeAuthUrl", () => {
  it("extracts the https sign-in URL and strips trailing punctuation", () => {
    assert.strictEqual(
      extractClaudeAuthUrl(
        "Opening browser to sign in...\nIf the browser didn't open, visit: https://claude.com/cai/oauth/authorize?code=true&state=abc123.\n",
      ),
      "https://claude.com/cai/oauth/authorize?code=true&state=abc123",
    );
  });

  it("ignores non-https URLs", () => {
    assert.isNull(extractClaudeAuthUrl("visit http://example.com/login"));
  });
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("ClaudeAuth", (it) => {
  it.effect("parses the sign-in URL and finishes when claude auth login exits 0", () =>
    Effect.gen(function* () {
      const child = new FakeChildProcess();
      const spawned: Array<{ command: string; args: ReadonlyArray<string> }> = [];
      const spawn: ClaudeAuthSpawn = (command, args) => {
        spawned.push({ command, args });
        return child;
      };
      const refreshed = yield* Ref.make(0);
      const controller = yield* makeClaudeAuthController({
        instanceId: ProviderInstanceId.make("claudeAgent"),
        resolveBinaryPath: Effect.succeed("/managed/claude"),
        environment: {},
        onAuthChanged: Ref.update(refreshed, (count) => count + 1),
        spawn,
      });

      const started = yield* controller.start("session-1");
      assert.strictEqual(started.phase, "starting");
      assert.deepStrictEqual(spawned, [
        { command: "/managed/claude", args: ["auth", "login", "--claudeai"] },
      ]);

      child.stdout.write(
        "If the browser didn't open, visit: https://claude.com/cai/oauth/authorize?state=xyz\n",
      );
      const waiting = yield* controller.subscribe("session-1").pipe(
        Stream.filter((state) => state.phase === "waiting"),
        Stream.runHead,
      );
      assert.isTrue(Option.isSome(waiting));
      if (Option.isSome(waiting)) {
        assert.strictEqual(
          waiting.value.authorizationUrl,
          "https://claude.com/cai/oauth/authorize?state=xyz",
        );
      }

      child.emit("exit", 0, null);
      const succeeded = yield* controller.subscribe("session-1").pipe(
        Stream.filter((state) => state.phase === "succeeded"),
        Stream.runHead,
      );
      assert.isTrue(Option.isSome(succeeded));
      assert.strictEqual(yield* Ref.get(refreshed), 1);
    }).pipe(Effect.scoped),
  );

  it.effect("writes a pasted sign-in code to stdin via complete and cancels cleanly", () =>
    Effect.gen(function* () {
      const child = new FakeChildProcess();
      const controller = yield* makeClaudeAuthController({
        instanceId: ProviderInstanceId.make("claudeAgent"),
        resolveBinaryPath: Effect.succeed("claude"),
        environment: {},
        onAuthChanged: Effect.void,
        spawn: () => child,
      });

      const started = yield* controller.start("session-1");
      assert.isNotNull(started.flowId);
      const verifying = yield* controller.complete("session-1", {
        flowId: started.flowId!,
        callbackUrl: "auth-code-123#state-xyz",
      });
      assert.strictEqual(verifying.phase, "verifying");
      assert.strictEqual(child.written, "auth-code-123#state-xyz\n");

      const cancelled = yield* controller.cancel("session-1", started.flowId!);
      assert.strictEqual(cancelled.phase, "cancelled");
      assert.isTrue(child.killed);
    }).pipe(Effect.scoped),
  );

  // `claude auth login` answers each of these with an error line and keeps waiting for another,
  // so forwarding one would leave the app on "Checking your account..." until the timeout.
  it.effect("keeps sign-in waiting when the pasted text is not a full code", () =>
    Effect.gen(function* () {
      const child = new FakeChildProcess();
      const controller = yield* makeClaudeAuthController({
        instanceId: ProviderInstanceId.make("claudeAgent"),
        resolveBinaryPath: Effect.succeed("claude"),
        environment: {},
        onAuthChanged: Effect.void,
        spawn: () => child,
      });

      const started = yield* controller.start("session-1");
      const flowId = started.flowId!;
      child.stdout.write("visit: https://claude.com/cai/oauth/authorize?state=xyz\n");
      const current = controller.subscribe("session-1").pipe(
        Stream.filter((state) => state.phase !== "starting"),
        Stream.runHead,
      );
      yield* current;

      for (const [pasted, detail] of [
        ["abc123", /including the # in the middle/u],
        ["abc123#", /including the # in the middle/u],
        ["#state-xyz", /including the # in the middle/u],
        ["http://localhost:54545/callback?code=abc123&state=xyz", /web address/u],
        ["https://platform.claude.com/oauth/code/callback?code=abc123&state=xyz", /web address/u],
      ] as const) {
        const error = yield* Effect.flip(
          controller.complete("session-1", { flowId, callbackUrl: pasted }),
        );
        assert.strictEqual(error.operation, "validate");
        assert.match(error.message, detail);
        const state = yield* current;
        assert.strictEqual(Option.getOrThrow(state).phase, "waiting");
      }
      assert.strictEqual(child.written, "");

      const verifying = yield* controller.complete("session-1", {
        flowId,
        callbackUrl: " abc123#state-xyz ",
      });
      assert.strictEqual(verifying.phase, "verifying");
      assert.strictEqual(child.written, "abc123#state-xyz\n");
    }).pipe(Effect.scoped),
  );

  // An expired or already used code makes the CLI exit non-zero.
  it.effect("offers a fresh link on an immediate retry after the CLI refuses a code", () =>
    Effect.gen(function* () {
      const children = [new FakeChildProcess(), new FakeChildProcess()];
      let spawnCount = 0;
      const controller = yield* makeClaudeAuthController({
        instanceId: ProviderInstanceId.make("claudeAgent"),
        resolveBinaryPath: Effect.succeed("claude"),
        environment: {},
        onAuthChanged: Effect.void,
        spawn: () => children[spawnCount++]!,
      });
      const next = (phase: string) =>
        controller.subscribe("session-1").pipe(
          Stream.filter((state) => state.phase === phase),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        );

      const first = yield* controller.start("session-1");
      children[0]!.stdout.write("visit: https://claude.com/cai/oauth/authorize?state=one\n");
      yield* next("waiting");
      yield* controller.complete("session-1", {
        flowId: first.flowId!,
        callbackUrl: "expired#one",
      });
      children[0]!.emit("exit", 1, null);
      const failed = yield* next("failed");
      assert.strictEqual(failed.message, "Claude sign-in did not finish. Try again.");

      const second = yield* controller.start("session-1");
      assert.notStrictEqual(second.flowId, first.flowId);
      assert.isNull(second.authorizationUrl);
      children[1]!.stdout.write("visit: https://claude.com/cai/oauth/authorize?state=two\n");
      const waiting = yield* next("waiting");
      assert.strictEqual(
        waiting.authorizationUrl,
        "https://claude.com/cai/oauth/authorize?state=two",
      );
      const stale = yield* Effect.flip(
        controller.complete("session-1", { flowId: first.flowId!, callbackUrl: "expired#one" }),
      );
      assert.match(stale.message, /no longer active/u);
      assert.strictEqual(children[1]!.written, "");
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    { exitCode: 0, expectedPhase: "succeeded" as const },
    { exitCode: 1, expectedPhase: "failed" as const },
  ])(
    "does not overwrite $expectedPhase with verifying when claude exits during complete",
    ({ exitCode, expectedPhase }) =>
      Effect.gen(function* () {
        const child = new FakeChildProcess();
        const originalWrite = child.stdin.write.bind(child.stdin);
        child.stdin.write = ((chunk: unknown, ...rest: unknown[]) => {
          const result = (originalWrite as (...args: unknown[]) => boolean)(chunk, ...rest);
          child.emit("exit", exitCode, null);
          return result;
        }) as typeof child.stdin.write;
        const controller = yield* makeClaudeAuthController({
          instanceId: ProviderInstanceId.make("claudeAgent"),
          resolveBinaryPath: Effect.succeed("claude"),
          environment: {},
          onAuthChanged: Effect.void,
          spawn: () => child,
        });

        const started = yield* controller.start("session-1");
        child.stdout.write("visit: https://claude.com/cai/oauth/authorize?state=xyz\n");
        yield* controller.subscribe("session-1").pipe(
          Stream.filter((state) => state.phase === "waiting"),
          Stream.runHead,
        );

        yield* controller.complete("session-1", {
          flowId: started.flowId!,
          callbackUrl: "code#state",
        });
        yield* Effect.yieldNow;
        const settled = yield* controller
          .subscribe("session-1")
          .pipe(Stream.runHead, Effect.map(Option.getOrThrow));
        assert.strictEqual(settled.phase, expectedPhase);
      }).pipe(Effect.scoped),
  );

  it.effect("returns a setup error when writing the pasted code to stdin throws", () =>
    Effect.gen(function* () {
      const child = new FakeChildProcess();
      child.stdin.write = (() => {
        throw new Error("write EPIPE");
      }) as typeof child.stdin.write;
      const controller = yield* makeClaudeAuthController({
        instanceId: ProviderInstanceId.make("claudeAgent"),
        resolveBinaryPath: Effect.succeed("claude"),
        environment: {},
        onAuthChanged: Effect.void,
        spawn: () => child,
      });

      const started = yield* controller.start("session-1");
      child.stdout.write("visit: https://claude.com/cai/oauth/authorize?state=xyz\n");
      yield* controller.subscribe("session-1").pipe(
        Stream.filter((state) => state.phase === "waiting"),
        Stream.runHead,
      );

      const error = yield* Effect.flip(
        controller.complete("session-1", { flowId: started.flowId!, callbackUrl: "code#state" }),
      );
      assert.strictEqual(error.operation, "complete");
      const after = yield* controller
        .subscribe("session-1")
        .pipe(Stream.runHead, Effect.map(Option.getOrThrow));
      assert.strictEqual(after.phase, "waiting");
      // An async EPIPE event on stdin after the CLI exits must not crash the process.
      child.stdin.emit("error", new Error("write EPIPE"));
    }).pipe(Effect.scoped),
  );

  it.effect("waits for stopSessions before publishing succeeded and refreshing auth", () =>
    Effect.gen(function* () {
      const child = new FakeChildProcess();
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const refreshed = yield* Ref.make(0);
      const controller = yield* makeClaudeAuthController({
        instanceId: ProviderInstanceId.make("claudeAgent"),
        resolveBinaryPath: Effect.succeed("claude"),
        environment: {},
        onAuthChanged: Ref.update(refreshed, (count) => count + 1),
        spawn: () => child,
      });

      yield* controller.start(
        "session-1",
        Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
      );
      child.stdout.write("visit: https://claude.com/cai/oauth/authorize?state=xyz\n");
      yield* controller.subscribe("session-1").pipe(
        Stream.filter((state) => state.phase === "waiting"),
        Stream.runHead,
      );

      child.emit("exit", 0, null);
      yield* Deferred.await(entered);
      yield* Effect.yieldNow;

      const midDrain = yield* controller
        .subscribe("session-1")
        .pipe(Stream.runHead, Effect.map(Option.getOrThrow));
      assert.notStrictEqual(midDrain.phase, "succeeded");
      assert.strictEqual(yield* Ref.get(refreshed), 0);

      yield* Deferred.succeed(release, undefined);
      const succeeded = yield* controller.subscribe("session-1").pipe(
        Stream.filter((state) => state.phase === "succeeded"),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );
      assert.strictEqual(succeeded.phase, "succeeded");
      assert.strictEqual(yield* Ref.get(refreshed), 1);
    }).pipe(Effect.scoped),
  );
});
