// Usage events go to Builder's first-party Agent-Native Analytics and, when configured,
// Builder's production PostHog and Amplitude projects. Never sends to upstream T3.
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isCiEnvironment, isDoNotTrackSet } from "@t3tools/shared/otelEnvironment";
import {
  REPLAY_SESSION_ID_PATTERN,
  type ClientOs,
  type TelemetryRecordingConfig,
  type TelemetryReplaySession,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Random from "effect/Random";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Semaphore from "effect/Semaphore";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import packageJson from "../../package.json" with { type: "json" };
import * as ServerConfig from "../config.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { getTelemetryIdentity, type TelemetryOwner } from "./Identify.ts";
import {
  DEFAULT_STORE_INSTALLS_ENDPOINT,
  isStoreInstallMetricsBlocked,
  makeStoreInstallReporter,
} from "./StoreInstallMetrics.ts";
import * as WaitingSignals from "./WaitingSignals.ts";

declare const __AGENT_NATIVE_BUILD_POSTHOG_API_KEY__: string | undefined;
declare const __AGENT_NATIVE_BUILD_POSTHOG_HOST__: string | undefined;
declare const __AGENT_NATIVE_BUILD_AMPLITUDE_API_KEY__: string | undefined;
declare const __AGENT_NATIVE_BUILD_AMPLITUDE_ENDPOINT__: string | undefined;

interface BufferedAnalyticsEvent {
  readonly uuid: string;
  readonly anonymous?: true;
  readonly unlinkable?: true;
  /** The Desktop recorder's session, sent as `$session_id` to PostHog only. */
  readonly replaySessionId?: string;
  readonly event: string;
  readonly properties?: Readonly<Record<string, unknown>>;
  readonly capturedAt: string;
}

interface DeliveryState {
  readonly failedBatch: ReadonlyArray<BufferedAnalyticsEvent>;
  readonly batchAttempts: number;
  readonly firstFailedAt: number;
  readonly failures: number;
  readonly retryAt: number;
}

type FailedSend = {
  readonly event: BufferedAnalyticsEvent;
  readonly error: unknown;
};

interface DeliverySink {
  readonly name: "agent-native" | "posthog" | "amplitude";
  readonly bufferRef: Ref.Ref<ReadonlyArray<BufferedAnalyticsEvent>>;
  readonly deliveryRef: Ref.Ref<DeliveryState>;
  readonly sendBatch: (
    events: ReadonlyArray<BufferedAnalyticsEvent>,
  ) => Effect.Effect<ReadonlyArray<FailedSend>>;
}

// Retry delays shorter than this still wait for the next background check.
const FLUSH_INTERVAL_MS = 10_000;
// A hung send would hold the flush lock for the next background flush.
const SEND_TIMEOUT = "10 seconds";
// Quit and restart wait for this flush; events it cannot send in time are dropped.
const SHUTDOWN_FLUSH_TIMEOUT = "1 second";
// A failed batch is tried again until it has failed for this long. Ingest answers 503 when it
// cannot store a batch, and a broken Cloudflare location can take about 5 minutes to fail over.
// The waiting batch holds newer events back; `maxBufferedEvents` bounds them meanwhile.
const MAX_BATCH_RETRY_MS = 30 * 60_000;
const RETRY_BASE_DELAY_MS = 2_000;
// Clients can report any number of owner ids; past this many per observer, new ones
// are not sent. Each observer has its own cap, so client reports never crowd out the
// server's own.
const MAX_RECORDED_OWNERS = 1_000;
// Few installs send the follow-up signal, so an address, version, time or id could tie one to
// an install's other events. It carries none of those and leaves alone, at a random moment.
// Enforced here for every caller. It waits on disk, so a restart picks a new moment.
const UNLINKABLE_EVENT = "desktop.precision_review.shadow";
const UNLINKABLE_MIN_DELAY_MS = 5 * 60_000;
const UNLINKABLE_MAX_DELAY_MS = 2 * 60 * 60_000;
const MAX_DELAYED_EVENTS = 64;
const RETRY_MAX_DELAY_MS = 300_000;
// These statuses reject the batch itself; unlike 408/429, retrying cannot help.
const REJECTED_BATCH_STATUSES = new Set([400, 401, 413]);

/** `random` is in [0, 1). */
function retryDelayMs(failures: number, random: number): number {
  const ceiling = Math.min(RETRY_MAX_DELAY_MS, RETRY_BASE_DELAY_MS * 2 ** (failures - 1));
  return Math.round(ceiling / 2 + (ceiling / 2) * random);
}

// Public, write-only first-party key; safe to embed and revocable from the Analytics settings UI.
// guard:allow-egress -- first-party analytics write key is public by design.
const EMBEDDED_PUBLIC_KEY = "anpk_dc523e34b99bc34d76e82d94c46593544e4a8509a4bfc93c";
// guard:allow-egress -- first-party Agent-Native Analytics endpoint.
const DEFAULT_ENDPOINT = "https://analytics.agent-native.com/track";
// guard:allow-egress -- Builder production PostHog ingest host.
const DEFAULT_POSTHOG_HOST = "https://us.i.posthog.com";
// guard:allow-egress -- Builder production Amplitude HTTP v2 endpoint.
const DEFAULT_AMPLITUDE_ENDPOINT = "https://api2.amplitude.com/2/httpapi";
const APP_NAME = "agent-native-desktop";
// Events in one batch are posted this many at a time.
const SEND_CONCURRENCY = 5;

const INITIAL_DELIVERY_STATE: DeliveryState = {
  failedBatch: [],
  batchAttempts: 0,
  firstFailedAt: 0,
  failures: 0,
  retryAt: 0,
};

const isOffValue = (value: string | undefined) =>
  value !== undefined && ["0", "false", "no", "off"].includes(value.trim().toLowerCase());

/** The user's own opt-outs besides T3CODE_TELEMETRY_ENABLED. */
const optedOutByEnvironment = (env: Readonly<Record<string, string | undefined>>) =>
  isOffValue(env.AGENT_NATIVE_TELEMETRY) || isDoNotTrackSet(env);

const nonEmpty = (value: Option.Option<string>) =>
  Option.filter(
    Option.map(value, (text) => text.trim()),
    (text) => text !== "",
  );

const nonEmptyString = (value: string | undefined): Option.Option<string> => {
  const trimmed = value?.trim();
  return trimmed ? Option.some(trimmed) : Option.none();
};

const buildPosthogApiKey =
  typeof __AGENT_NATIVE_BUILD_POSTHOG_API_KEY__ === "undefined"
    ? undefined
    : __AGENT_NATIVE_BUILD_POSTHOG_API_KEY__;
const buildPosthogHost =
  typeof __AGENT_NATIVE_BUILD_POSTHOG_HOST__ === "undefined"
    ? undefined
    : __AGENT_NATIVE_BUILD_POSTHOG_HOST__;
const buildAmplitudeApiKey =
  typeof __AGENT_NATIVE_BUILD_AMPLITUDE_API_KEY__ === "undefined"
    ? undefined
    : __AGENT_NATIVE_BUILD_AMPLITUDE_API_KEY__;
const buildAmplitudeEndpoint =
  typeof __AGENT_NATIVE_BUILD_AMPLITUDE_ENDPOINT__ === "undefined"
    ? undefined
    : __AGENT_NATIVE_BUILD_AMPLITUDE_ENDPOINT__;

const TelemetryEnvConfig = Config.all({
  publicKey: Config.String("AGENT_NATIVE_ANALYTICS_PUBLIC_KEY").pipe(Config.option),
  endpoint: Config.String("AGENT_NATIVE_ANALYTICS_ENDPOINT").pipe(Config.option),
  storeInstallsEndpoint: Config.String("AGENT_NATIVE_STORE_INSTALLS_ENDPOINT").pipe(Config.option),
  posthogApiKey: Config.Redacted("AGENT_NATIVE_POSTHOG_API_KEY").pipe(Config.option),
  fallbackPosthogApiKey: Config.Redacted("POSTHOG_API_KEY").pipe(Config.option),
  posthogHost: Config.String("AGENT_NATIVE_POSTHOG_HOST").pipe(Config.option),
  fallbackPosthogHost: Config.String("POSTHOG_HOST").pipe(Config.option),
  amplitudeApiKey: Config.Redacted("AGENT_NATIVE_AMPLITUDE_API_KEY").pipe(Config.option),
  fallbackAmplitudeApiKey: Config.Redacted("AMPLITUDE_API_KEY").pipe(Config.option),
  amplitudeEndpoint: Config.String("AGENT_NATIVE_AMPLITUDE_ENDPOINT").pipe(Config.option),
  fallbackAmplitudeEndpoint: Config.String("AMPLITUDE_ENDPOINT").pipe(Config.option),
  agentNativeTelemetry: Config.String("AGENT_NATIVE_TELEMETRY").pipe(Config.option),
  doNotTrack: Config.String("DO_NOT_TRACK").pipe(Config.option),
  enabled: Config.Boolean("T3CODE_TELEMETRY_ENABLED").pipe(Config.option),
  flushBatchSize: Config.Number("T3CODE_TELEMETRY_FLUSH_BATCH_SIZE").pipe(Config.withDefault(20)),
  maxBufferedEvents: Config.Number("T3CODE_TELEMETRY_MAX_BUFFERED_EVENTS").pipe(
    Config.withDefault(1_000),
  ),
  wslDistroName: Config.String("WSL_DISTRO_NAME").pipe(Config.option),
});

// Users name or import their own distros, so only well-known families are reported.
const WSL_DISTRO_FAMILIES = [
  ["ubuntu", "Ubuntu"],
  ["debian", "Debian"],
  ["kali", "Kali"],
  ["opensuse", "openSUSE"],
  ["suse", "SUSE"],
  ["sles", "SUSE"],
  ["oraclelinux", "OracleLinux"],
  ["almalinux", "AlmaLinux"],
  ["rockylinux", "RockyLinux"],
  ["fedora", "Fedora"],
  ["archlinux", "Arch"],
  ["alpine", "Alpine"],
  ["nixos", "NixOS"],
  ["pengwin", "Pengwin"],
  ["docker-desktop", "docker-desktop"],
] as const;

const wslDistroFamily = (distroName: string): string | undefined => {
  const name = distroName.trim().toLowerCase();
  if (name === "") return undefined;
  return WSL_DISTRO_FAMILIES.find(([prefix]) => name.startsWith(prefix))?.[1] ?? "other";
};

export class AnalyticsService extends Context.Service<
  AnalyticsService,
  {
    /** Whether telemetry consent and install identity currently allow recording events. */
    readonly isEnabled: Effect.Effect<boolean>;

    /** Whether the event was queued to send; false when telemetry is off. */
    readonly record: (
      event: string,
      properties?: Readonly<Record<string, unknown>>,
      options?: {
        readonly anonymous?: boolean;
        /**
         * The Desktop recorder's session. Used only when it was recorded under this install's
         * `distinct_id` and a PostHog key is configured; otherwise dropped and the event keeps
         * the server's session. Never sent to another sink and ignored for anonymous events.
         */
        readonly replaySession?: TelemetryReplaySession;
      },
    ) => Effect.Effect<boolean>;

    readonly flush: Effect.Effect<void>;

    /**
     * What the renderer needs for PostHog session recording, or null while telemetry is off
     * (same opt-outs as `record`) or no PostHog key is configured.
     */
    readonly recordingConfig: Effect.Effect<TelemetryRecordingConfig | null>;

    /**
     * Records `install.owner_observed` for each owner of this install that the
     * server read itself or a connecting client reported. Each owner is sent once
     * per server process, so reconnects and repeated reads are free.
     */
    readonly recordOwners: (
      owners: ReadonlyArray<TelemetryOwner>,
      observedBy: "server" | "client",
    ) => Effect.Effect<void>;
  }
>()("t3/telemetry/AnalyticsService") {}

function serverOsFromNodePlatform(platform: string): ClientOs {
  switch (platform) {
    case "darwin":
      return "macOS";
    case "win32":
      return "Windows";
    case "linux":
      return "Linux";
    case "android":
      return "Android";
    default:
      return "other";
  }
}

function isRejectedError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const candidate = error as {
    readonly _tag?: string;
    readonly reason?: { readonly _tag?: string; readonly response?: { readonly status?: number } };
  };
  return (
    candidate._tag === "HttpClientError" &&
    candidate.reason?._tag === "StatusCodeError" &&
    typeof candidate.reason.response?.status === "number" &&
    REJECTED_BATCH_STATUSES.has(candidate.reason.response.status)
  );
}

const PAGEVIEW_EVENT = "pageview";

/** PostHog's web analytics counts `$pageview`; every other sink keeps the shared `pageview` name. */
function posthogEventName(event: string): string {
  return event === PAGEVIEW_EVENT ? "$pageview" : event;
}

/** PostHog's own dimensions, so its built-in views work without custom mapping. */
function posthogProperties(event: BufferedAnalyticsEvent): Readonly<Record<string, unknown>> {
  const route = typeof event.properties?.route === "string" ? event.properties.route : undefined;
  return {
    $lib: APP_NAME,
    $app_name: APP_NAME,
    // PostHog keeps the sender's address and looks up its city unless the event says otherwise.
    ...(event.unlinkable
      ? { $ip: "0.0.0.0", $geoip_disable: true }
      : { $lib_version: packageJson.version, $app_version: packageJson.version }),
    ...(event.event === PAGEVIEW_EVENT && route !== undefined
      ? {
          $host: APP_NAME,
          $pathname: route,
          $current_url: `${APP_NAME}://app${route}`,
        }
      : {}),
  };
}

/** @public */
export const make = Effect.gen(function* () {
  const telemetryConfig = yield* TelemetryEnvConfig;
  const hostEnvironment = yield* HostProcess.Environment;
  const awaitingShellConsent = hostEnvironment.T3CODE_DESKTOP_SHELL_DISCOVERY_PENDING === "1";
  const enabledByDefault = !isCiEnvironment(hostEnvironment);
  const enabledAtStartup = Option.getOrElse(telemetryConfig.enabled, () => enabledByDefault);
  // A managed policy can switch analytics off over the environment, never on.
  const policyAllows =
    ManagedPolicy.deniedBy(yield* ManagedPolicy.ManagedPolicy, "telemetry") === undefined;
  // A cached PATH does not establish consent from the current login shell. `pending` sends
  // nothing but, unlike `off`, keeps saved follow-up signals.
  const consent = Effect.suspend((): Effect.Effect<"on" | "off" | "pending"> => {
    if (
      !enabledAtStartup ||
      !policyAllows ||
      isDoNotTrackSet(hostEnvironment) ||
      optedOutByEnvironment({
        AGENT_NATIVE_TELEMETRY: Option.getOrUndefined(telemetryConfig.agentNativeTelemetry),
        DO_NOT_TRACK: Option.getOrUndefined(telemetryConfig.doNotTrack),
      })
    )
      return Effect.succeed("off");
    if (!awaitingShellConsent) return Effect.succeed("on");
    if (hostEnvironment.T3CODE_DESKTOP_SHELL_DISCOVERY_PENDING === "1")
      return Effect.succeed("pending");
    if (optedOutByEnvironment(hostEnvironment)) return Effect.succeed("off");
    const preference = hostEnvironment.T3CODE_TELEMETRY_ENABLED;
    return Config.Boolean("T3CODE_TELEMETRY_ENABLED").pipe(
      Config.withDefault(enabledByDefault),
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromEnv({
          env: preference === undefined ? {} : { T3CODE_TELEMETRY_ENABLED: preference },
        }),
      ),
      Effect.map((enabled) => (enabled ? "on" : "off")),
      Effect.orElseSucceed(() => "off" as const),
    );
  });
  const telemetryEnabled = Effect.map(consent, (state) => state === "on");
  const httpClient = yield* HttpClient.HttpClient;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const { distinctId, installId } = yield* getTelemetryIdentity;
  const crypto = yield* SecureRandom.SecureRandom;
  const publicKey = Option.getOrElse(
    nonEmpty(telemetryConfig.publicKey),
    () => EMBEDDED_PUBLIC_KEY,
  );
  const endpoint = Option.getOrElse(nonEmpty(telemetryConfig.endpoint), () => DEFAULT_ENDPOINT);
  const storeInstallsEndpoint = Option.getOrElse(
    nonEmpty(telemetryConfig.storeInstallsEndpoint),
    () => DEFAULT_STORE_INSTALLS_ENDPOINT,
  );
  const reportStoreInstall = makeStoreInstallReporter({
    httpClient,
    endpoint: storeInstallsEndpoint,
    installId,
    isBlocked: () => isStoreInstallMetricsBlocked(hostEnvironment, ServerConfig.buildOrigin),
  });
  const posthogApiKey = Option.getOrUndefined(
    Option.orElse(
      Option.orElse(nonEmpty(Option.map(telemetryConfig.posthogApiKey, Redacted.value)), () =>
        nonEmpty(Option.map(telemetryConfig.fallbackPosthogApiKey, Redacted.value)),
      ),
      () => nonEmptyString(buildPosthogApiKey),
    ),
  );
  const posthogHost = Option.getOrElse(
    Option.orElse(
      Option.orElse(nonEmpty(telemetryConfig.posthogHost), () =>
        nonEmpty(telemetryConfig.fallbackPosthogHost),
      ),
      () => nonEmptyString(buildPosthogHost),
    ),
    () => DEFAULT_POSTHOG_HOST,
  ).replace(/\/+$/, "");
  const amplitudeApiKey = Option.getOrUndefined(
    Option.orElse(
      Option.orElse(nonEmpty(Option.map(telemetryConfig.amplitudeApiKey, Redacted.value)), () =>
        nonEmpty(Option.map(telemetryConfig.fallbackAmplitudeApiKey, Redacted.value)),
      ),
      () => nonEmptyString(buildAmplitudeApiKey),
    ),
  );
  const amplitudeEndpoint = Option.getOrElse(
    Option.orElse(
      Option.orElse(nonEmpty(telemetryConfig.amplitudeEndpoint), () =>
        nonEmpty(telemetryConfig.fallbackAmplitudeEndpoint),
      ),
      () => nonEmptyString(buildAmplitudeEndpoint),
    ),
    () => DEFAULT_AMPLITUDE_ENDPOINT,
  );
  // One id per server process run.
  const sessionId = yield* crypto.uuidV4().pipe(Effect.orElseSucceed(() => "session-unavailable"));
  const recordedOwnersRef = yield* Ref.make<
    Readonly<Record<"server" | "client", ReadonlySet<string>>>
  >({ server: new Set(), client: new Set() });
  // The background flush and the shutdown flush must not send the same batch at once.
  const flushLock = yield* Semaphore.make(1);
  // Closing this scope stops the waits; the saved signals stay on disk for the next start.
  const scope = yield* Effect.scope;
  let delayedEvents = 0;
  // Bumped when usage data is turned off, so signals scheduled before then are never sent.
  let waitingGeneration = 0;
  let mayHaveSaved = false;
  const waiting = WaitingSignals.make({
    dir: `${serverConfig.stateDir}/follow-up-signals`,
    limit: MAX_DELAYED_EVENTS,
    randomName: crypto.uuidV4(),
  });
  const clientType = serverConfig.mode === "desktop" ? "desktop-app" : "cli-web-client";
  const hostPlatform = yield* HostProcess.Platform;
  const hostArchitecture = yield* HostProcess.Architecture;
  const serverOs = serverOsFromNodePlatform(hostPlatform);
  const wslDistro = Option.getOrUndefined(
    Option.flatMapNullishOr(telemetryConfig.wslDistroName, wslDistroFamily),
  );

  // Server-originated events carry no client connection; a connection's own surface and platform
  // arrive in `event.properties` and win over these fallbacks.
  const serverIsDesktop = serverConfig.mode === "desktop";
  const enrichedProperties = (
    event: BufferedAnalyticsEvent,
  ): Readonly<Record<string, unknown>> => ({
    app_surface: serverIsDesktop ? "desktop" : "cli",
    ...(serverIsDesktop ? { client_platform: "electron" } : {}),
    ...event.properties,
    eventId: event.uuid,
    app: APP_NAME,
    // One filter for Desktop against the public Agent-Native apps (`app_name` of clips, mail, ...).
    product: APP_NAME,
    app_name: APP_NAME,
    // A build number narrows an event to the installs running it.
    ...(event.unlinkable ? {} : { appVersion: packageJson.version }),
    telemetryChannel: ServerConfig.telemetryChannel,
    // Closed provenance; unlike telemetryChannel it never affects policy.
    buildOrigin: ServerConfig.buildOrigin,
    ...(event.anonymous
      ? {}
      : {
          ...(installId === null ? {} : { installId }),
          platform: hostPlatform,
          wsl: wslDistro,
          arch: hostArchitecture,
          t3CodeVersion: packageJson.version,
          clientType,
          serverOs,
          serverArch: hostArchitecture,
          serverWslDistro: wslDistro,
          serverAppVersion: packageJson.version,
          serverMode: serverConfig.mode,
        }),
  });

  const postEvent = (url: string, body: unknown) =>
    HttpClientRequest.post(url).pipe(
      HttpClientRequest.bodyJson(body),
      Effect.flatMap(httpClient.execute),
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.timeout(SEND_TIMEOUT),
      Effect.result,
    );

  const makePerEventSendBatch = (
    name: string,
    buildRequest: (event: BufferedAnalyticsEvent) => {
      readonly url: string;
      readonly body: unknown;
    },
  ) =>
    Effect.fn(`AnalyticsService.sendBatch.${name}`)(function* (
      events: ReadonlyArray<BufferedAnalyticsEvent>,
    ) {
      if (!(yield* telemetryEnabled) || !distinctId) return [] as ReadonlyArray<FailedSend>;

      const results = yield* Effect.forEach(
        events,
        (event) => {
          const { url, body } = buildRequest(event);
          return postEvent(url, body).pipe(Effect.map((result) => ({ event, result })));
        },
        { concurrency: SEND_CONCURRENCY },
      );
      return results.flatMap(({ event, result }) =>
        Result.isFailure(result) ? [{ event, error: result.failure }] : [],
      );
    });

  const sinks: Array<DeliverySink> = [
    {
      name: "agent-native",
      bufferRef: yield* Ref.make<ReadonlyArray<BufferedAnalyticsEvent>>([]),
      deliveryRef: yield* Ref.make<DeliveryState>(INITIAL_DELIVERY_STATE),
      sendBatch: makePerEventSendBatch("agentNative", (event) => ({
        url: endpoint,
        body: {
          publicKey,
          event: event.event,
          anonymousId: event.anonymous ? event.uuid : distinctId,
          sessionId: event.anonymous ? event.uuid : sessionId,
          timestamp: event.capturedAt,
          properties: enrichedProperties(event),
        },
      })),
    },
  ];

  if (posthogApiKey !== undefined) {
    sinks.push({
      name: "posthog",
      bufferRef: yield* Ref.make<ReadonlyArray<BufferedAnalyticsEvent>>([]),
      deliveryRef: yield* Ref.make<DeliveryState>(INITIAL_DELIVERY_STATE),
      sendBatch: makePerEventSendBatch("posthog", (event) => ({
        url: `${posthogHost}/capture/`,
        body: {
          api_key: posthogApiKey,
          event: posthogEventName(event.event),
          distinct_id: event.anonymous ? event.uuid : distinctId,
          timestamp: event.capturedAt,
          properties: {
            ...enrichedProperties(event),
            ...posthogProperties(event),
            $insert_id: event.uuid,
            ...(event.anonymous ? {} : { $session_id: event.replaySessionId ?? sessionId }),
            $process_person_profile: false,
          },
        },
      })),
    });
  }

  if (amplitudeApiKey !== undefined) {
    sinks.push({
      name: "amplitude",
      bufferRef: yield* Ref.make<ReadonlyArray<BufferedAnalyticsEvent>>([]),
      deliveryRef: yield* Ref.make<DeliveryState>(INITIAL_DELIVERY_STATE),
      sendBatch: Effect.fn("AnalyticsService.sendBatch.amplitude")(function* (
        events: ReadonlyArray<BufferedAnalyticsEvent>,
      ) {
        if (!(yield* telemetryEnabled) || !distinctId || events.length === 0) {
          return [] as ReadonlyArray<FailedSend>;
        }
        const linked = events.filter((event) => !event.anonymous);
        const batches = events.filter((event) => event.anonymous).map((event) => [event]);
        if (linked.length > 0) batches.unshift(linked);
        const failures = yield* Effect.forEach(
          batches,
          (batch) =>
            Effect.gen(function* () {
              const payload = {
                api_key: amplitudeApiKey,
                events: batch.map((event) => {
                  const parsedTime = Date.parse(event.capturedAt);
                  return {
                    event_type: event.event,
                    device_id: event.anonymous ? event.uuid : distinctId,
                    user_id: event.anonymous ? event.uuid : distinctId,
                    insert_id: event.uuid,
                    ...(Number.isFinite(parsedTime) ? { time: parsedTime } : {}),
                    ...(event.unlinkable ? {} : { app_version: packageJson.version }),
                    ...(event.anonymous ? {} : { platform: serverOs }),
                    event_properties: {
                      ...enrichedProperties(event),
                      ...(event.anonymous ? {} : { sessionId }),
                    },
                  };
                }),
              };
              const result = yield* postEvent(amplitudeEndpoint, payload);
              return Result.isFailure(result)
                ? batch.map((event) => ({ event, error: result.failure }))
                : [];
            }),
          { concurrency: SEND_CONCURRENCY },
        );
        return failures.flat();
      }),
    });
  }

  const enqueueToSink = (sink: DeliverySink, entry: BufferedAnalyticsEvent) =>
    Ref.modify(sink.bufferRef, (current) => {
      const appended = [...current, entry];
      const next =
        appended.length > telemetryConfig.maxBufferedEvents
          ? appended.slice(appended.length - telemetryConfig.maxBufferedEvents)
          : appended;

      return [
        {
          size: next.length,
          dropped: next.length !== appended.length,
        } as const,
        next,
      ] as const;
    });

  const takeBatch = (sink: DeliverySink) =>
    Ref.modify(sink.bufferRef, (current) => {
      const nextBatch = current.slice(0, telemetryConfig.flushBatchSize);
      return [nextBatch, current.slice(nextBatch.length)] as const;
    });

  // Back off even after dropping rejected batches so bad API keys cannot drain the queue in a tight loop.
  const flushSink = Effect.fn("AnalyticsService.flushSink")(function* (sink: DeliverySink) {
    while (true) {
      const delivery = yield* Ref.get(sink.deliveryRef);
      const batch = delivery.failedBatch.length > 0 ? delivery.failedBatch : yield* takeBatch(sink);
      if (batch.length === 0) {
        return;
      }

      // An interrupted send (shutdown timeout) keeps the batch for the next flush; events
      // delivered before the interrupt repeat, and carry the same eventId.
      const failedSends = yield* sink
        .sendBatch(batch)
        .pipe(
          Effect.onInterrupt(() =>
            Ref.update(sink.deliveryRef, (current) =>
              current.failedBatch.length > 0 ? current : { ...current, failedBatch: batch },
            ),
          ),
        );
      const [firstFailure] = failedSends;
      if (firstFailure === undefined) {
        yield* Ref.set(sink.deliveryRef, INITIAL_DELIVERY_STATE);
        continue;
      }

      const now = yield* Clock.currentTimeMillis;
      const failures = delivery.failures + 1;
      const batchAttempts = delivery.batchAttempts + 1;
      const firstFailedAt = delivery.batchAttempts === 0 ? now : delivery.firstFailedAt;
      const retryAt = now + retryDelayMs(failures, yield* Random.next);
      // A permanent rejection of one event never drops a transiently failed neighbour.
      const rejectedSends = failedSends.filter(({ error }) => isRejectedError(error));
      const retryable = failedSends.filter(({ error }) => !isRejectedError(error));
      const retryableEvents = retryable.map(({ event }) => event);
      if (rejectedSends.length > 0) {
        yield* Effect.logWarning("Dropped telemetry events the endpoint rejected", {
          sink: sink.name,
          events: rejectedSends.length,
          cause: rejectedSends[0]!.error,
        });
      }
      if (retryable.length > 0 && now - firstFailedAt < MAX_BATCH_RETRY_MS) {
        yield* Ref.set(sink.deliveryRef, {
          failedBatch: retryableEvents,
          batchAttempts,
          firstFailedAt,
          failures,
          retryAt,
        });
        yield* Effect.logDebug("Failed to send telemetry batch; will retry", {
          sink: sink.name,
          attempt: batchAttempts,
          cause: retryable[0]!.error,
        });
        return;
      }
      yield* Ref.set(sink.deliveryRef, {
        failedBatch: [],
        batchAttempts: 0,
        firstFailedAt: 0,
        failures,
        retryAt,
      });
      if (retryable.length > 0) {
        yield* Effect.logWarning("Dropped telemetry batch after repeated send failures", {
          sink: sink.name,
          events: retryableEvents.length,
          attempts: batchAttempts,
          cause: retryable[0]!.error,
        });
      }
      return;
    }
  });

  const flush: AnalyticsService["Service"]["flush"] = Effect.forEach(sinks, flushSink, {
    concurrency: "unbounded",
    discard: true,
  }).pipe(flushLock.withPermit);

  const flushWhenDue = Effect.forEach(
    sinks,
    (sink) =>
      Effect.gen(function* () {
        const { retryAt } = yield* Ref.get(sink.deliveryRef);
        if ((yield* Clock.currentTimeMillis) >= retryAt) {
          yield* flushSink(sink);
        }
      }),
    { concurrency: "unbounded", discard: true },
  ).pipe(flushLock.withPermit);

  const clearWaiting = Effect.suspend(() => {
    waitingGeneration += 1;
    mayHaveSaved = false;
    return waiting.clear;
  });

  // Outside the queues, whose batches arrive together with the install's other events. Sent
  // once: the saved copy is removed for good first, so a crash loses it rather than repeating it.
  const sendLater = (entry: BufferedAnalyticsEvent, saved: string | undefined) =>
    Effect.suspend(() => {
      delayedEvents += 1;
      const generation = waitingGeneration;
      const wait = Effect.gen(function* () {
        yield* Effect.sleep(
          UNLINKABLE_MIN_DELAY_MS +
            Math.floor((yield* Random.next) * (UNLINKABLE_MAX_DELAY_MS - UNLINKABLE_MIN_DELAY_MS)),
        );
        return generation === waitingGeneration ? yield* consent : "off";
      });
      return Effect.gen(function* () {
        let state = yield* wait;
        while (state === "pending" || (state === "on" && !distinctId)) state = yield* wait;
        if (state === "off") {
          if (generation === waitingGeneration) yield* clearWaiting;
          return;
        }
        if (saved !== undefined && !(yield* waiting.take(saved))) return;
        // A shared trace ID would link this signal to the activity that produced it.
        yield* Effect.forEach(sinks, (sink) => sink.sendBatch([entry]), {
          concurrency: "unbounded",
          discard: true,
        }).pipe(Effect.provideService(HttpClient.TracerPropagationEnabled, false));
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            delayedEvents -= 1;
          }),
        ),
        Effect.ignoreCause,
        Effect.forkIn(scope),
      );
    });

  const record: AnalyticsService["Service"]["record"] = Effect.fn("AnalyticsService.record")(
    function* (event, properties, options) {
      if (!(yield* telemetryEnabled) || !distinctId) return false;

      const unlinkable = event === UNLINKABLE_EVENT;
      // Catch Node UUID defects too; best-effort telemetry drops events without UUIDs.
      // A v7 UUID carries the millisecond it was made.
      const uuid = yield* Effect.exit(unlinkable ? crypto.uuidV4() : crypto.uuidV7());
      if (Exit.isFailure(uuid)) return false;

      const now = yield* DateTime.now;
      const feedback = event === "agent.feedback";
      const anonymous = feedback || unlinkable || options?.anonymous;
      const entry: BufferedAnalyticsEvent = {
        uuid: uuid.value,
        ...(anonymous ? { anonymous: true as const } : {}),
        ...(!anonymous &&
        posthogApiKey !== undefined &&
        options?.replaySession?.distinctId === distinctId &&
        REPLAY_SESSION_ID_PATTERN.test(options.replaySession.sessionId)
          ? { replaySessionId: options.replaySession.sessionId }
          : {}),
        ...(unlinkable ? { unlinkable: true as const } : {}),
        event,
        ...(properties ? { properties } : {}),
        capturedAt: unlinkable
          ? DateTime.formatIso(DateTime.startOf(now, "day"))
          : DateTime.formatIso(now),
      };

      // Feedback can include an approved excerpt. Enforce the route here for every caller.
      const targets = feedback ? sinks.filter((sink) => sink.name === "agent-native") : sinks;
      if (targets.length === 0) return false;
      if (unlinkable) {
        if (delayedEvents >= MAX_DELAYED_EVENTS) return false;
        // Kept in memory only when it cannot be saved.
        const saved = yield* waiting.save({
          uuid: entry.uuid,
          day: entry.capturedAt.slice(0, 10),
          properties: entry.properties ?? {},
        });
        if (saved !== undefined) mayHaveSaved = true;
        yield* sendLater(entry, saved);
        return true;
      }
      for (const sink of targets) {
        const enqueueResult = yield* enqueueToSink(sink, entry);
        if (enqueueResult.dropped) {
          yield* Effect.logDebug("analytics buffer full; dropping oldest event", {
            sink: sink.name,
            size: enqueueResult.size,
            event,
          });
        }
      }
      yield* Effect.forkIn(reportStoreInstall(event, properties), scope);
      return true;
    },
  );

  const recordOwners: AnalyticsService["Service"]["recordOwners"] = Effect.fn(
    "AnalyticsService.recordOwners",
  )((owners, observedBy) =>
    Effect.forEach(
      owners,
      ({ source, ownerId }) =>
        // Account ids derived from provider logins never leave the machine.
        source !== "connect" && source !== "device"
          ? Effect.void
          : Ref.modify(recordedOwnersRef, (recorded) => {
              const key = `${source}:${ownerId}`;
              const seen = recorded[observedBy];
              return seen.has(key) || seen.size >= MAX_RECORDED_OWNERS
                ? [false, recorded]
                : [true, { ...recorded, [observedBy]: new Set(seen).add(key) }];
            }).pipe(
              Effect.flatMap((isNew) =>
                isNew
                  ? record("install.owner_observed", { ownerSource: source, ownerId, observedBy })
                  : Effect.void,
              ),
            ),
      { discard: true },
    ),
  );

  // Signals saved by an earlier run wait again from now, or are deleted if usage data is off.
  yield* Effect.gen(function* () {
    if ((yield* consent) === "off") return yield* clearWaiting;
    const now = yield* Clock.currentTimeMillis;
    for (const { name, signal } of yield* waiting.load(now)) {
      if (delayedEvents >= MAX_DELAYED_EVENTS) break;
      mayHaveSaved = true;
      yield* sendLater(
        {
          uuid: signal.uuid,
          anonymous: true,
          unlinkable: true,
          event: UNLINKABLE_EVENT,
          properties: signal.properties,
          capturedAt: `${signal.day}T00:00:00.000Z`,
        },
        name,
      );
    }
  }).pipe(Effect.ignoreCause);

  // Turning usage data off deletes saved signals within one check.
  const clearWhenOff = Effect.suspend(() =>
    mayHaveSaved
      ? Effect.flatMap(consent, (state) => (state === "off" ? clearWaiting : Effect.void))
      : Effect.void,
  );

  yield* Effect.forever(
    Effect.sleep(FLUSH_INTERVAL_MS).pipe(
      Effect.andThen(clearWhenOff),
      Effect.andThen(flushWhenDue),
    ),
    { disableYield: true },
  ).pipe(Effect.forkScoped);

  yield* Effect.addFinalizer(() =>
    flush.pipe(Effect.timeout(SHUTDOWN_FLUSH_TIMEOUT), Effect.ignore),
  );

  const isEnabled: AnalyticsService["Service"]["isEnabled"] = Effect.map(
    telemetryEnabled,
    (enabled) => enabled && Boolean(distinctId),
  );

  const recordingConfig: AnalyticsService["Service"]["recordingConfig"] = Effect.gen(function* () {
    if (posthogApiKey === undefined || !distinctId || !(yield* telemetryEnabled)) return null;
    return { apiKey: posthogApiKey, host: posthogHost, distinctId };
  });

  return AnalyticsService.of({ isEnabled, record, flush, recordOwners, recordingConfig });
});

export const layer = Layer.effect(AnalyticsService, make);
