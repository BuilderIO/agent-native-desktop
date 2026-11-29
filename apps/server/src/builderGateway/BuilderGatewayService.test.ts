// @effect-diagnostics nodeBuiltinImport:off - A loopback request stands in for the browser redirect.
import * as NodeHttp from "node:http";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProviderDriverKind } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as BuilderGatewayService from "./BuilderGatewayService.ts";
import { startFakeGateway, type FakeGateway } from "./fakeGateway.testkit.ts";
import { BUILDER_PI_INSTANCE_ID } from "./piProvider.ts";

const FAKE_RUNTIME_BINARY = "/fake/builder-runtime/bin/pi";
const KEY_MARKER = "bpk-key-marker-not-a-secret";

const layerSecrets = ServerSecretStore.layer.pipe(
  Layer.provideMerge(
    Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "builder-gateway-service-test-" })),
  ),
);

const layerSettings = ServerSettings.layer.pipe(
  Layer.provideMerge(layerSecrets),
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
);

const layerTest = layerSettings.pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const withGateway = <A, E, R>(use: (gateway: FakeGateway) => Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.promise(() =>
      startFakeGateway(() => ({
        rawBody: JSON.stringify({
          models: [
            { publicId: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", provider: "Anthropic" },
          ],
        }),
      })),
    ),
    use,
    (gateway) => Effect.promise(() => gateway.close()),
  );

const makeService = (gateway: FakeGateway) =>
  BuilderGatewayService.make({
    gatewayBaseUrl: gateway.baseUrl,
    ensureRuntime: async () => FAKE_RUNTIME_BINARY,
  });

const callbackOf = (authUrl: string) =>
  new URL(new URL(authUrl).searchParams.get("redirect_url") ?? "");

const returnFromBuilder = (callback: URL, params: Record<string, string>) =>
  Effect.promise(
    () =>
      new Promise<number>((resolve, reject) => {
        const url = new URL(callback);
        for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
        NodeHttp.get(url, (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        }).on("error", reject);
      }),
  );

/** Subscribes before the trigger so the change cannot be missed; settles on the first matching settings. */
const awaitBuilderInstance = (present: boolean) =>
  Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const changes = yield* settings.subscribeChanges;
    return <A, E, R>(trigger: Effect.Effect<A, E, R>) =>
      Effect.gen(function* () {
        yield* trigger;
        const head = yield* Stream.filter(
          changes,
          (current) =>
            (current.providerInstances[BUILDER_PI_INSTANCE_ID] !== undefined) === present,
        ).pipe(Stream.runHead, Effect.timeout("15 seconds"));
        return yield* Option.match(head, {
          onNone: () => Effect.die("Settings stream ended before the Builder instance changed."),
          onSome: Effect.succeed,
        });
      });
  });

describe("BuilderGatewayService", () => {
  it.live("signing in creates a Builder.io instance that routes through the local proxy", () =>
    Effect.scoped(
      withGateway((gateway) =>
        Effect.gen(function* () {
          const service = yield* makeService(gateway);
          const instanceAppears = yield* awaitBuilderInstance(true);
          const { authUrl } = yield* service.beginConnect;
          const authorize = new URL(authUrl);
          assert.strictEqual(authorize.origin, "https://builder.io");
          assert.strictEqual(authorize.pathname, "/cli-auth");
          const callback = callbackOf(authUrl);
          assert.strictEqual(callback.hostname, "127.0.0.1");

          const settings = yield* instanceAppears(
            Effect.map(returnFromBuilder(callback, { "p-key": KEY_MARKER }), (status) =>
              assert.strictEqual(status, 200),
            ),
          );

          const instance = settings.providerInstances[BUILDER_PI_INSTANCE_ID];
          assert.strictEqual(instance?.driver, ProviderDriverKind.make("pi"));
          assert.strictEqual(instance?.displayName, "Builder.io");
          assert.deepInclude(instance?.config as object, { binaryPath: FAKE_RUNTIME_BINARY });
          const names = (instance?.environment ?? []).map((variable) => variable.name);
          assert.include(names, "PI_CODING_AGENT_DIR");
          assert.include(names, "BUILDER_GATEWAY_PROXY_KEY");
          // The account key stays in the secret store and the proxy; the harness never gets it.
          assert.notInclude(JSON.stringify(instance), KEY_MARKER);

          const secrets = yield* ServerSecretStore.ServerSecretStore;
          const stored = yield* secrets.get("builder-private-key");
          assert.strictEqual(
            Option.map(stored, (bytes) => new TextDecoder().decode(bytes)).pipe(
              Option.getOrUndefined,
            ),
            KEY_MARKER,
          );

          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const { stateDir } = yield* ServerConfig.ServerConfig;
          const models = JSON.parse(
            yield* fileSystem.readFileString(path.join(stateDir, "builder-pi", "models.json")),
          );
          assert.strictEqual(models.providers.builder.models[0].id, "claude-sonnet-5-5");

          // Hermes reaches the gateway through the same proxy, with the proxy's bearer and never the key.
          const route = Option.getOrUndefined(yield* service.hermesRoute);
          assert.strictEqual(route?.model, "claude-sonnet-5-5");
          assert.isTrue(route?.baseUrl.startsWith("http://127.0.0.1:") ?? false);
          assert.notInclude(JSON.stringify(route), KEY_MARKER);
        }),
      ),
    ).pipe(Effect.provide(layerTest)),
  );

  it.live("a redirect that carries the wrong nonce is refused and connects nothing", () =>
    Effect.scoped(
      withGateway((gateway) =>
        Effect.gen(function* () {
          const service = yield* makeService(gateway);
          const { authUrl } = yield* service.beginConnect;
          const callback = callbackOf(authUrl);
          const forged = new URL(callback);
          forged.pathname = forged.pathname.replace(/[^/]+$/, "forged");

          assert.strictEqual(yield* returnFromBuilder(forged, { "p-key": KEY_MARKER }), 400);
          assert.strictEqual(yield* returnFromBuilder(callback, {}), 400);
          const settings = yield* (yield* ServerSettings.ServerSettingsService).getSettings;
          assert.isUndefined(settings.providerInstances[BUILDER_PI_INSTANCE_ID]);
        }),
      ),
    ).pipe(Effect.provide(layerTest)),
  );

  it.live("disconnecting removes the instance and forgets the key", () =>
    Effect.scoped(
      withGateway((gateway) =>
        Effect.gen(function* () {
          const service = yield* makeService(gateway);
          const { authUrl } = yield* service.beginConnect;
          const connected = yield* awaitBuilderInstance(true);
          yield* connected(returnFromBuilder(callbackOf(authUrl), { "p-key": KEY_MARKER }));

          const removed = yield* awaitBuilderInstance(false);
          assert.isTrue(Option.isSome(yield* service.hermesRoute));
          yield* removed(service.disconnect);
          assert.isTrue(Option.isNone(yield* service.hermesRoute));
          const secrets = yield* ServerSecretStore.ServerSecretStore;
          assert.isTrue(Option.isNone(yield* secrets.get("builder-private-key")));
        }),
      ),
    ).pipe(Effect.provide(layerTest)),
  );

  it.live("a stored key re-creates the instance when the server starts again", () =>
    Effect.scoped(
      withGateway((gateway) =>
        Effect.gen(function* () {
          const secrets = yield* ServerSecretStore.ServerSecretStore;
          yield* secrets.set("builder-private-key", new TextEncoder().encode(KEY_MARKER));
          // Settings become ready once the server starts them, which is what restoring waits for.
          const instanceAppears = yield* awaitBuilderInstance(true);
          const settings = yield* instanceAppears(
            Effect.andThen(
              (yield* ServerSettings.ServerSettingsService).start,
              makeService(gateway),
            ),
          );
          assert.strictEqual(
            settings.providerInstances[BUILDER_PI_INSTANCE_ID]?.displayName,
            "Builder.io",
          );
        }),
      ),
    ).pipe(Effect.provide(layerTest)),
  );
});
