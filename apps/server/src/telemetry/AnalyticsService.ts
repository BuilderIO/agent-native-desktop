// Usage events go to Builder's first-party Agent-Native Analytics and, when configured,
// Builder's production PostHog and Amplitude projects. Never sends to upstream T3.
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveTelemetryStatus } from "@t3tools/shared/otelEnvironment";
import { hashTelemetryId } from "@t3tools/shared/telemetryId";
import { scrubErrorTag, scrubModelId } from "@t3tools/shared/telemetryScrub";
import {
  sendingTelemetryTier,
  TelemetryLockedError,
  type ServerSetTelemetryTierInput,
  type ServerTelemetryStatus,
} from "@t3tools/contracts/server";
import {
  isTelemetryTierBelow,
  lowerTelemetryTier,
  type ServerSettingsError,
  type TelemetryTier,
} from "@t3tools/contracts/settings";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import { projectEvent } from "./eventProjection.ts";
import {
  REPLAY_SESSION_ID_PATTERN,
  type TelemetryRecordingConfig,
  type TelemetryReplaySession,
} from "@t3tools/contracts/telemetry";
import { type ClientOs } from "@t3tools/contracts/baseSchemas";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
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
import { getServerOwners, getTelemetryIdentity, type TelemetryOwner } from "./Identify.ts";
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

type SendingTier = Exclude<TelemetryTier, "off">;
/**
 * An automatic error report: closed codes and app frames, never a message or a stack. Callers
 * take the frames from the stack with `extractAppStackFrames`.
 */
export interface AnalyticsErrorReport {
  readonly runtime: "server" | "web" | "desktop";
  readonly source: string;
  readonly errorTag: string;
  readonly appFrames?: ReadonlyArray<string> | undefined;
  readonly provider?: string | undefined;
  readonly rawModel?: string | undefined;
}
interface BufferedAnalyticsEvent {
  readonly tier: SendingTier;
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
    isRevoked: () => boolean,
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

// One report per error fingerprint in this window; repeats are counted and sent with the next.
const ERROR_REPORT_WINDOW_MS = 60 * 60_000;
const MAX_ERROR_FINGERPRINTS = 500;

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
    /** This host's tier and any lock or pause. */
    readonly status: Effect.Effect<ServerTelemetryStatus>;
    /** Emits the status now and after each change, for clients that show it. */
    readonly statusChanges: Stream.Stream<ServerTelemetryStatus>;
    /** Queues an `error.reported` at Full, once per fingerprint per hour. */
    readonly recordError: (report: AnalyticsErrorReport) => Effect.Effect<boolean>;

    /**
     * Saves a telemetry choice on this host unless a policy or the environment locks it. Lowering
     * drops what is queued above the new tier. `fleet_sync` can only lower.
     */
    readonly setTier: (
      input: ServerSetTelemetryTierInput,
    ) => Effect.Effect<ServerTelemetryStatus, TelemetryLockedError | ServerSettingsError>;

    /**
     * `recordOwners` for owners that stay observed until the scope closes, such as a connected
     * client's. They are observed again when telemetry is turned back on.
     */
    readonly watchOwners: (
      owners: ReadonlyArray<TelemetryOwner>,
      observedBy: "server" | "client",
    ) => Effect.Effect<void, never, Scope.Scope>;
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
  // A managed policy can switch analytics off over the environment, never on.
  const policy = yield* ManagedPolicy.ManagedPolicy;
  let deniedByPolicy = ManagedPolicy.deniedBy(policy, "telemetry");
  const settings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  // A saved choice that cannot be read never turns telemetry on.
  const readSavedTier = Option.match(settings, {
    onNone: () => Effect.succeed<TelemetryTier | undefined>(undefined),
    onSome: (service) =>
      service.getSettings.pipe(
        Effect.map((saved): TelemetryTier | undefined => saved.telemetryTier),
        Effect.orElseSucceed((): TelemetryTier => "off"),
      ),
  });
  const resolveStatus = (configuredTier: TelemetryTier | undefined): ServerTelemetryStatus => {
    const enabled = Option.getOrUndefined(telemetryConfig.enabled);
    const status = resolveTelemetryStatus({
      env: {
        ...hostEnvironment,
        AGENT_NATIVE_TELEMETRY:
          hostEnvironment.AGENT_NATIVE_TELEMETRY ??
          Option.getOrUndefined(telemetryConfig.agentNativeTelemetry),
        DO_NOT_TRACK:
          hostEnvironment.DO_NOT_TRACK ?? Option.getOrUndefined(telemetryConfig.doNotTrack),
        T3CODE_TELEMETRY_ENABLED:
          hostEnvironment.T3CODE_TELEMETRY_ENABLED ??
          (enabled === undefined ? undefined : String(enabled)),
      },
      configuredTier,
      deniedByPolicy,
    });
    // A cached PATH does not establish consent from the current login shell.
    return hostEnvironment.T3CODE_DESKTOP_SHELL_DISCOVERY_PENDING === "1" &&
      status.effectiveTier !== "off"
      ? { ...status, paused: true }
      : status;
  };
  const settingsChanges = Option.isSome(settings)
    ? yield* settings.value.subscribeChanges
    : undefined;
  const statusRef = yield* SubscriptionRef.make(resolveStatus(yield* readSavedTier));
  const httpClient = yield* HttpClient.HttpClient;
  const serverConfig = yield* ServerConfig.ServerConfig;
  // A disabled or paused host has no reason to read or create an install ID.
  const identityServices = yield* Effect.context<Effect.Services<typeof getTelemetryIdentity>>();
  const identity = yield* Effect.cached(
    getTelemetryIdentity.pipe(Effect.provide(identityServices)),
  );
  const crypto = yield* SecureRandom.SecureRandom;
  const errorReportsRef = yield* Ref.make<
    ReadonlyMap<string, { readonly sentAt: number; readonly suppressed: number }>
  >(new Map());
  // One tier write at a time, so an older fleet sync cannot land after a newer opt-out.
  const setTierLock = yield* Semaphore.make(1);
  // updateSettings publishes and returns the same snapshot. A delayed echo of our
  // own write must not undo a later approved raise. External snapshots still apply.
  const ownWrites = new WeakSet<object>();
  let distinctId: string | null = null;
  let installId: string | null = null;
  const loadIdentity = Effect.gen(function* () {
    ({ distinctId, installId } = yield* identity);
    return distinctId !== null;
  });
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
    get installId() {
      return installId;
    },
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

  // Counts the reductions so far. Work that began before one, such as a send still waiting for
  // its answer or an event being written, compares its count afterwards and is dropped when it
  // changed. A tier that is back by then does not bring the work back.
  const revoked = { all: 0, full: 0 };
  const revokedSince = (before: typeof revoked, tier: SendingTier) =>
    revoked.all !== before.all || (tier === "full" && revoked.full !== before.full);
  // Owners that stay observed, such as a connected client's. Set below.
  let observeOwnersAgain: Effect.Effect<void> = Effect.void;

  /**
   * Resolves the status again, with a new saved tier when one is given, and drops what a lower
   * tier no longer allows: queued events, the batch waiting for a retry, and at `off` the
   * owners already linked.
   */
  const statusLock = yield* Semaphore.make(1);
  const updateStatus = Effect.fnUntraced(function* (configuredTier?: TelemetryTier) {
    const previous = yield* SubscriptionRef.get(statusRef);
    const status = resolveStatus(configuredTier ?? previous.configuredTier);
    const tier = sendingTelemetryTier(status);
    const resumed = sendingTelemetryTier(previous) === "off" && tier !== "off";
    if (
      isTelemetryTierBelow(tier, sendingTelemetryTier(previous)) ||
      (previous.paused && status.effectiveTier === "off")
    ) {
      revoked.full += 1;
      if (tier === "off") revoked.all += 1;
      for (const sink of sinks) {
        yield* Ref.set(sink.bufferRef, []);
        yield* Ref.set(sink.deliveryRef, INITIAL_DELIVERY_STATE);
      }
      // Repeat counts from before the reduction never ride on a later opt-in.
      yield* Ref.set(errorReportsRef, new Map());
      if (!status.paused) yield* clearWaiting;
      if (tier === "off") {
        yield* Ref.set(recordedOwnersRef, { server: new Set<string>(), client: new Set<string>() });
      }
    }
    if (
      status.effectiveTier !== previous.effectiveTier ||
      status.configuredTier !== previous.configuredTier ||
      status.paused !== previous.paused ||
      status.lockedBy !== previous.lockedBy ||
      status.lockDetail !== previous.lockDetail
    ) {
      yield* SubscriptionRef.set(statusRef, status);
    }
    return resumed;
  });
  const applyStatus = Effect.fnUntraced(function* (configuredTier?: TelemetryTier) {
    const resumed = yield* statusLock.withPermit(updateStatus(configuredTier));
    // Recording owners reads status again, so do it outside the transition lock.
    if (resumed) yield* observeOwnersAgain;
    // The level can drop while the owners are read, so the caller gets the status as it is now.
    return yield* SubscriptionRef.get(statusRef);
  });
  const syncStatus = applyStatus();
  const sendingTier = Effect.map(syncStatus, sendingTelemetryTier);

  const consent = Effect.map(syncStatus, (status) =>
    status.paused
      ? ("pending" as const)
      : status.effectiveTier === "off"
        ? ("off" as const)
        : ("on" as const),
  );
  const telemetryEnabled = Effect.flatMap(consent, (state) =>
    state === "on" ? loadIdentity : Effect.succeed(false),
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
      isRevoked: () => boolean,
    ) {
      if (!(yield* telemetryEnabled) || !distinctId) return [] as ReadonlyArray<FailedSend>;

      const results = yield* Effect.forEach(
        events,
        (event) =>
          Effect.gen(function* () {
            // Only requests already in flight may finish after a reduction.
            if (isRevoked()) return [];
            const { url, body } = buildRequest(event);
            const result = yield* postEvent(url, body);
            return Result.isFailure(result) ? [{ event, error: result.failure }] : [];
          }),
        { concurrency: SEND_CONCURRENCY },
      );
      return results.flat();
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
        isRevoked: () => boolean,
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
              if (isRevoked()) return [];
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

  const enqueueToSink = (
    sink: DeliverySink,
    entry: BufferedAnalyticsEvent,
    before: typeof revoked,
  ) =>
    Ref.modify(sink.bufferRef, (current) => {
      if (revokedSince(before, entry.tier)) return [undefined, current] as const;
      // Coalesce only unsent reads. A retry must keep the original counts and UUID.
      const fields = entry.properties;
      if (
        entry.event === "mcp.tool.invoked" &&
        fields?.tool === "t3_thread_read" &&
        fields.batchSize === 1
      ) {
        const index = current.findLastIndex(
          (queued) =>
            queued.event === entry.event &&
            queued.tier === entry.tier &&
            queued.anonymous === entry.anonymous &&
            queued.replaySessionId === entry.replaySessionId &&
            queued.properties !== undefined &&
            queued.properties.tool === fields.tool &&
            queued.properties.callerProvider === fields.callerProvider &&
            queued.properties.delivery === fields.delivery &&
            queued.properties.outcome === fields.outcome &&
            queued.properties.errorCode === fields.errorCode &&
            queued.properties.mode === fields.mode,
        );
        const previous = current[index];
        if (typeof previous?.properties?.batchSize === "number") {
          return [
            { size: current.length, dropped: false },
            current.with(index, {
              ...previous,
              properties: { ...fields, batchSize: previous.properties.batchSize + 1 },
            }),
          ] as const;
        }
      }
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
      const tier = yield* sendingTier;
      if (tier === "off") return;
      const before = { ...revoked };
      const delivery = yield* Ref.get(sink.deliveryRef);
      const batch = delivery.failedBatch.length > 0 ? delivery.failedBatch : yield* takeBatch(sink);
      if (batch.length === 0) {
        return;
      }

      // An interrupted send (shutdown timeout) keeps the batch for the next flush; events
      // delivered before the interrupt repeat, and carry the same eventId.
      const failedSends = yield* sink
        .sendBatch(batch, () => revokedSince(before, tier))
        .pipe(
          Effect.onInterrupt(() =>
            Ref.update(sink.deliveryRef, (current) =>
              revokedSince(before, tier) || current.failedBatch.length > 0
                ? current
                : { ...current, failedBatch: batch },
            ),
          ),
        );
      if (revokedSince(before, tier)) return;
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
      if (revokedSince(before, tier)) return;
      if (retryable.length > 0 && now - firstFailedAt < MAX_BATCH_RETRY_MS) {
        yield* Ref.update(sink.deliveryRef, (current) =>
          revokedSince(before, tier)
            ? current
            : { failedBatch: retryableEvents, batchAttempts, firstFailedAt, failures, retryAt },
        );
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
  const sendLater = (
    entry: BufferedAnalyticsEvent,
    saved: string | undefined,
    generation = waitingGeneration,
  ) =>
    Effect.suspend(() => {
      if (generation !== waitingGeneration) return Effect.void;
      delayedEvents += 1;
      const wait = Effect.gen(function* () {
        yield* Effect.sleep(
          UNLINKABLE_MIN_DELAY_MS +
            Math.floor((yield* Random.next) * (UNLINKABLE_MAX_DELAY_MS - UNLINKABLE_MIN_DELAY_MS)),
        );
        return generation === waitingGeneration ? yield* consent : "off";
      });
      return Effect.gen(function* () {
        let state = yield* wait;
        while (state === "pending" || (state === "on" && !(yield* loadIdentity)))
          state = yield* wait;
        if (state === "off") {
          if (generation === waitingGeneration) yield* clearWaiting;
          return;
        }
        if (saved !== undefined && !(yield* waiting.take(saved))) return;
        yield* Effect.forEach(
          sinks,
          (sink) => sink.sendBatch([entry], () => generation !== waitingGeneration),
          {
            concurrency: "unbounded",
            discard: true,
          },
        ).pipe(Effect.provideService(HttpClient.TracerPropagationEnabled, false));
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
      const before = { ...revoked };
      const tier = yield* sendingTier;
      if (tier === "off") return false;
      const projected = projectEvent(tier, event, properties);
      if (projected === undefined) return false;
      if (!(yield* loadIdentity)) return false;

      const unlinkable = event === UNLINKABLE_EVENT;
      // Catch Node UUID defects too; best-effort telemetry drops events without UUIDs.
      // A v7 UUID carries the millisecond it was made.
      const uuid = yield* Effect.exit(unlinkable ? crypto.uuidV4() : crypto.uuidV7());
      if (Exit.isFailure(uuid)) return false;

      const now = yield* DateTime.now;
      if (revokedSince(before, tier)) return false;
      const feedback = event === "agent.feedback";
      const anonymous = projected.omitInstallId || options?.anonymous;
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
        tier,
        properties: projected.properties,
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
        const generation = waitingGeneration;
        const saved = yield* waiting.save({
          uuid: entry.uuid,
          day: entry.capturedAt.slice(0, 10),
          properties: entry.properties ?? {},
        });
        if (revokedSince(before, tier)) {
          if (saved !== undefined) yield* waiting.take(saved);
          return false;
        }
        if (saved !== undefined) mayHaveSaved = true;
        yield* sendLater(entry, saved, generation);
        return true;
      }
      for (const sink of targets) {
        const enqueueResult = yield* enqueueToSink(sink, entry, before);
        if (enqueueResult === undefined) return false;
        if (enqueueResult.dropped) {
          yield* Effect.logDebug("analytics buffer full; dropping oldest event", {
            sink: sink.name,
            size: enqueueResult.size,
            event,
          });
        }
      }
      yield* Effect.forkIn(
        Effect.suspend(() =>
          revokedSince(before, tier) ? Effect.void : reportStoreInstall(event, properties),
        ),
        scope,
      );
      return true;
    },
  );

  const recordError: AnalyticsService["Service"]["recordError"] = Effect.fn(
    "AnalyticsService.recordError",
  )(function* (report) {
    if ((yield* sendingTier) !== "full") return false;
    const appFrames = report.appFrames ?? [];
    const errorTag = scrubErrorTag(report.errorTag);
    const fingerprint = hashTelemetryId(
      [report.runtime, report.source, errorTag, ...appFrames.slice(0, 3)].join("|"),
    ).slice(0, 16);
    const now = yield* Clock.currentTimeMillis;
    const suppressedCount = yield* Ref.modify(errorReportsRef, (reports) => {
      const last = reports.get(fingerprint);
      const next = new Map(reports);
      if (last !== undefined && now - last.sentAt < ERROR_REPORT_WINDOW_MS) {
        next.set(fingerprint, { ...last, suppressed: last.suppressed + 1 });
        return [undefined, next] as const;
      }
      // Re-inserting keeps the map in last-sent order, so the first key is the oldest.
      next.delete(fingerprint);
      if (next.size >= MAX_ERROR_FINGERPRINTS) next.delete(next.keys().next().value!);
      next.set(fingerprint, { sentAt: now, suppressed: 0 });
      return [last?.suppressed ?? 0, next] as const;
    });
    if (suppressedCount === undefined) return false;
    return yield* record("error.reported", {
      runtime: report.runtime,
      source: report.source,
      errorTag,
      fingerprint,
      appFrames,
      provider: report.provider,
      rawModel: report.rawModel === undefined ? undefined : scrubModelId(report.rawModel),
      ...(suppressedCount > 0 ? { suppressedCount } : {}),
    });
  });

  const setTier: AnalyticsService["Service"]["setTier"] = Effect.fn("AnalyticsService.setTier")(
    function* (input) {
      const before = yield* syncStatus;
      if (before.lockedBy !== undefined) {
        return yield* new TelemetryLockedError({
          lockedBy: before.lockedBy,
          ...(before.lockDetail === undefined ? {} : { lockDetail: before.lockDetail }),
          effectiveTier: before.effectiveTier,
        });
      }
      const saved = Option.isSome(settings) ? yield* settings.value.getSettings : undefined;
      const fleetSync = input.source === "fleet_sync";
      // A choice older than the one saved here is stale. Device clocks differ, so a tie or an
      // unreadable time is not stale, and a stale choice made on this host can still lower.
      const given = input.updatedAt ?? DateTime.formatIso(yield* DateTime.now);
      const stale = Date.parse(given) < Date.parse(saved?.telemetryTierUpdatedAt ?? "");
      // The saved level can be newer than the status: a settings push may still be queued.
      // A file edit cannot authorize a raise, even if the file already names the requested tier.
      const current =
        saved === undefined
          ? before.configuredTier
          : lowerTelemetryTier(saved.telemetryTier, before.configuredTier);
      // A saved opt-out must clear existing work even when this call explicitly opts back in.
      if (current !== before.configuredTier) yield* applyStatus(current);
      const lowers = isTelemetryTierBelow(input.tier, current);
      // Another device's choice only lowers, and only when it has the time the user made it: a
      // default is not a choice. Any write raises only when the user reviewed this host for it,
      // so a reduction that arrives after a lower choice cannot undo that choice.
      const timed = Number.isFinite(Date.parse(input.updatedAt ?? ""));
      const raises = isTelemetryTierBelow(current, input.tier);
      if (fleetSync ? stale || !lowers || !timed : raises && (stale || input.raise !== true)) {
        return yield* applyStatus(current);
      }
      // The saved time never moves back, so a raise older than it stays stale. A stale reduction
      // and one with no time on a host whose clock is behind both keep the saved time.
      const savedAt = saved?.telemetryTierUpdatedAt;
      const updatedAt =
        savedAt != null && Date.parse(given) < Date.parse(savedAt) ? savedAt : given;
      if (Option.isSome(settings)) {
        ownWrites.add(
          yield* settings.value.updateSettings({
            telemetryTier: input.tier,
            telemetryTierUpdatedAt: updatedAt,
          }),
        );
      }
      return yield* applyStatus(input.tier);
    },
    setTierLock.withPermit,
  );

  const recordOwners: AnalyticsService["Service"]["recordOwners"] = Effect.fn(
    "AnalyticsService.recordOwners",
  )(function* (owners, observedBy) {
    // An owner refused now stays unrecorded, so it is sent when it is next observed.
    if ((yield* sendingTier) === "off") return;
    yield* Effect.forEach(
      owners.filter(({ source }) => source === "connect" || source === "device"),
      ({ source, ownerId }) =>
        Ref.modify(recordedOwnersRef, (recorded) => {
          const key = `${source}:${ownerId}`;
          const seen = recorded[observedBy];
          return seen.has(key) || seen.size >= MAX_RECORDED_OWNERS
            ? [false, recorded]
            : [true, { ...recorded, [observedBy]: new Set(seen).add(key) }];
        }).pipe(
          Effect.flatMap((isNew) =>
            isNew
              ? record("install.owner_observed", { ownerSource: source, ownerId, observedBy })
              : Effect.succeed(true),
          ),
          // A link that was not queued is not recorded, so its next observation sends it.
          Effect.flatMap((queued) =>
            queued
              ? Effect.void
              : Ref.update(recordedOwnersRef, (recorded) => {
                  const seen = new Set(recorded[observedBy]);
                  seen.delete(`${source}:${ownerId}`);
                  return { ...recorded, [observedBy]: seen };
                }),
          ),
        ),
      { discard: true },
    );
  });

  const watched = new Set<{
    readonly owners: ReadonlyArray<TelemetryOwner>;
    readonly observedBy: "server" | "client";
  }>();
  const watchOwners: AnalyticsService["Service"]["watchOwners"] = (owners, observedBy) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const entry = { owners, observedBy };
        watched.add(entry);
        return entry;
      }),
      (entry) => Effect.sync(() => watched.delete(entry)),
    ).pipe(Effect.andThen(recordOwners(owners, observedBy)));

  // When collection resumes, nothing is replayed from memory. The linked account is read again,
  // and clients that are still connected count as observed now.
  const secrets = yield* Effect.serviceOption(ServerSecretStore.ServerSecretStore);
  observeOwnersAgain = Effect.gen(function* () {
    if (Option.isSome(secrets)) {
      const owners = yield* getServerOwners.pipe(
        Effect.provideService(ServerSecretStore.ServerSecretStore, secrets.value),
      );
      yield* recordOwners(owners, "server");
    }
    for (const { owners, observedBy } of watched) yield* recordOwners(owners, observedBy);
  });

  if (settingsChanges !== undefined) {
    // Only setTier can approve a raise. A later write must not hide a brief opt-out.
    const applyReduction = (saved: { readonly telemetryTier: TelemetryTier }) =>
      setTierLock.withPermit(
        Effect.gen(function* () {
          if (ownWrites.delete(saved)) return;
          const current = yield* SubscriptionRef.get(statusRef);
          if (isTelemetryTierBelow(saved.telemetryTier, current.configuredTier)) {
            yield* applyStatus(saved.telemetryTier);
          }
        }),
      );
    yield* Stream.runForEach(settingsChanges, applyReduction).pipe(Effect.forkScoped);
  }

  if (policy.telemetryDenials !== undefined) {
    yield* Stream.runForEach(policy.telemetryDenials, (organization) =>
      setTierLock.withPermit(
        Effect.suspend(() => {
          deniedByPolicy = organization;
          return syncStatus;
        }),
      ),
    ).pipe(Effect.forkScoped);
  }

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
          tier: "minimal",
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
      Effect.andThen(syncStatus),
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
    if (posthogApiKey === undefined || !(yield* telemetryEnabled) || !distinctId) return null;
    return { apiKey: posthogApiKey, host: posthogHost, distinctId };
  });

  return AnalyticsService.of({
    status: syncStatus,
    statusChanges: SubscriptionRef.changes(statusRef),
    setTier,
    recordError,
    watchOwners,
    isEnabled,
    record,
    flush,
    recordOwners,
    recordingConfig,
  });
});

export const layer = Layer.effect(AnalyticsService, make);
