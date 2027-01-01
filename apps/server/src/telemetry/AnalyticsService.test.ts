// oxlint-disable effecttsgo/node-builtin-import -- plants damaged files, a pipe and odd modes the way another program would.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HostProcess from "@t3tools/shared/HostProcess";

import type { ManagedPolicyDocument } from "@t3tools/contracts/managedPolicy";

import * as ServerSettings from "../serverSettings.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Stream from "effect/Stream";
import * as ServerConfig from "../config.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { getTelemetryIdentity } from "./Identify.ts";
import * as AnalyticsService from "./AnalyticsService.ts";
import { PRECISION_SHADOW_EVENT } from "./PrecisionShadowReview.ts";

interface RecordedRequest {
  readonly path: string;
  readonly body: {
    readonly event?: string;
    readonly properties?: {
      readonly durationMs?: number;
      readonly clientType?: string;
      readonly serverOs?: string;
      readonly serverArch?: string;
      readonly serverAppVersion?: string;
      readonly serverMode?: string;
      readonly t3CodeVersion?: string;
      readonly wsl?: string;
      readonly serverWslDistro?: string;
    };
  } | null;
}

const threadReadFields = {
  tool: Schema.optionalKey(Schema.String),
  callerProvider: Schema.optionalKey(Schema.String),
  delivery: Schema.optionalKey(Schema.String),
  outcome: Schema.optionalKey(Schema.String),
  errorCode: Schema.optionalKey(Schema.String),
  mode: Schema.optionalKey(Schema.String),
  batchSize: Schema.optionalKey(Schema.Number),
  threadId: Schema.optionalKey(Schema.String),
  durationMs: Schema.optionalKey(Schema.Number),
};
const decodeThreadRead = Schema.decodeUnknownSync(Schema.Struct(threadReadFields));

const SentEventSchema = Schema.Struct({
  publicKey: Schema.String,
  event: Schema.String,
  anonymousId: Schema.String,
  sessionId: Schema.String,
  timestamp: Schema.String,
  properties: Schema.Struct({
    telemetryChannel: Schema.String,
    app: Schema.String,
    appVersion: Schema.String,
    clientType: Schema.String,
    installId: Schema.optionalKey(Schema.String),
    ownerSource: Schema.optionalKey(Schema.String),
    ...threadReadFields,
    observedBy: Schema.optionalKey(Schema.String),
  }),
});
const decodeSentEvent = Schema.decodeEffect(Schema.fromJsonString(SentEventSchema));
type SentEvent = typeof SentEventSchema.Type;
type Respond = (
  request: HttpClientRequest.HttpClientRequest,
) => Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError>;

const respondWithStatus =
  (status: number): Respond =>
  (request) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status })));

const recordTwentyEvents = Effect.gen(function* () {
  const analytics = yield* AnalyticsService.AnalyticsService;
  for (let index = 0; index < 20; index += 1) {
    yield* analytics.record("desktop.app.install_unverified", { durationMs: index });
  }
});

const configuredTelemetryEnv = {
  T3CODE_TELEMETRY_ENABLED: true,
  AGENT_NATIVE_ANALYTICS_ENDPOINT: "http://localhost/track",
};

const analyticsLayerWith = (
  client: HttpClient.HttpClient,
  policy?: ManagedPolicyDocument,
  telemetryEnv: Readonly<Record<string, unknown>> = configuredTelemetryEnv,
) =>
  AnalyticsService.layer.pipe(
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-telemetry-retry-" })),
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(telemetryEnv))),
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(HostProcess.Platform, "win32"),
        Layer.succeed(HostProcess.Architecture, "x64"),
        Layer.succeed(HttpClient.HttpClient, client),
        ManagedPolicy.layerTest(policy),
      ),
    ),
  );

/**
 * Runs `record` (20 events by default), then lets `minutes` of background
 * flushes run against a client that answers every send with `respond`.
 * Returns the sent batches.
 */
const sendFor = <E = never>(
  minutes: number,
  respond: Respond,
  record: Effect.Effect<
    void,
    E,
    AnalyticsService.AnalyticsService | Effect.Services<typeof getTelemetryIdentity>
  > = recordTwentyEvents,
  policy?: ManagedPolicyDocument,
  telemetryEnv?: Parameters<typeof analyticsLayerWith>[2],
) =>
  Effect.gen(function* () {
    const batches: Array<ReadonlyArray<SentEvent>> = [];
    const client = HttpClient.make((request) =>
      Effect.gen(function* () {
        if (request.body._tag === "Uint8Array") {
          const body = yield* decodeSentEvent(new TextDecoder().decode(request.body.body)).pipe(
            Effect.orDie,
          );
          batches.push([body]);
        }
        return yield* respond(request);
      }),
    );
    const runtimeLayer = analyticsLayerWith(client, policy, telemetryEnv);

    yield* Effect.gen(function* () {
      yield* record;
      for (let second = 0; second < minutes * 60; second += 1) {
        yield* TestClock.adjust("1 second");
      }
    }).pipe(Effect.provide(runtimeLayer));
    return batches;
  });

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("AnalyticsService test", (it) => {
  it.effect(
    "ignores a delayed echo of our own Off after a reviewed raise, but honors an external Off",
    () =>
      Effect.gen(function* () {
        const release = yield* Deferred.make<void>();
        const delayedSettings = Layer.effect(
          ServerSettings.ServerSettingsService,
          Effect.map(ServerSettings.ServerSettingsService, (service) => ({
            ...service,
            subscribeChanges: service.subscribeChanges.pipe(
              Effect.map((changes) => changes.pipe(Stream.tap(() => Deferred.await(release)))),
            ),
          })),
        ).pipe(Layer.provide(ServerSettings.layerTest({ telemetryTier: "full" })));
        yield* Effect.gen(function* () {
          const settings = yield* ServerSettings.ServerSettingsService;
          const service = yield* AnalyticsService.AnalyticsService;
          yield* service.setTier({ tier: "off" });
          yield* service.setTier({ tier: "full", raise: true });
          yield* Deferred.succeed(release, undefined);
          yield* TestClock.adjust(1);
          assert.equal((yield* service.status).effectiveTier, "full");
          assert.equal((yield* settings.getSettings).telemetryTier, "full");
          yield* settings.updateSettings({ telemetryTier: "off" });
          yield* TestClock.adjust(1);
          assert.equal((yield* service.status).effectiveTier, "off");
        }).pipe(
          Effect.provide(
            analyticsLayerWith(HttpClient.make(respondWithStatus(204)), undefined, {}).pipe(
              Layer.provideMerge(delayedSettings),
            ),
          ),
          Effect.provideService(HostProcess.Environment, {}),
        );
      }),
  );

  it.effect.each(["minimal", "off"] as const)(
    "drops retries and queued events on an external reduction to %s",
    (tier) =>
      Effect.gen(function* () {
        let attempts = 0;
        const client = HttpClient.make((request) =>
          respondWithStatus(++attempts === 1 ? 503 : 204)(request),
        );
        yield* Effect.gen(function* () {
          const service = yield* AnalyticsService.AnalyticsService;
          const settings = yield* ServerSettings.ServerSettingsService;
          yield* service.record("client.turn.requested");
          yield* service.flush;
          assert.equal(attempts, 1);
          yield* service.record("client.turn.requested");
          yield* settings.updateSettings({ telemetryTier: tier });
          // A second writer restoring the file before the subscription runs is not consent.
          yield* settings.updateSettings({ telemetryTier: "full" });
          yield* TestClock.adjust(1);
          assert.equal((yield* service.status).effectiveTier, tier);
          yield* settings.updateSettings({ telemetryTier: "full" });
          yield* TestClock.adjust(1);
          assert.equal((yield* service.status).effectiveTier, tier);
          yield* service.setTier({
            tier: "full",
            source: "fleet_sync",
            updatedAt: "2026-01-01T00:00:00.000Z",
          });
          assert.equal((yield* service.status).effectiveTier, tier);
          yield* service.setTier({ tier: "full" });
          assert.equal((yield* service.status).effectiveTier, tier);
          yield* service.setTier({ tier: "full", raise: true });
          assert.equal((yield* service.status).effectiveTier, "full");
          yield* service.flush;
          assert.equal(attempts, 1);
          yield* service.record("client.turn.requested");
          yield* service.flush;
          assert.equal(attempts, 2);
          yield* service.record("client.turn.requested");
          yield* service.setTier({ tier: "off" });
          yield* service.setTier({ tier: "full", raise: true });
          yield* TestClock.adjust(1);
          assert.equal((yield* service.status).effectiveTier, "full");
          yield* service.flush;
          assert.equal(attempts, 2);
        }).pipe(
          Effect.provide(
            analyticsLayerWith(client, undefined, {}).pipe(
              Layer.provideMerge(ServerSettings.layerTest({ telemetryTier: "full" })),
            ),
          ),
          Effect.provideService(HostProcess.Environment, {}),
        );
      }),
  );

  it.effect("honors edits, atomic replacements and unreadable settings while running", () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettings.ServerSettingsService;
      const analytics = yield* AnalyticsService.AnalyticsService;
      const fs = yield* FileSystem.FileSystem;
      const { settingsPath } = yield* ServerConfig.ServerConfig;
      const waitForTier = (tier: "off" | "minimal") =>
        analytics.statusChanges.pipe(
          Stream.filter((s) => s.effectiveTier === tier),
          Stream.runHead,
          Effect.timeout("4 seconds"),
        );
      yield* settings.start;
      yield* analytics.setTier({ tier: "full", raise: true });
      yield* fs.writeFileString(settingsPath, '{"telemetryTier":"minimal"}');
      yield* waitForTier("minimal");
      yield* fs.writeFileString(settingsPath + ".next", '{"telemetryTier":"off"}');
      yield* fs.rename(settingsPath + ".next", settingsPath);
      yield* waitForTier("off");
      yield* analytics.setTier({ tier: "full", raise: true });
      yield* fs.writeFileString(settingsPath, '{"telemetryTier":');
      yield* waitForTier("off");
      yield* fs.writeFileString(settingsPath, '{"telemetryTier":"off"}');
      yield* analytics.setTier({ tier: "full", raise: true });
      const changes = yield* settings.subscribeChanges;
      yield* fs.remove(settingsPath);
      yield* fs.makeDirectory(settingsPath);
      yield* waitForTier("off");
      const fallback = yield* changes.pipe(
        Stream.filter((s) => s.telemetryTier === "off"),
        Stream.runHead,
        Effect.timeout("4 seconds"),
      );
      assert.equal(fallback._tag, "Some");
      if (fallback._tag === "Some") assert.isUndefined(fallback.value.telemetryTierUpdatedAt);
      assert.isFalse(yield* analytics.record("client.turn.requested"));
    }).pipe(
      Effect.provide(
        AnalyticsService.layer.pipe(
          Layer.provideMerge(
            ServerSettings.layer.pipe(
              Layer.provide(ServerSecretStore.layer),
              Layer.provide(SqlitePersistence.layerMemory),
              Layer.provideMerge(
                ServerConfig.layerTest(process.cwd(), { prefix: "analytics-settings-" }),
              ),
            ),
          ),
          Layer.provide(ManagedPolicy.layerTest()),
          Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({}))),
          Layer.provide(
            Layer.succeed(HttpClient.HttpClient, HttpClient.make(respondWithStatus(204))),
          ),
        ),
      ),
      Effect.provideService(HostProcess.Environment, {}),
      TestClock.withLive,
    ),
  );
  it.effect(
    "a running server honors an installed telemetry ban even with an enabling environment",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const file = NodePath.join(yield* fs.makeTempDirectoryScoped(), "policy.json");
        let attempts = 0;
        const client = HttpClient.make((request) => {
          attempts += 1;
          return respondWithStatus(204)(request);
        });
        yield* Effect.gen(function* () {
          const service = yield* AnalyticsService.AnalyticsService;
          assert.isTrue(yield* service.record("client.turn.requested"));
          yield* fs.writeFileString(
            file,
            JSON.stringify({
              schemaVersion: 1,
              organization: "Example",
              limits: { telemetry: false },
            }),
          );
          yield* service.statusChanges.pipe(
            Stream.filter((s) => s.lockedBy === "managed_policy"),
            Stream.runHead,
            Effect.timeout("4 seconds"),
          );
          assert.isFalse(yield* service.isEnabled);
          assert.isTrue(
            Exit.isFailure(yield* Effect.exit(service.setTier({ tier: "full", raise: true }))),
          );
          yield* service.flush;
          assert.equal(attempts, 0);
        }).pipe(
          Effect.provide(
            AnalyticsService.layer.pipe(
              Layer.provide(ManagedPolicy.layer),
              Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "analytics-policy-" })),
              Layer.provide(
                ConfigProvider.layer(
                  ConfigProvider.fromUnknown({ T3CODE_DEV_MANAGED_POLICY_PATH: file }),
                ),
              ),
              Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
            ),
          ),
          Effect.provideService(HostProcess.Environment, { T3CODE_TELEMETRY_ENABLED: "true" }),
        );
      }).pipe(TestClock.withLive),
  );

  it.effect.each(["minimal", "off"] as const)(
    "revoking Full to %s during a record and a failed send discards both",
    (tier) =>
      Effect.gen(function* () {
        const blocked = yield* Deferred.make<void>();
        const sending = yield* Deferred.make<void>();
        const resume = yield* Deferred.make<void>();
        let hold = false;
        let attempts = 0;
        const client = HttpClient.make((request) =>
          Effect.gen(function* () {
            attempts++;
            yield* Deferred.succeed(sending, undefined);
            yield* Deferred.await(resume);
            return yield* respondWithStatus(503)(request);
          }),
        );
        yield* Effect.gen(function* () {
          const service = yield* AnalyticsService.AnalyticsService;
          yield* service.setTier({ tier: "full", raise: true });
          yield* service.record("client.turn.requested");
          const flush = yield* service.flush.pipe(Effect.forkChild);
          yield* Deferred.await(sending);
          hold = true;
          const writing = yield* service.record("client.turn.requested").pipe(Effect.forkChild);
          yield* Deferred.await(blocked);
          yield* service.setTier({ tier });
          yield* service.setTier({ tier: "full", raise: true });
          yield* Deferred.succeed(resume, undefined);
          assert.isFalse(yield* Fiber.join(writing));
          yield* Fiber.join(flush);
          yield* service.flush;
          assert.equal(attempts, 1);
        }).pipe(
          Effect.provide(analyticsLayerWith(client, undefined, {})),
          Effect.provideService(HostProcess.Environment, {}),
          Effect.updateService(SecureRandom.SecureRandom, (random) => ({
            ...random,
            uuidV7: new Proxy(random.uuidV7, {
              apply(target, self, args) {
                const uuid: Effect.Effect<string | Uint8Array> = Reflect.apply(target, self, args);
                return hold
                  ? Deferred.succeed(blocked, undefined).pipe(
                      Effect.andThen(Deferred.await(resume)),
                      Effect.andThen(uuid),
                    )
                  : uuid;
              },
            }),
          })),
        );
      }),
  );
  it.effect("batches thread reads by route, provider and result only at Full", () =>
    Effect.gen(function* () {
      const read = {
        tool: "t3_thread_read",
        callerProvider: "codex",
        delivery: "local",
        outcome: "ok",
      };
      const miss = {
        ...read,
        outcome: "error",
        errorCode: "thread_not_found",
        mode: "environment_id",
      };
      const sent = yield* sendFor(
        0,
        respondWithStatus(204),
        Effect.gen(function* () {
          const analytics = yield* AnalyticsService.AnalyticsService;
          yield* analytics.setTier({ tier: "full", raise: true });
          for (const properties of [
            read,
            miss,
            { ...read, delivery: "linked" },
            read,
            miss,
            { ...miss, mode: "missing_prefix" },
            { ...read, callerProvider: "claudeAgent" },
          ]) {
            yield* analytics.record("mcp.tool.invoked", {
              ...properties,
              durationMs: 42,
              threadId: "private",
            });
          }
          yield* analytics.flush;
          yield* analytics.record("mcp.tool.invoked", read);
          yield* analytics.setTier({ tier: "minimal" });
          assert.isFalse(yield* analytics.record("mcp.tool.invoked", read));
          yield* analytics.record("mcp.tool.invoked", miss);
          yield* analytics.flush;
        }),
        undefined,
        {},
      ).pipe(Effect.provideService(HostProcess.Environment, {}));
      assert.deepEqual(
        sent.flat().map(({ properties }) => decodeThreadRead(properties)),
        [
          { ...read, batchSize: 2 },
          { ...miss, batchSize: 2 },
          { ...read, delivery: "linked", batchSize: 1 },
          { ...miss, mode: "missing_prefix", batchSize: 1 },
          { ...read, callerProvider: "claudeAgent", batchSize: 1 },
          miss,
        ],
      );
    }),
  );

  it.effect("stops the rest of a batch after an opt-out even if consent returns", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      const sent = yield* sendFor(
        0,
        (request) =>
          Effect.gen(function* () {
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(resume);
            return yield* respondWithStatus(204)(request);
          }),
        Effect.gen(function* () {
          const analytics = yield* AnalyticsService.AnalyticsService;
          yield* analytics.setTier({ tier: "minimal", raise: true });
          yield* recordTwentyEvents;
          const flush = yield* analytics.flush.pipe(Effect.forkChild);
          yield* Deferred.await(started);
          yield* analytics.setTier({ tier: "off" });
          yield* analytics.setTier({ tier: "minimal", raise: true });
          yield* Deferred.succeed(resume, undefined);
          yield* Fiber.join(flush);
        }),
        undefined,
        {},
      ).pipe(Effect.provideService(HostProcess.Environment, {}));
      // Only the requests already in flight when consent was withdrawn may finish.
      assert.isAtMost(sent.length, 5);
    }),
  );

  it.effect("discards queued events across opt-out and rejects an unapproved fleet raise", () =>
    Effect.gen(function* () {
      const sent = yield* sendFor(
        0,
        respondWithStatus(204),
        Effect.gen(function* () {
          const analytics = yield* AnalyticsService.AnalyticsService;
          yield* analytics.setTier({ tier: "full", raise: true });
          assert.isTrue(
            yield* analytics.recordError({
              runtime: "server",
              source: "provider.run",
              errorTag: "Failure",
            }),
          );
          assert.isTrue(yield* analytics.record("feature.used", { feature: "discarded" }));
          yield* analytics.setTier({ tier: "off" });
          assert.isFalse(yield* analytics.isEnabled);
          const status = yield* analytics.setTier({
            tier: "full",
            source: "fleet_sync",
            raise: true,
          });
          assert.equal(status.effectiveTier, "off");
          yield* analytics.setTier({ tier: "minimal", raise: true });
          assert.isFalse(
            yield* analytics.recordError({
              runtime: "server",
              source: "provider.run",
              errorTag: "Failure",
            }),
          );
          assert.isFalse(yield* analytics.record("not.a.listed.event"));
          assert.isTrue(yield* analytics.record("client.turn.requested"));
          yield* analytics.flush;
        }),
        undefined,
        {},
      ).pipe(Effect.provideService(HostProcess.Environment, {}));
      assert.deepEqual(
        sent.flat().map((entry) => entry.event),
        ["client.turn.requested"],
      );
    }),
  );

  it.effect("waits for desktop shell consent and honors a late telemetry opt-out", () =>
    Effect.gen(function* () {
      const env: NodeJS.ProcessEnv = { T3CODE_DESKTOP_SHELL_DISCOVERY_PENDING: "1" };
      const batches = yield* sendFor(
        0,
        respondWithStatus(204),
        Effect.gen(function* () {
          const analytics = yield* AnalyticsService.AnalyticsService;
          yield* analytics.record("onboarding.stage_viewed");
          yield* analytics.flush;
          env.T3CODE_TELEMETRY_ENABLED = "false";
          delete env.T3CODE_DESKTOP_SHELL_DISCOVERY_PENDING;
          yield* analytics.record("onboarding.skipped");
          yield* analytics.flush;
          env.T3CODE_TELEMETRY_ENABLED = "true";
          yield* analytics.record("app_entered");
          yield* analytics.flush;
        }),
      ).pipe(Effect.provideService(HostProcess.Environment, env));
      assert.deepEqual(
        batches.flat().map((event) => event.event),
        ["app_entered"],
      );
    }),
  );

  it.effect("sends nothing while DO_NOT_TRACK is set", () =>
    Effect.gen(function* () {
      const env: NodeJS.ProcessEnv = { DO_NOT_TRACK: "1" };
      const batches = yield* sendFor(
        0,
        respondWithStatus(204),
        Effect.gen(function* () {
          const analytics = yield* AnalyticsService.AnalyticsService;
          yield* analytics.record("onboarding.plan_connected");
          yield* analytics.flush;
          env.DO_NOT_TRACK = "0";
          yield* analytics.record("app_entered");
          yield* analytics.flush;
        }),
      ).pipe(Effect.provideService(HostProcess.Environment, env));
      assert.deepEqual(
        batches.flat().map((event) => event.event),
        ["app_entered"],
      );
    }),
  );

  it.effect(
    "hands the renderer a recording config only while telemetry and a PostHog key are on",
    () =>
      Effect.gen(function* () {
        const client = HttpClient.make((request) => respondWithStatus(204)(request));
        const configWith = (env: Readonly<Record<string, unknown>>) =>
          Effect.gen(function* () {
            const analytics = yield* AnalyticsService.AnalyticsService;
            return yield* analytics.recordingConfig;
          }).pipe(
            Effect.provide(
              analyticsLayerWith(client, undefined, { ...configuredTelemetryEnv, ...env }),
            ),
          );
        const keyed = {
          AGENT_NATIVE_POSTHOG_API_KEY: "phc_test_key_value",
          AGENT_NATIVE_POSTHOG_HOST: "https://posthog.example.test/",
        };

        const on = yield* configWith(keyed);
        assert.equal(on?.apiKey, "phc_test_key_value");
        assert.equal(on?.host, "https://posthog.example.test");
        assert.isString(on?.distinctId);

        assert.isNull(yield* configWith({}));
        assert.isNull(yield* configWith({ ...keyed, T3CODE_TELEMETRY_ENABLED: "false" }));
        assert.isNull(yield* configWith({ ...keyed, AGENT_NATIVE_TELEMETRY: "0" }));
        assert.isNull(yield* configWith({ ...keyed, DO_NOT_TRACK: "1" }));
      }),
  );

  it.effect(
    "sends nothing when a managed policy turns telemetry off, despite the environment",
    () =>
      Effect.gen(function* () {
        const policy = { schemaVersion: 1, organization: "Example Corp" } as const;
        const allowed = yield* sendFor(1, respondWithStatus(204), recordTwentyEvents, {
          ...policy,
          limits: { telemetry: true },
        });
        assert.equal(allowed.length, 20);
        const denied = yield* sendFor(1, respondWithStatus(204), recordTwentyEvents, {
          ...policy,
          limits: { telemetry: false },
        });
        assert.deepEqual(denied, []);
      }),
  );

  it.effect("sends nothing on a CI runner unless the environment opts in", () =>
    Effect.gen(function* () {
      const onCi = (telemetryEnv: Parameters<typeof analyticsLayerWith>[2]) =>
        sendFor(1, respondWithStatus(204), recordTwentyEvents, undefined, telemetryEnv).pipe(
          Effect.provideService(HostProcess.Environment, { GITHUB_ACTIONS: "true" }),
        );
      assert.deepEqual(yield* onCi({}), []);
      assert.equal((yield* onCi({ T3CODE_TELEMETRY_ENABLED: true })).length, 20);
    }),
  );

  it.effect("a rejected event does not drop its transiently failed neighbours", () =>
    Effect.gen(function* () {
      let sends = 0;
      const respond: Respond = (request) => {
        sends += 1;
        return respondWithStatus(sends === 1 ? 400 : sends <= 20 ? 503 : 204)(request);
      };
      const batches = yield* sendFor(10, respond);
      // 20 first attempts, then the 19 transient failures once more; the rejected one never repeats.
      assert.equal(batches.length, 39);
    }),
  );

  it.effect("shutdown stops waiting for a telemetry endpoint that never answers", () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const context = yield* Layer.buildWithScope(
        analyticsLayerWith(HttpClient.make(() => Effect.never)),
        scope,
      );
      yield* recordTwentyEvents.pipe(Effect.provide(context));

      const shutdown = yield* Scope.close(scope, Exit.void).pipe(Effect.forkChild);
      yield* TestClock.adjust("1 second");
      yield* Fiber.join(shutdown);
    }),
  );

  it.effect("flush drains all buffered events across multiple batches", () =>
    Effect.gen(function* () {
      const capturedRequests: Array<RecordedRequest> = [];
      const layerServerConfig = ServerConfig.layerTest(process.cwd(), {
        prefix: "t3-telemetry-base-",
      });

      const layerTelemetry = AnalyticsService.layer.pipe(Layer.provideMerge(layerServerConfig));
      const layerConfig = ConfigProvider.layer(
        ConfigProvider.fromUnknown({
          T3CODE_TELEMETRY_ENABLED: true,
          AGENT_NATIVE_ANALYTICS_ENDPOINT: "http://localhost/track",
          T3CODE_TELEMETRY_FLUSH_BATCH_SIZE: 20,
          // A name its user chose; only the family may leave the machine.
          WSL_DISTRO_NAME: "Acme-Client-Secret-Ubuntu",
        }),
      );
      const layerBatchServer = HttpServer.serve(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          if (request.method !== "POST") {
            return HttpServerResponse.empty({ status: 404 });
          }

          const payload = yield* request.json.pipe(
            Effect.map((body) => body as RecordedRequest["body"]),
            Effect.orElseSucceed(() => null),
          );

          capturedRequests.push({ path: request.url, body: payload });

          return HttpServerResponse.jsonUnsafe({});
        }),
      );
      const layerRuntime = layerTelemetry.pipe(
        Layer.provide(layerConfig),
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(HostProcess.Platform, "linux"),
            Layer.succeed(HostProcess.Architecture, "arm64"),
            ManagedPolicy.layerTest(),
          ),
        ),
        Layer.provideMerge(NodeHttpServer.layerTest),
      );

      yield* Effect.gen(function* () {
        yield* Layer.launch(layerBatchServer).pipe(Effect.forkScoped);
        const { distinctId } = yield* getTelemetryIdentity;
        assert.equal(distinctId !== null, true);
        const analytics = yield* AnalyticsService.AnalyticsService;

        for (let index = 0; index < 45; index += 1) {
          yield* analytics.record("onboarding.account_action", { durationMs: index });
        }

        yield* analytics.flush;
      }).pipe(Effect.provide(layerRuntime));

      const eventRequests = capturedRequests.filter(
        (
          request,
        ): request is RecordedRequest & { readonly body: NonNullable<RecordedRequest["body"]> } =>
          request.body?.event === "onboarding.account_action",
      );
      assert.equal(eventRequests.length, 45);
      assert.equal(
        eventRequests.every((request) => request.path.endsWith("/track")),
        true,
      );
      const sorted = eventRequests
        .map((request) => request.body.properties?.durationMs)
        .filter((index): index is number => typeof index === "number")
        .toSorted((a, b) => a - b);
      assert.deepEqual(
        sorted,
        Array.from({ length: 45 }, (_, index) => index),
      );
      assert.equal(
        eventRequests.every((request) => request.body.properties?.clientType === "cli-web-client"),
        true,
      );
      assert.equal(
        eventRequests.every(
          (request) =>
            request.body.properties?.serverOs === "Linux" &&
            request.body.properties.serverArch === "arm64" &&
            request.body.properties.serverAppVersion === request.body.properties.t3CodeVersion &&
            request.body.properties.serverMode === "web" &&
            request.body.properties.wsl === "other" &&
            request.body.properties.serverWslDistro === "other",
        ),
        true,
      );
      assert.equal(JSON.stringify(eventRequests).includes("Acme-Client-Secret-Ubuntu"), false);
    }),
  );

  it.effect("does not send batch requests when telemetry is disabled", () =>
    Effect.gen(function* () {
      const capturedPaths: Array<string> = [];
      const layerServerConfig = ServerConfig.layerTest(process.cwd(), {
        prefix: "t3-telemetry-disabled-",
      });
      const layerTelemetry = AnalyticsService.layer.pipe(Layer.provideMerge(layerServerConfig));
      const layerConfig = ConfigProvider.layer(
        ConfigProvider.fromUnknown({
          T3CODE_TELEMETRY_ENABLED: false,
          AGENT_NATIVE_ANALYTICS_ENDPOINT: "http://localhost/track",
        }),
      );
      const layerBatchServer = HttpServer.serve(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          capturedPaths.push(request.url);
          return HttpServerResponse.jsonUnsafe({});
        }),
      );
      const layerRuntime = layerTelemetry.pipe(
        Layer.provide(layerConfig),
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(HostProcess.Platform, "linux"),
            Layer.succeed(HostProcess.Architecture, "arm64"),
            ManagedPolicy.layerTest(),
          ),
        ),
        Layer.provideMerge(NodeHttpServer.layerTest),
      );

      yield* Effect.gen(function* () {
        yield* Layer.launch(layerBatchServer).pipe(Effect.forkScoped);
        const analytics = yield* AnalyticsService.AnalyticsService;
        yield* analytics.record("onboarding.plan_selected", { index: 1 });
        yield* analytics.flush;
      }).pipe(Effect.provide(layerRuntime));

      assert.deepEqual(capturedPaths, []);
    }),
  );

  const captureWith = (
    env: Readonly<Record<string, unknown>>,
    record = Effect.gen(function* () {
      yield* recordTwentyEvents;
      const analytics = yield* AnalyticsService.AnalyticsService;
      yield* analytics.recordOwners([{ source: "connect", ownerId: "a".repeat(64) }], "server");
    }),
    statusFor: (url: string, body: string) => number = () => 204,
  ) =>
    Effect.gen(function* () {
      const requests: Array<{
        readonly url: string;
        readonly headers: HttpClientRequest.HttpClientRequest["headers"];
        readonly body: string;
      }> = [];
      const client = HttpClient.make((request) => {
        const body =
          request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
        requests.push({ url: request.url, headers: request.headers, body });
        return respondWithStatus(statusFor(request.url, body))(request);
      });
      yield* Effect.gen(function* () {
        yield* record;
        const analytics = yield* AnalyticsService.AnalyticsService;
        yield* analytics.flush;
        yield* TestClock.adjust("1 minute");
      }).pipe(
        Effect.provide(analyticsLayerWith(client, undefined, env)),
        Effect.provideService(HostProcess.Environment, {}),
      );
      return requests;
    });

  it.effect("is on by default and posts one event per request to Agent-Native Analytics", () =>
    Effect.gen(function* () {
      const requests = yield* captureWith({});
      assert.equal(requests.length, 21);
      const first = requests[0];
      assert.equal(first?.url, "https://analytics.agent-native.com/track");
      assert.deepEqual(first?.headers["content-type"], "application/json");
      const body = JSON.parse(first?.body ?? "{}") as Record<string, unknown>;
      assert.deepEqual(Object.keys(body).toSorted(), [
        "anonymousId",
        "event",
        "properties",
        "publicKey",
        "sessionId",
        "timestamp",
      ]);
      assert.equal(body.publicKey, "anpk_dc523e34b99bc34d76e82d94c46593544e4a8509a4bfc93c");
      assert.match(String(body.timestamp), /^\d{4}-\d{2}-\d{2}T/);
      assert.equal((body.properties as Record<string, unknown>).app, "agent-native-desktop");
      const sessions = new Set(requests.map((r) => JSON.parse(r.body).sessionId));
      const anonymous = new Set(requests.map((r) => JSON.parse(r.body).anonymousId));
      assert.equal(sessions.size, 1);
      assert.equal(anonymous.size, 1);
    }),
  );

  it.effect("honors the endpoint and public key overrides", () =>
    Effect.gen(function* () {
      const requests = yield* captureWith({
        AGENT_NATIVE_ANALYTICS_ENDPOINT: "https://analytics.example.test/track",
        AGENT_NATIVE_ANALYTICS_PUBLIC_KEY: "anpk_override",
      });
      assert.equal(requests[0]?.url, "https://analytics.example.test/track");
      assert.equal(JSON.parse(requests[0]?.body ?? "{}").publicKey, "anpk_override");
    }),
  );

  it.effect.each([
    { name: "T3CODE_TELEMETRY_ENABLED=false", env: { T3CODE_TELEMETRY_ENABLED: "false" } },
    { name: "AGENT_NATIVE_TELEMETRY=0", env: { AGENT_NATIVE_TELEMETRY: "0" } },
    { name: "AGENT_NATIVE_TELEMETRY=false", env: { AGENT_NATIVE_TELEMETRY: "false" } },
    { name: "DO_NOT_TRACK=1", env: { DO_NOT_TRACK: "1" } },
  ])("makes no HTTP request when $name", ({ env }) =>
    Effect.gen(function* () {
      assert.deepEqual(yield* captureWith(env), []);
    }),
  );

  it.effect("never sends to an upstream T3 or third-party telemetry host when unconfigured", () =>
    Effect.gen(function* () {
      const requests = yield* captureWith({});
      assert.isAbove(requests.length, 0);
      for (const { url } of requests) {
        assert.equal(new URL(url).hostname, "analytics.agent-native.com");
        assert.notMatch(url, /t3\.codes|posthog|axiom|amplitude/i);
      }
    }),
  );

  it.effect(
    "keeps anonymous reports separate from linked events and each other at every sink",
    () =>
      Effect.gen(function* () {
        let failedOnce = false;
        const requests = yield* captureWith(
          {
            AGENT_NATIVE_ANALYTICS_ENDPOINT: "https://analytics.example.test/track",
            AGENT_NATIVE_POSTHOG_API_KEY: "phc_test_key_value",
            AGENT_NATIVE_POSTHOG_HOST: "https://posthog.example.test/",
            AGENT_NATIVE_AMPLITUDE_API_KEY: "amp_test_key_value",
            AGENT_NATIVE_AMPLITUDE_ENDPOINT: "https://amplitude.example.test/2/httpapi",
          },
          Effect.gen(function* () {
            const analytics = yield* AnalyticsService.AnalyticsService;
            yield* analytics.record("onboarding.app_connect_failed");
            yield* analytics.record("onboarding.plan_failed", {}, { anonymous: true });
            yield* analytics.record("desktop.app.open_failed", {}, { anonymous: true });
          }),
          (url, body) => {
            if (
              !failedOnce &&
              url.includes("amplitude.example") &&
              body.includes("onboarding.plan_failed")
            ) {
              failedOnce = true;
              return 503;
            }
            return 204;
          },
        );
        const linked = JSON.parse(
          requests.find(
            (r) =>
              r.url.includes("analytics.example") &&
              r.body.includes("onboarding.app_connect_failed"),
          )!.body,
        ) as { anonymousId: string; sessionId: string };
        const reports = new Set<string>();
        for (const name of ["onboarding.plan_failed", "desktop.app.open_failed"]) {
          const sends = requests.filter((r) => r.body.includes(name));
          assert.equal(sends.length, name === "onboarding.plan_failed" ? 4 : 3);
          assert.equal(new Set(sends.map((r) => r.url)).size, 3);
          const first = JSON.parse(
            sends.find((r) => r.url.includes("analytics.example"))!.body,
          ) as { properties: { eventId: string } };
          const id = first.properties.eventId;
          assert.isString(id);
          reports.add(id);
          for (const { body } of sends) {
            assert.include(body, id);
            assert.notInclude(body, linked.anonymousId);
            assert.notInclude(body, linked.sessionId);
            assert.notInclude(body, "installId");
            for (const field of [
              "platform",
              "serverOs",
              "arch",
              "clientType",
              "serverMode",
              "serverArch",
              "wsl",
              "serverWslDistro",
            ]) {
              assert.notInclude(body, JSON.stringify(field));
            }
            assert.notInclude(body, "onboarding.app_connect_failed");
            assert.notInclude(
              body,
              name === "onboarding.plan_failed"
                ? "desktop.app.open_failed"
                : "onboarding.plan_failed",
            );
          }
        }
        assert.equal(reports.size, 2);
        const retries = requests.filter(
          (r) => r.url.includes("amplitude.example") && r.body.includes("onboarding.plan_failed"),
        );
        assert.equal(retries.length, 2);
        assert.equal(retries[0]!.body, retries[1]!.body);
        assert.equal(
          requests.filter((r) => r.body.includes("onboarding.app_connect_failed")).length,
          3,
        );
      }),
  );

  it.effect("sends the follow-up signal later, alone, with nothing that places it", () =>
    Effect.gen(function* () {
      const env = {
        AGENT_NATIVE_ANALYTICS_ENDPOINT: "https://analytics.example.test/track",
        AGENT_NATIVE_POSTHOG_API_KEY: "phc_test_key_value",
        AGENT_NATIVE_POSTHOG_HOST: "https://posthog.example.test/",
        AGENT_NATIVE_AMPLITUDE_API_KEY: "amp_test_key_value",
        AGENT_NATIVE_AMPLITUDE_ENDPOINT: "https://amplitude.example.test/2/httpapi",
      };
      const record = (wait: "4 minutes" | "2 hours") =>
        Effect.gen(function* () {
          const analytics = yield* AnalyticsService.AnalyticsService;
          yield* TestClock.adjust("5 hours");
          yield* analytics.record("onboarding.app_connect_failed");
          yield* analytics.record(
            PRECISION_SHADOW_EVENT,
            { outcome: "abstain" },
            { anonymous: true },
          );
          yield* TestClock.adjust(wait);
        });
      const sent = yield* captureWith(env, record("2 hours"));
      const shadow = sent.filter((r) => r.body.includes(PRECISION_SHADOW_EVENT));
      assert.equal(shadow.length, 3);
      for (const request of shadow) {
        assert.notProperty(request.headers, "traceparent");
        assert.notProperty(request.headers, "b3");
        assert.notProperty(request.headers, "x-b3-traceid");
      }
      const bodyFor = (host: string) => JSON.parse(shadow.find((r) => r.url.includes(host))!.body);
      const agentNative = bodyFor("analytics.example");
      const posthog = bodyFor("posthog.example");
      const amplitude = bodyFor("amplitude.example");

      const id = agentNative.properties.eventId as string;
      assert.equal(id[14], "4");
      const day = "1970-01-01T00:00:00.000Z";
      const fields = [
        "app",
        "app_name",
        "app_surface",
        "buildOrigin",
        "eventId",
        "outcome",
        "product",
        "telemetryChannel",
      ];
      assert.deepEqual(Object.keys(agentNative.properties).toSorted(), fields);
      assert.deepEqual(
        [agentNative.anonymousId, agentNative.sessionId, agentNative.timestamp],
        [id, id, day],
      );
      assert.deepEqual(
        Object.keys(posthog.properties).toSorted(),
        [
          ...fields,
          "$app_name",
          "$geoip_disable",
          "$insert_id",
          "$ip",
          "$lib",
          "$process_person_profile",
        ].toSorted(),
      );
      assert.deepEqual(
        [posthog.distinct_id, posthog.timestamp, posthog.properties.$ip],
        [id, day, "0.0.0.0"],
      );
      assert.isTrue(posthog.properties.$geoip_disable);
      assert.lengthOf(amplitude.events, 1);
      assert.deepEqual(Object.keys(amplitude.events[0]).toSorted(), [
        "device_id",
        "event_properties",
        "event_type",
        "insert_id",
        "time",
        "user_id",
      ]);
      assert.deepEqual(Object.keys(amplitude.events[0].event_properties).toSorted(), fields);
      assert.deepEqual(
        [amplitude.events[0].device_id, amplitude.events[0].user_id, amplitude.events[0].time],
        [id, id, 0],
      );

      // Not yet due when the app closes: not flushed, and left for the next start.
      const quit = yield* captureWith(env, record("4 minutes"));
      assert.isFalse(quit.some((r) => r.body.includes(PRECISION_SHADOW_EVENT)));
      const off = yield* captureWith(
        { ...env, T3CODE_TELEMETRY_ENABLED: "false" },
        record("2 hours"),
      );
      assert.lengthOf(off, 0);
    }),
  );

  it.effect("fans out events to PostHog and Amplitude when keys are configured", () =>
    Effect.gen(function* () {
      const requests = yield* captureWith({
        AGENT_NATIVE_ANALYTICS_ENDPOINT: "https://analytics.example.test/track",
        AGENT_NATIVE_POSTHOG_API_KEY: "phc_test_key_value",
        AGENT_NATIVE_POSTHOG_HOST: "https://posthog.example.test/",
        AGENT_NATIVE_AMPLITUDE_API_KEY: "amp_test_key_value",
        AGENT_NATIVE_AMPLITUDE_ENDPOINT: "https://amplitude.example.test/2/httpapi",
      });

      const anRequests = requests.filter((r) => r.url === "https://analytics.example.test/track");
      const phRequests = requests.filter((r) => r.url === "https://posthog.example.test/capture/");
      const ampRequests = requests.filter(
        (r) => r.url === "https://amplitude.example.test/2/httpapi",
      );

      assert.equal(anRequests.length, 21);
      assert.equal(phRequests.length, 21);
      assert.equal(ampRequests.length, 2);

      const anBody = JSON.parse(anRequests[0]!.body) as {
        event: string;
        anonymousId: string;
        sessionId: string;
        properties: { eventId: string; app: string };
      };
      const phBody = JSON.parse(phRequests[0]!.body) as {
        api_key: string;
        event: string;
        distinct_id: string;
        properties: {
          eventId: string;
          $insert_id: string;
          $session_id: string;
          $process_person_profile: boolean;
        };
      };
      const ampBody = JSON.parse(ampRequests[0]!.body) as {
        api_key: string;
        events: Array<{
          event_type: string;
          device_id: string;
          user_id: string;
          insert_id: string;
          time: number;
          event_properties: { eventId: string; sessionId: string; app: string };
        }>;
      };

      assert.equal(phBody.api_key, "phc_test_key_value");
      assert.equal(phBody.event, anBody.event);
      assert.equal(phBody.distinct_id, anBody.anonymousId);
      assert.equal(phBody.properties.$insert_id, anBody.properties.eventId);
      assert.equal(phBody.properties.$session_id, anBody.sessionId);
      assert.equal(phBody.properties.$process_person_profile, false);

      assert.equal(ampBody.api_key, "amp_test_key_value");
      assert.equal(ampBody.events.length, 20);
      assert.equal(ampBody.events[0]!.event_type, anBody.event);
      assert.equal(ampBody.events[0]!.device_id, anBody.anonymousId);
      assert.equal(ampBody.events[0]!.user_id, anBody.anonymousId);
      assert.equal(ampBody.events[0]!.insert_id, anBody.properties.eventId);
      assert.equal(ampBody.events[0]!.event_properties.sessionId, anBody.sessionId);
      assert.equal(ampBody.events[0]!.event_properties.app, "agent-native-desktop");
      assert.isNumber(ampBody.events[0]!.time);
    }),
  );

  {
    const sinkEnv = {
      AGENT_NATIVE_ANALYTICS_ENDPOINT: "https://analytics.example.test/track",
      AGENT_NATIVE_POSTHOG_API_KEY: "phc_test_key_value",
      AGENT_NATIVE_POSTHOG_HOST: "https://posthog.example.test",
      AGENT_NATIVE_AMPLITUDE_API_KEY: "amp_test_key_value",
      AGENT_NATIVE_AMPLITUDE_ENDPOINT: "https://amplitude.example.test/2/httpapi",
    };
    const FIRST_PARTY = "https://analytics.example.test/track";
    const markers = {
      expected: "SYNTH-EXPECTED-7f3a",
      actual: "SYNTH-ACTUAL-7f3a",
      workaround: "SYNTH-WORKAROUND-7f3a",
      summary: "SYNTH-SUMMARY-7f3a",
      freeText: "SYNTH-FREETEXT-7f3a",
      excerpt: "SYNTH-EXCERPT-7f3a",
    };
    const report = {
      kind: "bug",
      subject: "general",
      expected: markers.expected,
      actual: markers.actual,
      workaround: markers.workaround,
      summary: markers.summary,
      freeText: markers.freeText,
      userRequested: true,
      source: "mcp",
      trace: {
        turns: 1,
        textTurns: 1,
        truncated: false,
        entries: [{ turn: 1, type: "user", length: 20, text: markers.excerpt }],
      },
    };

    it.effect("sends report text to Agent-Native Analytics only, never PostHog or Amplitude", () =>
      Effect.gen(function* () {
        const requests = yield* captureWith(
          sinkEnv,
          Effect.gen(function* () {
            const analytics = yield* AnalyticsService.AnalyticsService;
            const queued = yield* analytics.record("agent.feedback", report);
            assert.isTrue(queued);
            yield* analytics.record("desktop.app.install_started", { index: 1 });
          }),
        );
        const carrying = requests.filter((request) => request.body.includes("agent.feedback"));
        assert.deepEqual(
          carrying.map((request) => request.url),
          [FIRST_PARTY],
        );
        assert.isFalse(carrying[0]!.body.includes("installId"));
        for (const marker of Object.values(markers)) {
          const urls = requests
            .filter((request) => request.body.includes(marker))
            .map((request) => request.url);
          // Only the reviewed fields belong to a report. Extra caller fields reach no sink.
          const allowed = marker !== markers.summary && marker !== markers.freeText;
          assert.deepEqual(urls, allowed ? [FIRST_PARTY] : [], marker);
        }
        // Other events still reach every sink.
        const ordinary = requests.filter((request) =>
          request.body.includes("desktop.app.install_started"),
        );
        assert.equal(new Set(ordinary.map((request) => request.url)).size, 3);
      }),
    );

    it.effect("sends a person's own mod idea to Agent-Native Analytics only", () =>
      Effect.gen(function* () {
        const marker = "SYNTH-IDEA-7f3a";
        const requests = yield* captureWith(
          sinkEnv,
          Effect.gen(function* () {
            const analytics = yield* AnalyticsService.AnalyticsService;
            const queued = yield* analytics.record(
              "agent.feedback",
              { ...report, source: "user", expected: marker, trace: null },
              { anonymous: true },
            );
            assert.isTrue(queued);
          }),
        );
        const urls = requests
          .filter((request) => request.body.includes(marker))
          .map((request) => request.url);
        assert.isAbove(urls.length, 0);
        assert.deepEqual(new Set(urls), new Set([FIRST_PARTY]));
      }),
    );

    it.effect("keeps report text off other sinks when the first-party send is retried", () =>
      Effect.gen(function* () {
        let failedOnce = false;
        const requests = yield* captureWith(
          sinkEnv,
          Effect.gen(function* () {
            const analytics = yield* AnalyticsService.AnalyticsService;
            yield* analytics.record("agent.feedback", report, {
              anonymous: true,
            });
          }),
          (url) => {
            if (!failedOnce && url === FIRST_PARTY) {
              failedOnce = true;
              return 503;
            }
            return 204;
          },
        );
        const hosts = requests
          .filter((request) => request.body.includes(markers.expected))
          .map((request) => request.url);
        assert.isAbove(hosts.length, 0);
        assert.deepEqual(new Set(hosts), new Set([FIRST_PARTY]));
      }),
    );

    it.effect("is refused, not sent anywhere, when telemetry is off", () =>
      Effect.gen(function* () {
        const requests = yield* captureWith(
          { ...sinkEnv, AGENT_NATIVE_TELEMETRY: "0" },
          Effect.gen(function* () {
            const analytics = yield* AnalyticsService.AnalyticsService;
            const queued = yield* analytics.record("agent.feedback", report, {
              anonymous: true,
            });
            assert.isFalse(queued);
          }),
        );
        assert.deepEqual(requests, []);
      }),
    );
  }

  it("accepts only the closed build origins and treats anything else as local", () => {
    assert.deepEqual([...ServerConfig.BUILD_ORIGINS], ["team-dmg", "proof", "local"]);
    assert.equal(ServerConfig.parseBuildOrigin("team-dmg"), "team-dmg");
    assert.equal(ServerConfig.parseBuildOrigin("proof"), "proof");
    for (const value of [undefined, "", "TEAM-DMG", "tester", "dev", "alice@example.com", 7]) {
      assert.equal(ServerConfig.parseBuildOrigin(value), "local");
    }
  });

  it.effect("tags every sink's events with the Desktop filter properties", () =>
    Effect.gen(function* () {
      const requests = yield* captureWith(
        {
          AGENT_NATIVE_ANALYTICS_ENDPOINT: "https://analytics.example.test/track",
          AGENT_NATIVE_POSTHOG_API_KEY: "phc_test_key_value",
          AGENT_NATIVE_POSTHOG_HOST: "https://posthog.example.test",
          AGENT_NATIVE_AMPLITUDE_API_KEY: "amp_test_key_value",
          AGENT_NATIVE_AMPLITUDE_ENDPOINT: "https://amplitude.example.test/2/httpapi",
        },
        Effect.gen(function* () {
          const analytics = yield* AnalyticsService.AnalyticsService;
          yield* analytics.record("pageview", { route: "/settings/providers" });
          yield* analytics.record("server.boot.heartbeat", { surface: "web", app_surface: "web" });
        }),
      );
      const bodies = (url: string) =>
        requests
          .filter((request) => request.url === url)
          .map((request) => JSON.parse(request.body) as Record<string, unknown>);

      const an = bodies("https://analytics.example.test/track") as Array<{
        event: string;
        properties: Record<string, unknown>;
      }>;
      const ph = bodies("https://posthog.example.test/capture/") as Array<{
        event: string;
        distinct_id: string;
        properties: Record<string, unknown>;
      }>;
      const amp = bodies("https://amplitude.example.test/2/httpapi") as Array<{
        events: Array<{ event_type: string; event_properties: Record<string, unknown> }>;
      }>;

      for (const properties of [
        ...an.map((body) => body.properties),
        ...ph.map((body) => body.properties),
        ...amp.flatMap((body) => body.events.map((event) => event.event_properties)),
      ]) {
        // Source and test runs are never a release build; policy keeps reading telemetryChannel.
        assert.equal(properties.buildOrigin, "local");
        assert.equal(properties.telemetryChannel, "dev");
        assert.equal(properties.product, "agent-native-desktop");
        assert.equal(properties.app_name, "agent-native-desktop");
      }

      // The shared name everywhere except PostHog, which counts `$pageview`.
      assert.deepEqual(
        an.map((body) => body.event),
        ["pageview", "server.boot.heartbeat"],
      );
      assert.deepEqual(
        ph.map((body) => body.event),
        ["$pageview", "server.boot.heartbeat"],
      );
      assert.equal(amp[0]!.events[0]!.event_type, "pageview");

      const pageview = ph[0]!.properties;
      assert.equal(pageview.$pathname, "/settings/providers");
      assert.equal(pageview.$current_url, "agent-native-desktop://app/settings/providers");
      assert.equal(pageview.$lib, "agent-native-desktop");
      assert.equal(pageview.$process_person_profile, false);
      // The stable install id is the PostHog distinct id, so DAU/WAU count installs.
      assert.equal(ph[0]!.distinct_id, ph[1]!.distinct_id);
      // A connection's own surface is never overwritten by the server's.
      assert.equal(ph[1]!.properties.app_surface, "web");
      // Only a page view gets PostHog's web dimensions.
      assert.isUndefined(ph[1]!.properties.$pathname);
    }),
  );

  it.effect("isolates sink failures so PostHog errors never block Amplitude or Agent-Native", () =>
    Effect.gen(function* () {
      const seen: Array<{ url: string; status: number }> = [];
      const client = HttpClient.make((request) => {
        const status = request.url.includes("posthog.example.test") ? 503 : 200;
        seen.push({ url: request.url, status });
        return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status })));
      });

      const analytics = yield* AnalyticsService.AnalyticsService.pipe(
        Effect.provide(
          analyticsLayerWith(client, undefined, {
            T3CODE_TELEMETRY_ENABLED: true,
            AGENT_NATIVE_ANALYTICS_ENDPOINT: "https://analytics.example.test/track",
            AGENT_NATIVE_POSTHOG_API_KEY: "phc_test_key_value",
            AGENT_NATIVE_POSTHOG_HOST: "https://posthog.example.test",
            AGENT_NATIVE_AMPLITUDE_API_KEY: "amp_test_key_value",
            AGENT_NATIVE_AMPLITUDE_ENDPOINT: "https://amplitude.example.test/2/httpapi",
          }),
        ),
      );

      yield* analytics.record("desktop.app.installed", { appId: "excalidraw" });
      yield* analytics.flush;

      assert.equal(
        seen.filter((entry) => entry.url === "https://analytics.example.test/track").length,
        1,
      );
      assert.equal(
        seen.filter((entry) => entry.url === "https://amplitude.example.test/2/httpapi").length,
        1,
      );
      assert.equal(
        seen.filter((entry) => entry.url === "https://posthog.example.test/capture/").length,
        1,
      );
    }),
  );

  it.effect("disables PostHog and Amplitude when opted out via DO_NOT_TRACK=1", () =>
    Effect.gen(function* () {
      const requests = yield* captureWith({
        DO_NOT_TRACK: "1",
        AGENT_NATIVE_POSTHOG_API_KEY: "phc_test_key_value",
        AGENT_NATIVE_AMPLITUDE_API_KEY: "amp_test_key_value",
      });
      assert.deepEqual(requests, []);
    }),
  );

  describe("Desktop replay session attribution", () => {
    const REPLAY = "019a0000-0000-7000-8000-00000000000a";
    const sinkEnv = {
      AGENT_NATIVE_ANALYTICS_ENDPOINT: "https://analytics.example.test/track",
      AGENT_NATIVE_POSTHOG_API_KEY: "phc_test_key_value",
      AGENT_NATIVE_POSTHOG_HOST: "https://posthog.example.test/",
      AGENT_NATIVE_AMPLITUDE_API_KEY: "amp_test_key_value",
      AGENT_NATIVE_AMPLITUDE_ENDPOINT: "https://amplitude.example.test/2/httpapi",
    };

    /** Records one event per case through the real service; returns what each sink received. */
    const record = (
      env: Readonly<Record<string, unknown>>,
      cases: (distinctId: string) => ReadonlyArray<{
        readonly name: string;
        readonly options?: Parameters<AnalyticsService.AnalyticsService["Service"]["record"]>[2];
      }>,
    ) =>
      Effect.gen(function* () {
        const requests = yield* captureWith(
          env,
          Effect.gen(function* () {
            const analytics = yield* AnalyticsService.AnalyticsService;
            const config = yield* analytics.recordingConfig;
            const distinctId = config?.distinctId ?? "no-recording-config";
            for (const { name, options } of cases(distinctId)) {
              yield* analytics.record(name, { route: "/settings" }, options);
            }
          }),
        );
        const forEvent = (name: string) => {
          const hit = (host: string) =>
            requests.filter((r) => r.url.startsWith(host) && r.body.includes(name));
          return {
            agentNative: hit("https://analytics.example.test"),
            posthog: hit("https://posthog.example.test"),
            amplitude: hit("https://amplitude.example.test"),
          };
        };
        return { requests, forEvent };
      });

    const posthogSession = (body: string) =>
      (JSON.parse(body) as { properties: { $session_id?: string } }).properties.$session_id;

    it.effect("uses the recorder's session as PostHog's $session_id and nowhere else", () =>
      Effect.gen(function* () {
        const { requests, forEvent } = yield* record(sinkEnv, (distinctId) => [
          {
            name: "desktop.app.install_failed",
            options: { replaySession: { sessionId: REPLAY, distinctId } },
          },
          { name: "desktop.app.pinned" },
        ]);

        const joined = forEvent("desktop.app.install_failed");
        assert.equal(joined.posthog.length, 1);
        assert.equal(posthogSession(joined.posthog[0]!.body), REPLAY);

        // The other sinks keep the server's own session and never see the replay id.
        const serverSession = (JSON.parse(joined.agentNative[0]!.body) as { sessionId: string })
          .sessionId;
        assert.notEqual(serverSession, REPLAY);
        assert.equal(
          posthogSession(forEvent("desktop.app.pinned").posthog[0]!.body),
          serverSession,
        );
        for (const request of requests.filter((r) => !r.url.startsWith("https://posthog."))) {
          assert.notInclude(request.body, REPLAY);
        }
        // And it is not a property on the PostHog event either, only `$session_id`.
        assert.equal(joined.posthog[0]!.body.split(REPLAY).length - 1, 1);
      }),
    );

    it.effect("keeps the server's session for a pair that is not this install's or malformed", () =>
      Effect.gen(function* () {
        const { forEvent } = yield* record(sinkEnv, (distinctId) => [
          {
            name: "desktop.app.install_cancelled",
            options: { replaySession: { sessionId: REPLAY, distinctId: `${distinctId}-other` } },
          },
          {
            name: "desktop.app.removed",
            options: {
              replaySession: {
                sessionId: "0b1c2d3e-0000-4000-8000-00000000000a",
                distinctId,
              },
            },
          },
          {
            name: "desktop.app.chat_sent",
            options: { replaySession: { sessionId: REPLAY.toUpperCase(), distinctId } },
          },
          {
            name: "onboarding.app_connect_clicked",
            options: { replaySession: { sessionId: "../x", distinctId } },
          },
        ]);
        const baseline = (
          JSON.parse(forEvent("onboarding.app_connect_clicked").agentNative[0]!.body) as {
            sessionId: string;
          }
        ).sessionId;
        for (const name of [
          "desktop.app.install_cancelled",
          "desktop.app.removed",
          "desktop.app.chat_sent",
          "onboarding.app_connect_clicked",
        ]) {
          const event = forEvent(name);
          assert.equal(event.posthog.length, 1, name);
          assert.equal(posthogSession(event.posthog[0]!.body), baseline, name);
        }
      }),
    );

    it.effect("keeps feedback anonymous and first-party even with a valid replay pair", () =>
      Effect.gen(function* () {
        const { forEvent } = yield* record(sinkEnv, (distinctId) => [
          {
            name: "agent.feedback",
            options: { replaySession: { sessionId: REPLAY, distinctId } },
          },
        ]);
        const event = forEvent("agent.feedback");
        assert.equal(event.agentNative.length, 1);
        assert.notInclude(event.agentNative[0]!.body, REPLAY);
        assert.notInclude(event.agentNative[0]!.body, "installId");
        assert.deepEqual(event.posthog, []);
        assert.deepEqual(event.amplitude, []);
      }),
    );

    it.effect("never links an anonymous event to a replay", () =>
      Effect.gen(function* () {
        const { forEvent } = yield* record(sinkEnv, (distinctId) => [
          {
            name: "onboarding.started",
            options: { anonymous: true, replaySession: { sessionId: REPLAY, distinctId } },
          },
        ]);
        const event = forEvent("onboarding.started");
        assert.equal(event.posthog.length, 1);
        const body = JSON.parse(event.posthog[0]!.body) as {
          distinct_id: string;
          properties: { $session_id?: string; $insert_id: string };
        };
        assert.isUndefined(body.properties.$session_id);
        assert.equal(body.distinct_id, body.properties.$insert_id);
        assert.notInclude(event.posthog[0]!.body, REPLAY);
      }),
    );

    it.effect("sends the replay id to no sink while PostHog is not configured", () =>
      Effect.gen(function* () {
        const { requests } = yield* record(
          { AGENT_NATIVE_ANALYTICS_ENDPOINT: "https://analytics.example.test/track" },
          () => [
            {
              name: "onboarding.completed",
              options: { replaySession: { sessionId: REPLAY, distinctId: "any" } },
            },
          ],
        );
        assert.isAbove(requests.length, 0);
        for (const request of requests) assert.notInclude(request.body, REPLAY);
      }),
    );

    it.effect("keeps one retried event on the same replay session", () =>
      Effect.gen(function* () {
        let failures = 1;
        const requests: Array<string> = [];
        const client = HttpClient.make((request) => {
          const body =
            request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
          if (request.url.startsWith("https://posthog.") && body.includes("desktop.app.opened")) {
            requests.push(body);
            if (failures-- > 0) return respondWithStatus(503)(request);
          }
          return respondWithStatus(204)(request);
        });
        yield* Effect.gen(function* () {
          const analytics = yield* AnalyticsService.AnalyticsService;
          const config = yield* analytics.recordingConfig;
          yield* analytics.record("desktop.app.opened", undefined, {
            replaySession: { sessionId: REPLAY, distinctId: config!.distinctId },
          });
          yield* analytics.flush;
          yield* TestClock.adjust("10 minutes");
        }).pipe(
          Effect.provide(
            analyticsLayerWith(client, undefined, { ...configuredTelemetryEnv, ...sinkEnv }),
          ),
          Effect.provideService(HostProcess.Environment, {}),
        );
        assert.isAtLeast(requests.length, 2);
        for (const body of requests) assert.equal(posthogSession(body), REPLAY);
      }),
    );
  });
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("saved follow-up signals", (it) => {
  const fields = {
    outcome: "abstain",
    slice: "file_change",
    modelVersion: "v1",
    nextStep: "other",
  };
  const day = 24 * 60 * 60_000;

  const receiver = (answer: "ok" | "never" = "ok") => {
    const sent: Array<Record<string, unknown>> = [];
    const client = HttpClient.make((request) =>
      Effect.suspend(() => {
        const body =
          request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
        if (!body.includes(PRECISION_SHADOW_EVENT)) return respondWithStatus(204)(request);
        sent.push(JSON.parse(body));
        return answer === "ok" ? respondWithStatus(204)(request) : Effect.never;
      }),
    );
    return { sent, client };
  };

  /** One run of the server on a data folder that outlives it. */
  const runServer = <A, E>(
    baseDir: string,
    client: HttpClient.HttpClient,
    body: Effect.Effect<A, E, AnalyticsService.AnalyticsService>,
    options: {
      readonly telemetryEnv?: Readonly<Record<string, unknown>>;
      readonly host?: NodeJS.ProcessEnv;
    } = {},
  ) =>
    body.pipe(
      Effect.provide(
        AnalyticsService.layer.pipe(
          Layer.provide(ServerConfig.layerTest(process.cwd(), baseDir)),
          Layer.provide(
            ConfigProvider.layer(
              ConfigProvider.fromUnknown(options.telemetryEnv ?? configuredTelemetryEnv),
            ),
          ),
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(HostProcess.Platform, "darwin"),
              Layer.succeed(HostProcess.Architecture, "arm64"),
              Layer.succeed(HostProcess.Environment, options.host ?? {}),
              Layer.succeed(HttpClient.HttpClient, client),
              ManagedPolicy.layerTest(),
            ),
          ),
        ),
      ),
    );

  const recordSignal = Effect.gen(function* () {
    const analytics = yield* AnalyticsService.AnalyticsService;
    return yield* analytics.record(PRECISION_SHADOW_EVENT, fields, { anonymous: true });
  });
  // Sending needs the install ID, which is read from a real file. Read it before moving the clock,
  // or a signal due near the end of the two hours is still waiting for it when the server stops.
  const pastLongestDelay = AnalyticsService.AnalyticsService.pipe(
    Effect.flatMap((analytics) => analytics.isEnabled),
    Effect.andThen(TestClock.adjust("2 hours")),
  );

  const setup = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const baseDir = yield* fs.realPath(
      yield* fs.makeTempDirectoryScoped({ prefix: "t3-signals-" }),
    );
    const dir = NodePath.join(baseDir, "userdata", "follow-up-signals");
    const saved = () => (NodeFS.existsSync(dir) ? NodeFS.readdirSync(dir) : []);
    return { baseDir, dir, saved };
  });

  it.effect("keeps only the sent fields and the day, under a random name dated to that day", () =>
    Effect.gen(function* () {
      const { baseDir, dir, saved } = yield* setup;
      const { sent, client } = receiver();
      yield* TestClock.adjust(3 * day + 5 * 60 * 60_000);
      yield* runServer(baseDir, client, recordSignal);
      const [name] = saved();
      assert.lengthOf(saved(), 1);
      const file = NodePath.join(dir, name!);
      const stored = JSON.parse(NodeFS.readFileSync(file, "utf8"));
      assert.deepEqual(Object.keys(stored).toSorted(), ["day", "properties", "uuid"]);
      assert.deepEqual(stored.properties, fields);
      assert.equal(stored.day, "1970-01-04");
      assert.notInclude(name!, stored.uuid);
      assert.equal(NodeFS.statSync(file).mtimeMs, 3 * day);

      yield* runServer(baseDir, client, pastLongestDelay);
      assert.lengthOf(sent, 1);
      assert.equal(sent[0]!.anonymousId, stored.uuid);
      assert.equal(sent[0]!.timestamp, "1970-01-04T00:00:00.000Z");
      assert.lengthOf(saved(), 0);
    }),
  );

  it.effect("sends a signal waiting at quit once after the next start, and never again", () =>
    Effect.gen(function* () {
      const { baseDir, saved } = yield* setup;
      const { sent, client } = receiver();
      yield* runServer(
        baseDir,
        client,
        Effect.andThen(recordSignal, TestClock.adjust("4 minutes")),
      );
      assert.lengthOf(sent, 0);
      assert.lengthOf(saved(), 1);
      yield* runServer(baseDir, client, pastLongestDelay);
      yield* runServer(baseDir, client, pastLongestDelay);
      assert.lengthOf(sent, 1);
      assert.lengthOf(saved(), 0);
    }),
  );

  it.effect("loses a signal rather than sending it twice when the app stops mid-send", () =>
    Effect.gen(function* () {
      const { baseDir, saved } = yield* setup;
      const hanging = receiver("never");
      yield* runServer(baseDir, hanging.client, Effect.andThen(recordSignal, pastLongestDelay));
      assert.lengthOf(hanging.sent, 1);
      assert.lengthOf(saved(), 0);
      const { sent, client } = receiver();
      yield* runServer(baseDir, client, pastLongestDelay);
      assert.lengthOf(sent, 0);
    }),
  );

  it.effect("deletes saved signals within one check when usage data is turned off", () =>
    Effect.gen(function* () {
      const { baseDir, saved } = yield* setup;
      const { sent, client } = receiver();
      const host: NodeJS.ProcessEnv = { T3CODE_DESKTOP_SHELL_DISCOVERY_PENDING: "1" };
      yield* runServer(
        baseDir,
        client,
        Effect.gen(function* () {
          delete host.T3CODE_DESKTOP_SHELL_DISCOVERY_PENDING;
          yield* recordSignal;
          assert.lengthOf(saved(), 1);
          host.T3CODE_TELEMETRY_ENABLED = "false";
          yield* TestClock.adjust("10 seconds");
          assert.lengthOf(saved(), 0);
          host.T3CODE_TELEMETRY_ENABLED = "true";
          yield* pastLongestDelay;
        }),
        { telemetryEnv: { AGENT_NATIVE_ANALYTICS_ENDPOINT: "http://localhost/track" }, host },
      );
      assert.lengthOf(sent, 0);
    }),
  );

  it.effect("deletes saved signals at start when usage data was turned off while closed", () =>
    Effect.gen(function* () {
      const { baseDir, saved } = yield* setup;
      const { sent, client } = receiver();
      yield* runServer(baseDir, client, recordSignal);
      for (const off of [
        { T3CODE_TELEMETRY_ENABLED: false },
        { ...configuredTelemetryEnv, DO_NOT_TRACK: "1" },
        { ...configuredTelemetryEnv, AGENT_NATIVE_TELEMETRY: "0" },
      ]) {
        yield* runServer(baseDir, client, recordSignal);
        yield* runServer(baseDir, client, Effect.void, { telemetryEnv: off });
        assert.lengthOf(saved(), 0);
      }
      yield* runServer(baseDir, client, recordSignal);
      yield* runServer(baseDir, client, Effect.void, {
        telemetryEnv: configuredTelemetryEnv,
        host: { CI: "true" },
      });
      yield* runServer(baseDir, client, pastLongestDelay);
      assert.lengthOf(sent, 1);
    }),
  );

  it.effect("keeps saved signals while desktop consent is still being read", () =>
    Effect.gen(function* () {
      const { baseDir, saved } = yield* setup;
      const { sent, client } = receiver();
      yield* runServer(baseDir, client, recordSignal);
      const host: NodeJS.ProcessEnv = { T3CODE_DESKTOP_SHELL_DISCOVERY_PENDING: "1" };
      yield* runServer(
        baseDir,
        client,
        Effect.gen(function* () {
          yield* pastLongestDelay;
          assert.lengthOf(sent, 0);
          assert.lengthOf(saved(), 1);
          delete host.T3CODE_DESKTOP_SHELL_DISCOVERY_PENDING;
          yield* pastLongestDelay;
        }),
        { telemetryEnv: { AGENT_NATIVE_ANALYTICS_ENDPOINT: "http://localhost/track" }, host },
      );
      assert.lengthOf(sent, 1);
    }),
  );

  it.effect("saves nothing and sends nothing while usage data is off", () =>
    Effect.gen(function* () {
      const { baseDir, dir } = yield* setup;
      const { sent, client } = receiver();
      const recorded = yield* runServer(
        baseDir,
        client,
        Effect.tap(recordSignal, () => pastLongestDelay),
        { telemetryEnv: { T3CODE_TELEMETRY_ENABLED: false } },
      );
      assert.isFalse(recorded);
      assert.isFalse(NodeFS.existsSync(dir));
      assert.lengthOf(sent, 0);
    }),
  );

  it.effect("drops signals older than 7 days unsent", () =>
    Effect.gen(function* () {
      const { baseDir, saved } = yield* setup;
      const { sent, client } = receiver();
      yield* runServer(baseDir, client, recordSignal);
      yield* TestClock.adjust(7 * day);
      yield* runServer(baseDir, client, pastLongestDelay);
      assert.lengthOf(sent, 0);
      assert.lengthOf(saved(), 0);
    }),
  );

  it.effect("keeps at most 64 waiting, sends each once and deletes the rest", () =>
    Effect.gen(function* () {
      const { baseDir, dir, saved } = yield* setup;
      const { sent, client } = receiver();
      const accepted = yield* runServer(
        baseDir,
        client,
        Effect.forEach(Array.from({ length: 70 }), () => recordSignal),
      );
      assert.equal(accepted.filter(Boolean).length, 64);
      assert.lengthOf(saved(), 64);
      const [first] = saved();
      for (let copy = 0; copy < 6; copy += 1) {
        NodeFS.copyFileSync(NodePath.join(dir, first!), NodePath.join(dir, `copy-${copy}.json`));
      }
      yield* runServer(baseDir, client, pastLongestDelay);
      assert.lengthOf(sent, 64);
      assert.lengthOf(new Set(sent.map((event) => event.anonymousId)), 64);
      assert.lengthOf(saved(), 0);
    }),
  );

  it.effect("drops damaged files quietly and still sends the good one", () =>
    Effect.gen(function* () {
      const { baseDir, dir, saved } = yield* setup;
      const { sent, client } = receiver();
      yield* runServer(baseDir, client, recordSignal);
      NodeFS.writeFileSync(NodePath.join(dir, "broken.json"), "{not json");
      NodeFS.writeFileSync(NodePath.join(dir, "large.json"), "x".repeat(10_000));
      NodeFS.writeFileSync(
        NodePath.join(dir, "extra-field.json"),
        JSON.stringify({ uuid: "00000000-0000-4000-8000-000000000000", day: "1970-01-01" }),
      );
      NodeFS.writeFileSync(NodePath.join(dir, ".tmp-left-over"), "{}");
      NodeFS.mkdirSync(NodePath.join(dir, "folder.json"));
      if ((yield* HostProcess.Platform) !== "win32") {
        NodeChildProcess.execFileSync("mkfifo", [NodePath.join(dir, "pipe.json")]);
      }
      yield* runServer(baseDir, client, pastLongestDelay);
      assert.lengthOf(sent, 1);
      assert.lengthOf(saved(), 0);
    }),
  );
});
