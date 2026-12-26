import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import * as TestConsole from "effect/testing/TestConsole";
import * as Command from "effect/cli/Command";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import { boardCommand } from "./board.ts";

const textEncoder = new TextEncoder();

const runBoardCli = (
  args: ReadonlyArray<string>,
  options: {
    readonly stdinText?: string;
    readonly fetchImpl?: typeof globalThis.fetch;
  } = {},
) => {
  const baseLayer = Layer.mergeAll(
    NodeServices.layer,
    NodeCrypto.layer,
    NetService.layer,
    ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
    Layer.fresh(TestConsole.layer),
    Stdio.layerTest({
      stdin:
        options.stdinText !== undefined
          ? Stream.make(textEncoder.encode(options.stdinText))
          : Stream.empty,
    }),
  );

  return Effect.gen(function* () {
    const exit = yield* Command.runWith(boardCommand, { version: "0.0.0" })(args).pipe(Effect.exit);
    const logs = yield* TestConsole.logLines;
    return { exit, output: logs.join("\n") };
  }).pipe(
    Effect.provideService(HostProcess.Environment, {}),
    options.fetchImpl !== undefined
      ? Effect.provideService(FetchHttpClient.Fetch, options.fetchImpl)
      : (effect) => effect,
    Effect.provide(baseLayer),
  );
};

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("t3 board CLI", (it) => {
  it.effect("rejects passing the scoped token as a positional argument", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-board-cli-pos-" });

      const { exit } = yield* runBoardCli([
        "join",
        "https://fleet.example.com",
        "tok_should_not_be_in_argv",
        "--base-dir",
        baseDir,
      ]);

      assert.isTrue(Exit.isFailure(exit));
    }),
  );

  it.effect("rejects passing a token in the CLI URL query string or fragment", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-board-cli-query-" });

      for (const url of [
        "https://fleet.example.com/join?token=tok_in_query",
        "https://fleet.example.com/join#token=tok_in_fragment",
        "https://fleet.example.com/#/join?token=tok_in_route",
      ]) {
        const { exit } = yield* runBoardCli(["join", url, "--base-dir", baseDir], {
          stdinText: "tok_stdin\n",
        });
        assert.isTrue(Exit.isFailure(exit));
        // Refused for the token in the URL, before any token is read or the board is reached.
        assert.include(String(Exit.isFailure(exit) ? exit.cause : ""), "Do not pass the scoped");
      }
    }),
  );

  it.effect(
    "reads the scoped token from stdin non-interactively and reports updated status copy",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-board-cli-stdin-" });
        const authHeaders: Array<string | null> = [];

        const mockFetch: typeof globalThis.fetch = async (input, init) => {
          const headers = new Headers(input instanceof Request ? input.headers : init?.headers);
          authHeaders.push(headers.get("authorization"));
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        };

        const disconnected = yield* runBoardCli(["status", "--base-dir", baseDir]);
        assert.isTrue(Exit.isSuccess(disconnected.exit));
        assert.include(disconnected.output, "t3 board join <url>");
        assert.notInclude(disconnected.output, "<token>");

        const joined = yield* runBoardCli(
          [
            "join",
            "https://fleet.example.com",
            "--token-stdin",
            "--actor",
            "codex-cli",
            "--human",
            "Alex",
            "--base-dir",
            baseDir,
          ],
          { stdinText: "tok_from_stdin_pipe\n", fetchImpl: mockFetch },
        );
        assert.isTrue(Exit.isSuccess(joined.exit));
        assert.deepEqual(authHeaders, ["Bearer tok_from_stdin_pipe"]);
        assert.include(joined.output, "Connected to Fleet Board as codex-cli via Alex");

        const status = yield* runBoardCli(["status", "--base-dir", baseDir]);
        assert.isTrue(Exit.isSuccess(status.exit));
        assert.include(status.output, "Share PR and milestone activity: on");

        const statusJson = yield* runBoardCli(["status", "--json", "--base-dir", baseDir]);
        assert.isTrue(Exit.isSuccess(statusJson.exit));
        const parsed = JSON.parse(statusJson.output) as {
          readonly state: string;
          readonly boardUrl: string;
          readonly connectedAt: string;
        };
        assert.equal(parsed.state, "connected");
        assert.equal(parsed.boardUrl, "https://fleet.example.com");
        assert.isString(parsed.connectedAt);
      }),
  );

  it.effect("fails cleanly when stdin provides an empty token", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-board-cli-empty-" });

      const { exit } = yield* runBoardCli(
        ["join", "https://fleet.example.com", "--token-stdin", "--base-dir", baseDir],
        { stdinText: "   \n" },
      );

      assert.isTrue(Exit.isFailure(exit));
    }),
  );
});
