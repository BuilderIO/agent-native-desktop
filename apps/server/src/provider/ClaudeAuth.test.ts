// @effect-diagnostics nodeBuiltinImport:off - EventEmitter and PassThrough emulate a child process in unit tests.
import * as NodeEvents from "node:events";
import * as NodeStream from "node:stream";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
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
        callbackUrl: "auth-code-123",
      });
      assert.strictEqual(verifying.phase, "verifying");
      assert.strictEqual(child.written, "auth-code-123\n");

      const cancelled = yield* controller.cancel("session-1", started.flowId!);
      assert.strictEqual(cancelled.phase, "cancelled");
      assert.isTrue(child.killed);
    }).pipe(Effect.scoped),
  );
});
