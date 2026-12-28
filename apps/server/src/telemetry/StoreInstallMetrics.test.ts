import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { sourcePackages, t3Artwork } from "@agent-native/shell/sourcePackages";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";

import type { ManagedPolicyDocument } from "@t3tools/contracts";

import * as ServerConfig from "../config.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as AnalyticsService from "./AnalyticsService.ts";
import {
  buildStoreInstallPayload,
  isStoreInstallMetricsBlocked,
  normalizeCommunityListingUuid,
  resolveStoreInstallMetric,
  storeInstallNonce,
} from "./StoreInstallMetrics.ts";

const COMMUNITY_UUID = "123e4567-e89b-42d3-a456-426614174000";
const STORE_INSTALLS_TEST_URL = "http://localhost/dispatch/_agent-native/store-installs";

interface CapturedPost {
  readonly url: string;
  readonly body: unknown;
}

const makeStubClient = (options?: { readonly status?: number; readonly failNetwork?: boolean }) => {
  const posts: Array<CapturedPost> = [];
  const client = HttpClient.make((request) => {
    const rawBody =
      request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
    let parsed: unknown = null;
    try {
      parsed = rawBody ? JSON.parse(rawBody) : null;
    } catch {
      parsed = rawBody;
    }
    if (request.url === STORE_INSTALLS_TEST_URL) {
      posts.push({ url: request.url, body: parsed });
      if (options?.failNetwork) {
        return Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({
              request,
              cause: new Error("simulated network failure"),
            }),
          }),
        );
      }
      return Effect.succeed(
        HttpClientResponse.fromWeb(request, new Response(null, { status: options?.status ?? 200 })),
      );
    }
    return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 200 })));
  });
  return { client, posts };
};

const runWithAnalytics = <A>(
  program: Effect.Effect<A, never, AnalyticsService.AnalyticsService>,
  options?: {
    readonly env?: Readonly<Record<string, string | undefined>>;
    readonly configEnv?: Readonly<Record<string, unknown>>;
    readonly policy?: ManagedPolicyDocument;
    readonly status?: number;
    readonly failNetwork?: boolean;
  },
) => {
  const { client, posts } = makeStubClient({
    ...(options?.status !== undefined ? { status: options.status } : {}),
    ...(options?.failNetwork !== undefined ? { failNetwork: options.failNetwork } : {}),
  });
  const configEnv: Readonly<Record<string, unknown>> = {
    T3CODE_TELEMETRY_ENABLED: true,
    AGENT_NATIVE_ANALYTICS_ENDPOINT: "http://localhost/track",
    AGENT_NATIVE_STORE_INSTALLS_ENDPOINT: STORE_INSTALLS_TEST_URL,
    ...options?.configEnv,
  };
  const layer = AnalyticsService.layer.pipe(
    Layer.provideMerge(
      ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-store-installs-" }),
    ),
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(configEnv))),
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(HostProcess.Environment, options?.env ?? {}),
        Layer.succeed(HostProcess.Platform, "darwin"),
        Layer.succeed(HostProcess.Architecture, "arm64"),
        Layer.succeed(HttpClient.HttpClient, client),
        ManagedPolicy.layerTest(options?.policy),
      ),
    ),
  );

  return Effect.gen(function* () {
    const value = yield* Effect.gen(function* () {
      const result = yield* program;
      // Let forked fire-and-forget fibers execute against the in-memory stub before scope closes.
      for (let i = 0; i < 6; i += 1) {
        yield* Effect.yieldNow;
      }
      return result;
    }).pipe(Effect.provide(layer));
    return { value, posts };
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));
};

describe("StoreInstallMetrics resolution", () => {
  it("resolves public listed official apps and normalizes first-party slugs", () => {
    assert.deepStrictEqual(
      resolveStoreInstallMetric("desktop.app.installed", { appId: "excalidraw" }),
      { kind: "app", item: "official/excalidraw" },
    );
    assert.deepStrictEqual(
      resolveStoreInstallMetric("desktop.app.installed", { appId: "mail-2" }),
      { kind: "app", item: "official/mail" },
    );
    assert.deepStrictEqual(
      resolveStoreInstallMetric("desktop.app.installed", { appId: "calendar-2" }),
      { kind: "app", item: "official/calendar" },
    );
    assert.deepStrictEqual(resolveStoreInstallMetric("desktop.app.installed", { appId: "t3" }), {
      kind: "app",
      item: "official/t3",
    });
  });

  it("resolves official reviewed, starter, native, and runtime mods to public catalog slugs", () => {
    const simpleSidebarDigest = [...t3Artwork.entries()].find(
      ([, kind]) => kind === "simple-sidebar",
    )?.[0];
    assert.isDefined(simpleSidebarDigest);

    assert.deepStrictEqual(
      resolveStoreInstallMetric("desktop.mod.install_finished", {
        appId: "t3",
        modId: `t3:${simpleSidebarDigest}`,
        modKind: "reviewed",
        outcome: "succeeded",
      }),
      { kind: "mod", item: "official/simple-sidebar" },
    );

    assert.deepStrictEqual(
      resolveStoreInstallMetric("desktop.mod.install_finished", {
        appId: "figcraft",
        modId: `figcraft:${sourcePackages["figcraft-classic"].patchId}`,
        modKind: "reviewed",
        outcome: "succeeded",
      }),
      { kind: "mod", item: "official/figcraft-classic-tools" },
    );

    assert.deepStrictEqual(
      resolveStoreInstallMetric("desktop.mod.install_finished", {
        appId: "excalidraw",
        modId: `excalidraw:${sourcePackages["excalidraw-code"].patchId}`,
        modKind: "reviewed",
        outcome: "succeeded",
      }),
      { kind: "mod", item: "official/excalidraw-code-window" },
    );

    assert.deepStrictEqual(
      resolveStoreInstallMetric("desktop.mod.toggled", {
        modId: "mail-priority-inbox",
        modKind: "starter",
        action: "installed",
        outcome: "succeeded",
      }),
      { kind: "mod", item: "official/mail-priority-inbox" },
    );

    assert.deepStrictEqual(
      resolveStoreInstallMetric("desktop.mod.install_finished", {
        appId: "dbeaver",
        modId: "dbeaver:assistant",
        modKind: "native",
        outcome: "succeeded",
      }),
      { kind: "mod", item: "official/dbeaver-assistant" },
    );

    assert.deepStrictEqual(
      resolveStoreInstallMetric("desktop.mod.toggled", {
        appId: "figcraft",
        modId: "original-tabs",
        modKind: "app_mod",
        action: "enable",
      }),
      { kind: "mod", item: "official/figcraft-original-tabs" },
    );
  });

  it("resolves valid public community listing UUIDs for apps and mods", () => {
    assert.strictEqual(
      normalizeCommunityListingUuid(`community:${COMMUNITY_UUID.toUpperCase()}`),
      COMMUNITY_UUID,
    );
    assert.deepStrictEqual(
      resolveStoreInstallMetric("desktop.app.installed", {
        appId: `community:${COMMUNITY_UUID.toUpperCase()}`,
      }),
      { kind: "app", item: `community/${COMMUNITY_UUID}` },
    );
    assert.deepStrictEqual(
      resolveStoreInstallMetric("desktop.mod.install_finished", {
        appId: "figcraft",
        modId: `community:${COMMUNITY_UUID}`,
        modKind: "community",
        outcome: "succeeded",
      }),
      { kind: "mod", item: `community/${COMMUNITY_UUID}` },
    );
  });

  it("drops failures, cancellations, uninstalls, unknown IDs, private names, and withheld mods", () => {
    assert.isUndefined(
      resolveStoreInstallMetric("desktop.app.install_failed", { appId: "excalidraw" }),
    );
    assert.isUndefined(
      resolveStoreInstallMetric("desktop.app.install_started", { appId: "excalidraw" }),
    );
    assert.isUndefined(
      resolveStoreInstallMetric("desktop.app.installed", { appId: "local:my-secret-app" }),
    );
    assert.isUndefined(
      resolveStoreInstallMetric("desktop.app.installed", { appId: "anapp-private-123" }),
    );
    assert.isUndefined(
      resolveStoreInstallMetric("desktop.app.installed", { appId: "unlisted-internal-tool" }),
    );
    assert.isUndefined(
      resolveStoreInstallMetric("desktop.app.installed", { appId: "community:not-a-uuid" }),
    );
    assert.isUndefined(
      resolveStoreInstallMetric("desktop.mod.install_finished", {
        appId: "t3",
        modId: `t3:${"a".repeat(64)}`,
        modKind: "reviewed",
        outcome: "succeeded",
      }),
    );
    assert.isUndefined(
      resolveStoreInstallMetric("desktop.mod.install_finished", {
        appId: "figcraft",
        modId: `figcraft:${sourcePackages["figcraft-explode-layers"].patchId}`,
        modKind: "reviewed",
        outcome: "succeeded",
      }),
    );
    assert.isUndefined(
      resolveStoreInstallMetric("desktop.mod.install_finished", {
        appId: "figcraft",
        modId: `figcraft:${sourcePackages["figcraft-classic"].patchId}`,
        modKind: "reviewed",
        outcome: "failed",
      }),
    );
    assert.isUndefined(
      resolveStoreInstallMetric("desktop.mod.toggled", {
        modId: "mail-priority-inbox",
        modKind: "starter",
        action: "removed",
        outcome: "succeeded",
      }),
    );
    assert.isUndefined(
      resolveStoreInstallMetric("desktop.mod.toggled", {
        modId: "slack-priority-feed",
        modKind: "starter",
        action: "installed",
        outcome: "succeeded",
      }),
    );
    assert.isUndefined(
      resolveStoreInstallMetric("desktop.mod.toggled", {
        appId: "figcraft",
        modId: "theme",
        modKind: "app_mod",
        action: "enable",
      }),
    );
  });

  it("generates a deterministic 64-char lowercase hex nonce unique per item and device", () => {
    const a1 = storeInstallNonce("device-a", "app", "official/excalidraw");
    const a2 = storeInstallNonce("device-a", "app", "official/excalidraw");
    const b1 = storeInstallNonce("device-b", "app", "official/excalidraw");
    const otherItem = storeInstallNonce("device-a", "mod", "official/simple-sidebar");

    assert.match(a1, /^[0-9a-f]{64}$/);
    assert.strictEqual(a1, a2);
    assert.notStrictEqual(a1, b1);
    assert.notStrictEqual(a1, otherItem);

    const payload = buildStoreInstallPayload("device-a", {
      kind: "app",
      item: "official/excalidraw",
    });
    assert.deepStrictEqual(payload, {
      kind: "app",
      item: "official/excalidraw",
      nonce: a1,
      source: "desktop",
    });
  });

  it("blocks QA, test, CI, isolated profile, proof build, and DNT environments", () => {
    assert.isFalse(isStoreInstallMetricsBlocked({}));
    assert.isTrue(isStoreInstallMetricsBlocked({ DO_NOT_TRACK: "1" }));
    assert.isTrue(isStoreInstallMetricsBlocked({ AGENT_NATIVE_TELEMETRY: "0" }));
    assert.isTrue(isStoreInstallMetricsBlocked({ CI: "true" }));
    assert.isTrue(isStoreInstallMetricsBlocked({ GITHUB_ACTIONS: "true" }));
    assert.isTrue(isStoreInstallMetricsBlocked({ NODE_ENV: "test" }));
    assert.isTrue(isStoreInstallMetricsBlocked({ VITEST: "true" }));
    assert.isTrue(isStoreInstallMetricsBlocked({ PLAYWRIGHT: "1" }));
    assert.isTrue(isStoreInstallMetricsBlocked({ AGENT_NATIVE_QA: "1" }));
    assert.isTrue(isStoreInstallMetricsBlocked({ AGENT_NATIVE_ISOLATED: "1" }));
    assert.isTrue(isStoreInstallMetricsBlocked({ AGENT_NATIVE_PROFILE_ROOT: "/tmp/fresh" }));
    assert.isTrue(isStoreInstallMetricsBlocked({ T3CODE_DEV_RUNNER: "1" }));
    assert.isTrue(isStoreInstallMetricsBlocked({}, "proof"));
  });
});

describe("AnalyticsService store-installs hook", () => {
  it.effect("posts nonblocking store install metrics and deduplicates repeats per process", () =>
    Effect.gen(function* () {
      const { value, posts } = yield* runWithAnalytics(
        Effect.gen(function* () {
          const analytics = yield* AnalyticsService.AnalyticsService;
          const first = yield* analytics.record("desktop.app.installed", { appId: "excalidraw" });
          const repeat = yield* analytics.record("desktop.app.installed", { appId: "excalidraw" });
          const mod = yield* analytics.record("desktop.mod.install_finished", {
            appId: "dbeaver",
            modId: "dbeaver:assistant",
            modKind: "native",
            outcome: "succeeded",
          });
          const unknown = yield* analytics.record("desktop.app.installed", {
            appId: "my-private-app",
          });
          return { first, repeat, mod, unknown };
        }),
      );

      assert.isTrue(value.first);
      assert.isTrue(value.repeat);
      assert.isTrue(value.mod);
      assert.isTrue(value.unknown);
      assert.strictEqual(posts.length, 2);

      const appBody = posts[0]!.body as Record<string, unknown>;
      assert.strictEqual(appBody.kind, "app");
      assert.strictEqual(appBody.item, "official/excalidraw");
      assert.strictEqual(appBody.source, "desktop");
      assert.match(String(appBody.nonce), /^[0-9a-f]{64}$/);

      const modBody = posts[1]!.body as Record<string, unknown>;
      assert.strictEqual(modBody.kind, "mod");
      assert.strictEqual(modBody.item, "official/dbeaver-assistant");
      assert.strictEqual(modBody.source, "desktop");
      assert.match(String(modBody.nonce), /^[0-9a-f]{64}$/);
      assert.notStrictEqual(appBody.nonce, modBody.nonce);
    }),
  );

  it.effect(
    "sends nothing when telemetry is disabled, DO_NOT_TRACK is set, or QA/CI env is active",
    () =>
      Effect.gen(function* () {
        const cases = [
          { configEnv: { T3CODE_TELEMETRY_ENABLED: false }, env: {} },
          { configEnv: { T3CODE_TELEMETRY_ENABLED: true }, env: { DO_NOT_TRACK: "1" } },
          { configEnv: { T3CODE_TELEMETRY_ENABLED: true }, env: { CI: "true" } },
          {
            configEnv: { T3CODE_TELEMETRY_ENABLED: true },
            env: { AGENT_NATIVE_PROFILE_ROOT: "/tmp/qa" },
          },
          { configEnv: { T3CODE_TELEMETRY_ENABLED: true }, env: { VITEST: "true" } },
          {
            configEnv: { T3CODE_TELEMETRY_ENABLED: true },
            env: {},
            policy: {
              schemaVersion: 1 as const,
              organization: "acme",
              limits: { telemetry: false },
            },
          },
        ];

        for (const testCase of cases) {
          const { posts } = yield* runWithAnalytics(
            Effect.gen(function* () {
              const analytics = yield* AnalyticsService.AnalyticsService;
              yield* analytics.record("desktop.app.installed", { appId: "excalidraw" });
            }),
            testCase,
          );
          assert.strictEqual(posts.length, 0);
        }
      }),
  );

  it.effect("never fails AnalyticsService.record when store-installs endpoint errors", () =>
    Effect.gen(function* () {
      const { value, posts } = yield* runWithAnalytics(
        Effect.gen(function* () {
          const analytics = yield* AnalyticsService.AnalyticsService;
          return yield* analytics.record("desktop.app.installed", { appId: "figcraft" });
        }),
        { failNetwork: true },
      );

      assert.isTrue(value);
      assert.strictEqual(posts.length, 1);
    }),
  );
});
