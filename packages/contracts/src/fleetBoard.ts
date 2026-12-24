import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

const FLEET_BOARD_URL_MAX_CHARS = 2_048;
const FLEET_BOARD_TOKEN_MAX_CHARS = 4_096;
const FLEET_BOARD_NAME_MAX_CHARS = 128;
const FLEET_BOARD_PATH_MAX_CHARS = 512;
const FLEET_BOARD_SUMMARY_MAX_CHARS = 500;
const FLEET_BOARD_MENTION_BODY_MAX_CHARS = 8_000;
export const FLEET_BOARD_MAX_OWNED_PATHS = 64;
export const FLEET_BOARD_MAX_ACTIVITY_FILES = 32;
export const FLEET_BOARD_REDEEM_CODE_RE = /^br_[A-Za-z0-9_-]{32}$/;

const OWNED_PATH_SEGMENT = String.raw`(?!\.\.?(?:/|$))[A-Za-z0-9._@()[\]+-]+`;
export const FLEET_BOARD_OWNED_PATH_RE = new RegExp(
  `^${OWNED_PATH_SEGMENT}(?:/${OWNED_PATH_SEGMENT})*$`,
);

export const FLEET_BOARD_HEARTBEAT_CANONICAL_KEYS = [
  "activeBranch",
  "activeRepo",
  "activeWorktree",
  "actor",
  "harness",
  "host",
  "human",
  "ownedPaths",
  "provenance",
  "sessionId",
  "status",
  "threadId",
  "timestamp",
] as const;

export const FLEET_BOARD_HEARTBEAT_GOLDEN_FIXTURES = {
  joinProbe: {
    actor: "claude-local",
    human: "sid",
    provenance: "claude-local via sid",
    harness: "claude-code",
    host: "sid-mbp",
    sessionId: null,
    threadId: null,
    activeRepo: null,
    activeBranch: null,
    activeWorktree: null,
    ownedPaths: [],
    status: "idle",
    timestamp: "2026-11-24T12:00:00.000Z",
  },
  activeRun: {
    actor: "decks-fixer",
    human: "sid",
    provenance: "decks-fixer via sid",
    harness: "claude-code",
    host: "sid-mbp",
    sessionId: "sess_01abc",
    threadId: "thread_42",
    activeRepo: "BuilderIO/builder-agent-native-workspace",
    activeBranch: "fix/connect-harness",
    activeWorktree: "/worktrees/connect-harness",
    ownedPaths: ["apps/decks/app/lib/export.ts", "packages/shared/src/index.ts"],
    status: "running",
    timestamp: "2026-11-24T12:05:00.000Z",
  },
} as const;

const BoundedString = (max: number) => Schema.String.check(Schema.isMaxLength(max));
const ShortName = TrimmedNonEmptyString.check(Schema.isMaxLength(FLEET_BOARD_NAME_MAX_CHARS));
const OptionalShortName = Schema.NullOr(ShortName);
const BoundedPath = TrimmedNonEmptyString.check(Schema.isMaxLength(FLEET_BOARD_PATH_MAX_CHARS));

export const FleetBoardHarnessKind = Schema.Literals([
  "claude-code",
  "codex",
  "cursor",
  "antigravity",
  "opencode",
  "desktop",
  "t3-code",
  "acp",
  "local",
]);
export type FleetBoardHarnessKind = typeof FleetBoardHarnessKind.Type;

export const FleetBoardPreferences = Schema.Struct({
  shareActiveWorktreePaths: Schema.Boolean,
  sharePullRequestActivity: Schema.Boolean,
  /** When the user let this board message their agents; earlier messages stay on the board. */
  messagesAllowedSince: Schema.NullOr(Schema.DateTimeUtc).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
});
export type FleetBoardPreferences = typeof FleetBoardPreferences.Type;

export const DEFAULT_FLEET_BOARD_PREFERENCES: FleetBoardPreferences = {
  shareActiveWorktreePaths: true,
  sharePullRequestActivity: true,
  messagesAllowedSince: null,
};

export const FleetBoardPreferencesPatch = Schema.Struct({
  shareActiveWorktreePaths: Schema.optionalKey(Schema.Boolean),
  sharePullRequestActivity: Schema.optionalKey(Schema.Boolean),
  allowMessages: Schema.optionalKey(Schema.Boolean),
});
export type FleetBoardPreferencesPatch = typeof FleetBoardPreferencesPatch.Type;

export const FleetBoardConnectionConfig = Schema.Struct({
  boardUrl: TrimmedNonEmptyString.check(Schema.isMaxLength(FLEET_BOARD_URL_MAX_CHARS)),
  humanName: ShortName,
  actorName: ShortName,
  host: ShortName,
  harness: FleetBoardHarnessKind,
  preferences: FleetBoardPreferences,
  connectedAt: Schema.DateTimeUtc,
});
export type FleetBoardConnectionConfig = typeof FleetBoardConnectionConfig.Type;

export const FleetBoardConnectionState = Schema.Literals(["disconnected", "connected", "error"]);
export type FleetBoardConnectionState = typeof FleetBoardConnectionState.Type;

export const FleetBoardConnectionStatus = Schema.Struct({
  state: FleetBoardConnectionState,
  boardUrl: Schema.NullOr(BoundedString(FLEET_BOARD_URL_MAX_CHARS)),
  humanName: OptionalShortName,
  actorName: OptionalShortName,
  provenance: Schema.NullOr(BoundedString(FLEET_BOARD_NAME_MAX_CHARS * 2 + 16)),
  host: OptionalShortName,
  harness: FleetBoardHarnessKind,
  preferences: FleetBoardPreferences,
  hasToken: Schema.Boolean,
  connectedAt: Schema.NullOr(Schema.DateTimeUtc),
  lastHeartbeatAt: Schema.NullOr(Schema.DateTimeUtc),
  lastMentionPollAt: Schema.NullOr(Schema.DateTimeUtc),
  pendingSteerCount: NonNegativeInt,
  lastError: Schema.NullOr(BoundedString(1_024)),
});
export type FleetBoardConnectionStatus = typeof FleetBoardConnectionStatus.Type;

export const FleetBoardConnectInput = Schema.Struct({
  /** Raw 1-line `board join <url> <token>` string, join URL, or bare board URL. */
  joinCommand: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(6_144))),
  boardUrl: Schema.optionalKey(
    TrimmedNonEmptyString.check(Schema.isMaxLength(FLEET_BOARD_URL_MAX_CHARS)),
  ),
  token: Schema.optionalKey(
    TrimmedNonEmptyString.check(Schema.isMaxLength(FLEET_BOARD_TOKEN_MAX_CHARS)),
  ),
  humanName: Schema.optionalKey(ShortName),
  actorName: Schema.optionalKey(ShortName),
  host: Schema.optionalKey(ShortName),
  harness: Schema.optionalKey(FleetBoardHarnessKind),
  preferences: Schema.optionalKey(FleetBoardPreferencesPatch),
});
export type FleetBoardConnectInput = typeof FleetBoardConnectInput.Type;

export const FleetBoardDisconnectResult = Schema.Struct({
  disconnected: Schema.Boolean,
});
export type FleetBoardDisconnectResult = typeof FleetBoardDisconnectResult.Type;

export const FleetBoardPresenceHeartbeat = Schema.Struct({
  actor: ShortName,
  human: ShortName,
  provenance: BoundedString(FLEET_BOARD_NAME_MAX_CHARS * 2 + 16),
  host: ShortName,
  harness: FleetBoardHarnessKind,
  sessionId: Schema.NullOr(BoundedString(128)),
  threadId: Schema.NullOr(BoundedString(128)),
  activeRepo: Schema.NullOr(BoundedString(256)),
  activeBranch: Schema.NullOr(BoundedString(256)),
  activeWorktree: Schema.NullOr(BoundedString(FLEET_BOARD_PATH_MAX_CHARS)),
  ownedPaths: Schema.Array(BoundedPath).check(Schema.isMaxLength(FLEET_BOARD_MAX_OWNED_PATHS)),
  status: Schema.Literals(["idle", "running", "waiting", "offline"]),
  timestamp: Schema.DateTimeUtc,
});
export type FleetBoardPresenceHeartbeat = typeof FleetBoardPresenceHeartbeat.Type;

export const FleetBoardLease = Schema.Struct({
  leaseId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  actorName: ShortName,
  humanName: ShortName,
  provenance: BoundedString(FLEET_BOARD_NAME_MAX_CHARS * 2 + 16),
  repo: Schema.NullOr(BoundedString(256)),
  branch: Schema.NullOr(BoundedString(256)),
  owned_paths: Schema.Array(BoundedPath).check(Schema.isMaxLength(FLEET_BOARD_MAX_OWNED_PATHS)),
  ttlSeconds: Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 3_600 })),
  expiresAt: Schema.DateTimeUtc,
});
export type FleetBoardLease = typeof FleetBoardLease.Type;

export const FleetBoardActivityKind = Schema.Literals([
  "session_started",
  "files_touched",
  "test_result",
  "pr_opened",
  "milestone",
]);
export type FleetBoardActivityKind = typeof FleetBoardActivityKind.Type;

export const FleetBoardTestResultChip = Schema.Struct({
  command: BoundedString(256),
  passed: NonNegativeInt,
  failed: NonNegativeInt,
  ok: Schema.Boolean,
});
export type FleetBoardTestResultChip = typeof FleetBoardTestResultChip.Type;

export const FleetBoardPullRequestChip = Schema.Struct({
  url: TrimmedNonEmptyString.check(Schema.isMaxLength(FLEET_BOARD_URL_MAX_CHARS)),
  number: Schema.NullOr(NonNegativeInt),
  title: BoundedString(256),
});
export type FleetBoardPullRequestChip = typeof FleetBoardPullRequestChip.Type;

/** Concise milestone chip published to a linked Fleet Board thread (never raw terminal firehose). */
export const FleetBoardAgentActivity = Schema.Struct({
  kind: FleetBoardActivityKind,
  summary: TrimmedNonEmptyString.check(Schema.isMaxLength(FLEET_BOARD_SUMMARY_MAX_CHARS)),
  actorName: ShortName,
  humanName: ShortName,
  provenance: BoundedString(FLEET_BOARD_NAME_MAX_CHARS * 2 + 16),
  harness: FleetBoardHarnessKind,
  boardThreadId: Schema.NullOr(BoundedString(128)),
  localThreadId: Schema.NullOr(BoundedString(128)),
  repo: Schema.NullOr(BoundedString(256)),
  branch: Schema.NullOr(BoundedString(256)),
  files: Schema.Array(BoundedPath).check(Schema.isMaxLength(FLEET_BOARD_MAX_ACTIVITY_FILES)),
  testResult: Schema.NullOr(FleetBoardTestResultChip),
  pullRequest: Schema.NullOr(FleetBoardPullRequestChip),
  createdAt: Schema.DateTimeUtc,
});
export type FleetBoardAgentActivity = typeof FleetBoardAgentActivity.Type;

export const FleetBoardMentionUrgency = Schema.Literals(["mention", "send_now"]);
export type FleetBoardMentionUrgency = typeof FleetBoardMentionUrgency.Type;

export const FleetBoardMentionEvent = Schema.Struct({
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  eventType: Schema.Literals(["mention", "steer", "board_event"]),
  urgency: FleetBoardMentionUrgency,
  sender: ShortName,
  targetActor: OptionalShortName,
  boardThreadId: Schema.NullOr(BoundedString(128)),
  localThreadId: Schema.NullOr(BoundedString(128)),
  body: TrimmedNonEmptyString.check(Schema.isMaxLength(FLEET_BOARD_MENTION_BODY_MAX_CHARS)),
  createdAt: Schema.DateTimeUtc,
});
export type FleetBoardMentionEvent = typeof FleetBoardMentionEvent.Type;

export const FleetBoardSteerDeliveryMode = Schema.Literals([
  "deliver_immediate",
  "steer_at_tool_boundary",
  "queue_after_turn",
]);
export type FleetBoardSteerDeliveryMode = typeof FleetBoardSteerDeliveryMode.Type;

export const FleetBoardQueuedSteer = Schema.Struct({
  event: FleetBoardMentionEvent,
  mode: FleetBoardSteerDeliveryMode,
  /** Gas Town Crew invariant: Fleet Board bridge never kills or interrupts a human-owned local session. */
  killsSession: Schema.Literal(false),
  queuedAt: Schema.DateTimeUtc,
});
export type FleetBoardQueuedSteer = typeof FleetBoardQueuedSteer.Type;

export const FleetBoardErrorReason = Schema.Literals([
  "invalid_join_input",
  "invalid_board_url",
  "missing_token",
  "not_connected",
  "network",
  "unauthorized",
  "storage",
]);
export type FleetBoardErrorReason = typeof FleetBoardErrorReason.Type;

export class FleetBoardError extends Schema.TaggedError<FleetBoardError>()("FleetBoardError", {
  reason: FleetBoardErrorReason,
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

export interface ParsedFleetBoardJoinInput {
  readonly boardUrl: string;
  readonly token: string;
  readonly actorName?: string;
  readonly humanName?: string;
  readonly host?: string;
}

const LOOPBACK_BOARD_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

function isLoopbackBoardHostname(hostname: string): boolean {
  return LOOPBACK_BOARD_HOSTNAMES.has(hostname.toLowerCase());
}

export function formatFleetBoardProvenance(actorName: string, humanName: string): string {
  return `${actorName.trim()} via ${humanName.trim()}`;
}

export function normalizeFleetBoardUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || trimmed.length > FLEET_BOARD_URL_MAX_CHARS) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.username.length > 0 || parsed.password.length > 0) {
      return null;
    }
    if (parsed.protocol === "http:") {
      if (!isLoopbackBoardHostname(parsed.hostname)) {
        return null;
      }
    } else if (parsed.protocol !== "https:") {
      return null;
    }
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    return null;
  }
}

function tokenizeCommandLine(input: string): Array<string> {
  const tokens: Array<string> = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

function tryParseJoinUrl(raw: string): ParsedFleetBoardJoinInput | null {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return null;
  }
  const token = parsed.searchParams.get("token")?.trim();
  if (!token) {
    return null;
  }
  const actorName = parsed.searchParams.get("actor")?.trim() || undefined;
  const humanName = parsed.searchParams.get("human")?.trim() || undefined;
  const host = parsed.searchParams.get("host")?.trim() || undefined;
  parsed.search = "";
  parsed.hash = "";
  const normalized = normalizeFleetBoardUrl(parsed.toString());
  if (normalized === null) {
    return null;
  }
  const boardUrl = normalized.replace(/\/join\/?$/, "").replace(/\/+$/, "");
  return {
    boardUrl,
    token,
    ...(actorName !== undefined ? { actorName } : {}),
    ...(humanName !== undefined ? { humanName } : {}),
    ...(host !== undefined ? { host } : {}),
  };
}

/**
 * Parses a pasted 1-line Fleet Board join command (`board join <url> <token>`,
 * `t3 board join <url> <token> --actor ... --human ...`), a `<url> <token>` pair,
 * or a Fleet Board join URL (`https://fleet.example/join?token=...`).
 */
export function parseFleetBoardJoinCommand(rawInput: string): ParsedFleetBoardJoinInput | null {
  const trimmed = rawInput.trim();
  if (trimmed.length === 0) return null;

  if (!/\s/.test(trimmed)) {
    return tryParseJoinUrl(trimmed);
  }

  const tokens = tokenizeCommandLine(trimmed);
  let cursor = 0;
  if (tokens[cursor] === "t3" || tokens[cursor] === "agent-native") {
    cursor++;
  }
  if (tokens[cursor] === "board") {
    cursor++;
  }
  if (tokens[cursor] === "join") {
    cursor++;
  }

  const positionals: Array<string> = [];
  let actorName: string | undefined;
  let humanName: string | undefined;
  let host: string | undefined;
  let flagUrl: string | undefined;
  let flagToken: string | undefined;

  for (let i = cursor; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token === "--actor" && i + 1 < tokens.length) {
      actorName = tokens[++i]!.trim() || undefined;
    } else if (token.startsWith("--actor=")) {
      actorName = token.slice("--actor=".length).trim() || undefined;
    } else if (token === "--human" && i + 1 < tokens.length) {
      humanName = tokens[++i]!.trim() || undefined;
    } else if (token.startsWith("--human=")) {
      humanName = token.slice("--human=".length).trim() || undefined;
    } else if (token === "--host" && i + 1 < tokens.length) {
      host = tokens[++i]!.trim() || undefined;
    } else if (token.startsWith("--host=")) {
      host = token.slice("--host=".length).trim() || undefined;
    } else if (token === "--url" && i + 1 < tokens.length) {
      flagUrl = tokens[++i]!.trim() || undefined;
    } else if (token.startsWith("--url=")) {
      flagUrl = token.slice("--url=".length).trim() || undefined;
    } else if (token === "--token" && i + 1 < tokens.length) {
      flagToken = tokens[++i]!.trim() || undefined;
    } else if (token.startsWith("--token=")) {
      flagToken = token.slice("--token=".length).trim() || undefined;
    } else if (!token.startsWith("-")) {
      positionals.push(token);
    }
  }

  const candidateUrl = flagUrl ?? positionals[0];
  const candidateToken = flagToken ?? positionals[1];

  if (candidateUrl !== undefined && candidateToken === undefined) {
    const fromUrl = tryParseJoinUrl(candidateUrl);
    if (fromUrl !== null) {
      return {
        ...fromUrl,
        ...(actorName !== undefined ? { actorName } : {}),
        ...(humanName !== undefined ? { humanName } : {}),
        ...(host !== undefined ? { host } : {}),
      };
    }
  }

  if (candidateUrl === undefined || candidateToken === undefined) {
    return null;
  }

  const boardUrl = normalizeFleetBoardUrl(candidateUrl);
  const cleanToken = candidateToken.trim();
  if (boardUrl === null || cleanToken.length === 0) {
    return null;
  }

  return {
    boardUrl,
    token: cleanToken,
    ...(actorName !== undefined ? { actorName } : {}),
    ...(humanName !== undefined ? { humanName } : {}),
    ...(host !== undefined ? { host } : {}),
  };
}

export interface LocalSessionSteerState {
  readonly isTurnActive: boolean;
  readonly supportsActiveSteering: boolean;
}

/**
 * Decides how an incoming Fleet Board `@mention` or `"Send now"` steer enters
 * a human-owned local session. Enforces the Gas Town Crew rule: never kills or
 * force-interrupts an active human session, always queuing cleanly at tool
 * boundaries or after the current turn.
 */
export function planFleetBoardSteerDelivery(
  event: Pick<FleetBoardMentionEvent, "urgency">,
  session: LocalSessionSteerState,
): { readonly mode: FleetBoardSteerDeliveryMode; readonly killsSession: false } {
  if (!session.isTurnActive) {
    return { mode: "deliver_immediate", killsSession: false };
  }
  if (event.urgency === "send_now" && session.supportsActiveSteering) {
    return { mode: "steer_at_tool_boundary", killsSession: false };
  }
  return { mode: "queue_after_turn", killsSession: false };
}
