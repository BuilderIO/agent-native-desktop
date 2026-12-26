// oxlint-disable effecttsgo/node-builtin-import -- boundary requires this outside Effect
import {
  DEFAULT_FLEET_BOARD_PREFERENCES,
  FLEET_BOARD_MAX_ACTIVITY_FILES,
  FLEET_BOARD_MAX_OWNED_PATHS,
  FLEET_BOARD_OWNED_PATH_RE,
  FLEET_BOARD_REDEEM_CODE_RE,
  FleetBoardAgentActivity,
  type FleetBoardActivityKind,
  type FleetBoardConnectInput,
  FleetBoardConnectionConfig,
  type FleetBoardConnectionStatus,
  type FleetBoardDisconnectResult,
  FleetBoardError,
  type FleetBoardErrorReason,
  FleetBoardHarnessKind,
  FleetBoardLease,
  type FleetBoardMentionEvent,
  type FleetBoardMentionUrgency,
  type FleetBoardPreferences,
  type FleetBoardPreferencesPatch,
  FleetBoardPresenceHeartbeat,
  type FleetBoardPullRequestChip,
  type FleetBoardQueuedSteer,
  type FleetBoardSteerDeliveryMode,
  type FleetBoardTestResultChip,
  formatFleetBoardProvenance,
  type LocalSessionSteerState,
  normalizeFleetBoardUrl,
  parseFleetBoardJoinCommand,
  planFleetBoardSteerDelivery,
} from "@t3tools/contracts/fleetBoard";
import * as NodeCrypto from "node:crypto";
import { lock as lockFile } from "proper-lockfile";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import * as ServerConfig from "./config.ts";

const FLEET_BOARD_CONFIG_FILENAME = "fleet-board.json";
const FLEET_BOARD_BINDINGS_FILENAME = "fleet-board-bindings.json";
const MAX_BOARD_THREAD_BINDINGS = 500;
const MAX_BINDING_BOARDS = 20;
const FLEET_BOARD_TOKEN_SECRET_NAME = "fleet-board-token";
const FLEET_BOARD_REQUEST_TIMEOUT = Duration.seconds(10);
const FLEET_BOARD_ACTIONS_PREFIX = "/_agent-native/actions";
const FLEET_BOARD_ACTION_REDEEM = "redeem-board-token";
const FLEET_BOARD_ACTION_HEARTBEAT = "heartbeat-board-actor";
const SHARED_FLEET_CONFIG_FILENAME = "connection.json";
const SHARED_FLEET_TOKEN_FILENAME = "credential.token";
const SHARED_FLEET_TOKEN_PREFIX = "agent-native-presence-token/v1\n";
const SHARED_FLEET_DISMISSED_FILENAME = "fleet-board-shared-dismissed";
const INVALID_STORED_BOARD_URL_MESSAGE =
  "Stored Fleet Board URL is invalid. Reconnect with an HTTPS URL (or loopback HTTP for development) without URL credentials.";
const FLEET_BOARD_ACTION_LIST_UNREAD_MENTIONS = "list-unread-mentions";
const FLEET_BOARD_ACTION_ACK_MENTIONS = "ack-mentions";
const MAX_SEEN_EVENT_IDS = 1_000;
const MAX_PENDING_STEERS = 200;
const MAX_SKIP_PAGES_PER_POLL = 20;
const SKIP_PAGE_SIZE = 200;
const PAIRED_TOKEN_PREFIX = "fleet-board-token/v2\n";
const MAX_SUMMARY_CHARS = 500;
const DEFAULT_LEASE_TTL_SECONDS = 300;
const ACTIVITY_KINDS_GATED_BY_SHARE_PR_ACTIVITY = new Set<FleetBoardActivityKind>([
  "pr_opened",
  "milestone",
]);

const UNAUTHORIZED_ACTION_ERROR_CODES = new Set([
  "unauthorized",
  "unauthenticated",
  "invalid_token",
  "forbidden",
  "expired_token",
]);

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const configJsonCodec = fromJsonStringPretty(Schema.toCodecJson(FleetBoardConnectionConfig));
const decodeConfigJson = Schema.decodeUnknownEffect(configJsonCodec);
const decodeUnknownJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
const bindingsJsonCodec = Schema.fromJsonString(
  Schema.Struct({
    boards: Schema.Record(
      Schema.String,
      Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
    ),
  }),
);
const decodeBindingsJson = Schema.decodeUnknownEffect(bindingsJsonCodec);
const encodeBindingsJson = Schema.encodeUnknownEffect(bindingsJsonCodec);
const encodeConfigJson = Schema.encodeUnknownEffect(configJsonCodec);
const encodeHeartbeat = Schema.encodeSync(Schema.toCodecJson(FleetBoardPresenceHeartbeat));
const encodeActivity = Schema.encodeSync(Schema.toCodecJson(FleetBoardAgentActivity));
const encodeLease = Schema.encodeSync(Schema.toCodecJson(FleetBoardLease));

/**
 * Resolves an `apps/fleet` `/_agent-native/actions/<action>` URL while preserving
 * any mount prefix in `boardUrl` (for example `https://beta.agent-workspace.builder.io/fleet`).
 */
function resolveFleetBoardActionUrl(boardUrl: string, actionName: string): string {
  const base = boardUrl.trim().replace(/\/+$/, "");
  const cleanAction = actionName.replace(/^\/+/, "");
  if (base.endsWith(FLEET_BOARD_ACTIONS_PREFIX)) {
    return `${base}/${cleanAction}`;
  }
  return `${base}${FLEET_BOARD_ACTIONS_PREFIX}/${cleanAction}`;
}

export interface FleetBoardHeartbeatInput {
  readonly harness?: FleetBoardHarnessKind;
  readonly sessionId?: string | null;
  readonly threadId?: string | null;
  readonly activeRepo?: string | null;
  readonly activeBranch?: string | null;
  readonly activeWorktree?: string | null;
  readonly repo?: string | null;
  readonly branch?: string | null;
  readonly worktree?: string | null;
  readonly ownedPaths?: ReadonlyArray<string>;
  readonly status?: "idle" | "running" | "waiting" | "offline";
}

export interface FleetBoardLeaseClaimInput {
  readonly leaseId?: string;
  readonly repo?: string | null;
  readonly branch?: string | null;
  readonly ownedPaths: ReadonlyArray<string>;
  readonly ttlSeconds?: number;
}

export interface FleetBoardActivityInput {
  readonly kind: FleetBoardActivityKind;
  readonly summary: string;
  readonly harness?: FleetBoardHarnessKind;
  readonly boardThreadId?: string | null;
  readonly localThreadId?: string | null;
  readonly repo?: string | null;
  readonly branch?: string | null;
  readonly files?: ReadonlyArray<string>;
  readonly testResult?: FleetBoardTestResultChip | null;
  readonly pullRequest?: FleetBoardPullRequestChip | null;
}

export interface FleetBoardActivityPublishResult {
  readonly published: boolean;
  readonly skippedReason?: "pr_activity_disabled";
  readonly activity: FleetBoardAgentActivity;
}

export interface FleetBoardActiveLocalSession extends LocalSessionSteerState {
  readonly threadId: string;
  readonly projectId?: string;
}

export interface FleetBoardSteerDeliveryOutcome {
  /**
   * `"applied"` when delivered directly into an active or idle session
   * (`steer_at_tool_boundary` / `deliver_immediate`).
   * `"queued"` when accepted into the thread's post-turn queue (`queue_after_turn`).
   */
  readonly outcome: "applied" | "queued";
  /** Gas Town Crew invariant: Fleet Board bridge never kills a human-owned local session. */
  readonly killsSession: false;
}

export interface FleetBoardSteerResolutionContext {
  readonly actorName?: string | null;
  readonly boardUrl?: string | null;
}

/** Stable 128-bit scope for one board, for durable ids that must not collide across boards. */
export function fleetBoardScope(boardUrl: string): string {
  return NodeCrypto.createHash("sha256").update(boardUrl).digest("base64url").slice(0, 22);
}

export interface FleetBoardSteerConsumer {
  readonly resolveSession: (
    event: FleetBoardMentionEvent,
    context?: FleetBoardSteerResolutionContext,
  ) => Effect.Effect<FleetBoardActiveLocalSession | null, FleetBoardError>;
  readonly deliverSteer: (
    session: FleetBoardActiveLocalSession,
    steer: FleetBoardQueuedSteer,
    context?: FleetBoardSteerResolutionContext,
  ) => Effect.Effect<FleetBoardSteerDeliveryOutcome, FleetBoardError>;
}

export interface FleetBoardSteerDeliveryRecord {
  readonly eventId: string;
  readonly threadId: string;
  readonly mode: FleetBoardSteerDeliveryMode;
  readonly outcome: "applied" | "queued";
  readonly killsSession: false;
}

export interface FleetBoardSteerDrainResult {
  readonly appliedCount: number;
  readonly queuedCount: number;
  readonly pendingCount: number;
  readonly applied: ReadonlyArray<FleetBoardSteerDeliveryRecord>;
  readonly queued: ReadonlyArray<FleetBoardSteerDeliveryRecord>;
  readonly errors: ReadonlyArray<{ readonly eventId: string; readonly message: string }>;
}

export interface FleetBoardAckErrorMetadata {
  readonly reason: FleetBoardErrorReason;
  readonly message: string;
}

export interface FleetBoardBridgeTelemetry {
  readonly received: number;
  readonly applied: number;
  readonly queued: number;
  readonly pending: number;
  readonly acknowledged: number;
  readonly ackFailures: number;
}

export interface FleetBoardPollMentionsInput {
  readonly session?: LocalSessionSteerState;
  readonly onSteerQueued?: (steer: FleetBoardQueuedSteer) => Effect.Effect<void> | void;
  readonly consumer?: FleetBoardSteerConsumer;
}

export interface FleetBoardPollMentionsResult {
  readonly received: number;
  readonly applied: ReadonlyArray<FleetBoardSteerDeliveryRecord>;
  readonly queued: ReadonlyArray<FleetBoardQueuedSteer>;
  readonly queuedDeliveries: ReadonlyArray<FleetBoardSteerDeliveryRecord>;
  readonly telemetry: {
    readonly received: number;
    readonly applied: number;
    readonly queued: number;
    readonly pending: number;
  };
  readonly acknowledgedIds: ReadonlyArray<string>;
  readonly ackError: FleetBoardAckErrorMetadata | null;
}

interface BridgeRuntimeState {
  readonly config: FleetBoardConnectionConfig | null;
  /** The token for `config`, held with it so a request never pairs one board's URL with another's token. */
  readonly token: string | null;
  readonly lastHeartbeatAt: DateTime.Utc | null;
  readonly lastMentionPollAt: DateTime.Utc | null;
  readonly lastError: string | null;
  readonly steerQueue: ReadonlyArray<FleetBoardQueuedSteer>;
  readonly seenEventIds: ReadonlyArray<string>;
  readonly deliveredEventIds: ReadonlyArray<string>;
  readonly acknowledgedEventIds: ReadonlyArray<string>;
  /** The board lists oldest first, so reads start after the messages the setting leaves there. */
  readonly skippedThroughId: number | null;
  /** [boardThreadId, localThreadId] pairs, oldest first, so the cap always evicts the oldest. */
  readonly boardThreadBindings: ReadonlyArray<readonly [string, string]>;
  readonly totalReceived: number;
  readonly totalApplied: number;
  readonly totalQueued: number;
  readonly totalAcknowledged: number;
  readonly totalAckFailures: number;
}

const INITIAL_RUNTIME_STATE: BridgeRuntimeState = {
  config: null,
  token: null,
  lastHeartbeatAt: null,
  lastMentionPollAt: null,
  lastError: null,
  steerQueue: [],
  seenEventIds: [],
  deliveredEventIds: [],
  acknowledgedEventIds: [],
  skippedThroughId: null,
  boardThreadBindings: [],
  totalReceived: 0,
  totalApplied: 0,
  totalQueued: 0,
  totalAcknowledged: 0,
  totalAckFailures: 0,
};

function sanitizePaths(paths: ReadonlyArray<string> | undefined, maxCount: number): Array<string> {
  if (!paths || paths.length === 0) return [];
  const seen = new Set<string>();
  const out: Array<string> = [];
  for (const raw of paths) {
    const normalized = raw
      .trim()
      .replace(/\\/g, "/")
      .replace(/^\/+|\/+$/g, "")
      .replace(/\/{2,}/g, "/");
    if (
      normalized.length === 0 ||
      normalized.length > 240 ||
      !FLEET_BOARD_OWNED_PATH_RE.test(normalized) ||
      seen.has(normalized)
    ) {
      continue;
    }
    seen.add(normalized);
    out.push(normalized);
    if (out.length >= maxCount) break;
  }
  return out;
}

function clampSummary(summary: string): string {
  const normalized = summary.replace(/\s+/g, " ").trim();
  if (normalized.length <= MAX_SUMMARY_CHARS) return normalized;
  return `${normalized.slice(0, MAX_SUMMARY_CHARS - 1)}…`;
}

function readOptionalString(
  record: Record<string, unknown>,
  keys: ReadonlyArray<string>,
): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return null;
}

function readOptionalId(
  record: Record<string, unknown>,
  keys: ReadonlyArray<string>,
): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed.length > 0) return trimmed;
    } else if (typeof value === "number" && Number.isFinite(value)) {
      return String(value);
    }
  }
  return null;
}

function resolveUrgency(record: Record<string, unknown>): FleetBoardMentionUrgency {
  const rawUrgency = readOptionalString(record, ["urgency", "priority", "delivery_mode", "reason"]);
  if (
    rawUrgency === "send_now" ||
    rawUrgency === "urgent" ||
    rawUrgency === "immediate" ||
    rawUrgency === "steer" ||
    record.send_now === true ||
    record.sendNow === true ||
    record.urgent === true
  ) {
    return "send_now";
  }
  return "mention";
}

function resolveEventType(record: Record<string, unknown>): FleetBoardMentionEvent["eventType"] {
  const raw = readOptionalString(record, ["eventType", "event_type", "type", "reason"]);
  if (raw === "steer" || raw === "send_now") return "steer";
  if (raw === "board_event") return "board_event";
  return "mention";
}

// An event without a readable time counts as older than any choice to allow messages.
const UNDATED_EVENT_TIME = DateTime.makeUnsafe(0);

function parseMentionEventsPayload(raw: unknown): Array<FleetBoardMentionEvent> {
  let items: ReadonlyArray<unknown> = [];
  if (Array.isArray(raw)) {
    items = raw;
  } else if (typeof raw === "object" && raw !== null) {
    const obj = raw as Record<string, unknown>;
    for (const key of ["board_events", "mentions", "events", "items"]) {
      if (Array.isArray(obj[key])) {
        items = obj[key] as ReadonlyArray<unknown>;
        break;
      }
    }
  }

  const events: Array<FleetBoardMentionEvent> = [];
  for (const item of items) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    const id = readOptionalId(record, ["id", "event_id", "eventId"]);
    const body = readOptionalString(record, ["body", "excerpt", "message", "text", "content"]);
    if (!id || !body) continue;
    const sender = readOptionalString(record, ["sender", "author", "from", "actor"]) ?? "teammate";
    const targetActor = readOptionalString(record, ["targetActor", "target_actor", "recipient"]);
    const boardThreadId = readOptionalId(record, [
      "boardThreadId",
      "board_thread_id",
      "threadId",
      "thread_id",
    ]);
    const localThreadId = readOptionalString(record, ["localThreadId", "local_thread_id"]);
    const rawCreatedAt = readOptionalString(record, ["createdAt", "created_at", "timestamp"]);
    const parsedCreatedAt = rawCreatedAt
      ? DateTime.make(rawCreatedAt)
      : Option.none<DateTime.Utc>();
    events.push({
      id: id.slice(0, 128),
      eventType: resolveEventType(record),
      urgency: resolveUrgency(record),
      sender: sender.slice(0, 128),
      targetActor: targetActor ? targetActor.slice(0, 128) : null,
      boardThreadId: boardThreadId ? boardThreadId.slice(0, 128) : null,
      localThreadId: localThreadId ? localThreadId.slice(0, 128) : null,
      body: body.slice(0, 8_000),
      createdAt: Option.isSome(parsedCreatedAt) ? parsedCreatedAt.value : UNDATED_EVENT_TIME,
    });
  }
  return events;
}

function validateActionPayload(
  payload: unknown,
  operation: string,
  options?: { readonly allowArray?: boolean },
): Effect.Effect<unknown, FleetBoardError> {
  if (Array.isArray(payload)) {
    if (options?.allowArray === true) {
      return Effect.succeed(payload);
    }
    return Effect.fail(
      new FleetBoardError({
        reason: "network",
        message: `Fleet Board returned an unexpected array response during ${operation}.`,
      }),
    );
  }
  if (typeof payload !== "object" || payload === null) {
    return Effect.fail(
      new FleetBoardError({
        reason: "network",
        message: `Fleet Board returned an unexpected response during ${operation}.`,
      }),
    );
  }
  const record = payload as Record<string, unknown>;
  const errorMessage = readOptionalString(record, ["error"]);
  if (record.ok === false || errorMessage !== null) {
    const code = (readOptionalString(record, ["errorCode", "code", "error"]) ?? "").toLowerCase();
    const reason: FleetBoardErrorReason = UNAUTHORIZED_ACTION_ERROR_CODES.has(code)
      ? "unauthorized"
      : "network";
    const detail = readOptionalString(record, ["message", "error"]) ?? `rejected ${operation}`;
    return Effect.fail(
      new FleetBoardError({
        reason,
        message: `Fleet Board rejected ${operation}: ${detail}`,
      }),
    );
  }
  return Effect.succeed(record);
}

function stripBoardUrlUserinfo(boardUrl: string): string {
  try {
    const parsed = new URL(boardUrl);
    if (parsed.username.length === 0 && parsed.password.length === 0) {
      return boardUrl;
    }
    parsed.username = "";
    parsed.password = "";
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    return boardUrl;
  }
}

/** One connection is one board and one actor; queue and ack state never cross either. */
function isSameConnection(
  a: { readonly boardUrl: string; readonly actorName: string } | null | undefined,
  b: { readonly boardUrl: string; readonly actorName: string } | null | undefined,
): boolean {
  return a != null && b != null && a.boardUrl === b.boardUrl && a.actorName === b.actorName;
}

function patchPreferences(
  stored: FleetBoardPreferences,
  patch: FleetBoardPreferencesPatch | undefined,
  now: DateTime.Utc,
): FleetBoardPreferences {
  return {
    shareActiveWorktreePaths: patch?.shareActiveWorktreePaths ?? stored.shareActiveWorktreePaths,
    sharePullRequestActivity: patch?.sharePullRequestActivity ?? stored.sharePullRequestActivity,
    messagesAllowedSince:
      patch?.allowMessages === undefined
        ? stored.messagesAllowedSince
        : patch.allowMessages
          ? (stored.messagesAllowedSince ?? now)
          : null,
  };
}

/** Messages from before the user allowed them stay on the board. */
function allowsMessage(
  config: FleetBoardConnectionConfig | null,
  event: FleetBoardMentionEvent,
): boolean {
  const since = config?.preferences.messagesAllowedSince ?? null;
  return since !== null && DateTime.isGreaterThanOrEqualTo(event.createdAt, since);
}

/** Where to read on after a page's leading earlier messages, or null when none lead it. */
function skippedThrough(
  raw: unknown,
  events: ReadonlyArray<FleetBoardMentionEvent>,
  firstAllowed: number,
): number | null {
  const id =
    firstAllowed === -1
      ? typeof raw === "object" && raw !== null && "cursor" in raw
        ? raw.cursor
        : null
      : Number(events[firstAllowed - 1]?.id);
  return typeof id === "number" && Number.isSafeInteger(id) ? id : null;
}

function toStatus(state: BridgeRuntimeState, hasToken: boolean): FleetBoardConnectionStatus {
  const cfg = state.config;
  if (!cfg || !hasToken) {
    return {
      state: "disconnected",
      boardUrl: null,
      humanName: null,
      actorName: null,
      provenance: null,
      host: null,
      harness: "t3-code",
      preferences: DEFAULT_FLEET_BOARD_PREFERENCES,
      hasToken: false,
      connectedAt: null,
      lastHeartbeatAt: null,
      lastMentionPollAt: null,
      pendingSteerCount: 0,
      lastError: state.lastError,
    };
  }
  return {
    state: state.lastError !== null ? "error" : "connected",
    boardUrl: stripBoardUrlUserinfo(cfg.boardUrl),
    humanName: cfg.humanName,
    actorName: cfg.actorName,
    provenance: formatFleetBoardProvenance(cfg.actorName, cfg.humanName),
    host: cfg.host,
    harness: cfg.harness,
    preferences: cfg.preferences,
    hasToken: true,
    connectedAt: cfg.connectedAt,
    lastHeartbeatAt: state.lastHeartbeatAt,
    lastMentionPollAt: state.lastMentionPollAt,
    pendingSteerCount: state.steerQueue.length,
    lastError: state.lastError,
  };
}

function toTelemetry(state: BridgeRuntimeState): FleetBoardBridgeTelemetry {
  return {
    received: state.totalReceived,
    applied: state.totalApplied,
    queued: state.totalQueued,
    pending: state.steerQueue.length,
    acknowledged: state.totalAcknowledged,
    ackFailures: state.totalAckFailures,
  };
}

export class FleetBoardBridge extends Context.Service<
  FleetBoardBridge,
  {
    readonly getStatus: Effect.Effect<FleetBoardConnectionStatus, FleetBoardError>;
    readonly getTelemetry: Effect.Effect<FleetBoardBridgeTelemetry>;
    readonly connect: (
      input: FleetBoardConnectInput,
    ) => Effect.Effect<FleetBoardConnectionStatus, FleetBoardError>;
    readonly disconnect: Effect.Effect<FleetBoardDisconnectResult, FleetBoardError>;
    readonly updatePreferences: (
      patch: FleetBoardPreferencesPatch,
    ) => Effect.Effect<FleetBoardConnectionStatus, FleetBoardError>;
    readonly sendHeartbeat: (
      input?: FleetBoardHeartbeatInput,
    ) => Effect.Effect<FleetBoardPresenceHeartbeat, FleetBoardError>;
    readonly claimLease: (
      input: FleetBoardLeaseClaimInput,
    ) => Effect.Effect<FleetBoardLease, FleetBoardError>;
    readonly renewLease: (
      leaseId: string,
      ttlSeconds?: number,
    ) => Effect.Effect<
      { readonly leaseId: string; readonly expiresAt: DateTime.Utc },
      FleetBoardError
    >;
    readonly releaseLease: (
      leaseId: string,
    ) => Effect.Effect<{ readonly released: boolean }, FleetBoardError>;
    readonly publishActivity: (
      input: FleetBoardActivityInput,
    ) => Effect.Effect<FleetBoardActivityPublishResult, FleetBoardError>;
    readonly pollUnreadMentions: (
      input?: FleetBoardPollMentionsInput,
    ) => Effect.Effect<FleetBoardPollMentionsResult, FleetBoardError>;
    readonly drainSteerQueue: (
      localThreadId?: string,
    ) => Effect.Effect<ReadonlyArray<FleetBoardQueuedSteer>>;
    readonly drainSteerQueueToConsumer: (
      consumer: FleetBoardSteerConsumer,
    ) => Effect.Effect<FleetBoardSteerDrainResult>;
    readonly resolveBoundLocalThreadId: (
      boardThreadId: string,
      boardUrl?: string | null,
    ) => Effect.Effect<string | null>;
  }
>()("t3/fleetBoardBridge") {}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const secretStore = yield* ServerSecretStore.ServerSecretStore;
  const httpClient = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk);
  const defaultHostname = (yield* HostProcess.Hostname).trim() || "local-host";
  const defaultUsername = (yield* HostProcess.Username)?.trim() || "engineer";
  const hostEnv = Option.getOrElse(
    yield* Effect.serviceOption(HostProcess.Environment),
    () => ({}) as Record<string, string | undefined>,
  );

  const configPath = path.join(serverConfig.stateDir, FLEET_BOARD_CONFIG_FILENAME);
  const bindingsPath = path.join(serverConfig.stateDir, FLEET_BOARD_BINDINGS_FILENAME);
  const dismissedSharedPath = path.join(serverConfig.stateDir, SHARED_FLEET_DISMISSED_FILENAME);

  const sharedConnectionSignature = (config: FleetBoardConnectionConfig): string =>
    `${config.boardUrl}\n${DateTime.formatIso(config.connectedAt)}`;

  const readDismissedSharedSignature = () =>
    fileSystem.readFileString(dismissedSharedPath).pipe(
      Effect.map((raw) => raw.trim()),
      Effect.orElseSucceed(() => ""),
    );

  const writeDismissedSharedSignature = (signature: string) =>
    fileSystem.makeDirectory(serverConfig.stateDir, { recursive: true }).pipe(
      Effect.andThen(
        writeFileStringAtomically({
          filePath: dismissedSharedPath,
          contents: `${signature}\n`,
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        ),
      ),
      Effect.ignore,
    );

  const resolveSharedFleetConfigDir = (): string | null => {
    const explicit = hostEnv.AGENT_NATIVE_FLEET_HOME?.trim();
    if (explicit) return path.resolve(explicit);
    const xdg = hostEnv.XDG_CONFIG_HOME?.trim();
    if (xdg) return path.join(path.resolve(xdg), "agent-native", "fleet");
    const home = hostEnv.HOME?.trim();
    if (home) return path.join(path.resolve(home), ".agent-native", "fleet");
    return null;
  };

  /**
   * Auto-imports a live connection created via `npx @agent-native/fleet join`
   * (`~/.agent-native/fleet/connection.json` + `credential.token`) when Desktop
   * does not have its own local Fleet Board config saved yet.
   */
  const loadSharedFleetCliConnection = Effect.fn("FleetBoardBridge.loadSharedFleetCliConnection")(
    function* () {
      const sharedDir = resolveSharedFleetConfigDir();
      if (sharedDir === null) return null;
      const sharedConfigPath = path.join(sharedDir, SHARED_FLEET_CONFIG_FILENAME);
      const sharedTokenPath = path.join(sharedDir, SHARED_FLEET_TOKEN_FILENAME);
      const hasConfig = yield* fileSystem
        .exists(sharedConfigPath)
        .pipe(Effect.orElseSucceed(() => false));
      const hasToken = yield* fileSystem
        .exists(sharedTokenPath)
        .pipe(Effect.orElseSucceed(() => false));
      if (!hasConfig || !hasToken) return null;

      const rawConfig = yield* fileSystem
        .readFileString(sharedConfigPath)
        .pipe(Effect.orElseSucceed(() => ""));
      const rawToken = yield* fileSystem
        .readFileString(sharedTokenPath)
        .pipe(Effect.orElseSucceed(() => ""));
      if (!rawConfig || !rawToken) return null;

      const decoded = yield* decodeUnknownJson(rawConfig).pipe(Effect.orElseSucceed(() => null));
      if (typeof decoded !== "object" || decoded === null || Array.isArray(decoded)) return null;
      const parsed = decoded as Record<string, unknown>;

      const endpointUrl =
        typeof parsed.endpointUrl === "string" ? normalizeFleetBoardUrl(parsed.endpointUrl) : null;
      const actor = typeof parsed.actor === "string" ? parsed.actor.trim() : "";
      const human = typeof parsed.human === "string" ? parsed.human.trim() : "";
      const host =
        typeof parsed.host === "string" && parsed.host.trim().length > 0
          ? parsed.host.trim()
          : defaultHostname;
      const rawHarness = typeof parsed.harness === "string" ? parsed.harness.trim() : "local";
      const harness: FleetBoardHarnessKind = (
        FleetBoardHarnessKind.literals as ReadonlyArray<string>
      ).includes(rawHarness)
        ? (rawHarness as FleetBoardHarnessKind)
        : "local";
      const fallbackNow = yield* DateTime.now;
      const connectedAt =
        typeof parsed.connectedAt === "string"
          ? Option.getOrElse(DateTime.make(parsed.connectedAt), () => fallbackNow)
          : fallbackNow;
      if (!endpointUrl || !actor || !human) return null;

      let token: string | null = null;
      if (rawToken.startsWith(SHARED_FLEET_TOKEN_PREFIX)) {
        const rest = rawToken.slice(SHARED_FLEET_TOKEN_PREFIX.length);
        const nl = rest.indexOf("\n");
        if (nl !== -1) {
          const storedUrl = normalizeFleetBoardUrl(rest.slice(0, nl));
          const candidate = rest.slice(nl + 1).trim();
          if (storedUrl === endpointUrl && candidate.length > 0) {
            token = candidate;
          }
        }
      } else if (rawToken.trim().length > 0) {
        token = rawToken.trim();
      }
      if (token === null) return null;

      const config: FleetBoardConnectionConfig = {
        boardUrl: endpointUrl,
        actorName: actor,
        humanName: human,
        host,
        harness,
        preferences: DEFAULT_FLEET_BOARD_PREFERENCES,
        connectedAt,
      };
      return { config, token } as const;
    },
  );

  // Board-thread bindings survive restarts and board switches, kept per board in one file.
  const bindingsLock = yield* Semaphore.make(1);
  // Only a missing file reads as empty; an unreadable one fails, so a save never rewrites the
  // file from nothing and drops other boards' bindings.
  const readBindingsFile = Effect.fn("FleetBoardBridge.readBindingsFile")(function* () {
    const empty: {
      readonly boards: Readonly<Record<string, ReadonlyArray<readonly [string, string]>>>;
    } = {
      boards: {},
    };
    const exists = yield* fileSystem.exists(bindingsPath);
    if (!exists) return empty;
    const raw = yield* fileSystem.readFileString(bindingsPath);
    return yield* decodeBindingsJson(raw);
  });
  // A binding points at one actor's local thread, so each board and actor keeps its own list.
  const bindingsKey = (config: { readonly boardUrl: string; readonly actorName: string }) =>
    `${config.boardUrl}\n${config.actorName}`;
  const loadBindings = Effect.fn("FleetBoardBridge.loadBindings")(function* (config: {
    readonly boardUrl: string;
    readonly actorName: string;
  }) {
    // For routing, an unreadable file means no bindings rather than no routing at all.
    const boards = yield* readBindingsFile().pipe(
      Effect.map((file) => file.boards),
      Effect.orElseSucceed(
        (): Readonly<Record<string, ReadonlyArray<readonly [string, string]>>> => ({}),
      ),
    );
    return boards[bindingsKey(config)] ?? [];
  });
  // Writes the current runtime bindings, not a caller's snapshot, so interleaved publishes keep the newest.
  // The file lock also orders writes from another process sharing this state directory.
  const persistBindings = Effect.fn("FleetBoardBridge.persistBindings")(
    function* () {
      const state = yield* Ref.get(runtimeRef);
      const { boards } = yield* readBindingsFile();
      const next: Record<string, ReadonlyArray<readonly [string, string]>> = { ...boards };
      if (state.config !== null) {
        const key = bindingsKey(state.config);
        // Keep bindings another process saved for this board and actor since this one loaded.
        const ours = new Set(state.boardThreadBindings.map(([boardThreadId]) => boardThreadId));
        const theirs = (next[key] ?? []).filter(([boardThreadId]) => !ours.has(boardThreadId));
        delete next[key];
        next[key] = [...theirs, ...state.boardThreadBindings].slice(-MAX_BOARD_THREAD_BINDINGS);
      }
      const kept = Object.fromEntries(Object.entries(next).slice(-MAX_BINDING_BOARDS));
      const encoded = yield* encodeBindingsJson({ boards: kept });
      yield* writeFileStringAtomically({ filePath: bindingsPath, contents: `${encoded}\n` }).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      );
    },
    (task) => bindingsLock.withPermit(withFileLock(FLEET_BOARD_BINDINGS_FILENAME, task)),
  );
  const runtimeRef = yield* Ref.make<BridgeRuntimeState>(INITIAL_RUNTIME_STATE);
  const drainSemaphore = yield* Semaphore.make(1);
  // A poll reads one board's mentions and acks them on that board, so a board switch waits for it.
  const connectionLock = yield* Semaphore.make(1);
  const loadLock = yield* Semaphore.make(1);
  // The CLI joins and leaves from its own process, so storage reads and writes also take a lock
  // file both processes honour; the semaphore only orders this process's own fibers.
  const storageLock = <A, E, R>(task: Effect.Effect<A, E, R>) =>
    loadLock.withPermit(withFileLock(FLEET_BOARD_CONFIG_FILENAME, task));
  const withFileLock = <A, E, R>(fileName: string, task: Effect.Effect<A, E, R>) =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* fileSystem
          .makeDirectory(serverConfig.stateDir, { recursive: true })
          .pipe(Effect.ignore);
        yield* Effect.acquireRelease(
          Effect.tryPromise({
            try: () =>
              lockFile(path.join(serverConfig.stateDir, fileName), {
                realpath: false,
                stale: 30_000,
                update: 5_000,
                retries: { retries: 100, factor: 1, minTimeout: 50, maxTimeout: 50 },
              }),
            catch: (cause) =>
              new FleetBoardError({
                reason: "storage",
                message: "Could not lock the Fleet Board connection. Try again.",
                cause,
              }),
          }),
          (release) => Effect.promise(() => release()).pipe(Effect.ignore),
        );
        return yield* task;
      }),
    );

  // The stored token names the board it belongs to. The CLI joins from another process and writes
  // the token before the config, so a reader pairs them only when they agree.
  const readToken = Effect.fn("FleetBoardBridge.readToken")(function* (boardUrl: string | null) {
    const raw = yield* secretStore.get(FLEET_BOARD_TOKEN_SECRET_NAME).pipe(
      Effect.mapError(
        (cause) =>
          new FleetBoardError({
            reason: "storage",
            message: "Could not read the stored Fleet Board token.",
            cause,
          }),
      ),
    );
    if (Option.isNone(raw) || boardUrl === null) return null;
    const stored = textDecoder.decode(raw.value);
    if (!stored.startsWith(PAIRED_TOKEN_PREFIX)) {
      // A token saved before pairing existed: the only board on disk is its board.
      const legacy = stored.trim();
      return legacy.length > 0 ? legacy : null;
    }
    const [storedBoardUrl = "", token = ""] = stored.slice(PAIRED_TOKEN_PREFIX.length).split("\n");
    return storedBoardUrl === boardUrl && token.trim().length > 0 ? token.trim() : null;
  });

  const writeToken = Effect.fn("FleetBoardBridge.writeToken")(function* (
    token: string,
    boardUrl: string,
  ) {
    const paired = `${PAIRED_TOKEN_PREFIX}${boardUrl}\n${token}`;
    yield* secretStore.set(FLEET_BOARD_TOKEN_SECRET_NAME, textEncoder.encode(paired)).pipe(
      Effect.mapError(
        (cause) =>
          new FleetBoardError({
            reason: "storage",
            message: "Could not save the Fleet Board token.",
            cause,
          }),
      ),
    );
  });

  // A token saved before pairing is re-saved with the board on disk the first time it is read,
  // so the unverified window closes after one read.
  const pairLegacyToken = Effect.fn("FleetBoardBridge.pairLegacyToken")(function* (
    boardUrl: string,
  ) {
    const raw = yield* secretStore
      .get(FLEET_BOARD_TOKEN_SECRET_NAME)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isNone(raw)) return;
    const stored = textDecoder.decode(raw.value);
    if (stored.startsWith(PAIRED_TOKEN_PREFIX) || stored.trim().length === 0) return;
    // Re-read just before writing so a token the CLI paired meanwhile is never overwritten.
    const latest = yield* secretStore
      .get(FLEET_BOARD_TOKEN_SECRET_NAME)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isNone(latest) || textDecoder.decode(latest.value) !== stored) return;
    yield* writeToken(stored.trim(), boardUrl).pipe(Effect.ignore);
  });

  // Fails on a store error rather than reading as "no token", so nothing is overwritten blind.
  const readRawToken = () =>
    secretStore.get(FLEET_BOARD_TOKEN_SECRET_NAME).pipe(
      Effect.mapError(
        (cause) =>
          new FleetBoardError({
            reason: "storage",
            message: "Could not read the stored Fleet Board token.",
            cause,
          }),
      ),
    );

  // What another process could change: the stored board and the raw stored token. Mutations
  // commit only if this is unchanged since they started (compare-before-write across processes).
  const storageFingerprint = Effect.fn("FleetBoardBridge.storageFingerprint")(function* () {
    // The whole stored config, not just its board, so a same-board rejoin with new identity or
    // preferences also counts as a change.
    const configText = yield* fileSystem
      .readFileString(configPath)
      .pipe(Effect.orElseSucceed(() => ""));
    const raw = yield* readRawToken();
    return `${configText.length}:${configText}${Option.isSome(raw) ? textDecoder.decode(raw.value) : ""}`;
  });
  const changedElsewhere = () =>
    new FleetBoardError({
      reason: "not_connected",
      message:
        "The Fleet Board connection changed in another process. Check the status and try again.",
    });

  const removeToken = Effect.fn("FleetBoardBridge.removeToken")(function* () {
    yield* secretStore.remove(FLEET_BOARD_TOKEN_SECRET_NAME).pipe(
      Effect.mapError(
        (cause) =>
          new FleetBoardError({
            reason: "storage",
            message: "Could not remove the Fleet Board token.",
            cause,
          }),
      ),
    );
  });

  const loadConfigFromDisk = Effect.fn("FleetBoardBridge.loadConfigFromDisk")(function* () {
    const exists = yield* fileSystem.exists(configPath).pipe(
      Effect.mapError(
        (cause) =>
          new FleetBoardError({
            reason: "storage",
            message: "Could not inspect the Fleet Board configuration file.",
            cause,
          }),
      ),
    );
    if (!exists) return null;
    const rawText = yield* fileSystem.readFileString(configPath).pipe(
      Effect.mapError(
        (cause) =>
          new FleetBoardError({
            reason: "storage",
            message: "Could not read the Fleet Board configuration file.",
            cause,
          }),
      ),
    );
    return yield* decodeConfigJson(rawText).pipe(
      Effect.mapError(
        (cause) =>
          new FleetBoardError({
            reason: "storage",
            message: "The Fleet Board configuration file is invalid.",
            cause,
          }),
      ),
    );
  });

  const saveConfigToDisk = Effect.fn("FleetBoardBridge.saveConfigToDisk")(function* (
    config: FleetBoardConnectionConfig,
  ) {
    const encoded = yield* encodeConfigJson(config).pipe(
      Effect.mapError(
        (cause) =>
          new FleetBoardError({
            reason: "storage",
            message: "Could not serialize the Fleet Board configuration.",
            cause,
          }),
      ),
    );
    yield* fileSystem.makeDirectory(serverConfig.stateDir, { recursive: true }).pipe(
      Effect.mapError(
        (cause) =>
          new FleetBoardError({
            reason: "storage",
            message: "Could not create the state directory for Fleet Board configuration.",
            cause,
          }),
      ),
    );
    yield* writeFileStringAtomically({ filePath: configPath, contents: `${encoded}\n` }).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.mapError(
        (cause) =>
          new FleetBoardError({
            reason: "storage",
            message: "Could not persist the Fleet Board configuration.",
            cause,
          }),
      ),
    );
  });

  // Disk config and token are read together, never between a connect's two writes.
  const ensureLoaded = Effect.fn("FleetBoardBridge.ensureLoaded")(function* () {
    const current = yield* Ref.get(runtimeRef);
    if (current.config !== null) return current;
    return yield* storageLock(
      Effect.gen(function* () {
        const latest = yield* Ref.get(runtimeRef);
        if (latest.config !== null) return latest;
        const diskConfig = yield* loadConfigFromDisk();
        if (diskConfig === null) return latest;
        const bindings = yield* loadBindings(diskConfig);
        const token = yield* readToken(diskConfig.boardUrl);
        return yield* Ref.updateAndGet(runtimeRef, (prev) =>
          prev.config === null
            ? { ...prev, config: diskConfig, token, boardThreadBindings: bindings }
            : prev,
        );
      }),
    );
  });

  const requireConnection = Effect.fn("FleetBoardBridge.requireConnection")(function* () {
    // Stored config and token are the source of truth: the CLI joins and leaves from another
    // process. Both are read together under the load lock, so a request never mixes two boards.
    const state = yield* syncFromStorage();
    const token = state.token;
    if (state.config === null || token === null) {
      return yield* new FleetBoardError({
        reason: "not_connected",
        message:
          "Not connected to a Fleet Board. Run `t3 board join <url>` or connect in Settings.",
      });
    }
    return yield* connectionFrom(state.config, token);
  });

  // Stored config and token are the source of truth: the CLI joins and leaves from another
  // process. Both are read together under the load lock, so a reader never mixes two boards.
  const readStorageIntoRuntime = Effect.fn("FleetBoardBridge.readStorageIntoRuntime")(function* () {
    let diskConfig = yield* loadConfigFromDisk();
    if (diskConfig !== null) yield* pairLegacyToken(diskConfig.boardUrl);
    let storedToken = yield* readToken(diskConfig?.boardUrl ?? null);
    // Only auto-import from the shared @agent-native/fleet CLI config when Desktop has no
    // local config at all (never silently replace an existing local board whose token is absent),
    // and honor explicit Desktop disconnects until a newer CLI join occurs.
    if (diskConfig === null) {
      const shared = yield* loadSharedFleetCliConnection();
      if (shared !== null) {
        const signature = sharedConnectionSignature(shared.config);
        const dismissed = yield* readDismissedSharedSignature();
        if (dismissed !== signature) {
          yield* writeToken(shared.token, shared.config.boardUrl).pipe(Effect.ignore);
          yield* saveConfigToDisk(shared.config).pipe(Effect.ignore);
          diskConfig = shared.config;
          storedToken = shared.token;
        }
      }
    }
    const current = yield* Ref.get(runtimeRef);
    // Joining another board, rejoining as another actor, or leaving all start the runtime over.
    const switched =
      current.config?.boardUrl !== diskConfig?.boardUrl ||
      current.config?.actorName !== diskConfig?.actorName;
    const bindings = switched && diskConfig !== null ? yield* loadBindings(diskConfig) : null;
    return yield* Ref.updateAndGet(runtimeRef, (prev) =>
      switched
        ? {
            ...INITIAL_RUNTIME_STATE,
            config: diskConfig,
            token: storedToken,
            boardThreadBindings: bindings ?? [],
          }
        : { ...prev, config: diskConfig, token: storedToken },
    );
  });
  const syncFromStorage = Effect.fn("FleetBoardBridge.syncFromStorage")(function* () {
    return yield* storageLock(readStorageIntoRuntime());
  });

  const connectionFrom = Effect.fn("FleetBoardBridge.connectionFrom")(function* (
    config: FleetBoardConnectionConfig,
    token: string,
  ) {
    const normalizedBoardUrl = normalizeFleetBoardUrl(config.boardUrl);
    if (normalizedBoardUrl === null) {
      return yield* new FleetBoardError({
        reason: "invalid_board_url",
        message: INVALID_STORED_BOARD_URL_MESSAGE,
      });
    }
    return {
      config:
        normalizedBoardUrl === config.boardUrl
          ? config
          : { ...config, boardUrl: normalizedBoardUrl },
      token,
    } as const;
  });

  const mapHttpError = (operation: string, cause: unknown): FleetBoardError => {
    const status =
      typeof cause === "object" &&
      cause !== null &&
      "response" in cause &&
      typeof cause.response === "object" &&
      cause.response !== null &&
      "status" in cause.response &&
      typeof cause.response.status === "number"
        ? cause.response.status
        : null;
    if (status === 401 || status === 403) {
      return new FleetBoardError({
        reason: "unauthorized",
        message: `Fleet Board rejected the scoped token during ${operation}.`,
        cause,
      });
    }
    return new FleetBoardError({
      reason: "network",
      message:
        status !== null
          ? `Fleet Board returned HTTP ${status} during ${operation}.`
          : `Could not reach Fleet Board during ${operation}.`,
      cause,
    });
  };

  const parseValidatedJsonResponse = Effect.fnUntraced(function* (
    response: HttpClientResponse.HttpClientResponse,
    operation: string,
    options?: { readonly allowArray?: boolean },
  ) {
    const contentType = response.headers["content-type"]?.toLowerCase() ?? "";
    if (contentType.length > 0 && !contentType.includes("json")) {
      return yield* new FleetBoardError({
        reason: "network",
        message: `Fleet Board returned unexpected content-type "${contentType}" during ${operation}.`,
      });
    }
    const parsed = yield* response.json.pipe(
      Effect.mapError(
        (cause) =>
          new FleetBoardError({
            reason: "network",
            message: `Fleet Board returned invalid JSON during ${operation}.`,
            cause,
          }),
      ),
    );
    return yield* validateActionPayload(parsed, operation, options);
  });

  // The timeout covers the body as well as the headers, so a stalled peer can't hold connectionLock.
  const sendWithTimeout = <A>(
    request: HttpClientRequest.HttpClientRequest,
    operation: string,
    read: (response: HttpClientResponse.HttpClientResponse) => Effect.Effect<A, FleetBoardError>,
  ) =>
    httpClient.execute(request).pipe(
      Effect.mapError((cause) => mapHttpError(operation, cause)),
      Effect.flatMap(read),
      Effect.timeout(FLEET_BOARD_REQUEST_TIMEOUT),
      Effect.catchTags({ TimeoutError: (cause) => Effect.fail(mapHttpError(operation, cause)) }),
    );

  const postAction = Effect.fn("FleetBoardBridge.postAction")(function* (
    boardUrl: string,
    token: string,
    actionName: string,
    body: unknown,
    operation: string,
    options?: { readonly allowArray?: boolean },
  ) {
    const url = resolveFleetBoardActionUrl(boardUrl, actionName);
    const request = HttpClientRequest.post(url).pipe(
      HttpClientRequest.bearerToken(token),
      HttpClientRequest.setHeader("Accept", "application/json"),
      HttpClientRequest.bodyJsonUnsafe(body),
      HttpClientRequest.setHeader("Content-Type", "application/json"),
    );
    return yield* sendWithTimeout(request, operation, (response) =>
      parseValidatedJsonResponse(response, operation, options),
    );
  });

  const postJson = Effect.fn("FleetBoardBridge.postJson")(function* (
    boardUrl: string,
    token: string,
    endpointPath: string,
    body: unknown,
    operation: string,
  ) {
    const url = `${boardUrl.replace(/\/+$/, "")}${endpointPath}`;
    const request = HttpClientRequest.post(url).pipe(
      HttpClientRequest.bearerToken(token),
      HttpClientRequest.setHeader("Accept", "application/json"),
      HttpClientRequest.bodyJsonUnsafe(body),
      HttpClientRequest.setHeader("Content-Type", "application/json"),
    );
    return yield* sendWithTimeout(request, operation, (response) =>
      parseValidatedJsonResponse(response, operation),
    );
  });

  const sendHeartbeatWith = Effect.fn("FleetBoardBridge.sendHeartbeatWith")(function* (
    config: FleetBoardConnectionConfig,
    token: string,
    input: FleetBoardHeartbeatInput = {},
  ) {
    const now = yield* DateTime.now;
    const sharePaths = config.preferences.shareActiveWorktreePaths;
    const heartbeat: FleetBoardPresenceHeartbeat = {
      actor: config.actorName,
      human: config.humanName,
      provenance: formatFleetBoardProvenance(config.actorName, config.humanName),
      host: config.host,
      harness: input.harness ?? config.harness,
      sessionId: input.sessionId ?? null,
      threadId: input.threadId ?? null,
      activeRepo: input.activeRepo ?? input.repo ?? null,
      activeBranch: input.activeBranch ?? input.branch ?? null,
      activeWorktree: sharePaths ? (input.activeWorktree ?? input.worktree ?? null) : null,
      ownedPaths: sharePaths ? sanitizePaths(input.ownedPaths, FLEET_BOARD_MAX_OWNED_PATHS) : [],
      status: input.status ?? "idle",
      timestamp: now,
    };

    yield* postAction(
      config.boardUrl,
      token,
      FLEET_BOARD_ACTION_HEARTBEAT,
      encodeHeartbeat(heartbeat),
      "presence heartbeat",
    ).pipe(
      Effect.tapError((error) =>
        Ref.update(runtimeRef, (prev) => ({
          ...prev,
          lastError: error.message,
        })),
      ),
    );

    yield* Ref.update(runtimeRef, (prev) => ({
      ...prev,
      lastHeartbeatAt: now,
      lastError: null,
    }));

    return heartbeat;
  });

  // Status reflects the stored connection, including joins and leaves the CLI made elsewhere.
  const getStatus = Effect.fn("FleetBoardBridge.getStatus")(function* () {
    const state = yield* syncFromStorage();
    const status = toStatus(state, state.token !== null);
    if (state.config !== null && normalizeFleetBoardUrl(state.config.boardUrl) === null) {
      return { ...status, state: "error", lastError: INVALID_STORED_BOARD_URL_MESSAGE } as const;
    }
    return status;
  });

  const getTelemetry = Ref.get(runtimeRef).pipe(Effect.map(toTelemetry));

  const connect = Effect.fn("FleetBoardBridge.connect")(function* (input: FleetBoardConnectInput) {
    const parsedFromCommand =
      input.joinCommand !== undefined ? parseFleetBoardJoinCommand(input.joinCommand) : null;

    if (
      input.joinCommand !== undefined &&
      parsedFromCommand === null &&
      input.boardUrl === undefined
    ) {
      return yield* new FleetBoardError({
        reason: "invalid_join_input",
        message:
          "Could not parse the Fleet Board join command. Paste `board join <url> <token>` or a valid board URL and token.",
      });
    }

    const rawBoardUrl = input.boardUrl ?? parsedFromCommand?.boardUrl;
    const boardUrl = rawBoardUrl !== undefined ? normalizeFleetBoardUrl(rawBoardUrl) : null;
    if (boardUrl === null) {
      return yield* new FleetBoardError({
        reason: "invalid_board_url",
        message:
          "Enter a valid HTTPS Fleet Board URL (plain HTTP is allowed only for loopback development URLs, and URL credentials are not allowed).",
      });
    }

    const rawToken = (input.token ?? parsedFromCommand?.token ?? "").trim();
    if (rawToken.length === 0) {
      return yield* new FleetBoardError({
        reason: "missing_token",
        message: "A scoped Fleet Board token is required to join.",
      });
    }

    // Exchange single-use br_... redeem codes for a bt_... run token before probing heartbeat.
    let token = rawToken;
    if (FLEET_BOARD_REDEEM_CODE_RE.test(rawToken)) {
      const redeemUrl = resolveFleetBoardActionUrl(boardUrl, FLEET_BOARD_ACTION_REDEEM);
      const redeemReq = HttpClientRequest.post(redeemUrl).pipe(
        HttpClientRequest.setHeader("Accept", "application/json"),
        HttpClientRequest.bodyJsonUnsafe({ code: rawToken }),
        HttpClientRequest.setHeader("Content-Type", "application/json"),
      );
      const redeemed = yield* sendWithTimeout(redeemReq, "redeem board token", (response) =>
        parseValidatedJsonResponse(response, "redeem board token"),
      );
      const exchanged =
        typeof redeemed === "object" && redeemed !== null
          ? readOptionalString(redeemed as Record<string, unknown>, ["token"])
          : null;
      if (exchanged === null) {
        return yield* new FleetBoardError({
          reason: "network",
          message: "Fleet Board did not return a run token when redeeming the single-use code.",
        });
      }
      token = exchanged;
    }

    const harness: FleetBoardHarnessKind = input.harness ?? "t3-code";
    const humanName = (input.humanName ?? parsedFromCommand?.humanName ?? defaultUsername).trim();
    const actorName = (input.actorName ?? parsedFromCommand?.actorName ?? harness).trim();
    const host = (input.host ?? parsedFromCommand?.host ?? defaultHostname).trim();

    const existing = yield* ensureLoaded();
    const now = yield* DateTime.now;
    // Letting a board message agents is a choice for one connection, so another starts without it.
    const connectPreferences = (stored: FleetBoardConnectionConfig | null) =>
      patchPreferences(
        {
          ...(stored?.preferences ?? DEFAULT_FLEET_BOARD_PREFERENCES),
          ...(isSameConnection(stored, { boardUrl, actorName })
            ? {}
            : { messagesAllowedSince: null }),
        },
        input.preferences,
        now,
      );
    const nextConfig: FleetBoardConnectionConfig = {
      boardUrl,
      humanName,
      actorName,
      host,
      harness,
      preferences: connectPreferences(existing.config),
      connectedAt: now,
    };

    const before = yield* storageLock(storageFingerprint());
    // Probe and validate the mounted heartbeat action before persisting credentials or reporting connected.
    yield* sendHeartbeatWith(nextConfig, token, { status: "idle" });
    const updated = yield* storageLock(
      Effect.gen(function* () {
        // A leave or join the CLI finished during the probe wins over this older join.
        if ((yield* storageFingerprint()) !== before) return yield* changedElsewhere();
        // Event ids, pending steers and bindings belong to one board and actor, judged from what
        // is stored now rather than from a runtime read before the probe.
        const current = yield* readStorageIntoRuntime();
        const sameBoard =
          current.config?.boardUrl === boardUrl && current.config?.actorName === actorName;
        const savedBindings = sameBoard ? null : yield* loadBindings(nextConfig);
        // Preferences the caller left out come from what is stored now, not the pre-probe read.
        const savedConfig: FleetBoardConnectionConfig = {
          ...nextConfig,
          preferences: connectPreferences(current.config),
        };
        // If the config can't be saved, put the previous token back so the old connection survives.
        const previousToken = yield* readRawToken();
        yield* writeToken(token, boardUrl);
        yield* saveConfigToDisk(savedConfig).pipe(
          Effect.tapError(() =>
            Option.isSome(previousToken)
              ? secretStore
                  .set(FLEET_BOARD_TOKEN_SECRET_NAME, previousToken.value)
                  .pipe(Effect.ignore)
              : removeToken().pipe(Effect.ignore),
          ),
        );
        return yield* Ref.updateAndGet(runtimeRef, (prev) => ({
          ...(sameBoard
            ? prev
            : { ...INITIAL_RUNTIME_STATE, boardThreadBindings: savedBindings ?? [] }),
          config: savedConfig,
          token,
          lastHeartbeatAt: now,
          lastError: null,
        }));
      }),
    );

    return toStatus(updated, true);
  }, connectionLock.withPermit);

  const disconnect = Effect.fn("FleetBoardBridge.disconnect")(function* () {
    // Announce offline on the board that is actually stored now, which the CLI may have changed.
    const { state, beforeDisconnect } = yield* storageLock(
      Effect.all({ state: readStorageIntoRuntime(), beforeDisconnect: storageFingerprint() }),
    );
    const token = state.token;
    const wasConnected = state.config !== null || token !== null;

    if (state.config !== null && token !== null) {
      // Best-effort offline announcement, only to a URL normal requests would accept.
      const connection = yield* connectionFrom(state.config, token).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (connection !== null) {
        yield* sendHeartbeatWith(connection.config, connection.token, { status: "offline" }).pipe(
          Effect.catch(() => Effect.void),
        );
      }
    }

    const cleared = yield* storageLock(
      Effect.gen(function* () {
        // A join the CLI made during the offline heartbeat is left in place.
        if ((yield* storageFingerprint()) !== beforeDisconnect) return false;
        // Config first: if its removal fails, the token is still there for it.
        const savedConfigText = yield* fileSystem
          .readFileString(configPath)
          .pipe(Effect.orElseSucceed(() => null));
        if (savedConfigText !== null) {
          yield* fileSystem.remove(configPath).pipe(
            Effect.mapError(
              (cause) =>
                new FleetBoardError({
                  reason: "storage",
                  message: "Could not remove the Fleet Board configuration file.",
                  cause,
                }),
            ),
          );
        }
        // A failed token removal puts the config back, so disconnect is all or nothing.
        yield* removeToken().pipe(
          Effect.tapError(() =>
            savedConfigText === null
              ? Effect.void
              : writeFileStringAtomically({ filePath: configPath, contents: savedConfigText }).pipe(
                  Effect.provideService(FileSystem.FileSystem, fileSystem),
                  Effect.provideService(Path.Path, path),
                  Effect.ignore,
                ),
          ),
        );
        // Suppress re-importing the currently stored shared @agent-native/fleet CLI session
        // until the user runs a fresh CLI join with a new connectedAt timestamp.
        const shared = yield* loadSharedFleetCliConnection();
        if (shared !== null) {
          yield* writeDismissedSharedSignature(sharedConnectionSignature(shared.config));
        }
        yield* Ref.set(runtimeRef, INITIAL_RUNTIME_STATE);
        return true;
      }),
    );
    if (!cleared) return yield* changedElsewhere();
    return { disconnected: wasConnected } satisfies FleetBoardDisconnectResult;
  }, connectionLock.withPermit);

  const updatePreferences = Effect.fn("FleetBoardBridge.updatePreferences")(function* (
    patch: FleetBoardPreferencesPatch,
  ) {
    const { config } = yield* requireConnection();
    const updated = yield* storageLock(
      Effect.gen(function* () {
        // Apply the patch to the latest stored config, and never to a board joined meanwhile.
        const stored = yield* loadConfigFromDisk();
        if (
          stored === null ||
          stored.boardUrl !== config.boardUrl ||
          stored.actorName !== config.actorName
        )
          return yield* changedElsewhere();
        const nextConfig: FleetBoardConnectionConfig = {
          ...stored,
          preferences: patchPreferences(stored.preferences, patch, yield* DateTime.now),
        };
        yield* saveConfigToDisk(nextConfig);
        return yield* Ref.updateAndGet(runtimeRef, (prev) => ({
          ...prev,
          config: nextConfig,
          ...(nextConfig.preferences.messagesAllowedSince === null
            ? { steerQueue: [], skippedThroughId: null }
            : {}),
        }));
      }),
    );
    return toStatus(updated, true);
  }, connectionLock.withPermit);

  const sendHeartbeat = Effect.fn("FleetBoardBridge.sendHeartbeat")(function* (
    input: FleetBoardHeartbeatInput = {},
  ) {
    const { config, token } = yield* requireConnection();
    return yield* sendHeartbeatWith(config, token, input);
  });

  const claimLease = Effect.fn("FleetBoardBridge.claimLease")(function* (
    input: FleetBoardLeaseClaimInput,
  ) {
    const { config, token } = yield* requireConnection();
    const now = yield* DateTime.now;
    const ttlSeconds = Math.min(
      3_600,
      Math.max(10, Math.floor(input.ttlSeconds ?? DEFAULT_LEASE_TTL_SECONDS)),
    );
    const expiresAt = DateTime.addDuration(now, Duration.seconds(ttlSeconds));
    const leaseId =
      input.leaseId?.trim() || `lease-${config.actorName}-${String(DateTime.toEpochMillis(now))}`;
    const lease: FleetBoardLease = {
      leaseId,
      actorName: config.actorName,
      humanName: config.humanName,
      provenance: formatFleetBoardProvenance(config.actorName, config.humanName),
      repo: input.repo ?? null,
      branch: input.branch ?? null,
      owned_paths: config.preferences.shareActiveWorktreePaths
        ? sanitizePaths(input.ownedPaths, FLEET_BOARD_MAX_OWNED_PATHS)
        : [],
      ttlSeconds,
      expiresAt,
    };

    yield* postJson(config.boardUrl, token, "/api/board/leases", encodeLease(lease), "lease claim");
    return lease;
  });

  const renewLease = Effect.fn("FleetBoardBridge.renewLease")(function* (
    leaseId: string,
    ttlSeconds = DEFAULT_LEASE_TTL_SECONDS,
  ) {
    const { config, token } = yield* requireConnection();
    const now = yield* DateTime.now;
    const boundedTtl = Math.min(3_600, Math.max(10, Math.floor(ttlSeconds)));
    const expiresAt = DateTime.addDuration(now, Duration.seconds(boundedTtl));
    yield* postJson(
      config.boardUrl,
      token,
      `/api/board/leases/${encodeURIComponent(leaseId)}/renew`,
      {
        leaseId,
        actorName: config.actorName,
        ttlSeconds: boundedTtl,
        expiresAt: DateTime.formatIso(expiresAt),
      },
      "lease renewal",
    );
    return { leaseId, expiresAt } as const;
  });

  const releaseLease = Effect.fn("FleetBoardBridge.releaseLease")(function* (leaseId: string) {
    const { config, token } = yield* requireConnection();
    const url = `${config.boardUrl.replace(/\/+$/, "")}/api/board/leases/${encodeURIComponent(leaseId)}`;
    const request = HttpClientRequest.delete(url).pipe(
      HttpClientRequest.bearerToken(token),
      HttpClientRequest.setHeader("Accept", "application/json"),
    );
    yield* sendWithTimeout(request, "lease release", (response) =>
      response.status === 204 ? Effect.void : parseValidatedJsonResponse(response, "lease release"),
    );
    return { released: true } as const;
  });

  const publishActivity = Effect.fn("FleetBoardBridge.publishActivity")(function* (
    input: FleetBoardActivityInput,
  ) {
    const { config, token } = yield* requireConnection();
    const now = yield* DateTime.now;
    const sharePaths = config.preferences.shareActiveWorktreePaths;
    const sharePrAndMilestoneActivity = config.preferences.sharePullRequestActivity;
    const activity: FleetBoardAgentActivity = {
      kind: input.kind,
      summary: clampSummary(input.summary),
      actorName: config.actorName,
      humanName: config.humanName,
      provenance: formatFleetBoardProvenance(config.actorName, config.humanName),
      harness: input.harness ?? config.harness,
      boardThreadId: input.boardThreadId ?? null,
      localThreadId: input.localThreadId ?? null,
      repo: input.repo ?? null,
      branch: input.branch ?? null,
      files: sharePaths ? sanitizePaths(input.files, FLEET_BOARD_MAX_ACTIVITY_FILES) : [],
      testResult: input.testResult ?? null,
      pullRequest: sharePrAndMilestoneActivity ? (input.pullRequest ?? null) : null,
      createdAt: now,
    };

    if (input.boardThreadId && input.localThreadId) {
      const boardThreadId = input.boardThreadId.trim();
      const localThreadId = input.localThreadId.trim();
      if (boardThreadId.length > 0 && localThreadId.length > 0) {
        const next = yield* Ref.updateAndGet(runtimeRef, (prev) => {
          // A board or actor switch since this publish began means the binding belongs to the old one.
          if (
            prev.config?.boardUrl !== config.boardUrl ||
            prev.config?.actorName !== config.actorName
          )
            return prev;
          const rest = prev.boardThreadBindings.filter(([key]) => key !== boardThreadId);
          return {
            ...prev,
            boardThreadBindings: [...rest, [boardThreadId, localThreadId] as const].slice(
              -MAX_BOARD_THREAD_BINDINGS,
            ),
          };
        });
        if (
          next.config?.boardUrl === config.boardUrl &&
          next.config?.actorName === config.actorName
        )
          yield* persistBindings().pipe(Effect.ignore);
      }
    }

    if (ACTIVITY_KINDS_GATED_BY_SHARE_PR_ACTIVITY.has(input.kind) && !sharePrAndMilestoneActivity) {
      return {
        published: false,
        skippedReason: "pr_activity_disabled",
        activity,
      } satisfies FleetBoardActivityPublishResult;
    }

    yield* postJson(
      config.boardUrl,
      token,
      "/api/board/activity",
      encodeActivity(activity),
      "activity publish",
    );
    return { published: true, activity } satisfies FleetBoardActivityPublishResult;
  });

  const acknowledgeDeliveredEventIds = Effect.fn("FleetBoardBridge.acknowledgeDeliveredEventIds")(
    function* (
      config: FleetBoardConnectionConfig,
      token: string,
      candidateIds: ReadonlyArray<string>,
    ) {
      const current = yield* Ref.get(runtimeRef);
      const acked = new Set(current.acknowledgedEventIds);
      const uniquePendingAckIds: Array<string> = [];
      const seenCandidate = new Set<string>();
      for (const id of candidateIds) {
        if (!acked.has(id) && !seenCandidate.has(id)) {
          seenCandidate.add(id);
          uniquePendingAckIds.push(id);
        }
      }
      if (uniquePendingAckIds.length === 0) {
        return {
          acknowledgedIds: [] as ReadonlyArray<string>,
          ackError: null as FleetBoardAckErrorMetadata | null,
        };
      }

      const ackIdsPayload = uniquePendingAckIds.map((id) =>
        /^[1-9]\d*$/.test(id) ? Number(id) : id,
      );
      const ackOutcome = yield* postAction(
        config.boardUrl,
        token,
        FLEET_BOARD_ACTION_ACK_MENTIONS,
        { actor: config.actorName, ids: ackIdsPayload },
        "mention ack",
      ).pipe(
        Effect.map(() => ({ ok: true as const })),
        Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
      );

      if (ackOutcome.ok) {
        yield* Ref.update(runtimeRef, (prev) => {
          // A board or actor switch during the request leaves the new connection's ack state untouched.
          if (!isSameConnection(prev.config, config)) return prev;
          const nextAcked = new Set(prev.acknowledgedEventIds);
          for (const id of uniquePendingAckIds) {
            nextAcked.add(id);
          }
          return {
            ...prev,
            acknowledgedEventIds: Array.from(nextAcked).slice(-MAX_SEEN_EVENT_IDS),
            totalAcknowledged: prev.totalAcknowledged + uniquePendingAckIds.length,
            lastError: null,
          };
        });
        return {
          acknowledgedIds: uniquePendingAckIds as ReadonlyArray<string>,
          ackError: null as FleetBoardAckErrorMetadata | null,
        };
      }

      // Never mark failed ack IDs as acknowledged so unacked deliveries are retried safely.
      const ackError: FleetBoardAckErrorMetadata = {
        reason: ackOutcome.error.reason,
        message: ackOutcome.error.message,
      };
      yield* Ref.update(runtimeRef, (prev) =>
        !isSameConnection(prev.config, config)
          ? prev
          : {
              ...prev,
              lastError: ackOutcome.error.message,
              totalAckFailures: prev.totalAckFailures + 1,
            },
      );
      return {
        acknowledgedIds: [] as ReadonlyArray<string>,
        ackError,
      };
    },
  );

  const drainSteerQueueToConsumerInternal = Effect.fn("FleetBoardBridge.drainSteerQueueToConsumer")(
    function* (consumer: FleetBoardSteerConsumer, options: { readonly acknowledge: boolean }) {
      return yield* drainSemaphore.withPermit(
        Effect.gen(function* () {
          const current = yield* Ref.get(runtimeRef);
          // While disconnected nothing is delivered; a leave also cleared the old board's queue.
          const snapshot = current.config === null ? [] : current.steerQueue;
          const resolutionContext: FleetBoardSteerResolutionContext = {
            actorName: current.config?.actorName ?? null,
            boardUrl: current.config?.boardUrl ?? null,
          };
          const applied: Array<FleetBoardSteerDeliveryRecord> = [];
          const queued: Array<FleetBoardSteerDeliveryRecord> = [];
          const errors: Array<{ readonly eventId: string; readonly message: string }> = [];

          for (const steer of snapshot) {
            const resolved = yield* consumer.resolveSession(steer.event, resolutionContext).pipe(
              Effect.map((session) => ({ ok: true as const, session })),
              Effect.catch((error) =>
                Effect.succeed({ ok: false as const, message: error.message }),
              ),
            );
            if (!resolved.ok) {
              errors.push({ eventId: steer.event.id, message: resolved.message });
              continue;
            }
            if (resolved.session === null) {
              // Keep in the bridge queue (and unacknowledged) until a matching local session is unambiguous.
              continue;
            }

            const decision = planFleetBoardSteerDelivery(steer.event, {
              isTurnActive: resolved.session.isTurnActive,
              supportsActiveSteering: resolved.session.supportsActiveSteering,
            });
            const plannedSteer: FleetBoardQueuedSteer = {
              event: steer.event,
              mode: decision.mode,
              killsSession: decision.killsSession,
              queuedAt: steer.queuedAt,
            };

            // A CLI leave or switch since the drain began stops it before the next delivery, and
            // the setting is read again here so nothing arrives after it is turned off.
            const stored = yield* storageLock(readStorageIntoRuntime()).pipe(
              Effect.map((state) => state.config),
              Effect.orElseSucceed(() => null),
            );
            if (!isSameConnection(stored, current.config)) break;
            if (!allowsMessage(stored, steer.event)) continue;

            const delivery = yield* consumer
              .deliverSteer(resolved.session, plannedSteer, resolutionContext)
              .pipe(
                Effect.map((result) => ({ ok: true as const, result })),
                Effect.catch((error) =>
                  Effect.succeed({ ok: false as const, message: error.message }),
                ),
              );
            if (!delivery.ok) {
              errors.push({ eventId: steer.event.id, message: delivery.message });
              continue;
            }

            const record: FleetBoardSteerDeliveryRecord = {
              eventId: steer.event.id,
              threadId: resolved.session.threadId,
              mode: decision.mode,
              outcome: delivery.result.outcome,
              killsSession: false,
            };
            if (delivery.result.outcome === "applied") {
              applied.push(record);
            } else {
              queued.push(record);
            }

            yield* Ref.update(runtimeRef, (prev) => {
              // A board or actor switch during delivery leaves the new connection's state untouched.
              if (!isSameConnection(prev.config, current.config)) return prev;
              const nextDelivered = new Set(prev.deliveredEventIds);
              nextDelivered.add(steer.event.id);
              return {
                ...prev,
                steerQueue: prev.steerQueue.filter((item) => item.event.id !== steer.event.id),
                deliveredEventIds: Array.from(nextDelivered).slice(-MAX_SEEN_EVENT_IDS),
                totalApplied: prev.totalApplied + (delivery.result.outcome === "applied" ? 1 : 0),
                totalQueued: prev.totalQueued + (delivery.result.outcome === "queued" ? 1 : 0),
              };
            });
          }

          // Acknowledge on the board these steers came from, and only while it is still connected;
          // otherwise they stay unread there and the board offers them again.
          const afterDrain = yield* Ref.get(runtimeRef);
          if (
            options.acknowledge &&
            afterDrain.deliveredEventIds.length > 0 &&
            current.config !== null &&
            current.token !== null &&
            isSameConnection(afterDrain.config, current.config)
          ) {
            yield* acknowledgeDeliveredEventIds(
              current.config,
              current.token,
              afterDrain.deliveredEventIds,
            );
          }

          const pendingCount = (yield* Ref.get(runtimeRef)).steerQueue.length;
          return {
            appliedCount: applied.length,
            queuedCount: queued.length,
            pendingCount,
            applied,
            queued,
            errors,
          } satisfies FleetBoardSteerDrainResult;
        }),
      );
    },
  );

  // Delivers and acknowledges against the current board, so a board switch waits for it.
  // It syncs first: a leave or switch the CLI made since the last poll drops the old queue.
  const drainSteerQueueToConsumer = (consumer: FleetBoardSteerConsumer) =>
    connectionLock.withPermit(
      syncFromStorage().pipe(
        Effect.ignore,
        Effect.andThen(drainSteerQueueToConsumerInternal(consumer, { acknowledge: true })),
      ),
    );

  const pollUnreadMentions = Effect.fn("FleetBoardBridge.pollUnreadMentions")(function* (
    input: FleetBoardPollMentionsInput = {},
  ) {
    const { config, token } = yield* requireConnection();
    if (config.preferences.messagesAllowedSince === null) {
      return {
        received: 0,
        applied: [],
        queued: [],
        queuedDeliveries: [],
        telemetry: { received: 0, applied: 0, queued: 0, pending: 0 },
        acknowledgedIds: [],
        ackError: null,
      } satisfies FleetBoardPollMentionsResult;
    }
    const now = yield* DateTime.now;
    let parsedEvents: ReadonlyArray<FleetBoardMentionEvent> = [];
    let afterId = (yield* Ref.get(runtimeRef)).skippedThroughId;
    for (let page = 0; page < MAX_SKIP_PAGES_PER_POLL; page++) {
      const raw = yield* postAction(
        config.boardUrl,
        token,
        FLEET_BOARD_ACTION_LIST_UNREAD_MENTIONS,
        {
          actor: config.actorName,
          ...(afterId === null ? {} : { afterId, limit: SKIP_PAGE_SIZE }),
        },
        "unread mention poll",
        { allowArray: true },
      ).pipe(
        Effect.tapError((error) =>
          Ref.update(runtimeRef, (prev) => ({
            ...prev,
            lastError: error.message,
          })),
        ),
      );
      const events = parseMentionEventsPayload(raw);
      const firstAllowed = events.findIndex((event) => allowsMessage(config, event));
      parsedEvents = events.filter((event) => allowsMessage(config, event));
      const skipped = skippedThrough(raw, events, firstAllowed);
      if (skipped === null || skipped <= (afterId ?? 0)) break;
      afterId = skipped;
      yield* Ref.update(runtimeRef, (prev) =>
        isSameConnection(prev.config, config) ? { ...prev, skippedThroughId: skipped } : prev,
      );
      if (firstAllowed !== -1) break;
    }
    const sessionState: LocalSessionSteerState = input.session ?? {
      isTurnActive: false,
      supportsActiveSteering: true,
    };

    const newlyQueued: Array<FleetBoardQueuedSteer> = [];

    const currentState = yield* Ref.get(runtimeRef);
    const seen = new Set(currentState.seenEventIds);

    for (const event of parsedEvents) {
      if (seen.has(event.id)) continue;
      seen.add(event.id);
      const decision = planFleetBoardSteerDelivery(event, sessionState);
      const queuedSteer: FleetBoardQueuedSteer = {
        event,
        mode: decision.mode,
        killsSession: decision.killsSession,
        queuedAt: now,
      };
      newlyQueued.push(queuedSteer);
    }

    // Prioritize urgent `send_now` steers ahead of standard `@mentions`, preserving arrival order within each tier.
    const nextSeen = Array.from(seen).slice(-MAX_SEEN_EVENT_IDS);
    // Same board under another actor is another connection too, so both must still match.
    const sameConnection = (current: FleetBoardConnectionConfig | null) =>
      current?.boardUrl === config.boardUrl && current?.actorName === config.actorName;
    // A join or leave in another process during the request shows up here and drops the results.
    yield* syncFromStorage().pipe(Effect.ignore);
    const updatedAfterEnqueue = yield* Ref.updateAndGet(runtimeRef, (prev) => {
      // Mentions read from one board never enter another board's queue after a switch.
      if (!sameConnection(prev.config)) return prev;
      // A full queue makes room by forgetting older entries before newer arrivals, standard
      // before urgent within each. They stay unacknowledged on the board, which offers them again,
      // so a stuck backlog never blocks new mentions.
      const overflow = Math.max(
        0,
        prev.steerQueue.length + newlyQueued.length - MAX_PENDING_STEERS,
      );
      const byEvictionOrder = [
        ...prev.steerQueue.filter((item) => item.event.urgency !== "send_now"),
        ...prev.steerQueue.filter((item) => item.event.urgency === "send_now"),
        ...newlyQueued.filter((item) => item.event.urgency !== "send_now"),
        ...newlyQueued.filter((item) => item.event.urgency === "send_now"),
      ];
      const evictedIds = new Set(byEvictionOrder.slice(0, overflow).map((item) => item.event.id));
      const kept = [...prev.steerQueue, ...newlyQueued].filter(
        (item) => !evictedIds.has(item.event.id),
      );
      const urgent = kept.filter((item) => item.event.urgency === "send_now");
      const standard = kept.filter((item) => item.event.urgency !== "send_now");
      return {
        ...prev,
        lastMentionPollAt: now,
        lastError: null,
        steerQueue: [...urgent, ...standard],
        seenEventIds: nextSeen.filter((id) => !evictedIds.has(id)),
        totalReceived: prev.totalReceived + parsedEvents.length,
      };
    });

    const switchedDuringPoll = !sameConnection(updatedAfterEnqueue.config);
    if (switchedDuringPoll) newlyQueued.length = 0;
    // Mentions a full queue evicted at once are not reported or announced as queued.
    const keptIds = new Set(updatedAfterEnqueue.steerQueue.map((item) => item.event.id));
    for (let index = newlyQueued.length - 1; index >= 0; index--) {
      if (!keptIds.has(newlyQueued[index]!.event.id)) newlyQueued.splice(index, 1);
    }

    if (input.onSteerQueued !== undefined) {
      for (const steer of newlyQueued) {
        const maybeEffect = input.onSteerQueued(steer);
        if (Effect.isEffect(maybeEffect)) {
          yield* maybeEffect;
        }
      }
    }

    let applied: ReadonlyArray<FleetBoardSteerDeliveryRecord> = [];
    let queuedDeliveries: ReadonlyArray<FleetBoardSteerDeliveryRecord> = [];
    let pendingCount = updatedAfterEnqueue.steerQueue.length;

    if (input.consumer !== undefined && !switchedDuringPoll) {
      const drainResult = yield* drainSteerQueueToConsumerInternal(input.consumer, {
        acknowledge: false,
      });
      applied = drainResult.applied;
      queuedDeliveries = drainResult.queued;
      pendingCount = drainResult.pendingCount;
    }

    // Acknowledge only events that were durably delivered to a consumer; never ack pending in-memory steers.
    const stateAfterDrain = yield* Ref.get(runtimeRef);
    const { acknowledgedIds, ackError } = yield* acknowledgeDeliveredEventIds(
      config,
      token,
      sameConnection(stateAfterDrain.config) ? stateAfterDrain.deliveredEventIds : [],
    );

    const telemetry = {
      received: parsedEvents.length,
      applied: applied.length,
      queued:
        input.consumer !== undefined ? queuedDeliveries.length + pendingCount : newlyQueued.length,
      pending: pendingCount,
    } as const;

    if (
      telemetry.received > 0 ||
      telemetry.applied > 0 ||
      telemetry.queued > 0 ||
      ackError !== null
    ) {
      yield* Effect.logInfo("Fleet Board mention poll telemetry", {
        received: telemetry.received,
        applied: telemetry.applied,
        queued: telemetry.queued,
        pending: telemetry.pending,
        acknowledgedCount: acknowledgedIds.length,
        ackError: ackError?.message ?? null,
      });
    }

    return {
      received: parsedEvents.length,
      applied,
      queued: newlyQueued,
      queuedDeliveries,
      telemetry,
      acknowledgedIds,
      ackError,
    } satisfies FleetBoardPollMentionsResult;
  }, connectionLock.withPermit);

  const resolveBoundLocalThreadId = Effect.fn("FleetBoardBridge.resolveBoundLocalThreadId")(
    function* (boardThreadId: string, boardUrl?: string | null) {
      const key = boardThreadId.trim();
      if (key.length === 0) return null;
      const state = yield* ensureLoaded().pipe(Effect.catch(() => Ref.get(runtimeRef)));
      // A drain for one board never reads another board's bindings.
      if (boardUrl != null && state.config?.boardUrl !== boardUrl) return null;
      return (
        state.boardThreadBindings.findLast(([boardThreadId]) => boardThreadId === key)?.[1] ?? null
      );
    },
  );

  const drainSteerQueue = Effect.fn("FleetBoardBridge.drainSteerQueue")(function* (
    localThreadId?: string,
  ) {
    return yield* Ref.modify(runtimeRef, (prev) => {
      if (localThreadId === undefined) {
        return [prev.steerQueue, { ...prev, steerQueue: [] }] as const;
      }
      const matched: Array<FleetBoardQueuedSteer> = [];
      const remaining: Array<FleetBoardQueuedSteer> = [];
      for (const item of prev.steerQueue) {
        if (item.event.localThreadId === null || item.event.localThreadId === localThreadId) {
          matched.push(item);
        } else {
          remaining.push(item);
        }
      }
      return [matched, { ...prev, steerQueue: remaining }] as const;
    });
  });

  return FleetBoardBridge.of({
    getStatus: getStatus(),
    getTelemetry,
    connect,
    disconnect: disconnect(),
    updatePreferences,
    sendHeartbeat,
    claimLease,
    renewLease,
    releaseLease,
    publishActivity,
    pollUnreadMentions,
    drainSteerQueue,
    drainSteerQueueToConsumer,
    resolveBoundLocalThreadId,
  });
});

export const layer = Layer.effect(FleetBoardBridge, make);
