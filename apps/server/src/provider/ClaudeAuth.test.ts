import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderAuthState } from "@t3tools/contracts/providerSetup";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as TestClock from "effect/testing/TestClock";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import {
  claudeSignInUrl,
  claudeSignInUsesLoopbackCallback,
  extractClaudeSignInUrl,
  makeClaudeAuth,
} from "./ClaudeAuth.ts";

const testLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const owner = "session-1";
const PRINTED_URL = "https://claude.ai/oauth/authorize?abc123";
const OPENED_URL =
  "https://claude.com/cai/oauth/authorize?code=true&redirect_uri=http%3A%2F%2Flocalhost%3A40123%2Fcallback&state=s";
const OPENED_CODE_URL =
  "https://claude.ai/oauth/authorize?code=true&redirect_uri=https%3A%2F%2Fconsole.anthropic.com%2Foauth%2Fcode%2Fcallback&state=s";

// Mirrors `claude auth` 2.1.337 over pipes: a link, a prompt, then the code on stdin.
// In "browser" mode it opens $BROWSER and waits for the localhost callback, a FIFO here.
const fakeClaude = (
  dir: string,
  options: {
    readonly openedUrl?: string;
    readonly skipBrowser?: boolean;
    readonly browserFlags?: string;
    readonly printedLine?: string;
  } = {},
) => `#!/bin/sh
dir='${dir}'
case "$1 $2" in
"auth login")
  echo "$3" > "$dir/method"
  echo $$ > "$dir/pid"
  echo "Opening browser to sign in…"
  ${options.skipBrowser ? ":" : `if [ -n "$BROWSER" ] && [ "$BROWSER" != true ]; then "$BROWSER" ${options.browserFlags ?? ""} '${options.openedUrl ?? OPENED_URL}'; fi`}
  echo "If the browser didn't open, visit:"
  printf '%s\\n' '${options.printedLine ?? PRINTED_URL}'
  printf 'Paste code here if prompted > '
  if [ -e "$dir/callback" ]; then
    read -r done < "$dir/callback"
  else
    IFS= read -r code || { echo "Input ended before a code was pasted."; exit 1; }
    printf '%s' "$code" > "$dir/received"
    [ "$code" = good-code#state ] || exit 1
  fi
  touch "$dir/signed-in"
  echo "Login successful."
  ;;
"auth status")
  if [ -e "$dir/signed-in" ]; then echo '{"loggedIn":true,"authMethod":"claude.ai"}'; exit 0; fi
  echo '{"loggedIn":false,"authMethod":"none"}'; exit 1
  ;;
"auth logout") rm -f "$dir/signed-in" ;;
esac
`;

const makeHarness = Effect.fn("ClaudeAuth.test.makeHarness")(function* (
  options: {
    readonly statusSaysSignedOut?: boolean;
    readonly openedUrl?: string;
    readonly skipBrowser?: boolean;
    readonly browserFlags?: string;
    readonly printedLine?: string;
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-claude-auth-" });
  const binaryPath = `${dir}/claude`;
  const script = fakeClaude(dir, options);
  yield* fs.writeFileString(
    binaryPath,
    options.statusSaysSignedOut ? script.replace('touch "$dir/signed-in"', ":") : script,
    { mode: 0o755 },
  );
  let changes = 0;
  const controller = yield* makeClaudeAuth({
    instanceId: ProviderInstanceId.make("claudeAgent"),
    credentialKey: `claude:home:${dir}`,
    resolveBinaryPath: Effect.succeed(binaryPath),
    environment: { PATH: "/usr/bin:/bin", HOME: dir },
    onChanged: Effect.sync(() => {
      changes++;
    }),
  }).pipe(Effect.provideService(HostProcess.HomeDirectory, dir));
  const waitFor = (predicate: (state: ProviderAuthState) => boolean) =>
    controller
      .subscribe(owner)
      .pipe(Stream.filter(predicate), Stream.runHead, Effect.map(Option.getOrThrow));
  const finished = waitFor(
    (state) =>
      state.phase === "succeeded" || state.phase === "failed" || state.phase === "cancelled",
  );
  const waiting = waitFor((state) => state.phase === "waiting");
  return { fs, dir, controller, waiting, finished, changes: () => changes };
});

it.effect.each(["shutdown", "timeout"] as const)(
  "Claude sign-in interrupted by %s while closing old sessions cannot start the CLI",
  (ending) =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const stopped = yield* Deferred.make<void>();
      const launched = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const controller = yield* makeClaudeAuth({
          instanceId: ProviderInstanceId.make("claudeAgent"),
          credentialKey: "test",
          resolveBinaryPath: Deferred.succeed(launched, undefined).pipe(Effect.as("unused")),
          environment: {},
          onChanged: Effect.void,
        });
        const attempt = yield* controller.start(
          owner,
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Deferred.succeed(stopped, undefined)),
          ),
        );
        yield* Deferred.await(started);
        if (ending === "timeout") {
          yield* TestClock.adjust("10 minutes");
          const failed = yield* controller.subscribe(owner).pipe(
            Stream.filter((s) => s.phase === "failed"),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
          );
          assert.isNull(failed.authorizationUrl);
          const retry = yield* controller.start(owner, Effect.never);
          assert.notStrictEqual(retry.flowId, attempt.flowId);
        }
      }).pipe(Effect.scoped);
      assert.isTrue(yield* Deferred.isDone(stopped));
      assert.isFalse(yield* Deferred.isDone(launched));
    }).pipe(Effect.provide(testLayer)),
);

// The fixtures are /bin/sh scripts.
describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("Claude Code sign-in", () => {
  it.live.each([undefined, "client"] as const)(
    "accepts pasted codes with callbackMode %s and checks auth status",
    (mode) =>
      Effect.gen(function* () {
        const { fs, dir, controller, waiting, finished, changes } = yield* makeHarness();
        yield* controller.start(owner, Effect.void, "claudeai", undefined, mode);
        const prompt = yield* waiting;
        assert.deepInclude(prompt.interaction, {
          type: "browser",
          url: PRINTED_URL,
          acceptsCallback: true,
          callbackKind: "code",
        });
        yield* controller.complete(owner, {
          flowId: prompt.flowId!,
          callbackUrl: " good-code#state ",
        });
        assert.strictEqual((yield* finished).phase, "succeeded");
        assert.strictEqual(yield* fs.readFileString(`${dir}/received`), "good-code#state");
        assert.strictEqual((yield* fs.readFileString(`${dir}/method`)).trim(), "--claudeai");
        assert.strictEqual(changes(), 1);
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live("finishes through the localhost callback when the browser runs on this machine", () =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const { fs, dir, controller, waiting, finished } = yield* makeHarness();
      yield* spawner.exitCode(ChildProcess.make("mkfifo", [`${dir}/callback`]));
      yield* controller.start(owner, Effect.void, undefined, undefined, "server");
      const prompt = yield* waiting;
      assert.deepInclude(prompt.interaction, { url: OPENED_URL, acceptsCallback: false });
      // The browser follows the link and claude.ai redirects to the CLI's own listener.
      yield* fs.writeFileString(`${dir}/callback`, "done\n");
      assert.strictEqual((yield* finished).phase, "succeeded");
      assert.strictEqual((yield* fs.readFileString(`${dir}/method`)).trim(), "--claudeai");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live.each([
    {
      label: "opened URL uses a code callback (with $BROWSER flags)",
      options: { openedUrl: OPENED_CODE_URL, browserFlags: "--new-tab" },
      expectedUrl: OPENED_CODE_URL,
    },
    {
      label: "CLI skips $BROWSER and prints an ANSI-wrapped link",
      options: { skipBrowser: true, printedLine: `\u001b[36mVisit: ${PRINTED_URL}\u001b[0m` },
      expectedUrl: PRINTED_URL,
    },
  ])("accepts a pasted auth code in server mode when $label", ({ options, expectedUrl }) =>
    Effect.gen(function* () {
      const { fs, dir, controller, waiting, finished } = yield* makeHarness(options);
      yield* controller.start(owner, Effect.void, undefined, undefined, "server");
      const prompt = yield* waiting;
      assert.deepInclude(prompt.interaction, {
        type: "browser",
        url: expectedUrl,
        acceptsCallback: true,
        callbackKind: "code",
      });
      yield* controller.complete(owner, { flowId: prompt.flowId!, callbackUrl: "good-code#state" });
      assert.strictEqual((yield* finished).phase, "succeeded");
      assert.strictEqual(yield* fs.readFileString(`${dir}/received`), "good-code#state");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live("fails without echoing a rejected code", () =>
    Effect.gen(function* () {
      const { controller, waiting, finished, changes } = yield* makeHarness();
      yield* controller.start(owner, Effect.void, "claudeai", undefined, "client");
      const prompt = yield* waiting;
      for (const callbackUrl of ["partial", "https://claude.ai/authorize", "bad space#state"]) {
        const error = yield* Effect.flip(
          controller.complete(owner, { flowId: prompt.flowId!, callbackUrl }),
        );
        assert.equal(error.operation, "validate");
        assert.equal((yield* waiting).flowId, prompt.flowId);
      }
      const malformed = yield* Effect.flip(
        controller.complete(owner, { flowId: prompt.flowId!, callbackUrl: "secret code-123" }),
      );
      assert.notInclude(malformed.detail, "secret");
      yield* controller.complete(owner, { flowId: prompt.flowId!, callbackUrl: "rejected#state" });
      const done = yield* finished;
      assert.strictEqual(done.phase, "failed");
      assert.notInclude(JSON.stringify(done), "rejected#state");
      // The CLI ran to the end, so the provider re-probes even though sign-in failed.
      assert.strictEqual(changes(), 1);
      assert.isNull(done.authorizationUrl);
      yield* controller.start(owner);
      const retry = yield* waiting;
      assert.notStrictEqual(retry.flowId, prompt.flowId);
      yield* controller.cancel(owner, retry.flowId!);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live("rejects a Windows pasted code when the CLI still reports signed out", () =>
    Effect.gen(function* () {
      const { controller, waiting, finished } = yield* makeHarness({
        statusSaysSignedOut: true,
      }).pipe(Effect.provideService(HostProcess.Platform, "win32"));
      yield* controller.start(owner, Effect.void, "claudeai", undefined, "server");
      const prompt = yield* waiting;
      assert.deepInclude(prompt.interaction, { callbackKind: "code", url: PRINTED_URL });
      yield* controller.complete(owner, { flowId: prompt.flowId!, callbackUrl: "good-code#state" });
      assert.strictEqual((yield* finished).phase, "failed");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live("fails when the CLI exits 0 but auth status is signed out", () =>
    Effect.gen(function* () {
      const { controller, waiting, finished } = yield* makeHarness({ statusSaysSignedOut: true });
      yield* controller.start(owner, Effect.void, "claudeai", undefined, "client");
      const prompt = yield* waiting;
      yield* controller.complete(owner, { flowId: prompt.flowId!, callbackUrl: "good-code#state" });
      const done = yield* finished;
      assert.strictEqual(done.phase, "failed");
      assert.include(done.message, "did not report a signed-in account");
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live("cancel stops the CLI", () =>
    Effect.gen(function* () {
      const { fs, dir, controller, waiting, changes } = yield* makeHarness();
      yield* controller.start(owner, Effect.void, "claudeai", undefined, "client");
      const prompt = yield* waiting;
      const pid = Number((yield* fs.readFileString(`${dir}/pid`)).trim());
      assert.strictEqual((yield* controller.cancel(owner, prompt.flowId!)).phase, "cancelled");
      assert.throws(() => process.kill(pid, 0));
      // The stopped CLI may have saved an account, so the provider re-probes.
      assert.strictEqual(changes(), 1);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live("a retry after restart belongs only to the new client", () =>
    Effect.gen(function* () {
      const oldId = yield* Effect.gen(function* () {
        const { controller, waiting } = yield* makeHarness();
        yield* controller.start(owner);
        return (yield* waiting).flowId!;
      }).pipe(Effect.scoped);
      const { controller, waiting } = yield* makeHarness();
      yield* controller.start(owner);
      const prompt = yield* waiting;
      assert.notStrictEqual(prompt.flowId, oldId);
      const remote = yield* controller
        .subscribe("other")
        .pipe(Stream.runHead, Effect.map(Option.getOrThrow));
      assert.isNull(remote.authorizationUrl);
      assert.isNull(remote.flowId);
      for (const [client, flowId] of [
        [owner, oldId],
        ["other", prompt.flowId!],
      ] as const) {
        yield* Effect.flip(controller.complete(client, { flowId, callbackUrl: "unused#state" }));
      }
      assert.equal((yield* waiting).flowId, prompt.flowId);
      yield* controller.cancel(owner, prompt.flowId!);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.live("logout runs the CLI's own logout", () =>
    Effect.gen(function* () {
      const { fs, dir, controller, changes } = yield* makeHarness();
      yield* fs.writeFileString(`${dir}/signed-in`, "");
      const state = yield* controller.logout(Effect.void);
      assert.strictEqual(state.message, "Signed out of Claude Code.");
      assert.isFalse(yield* fs.exists(`${dir}/signed-in`));
      assert.strictEqual(changes(), 1);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it("accepts only Anthropic sign-in links", () => {
    assert.strictEqual(claudeSignInUrl(PRINTED_URL), PRINTED_URL);
    assert.strictEqual(claudeSignInUrl(OPENED_URL), OPENED_URL);
    for (const url of [
      "http://claude.ai/oauth/authorize",
      "https://claude.ai.evil.test/oauth",
      "https://user:pass@claude.ai/oauth",
      "javascript:alert(1)",
    ]) {
      assert.isUndefined(claudeSignInUrl(url));
    }
  });

  it("detects whether a Claude sign-in URL uses a loopback callback or a code page", () => {
    const withRedirect = (uri: string) =>
      `https://claude.ai/oauth/authorize?redirect_uri=${encodeURIComponent(uri)}`;
    assert.isTrue(claudeSignInUsesLoopbackCallback(OPENED_URL));
    for (const uri of [
      "http://127.0.0.1:54321/cb",
      "http://[::1]:54321/cb",
      "http://localhost.:54321/cb",
    ]) {
      assert.isTrue(claudeSignInUsesLoopbackCallback(withRedirect(uri)));
    }
    for (const uri of [
      "https://console.anthropic.com/oauth/code/callback",
      "https://platform.claude.com/oauth/code/callback",
      "https://localhost:40123/callback",
      "http://localhost:0/callback",
      "http://user:pass@localhost:40123/callback",
      "http://localhost.evil.test:40123/callback",
    ]) {
      assert.isFalse(claudeSignInUsesLoopbackCallback(withRedirect(uri)));
    }
    assert.isFalse(claudeSignInUsesLoopbackCallback(PRINTED_URL));
    assert.strictEqual(
      extractClaudeSignInUrl(`\u001b[4mOpen (${PRINTED_URL}).\u001b[0m`),
      PRINTED_URL,
    );
  });
});
