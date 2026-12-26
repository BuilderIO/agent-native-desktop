// oxlint-disable effecttsgo/node-builtin-import -- Computes SHA-256 test fixture digests synchronously.
import * as NodeCrypto from "node:crypto";

import * as EffectNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { makeClaudeInstallation, resolveClaudePlatformKey } from "./ClaudeInstallation.ts";

describe("resolveClaudePlatformKey", () => {
  it("maps macOS, Linux, and Windows targets to Anthropic release keys", () => {
    assert.strictEqual(resolveClaudePlatformKey("darwin", "arm64"), "darwin-arm64");
    assert.strictEqual(resolveClaudePlatformKey("darwin", "x64"), "darwin-x64");
    assert.strictEqual(resolveClaudePlatformKey("linux", "x64", false), "linux-x64");
    assert.strictEqual(resolveClaudePlatformKey("linux", "arm64", true), "linux-arm64-musl");
    assert.strictEqual(resolveClaudePlatformKey("win32", "x64"), "win32-x64");
    assert.isNull(resolveClaudePlatformKey("freebsd", "x64"));
  });
});

it.layer(Layer.mergeAll(NodeServices.layer, EffectNodeCrypto.layer))("ClaudeInstallation", (it) => {
  it.effect("downloads, verifies checksum, activates, and resolves a managed binary", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "claude-install-test-" });
      const binaryBytes = new TextEncoder().encode("#!/bin/sh\necho '2.1.332 (Claude Code)'\n");
      const sha256 = NodeCrypto.createHash("sha256").update(binaryBytes).digest("hex");
      const version = "2.1.332";

      const httpLayer = Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) => {
          if (request.url.endsWith("/latest")) {
            return Effect.succeed(
              HttpClientResponse.fromWeb(request, new Response(version, { status: 200 })),
            );
          }
          if (request.url.endsWith(`/${version}/manifest.json`)) {
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(
                  JSON.stringify({
                    version,
                    platforms: {
                      "darwin-arm64": {
                        binary: "claude",
                        checksum: sha256,
                        size: binaryBytes.byteLength,
                      },
                    },
                  }),
                  { status: 200, headers: { "content-type": "application/json" } },
                ),
              ),
            );
          }
          if (request.url.endsWith(`/${version}/darwin-arm64/claude`)) {
            return Effect.succeed(
              HttpClientResponse.fromWeb(request, new Response(binaryBytes, { status: 200 })),
            );
          }
          return Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response("Not found", { status: 404 })),
          );
        }),
      );

      const envLayer = Layer.mergeAll(
        httpLayer,
        Layer.succeed(HostProcess.Platform, "darwin"),
        Layer.succeed(HostProcess.Architecture, "arm64"),
        Layer.succeed(HostProcess.Environment, { PATH: "" }),
      );

      const installation = yield* makeClaudeInstallation({
        baseDir,
        releaseBaseUrl: "https://example.test/claude-releases",
        validate: () => Effect.void,
      }).pipe(Effect.provide(envLayer));

      const started = yield* installation.start;
      assert.strictEqual(started.phase, "downloading");

      const finished = yield* installation.changes.pipe(
        Stream.filter((state) => state.phase === "succeeded" || state.phase === "failed"),
        Stream.runHead,
      );
      assert.isTrue(Option.isSome(finished));
      if (Option.isSome(finished)) {
        assert.strictEqual(finished.value.phase, "succeeded");
        assert.strictEqual(finished.value.installedVersion, version);
      }

      const resolved = yield* installation.resolveBinaryPath("claude", { PATH: "" });
      assert.strictEqual(resolved, path.join(baseDir, "tools", "claude", version, "claude"));
    }).pipe(Effect.scoped),
  );

  it.effect("fails installation when the downloaded binary fails SHA-256 verification", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "claude-install-bad-hash-" });
      const binaryBytes = new TextEncoder().encode("corrupted-binary");
      const version = "2.1.332";

      const httpLayer = Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) => {
          if (request.url.endsWith("/latest")) {
            return Effect.succeed(
              HttpClientResponse.fromWeb(request, new Response(version, { status: 200 })),
            );
          }
          if (request.url.endsWith(`/${version}/manifest.json`)) {
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(
                  JSON.stringify({
                    version,
                    platforms: {
                      "darwin-arm64": {
                        binary: "claude",
                        checksum: "0".repeat(64),
                        size: binaryBytes.byteLength,
                      },
                    },
                  }),
                  { status: 200, headers: { "content-type": "application/json" } },
                ),
              ),
            );
          }
          return Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response(binaryBytes, { status: 200 })),
          );
        }),
      );

      const envLayer = Layer.mergeAll(
        httpLayer,
        Layer.succeed(HostProcess.Platform, "darwin"),
        Layer.succeed(HostProcess.Architecture, "arm64"),
        Layer.succeed(HostProcess.Environment, { PATH: "" }),
      );

      const installation = yield* makeClaudeInstallation({
        baseDir,
        releaseBaseUrl: "https://example.test/claude-releases",
        validate: () => Effect.void,
      }).pipe(Effect.provide(envLayer));

      yield* installation.start;
      const terminal = yield* installation.changes.pipe(
        Stream.filter((state) => state.phase === "succeeded" || state.phase === "failed"),
        Stream.runHead,
      );
      assert.isTrue(Option.isSome(terminal));
      if (Option.isSome(terminal)) {
        assert.strictEqual(terminal.value.phase, "failed");
        assert.include(terminal.value.message ?? "", "integrity check");
      }
    }).pipe(Effect.scoped),
  );
});
