import {
  ComputerUseError,
  type ComputerUsePendingApproval,
  ComputerUseRequestId,
  type ComputerUseSession,
  type ComputerUseState,
  type ComputerUseStatus,
  type ComputerUsePermissionState,
} from "@t3tools/contracts/computerUse";
import { type ThreadId } from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import { classifyComputerUseCommand, collectRefs, type RefInfo } from "./computerUsePolicy.ts";

const COMMAND_TIMEOUT = "60 seconds";
const SCREEN_CAPTURE_TIMEOUT = "30 seconds";
/** Per-app capture waits on a window inventory that can churn; fail fast so the agent can fall back. */
const APP_CAPTURE_TIMEOUT = "12 seconds";
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
/** Under typical MCP client timeouts, so a blocked call returns and can be repeated. */
const APPROVAL_WAIT = "40 seconds";
const PENDING_EXPIRY = "10 minutes";
const ACTIVE_WINDOW_MS = 8_000;
const FRAME_MIN_INTERVAL_MS = 1_200;
const SESSION_RETENTION_MS = 2 * 60 * 60 * 1_000;
const FRAME_LONG_EDGE = 1000;
const AGENT_SHOT_LONG_EDGE = 1568;

export interface ComputerUseRunResult {
  readonly status: "ok" | "failed" | "denied" | "needs_user" | "stopped";
  /** agent-desktop's JSON envelope, or the reason the step did not run. */
  readonly output: string;
  readonly truncated: boolean;
}

export interface ComputerUseShot {
  readonly mimeType: "image/jpeg";
  readonly data: Uint8Array;
  readonly width: number;
  readonly height: number;
}

interface PendingInternal {
  readonly requestId: ComputerUseRequestId;
  readonly kind: "arm" | "action";
  readonly summary: string;
  readonly confirmKey: string | null;
  readonly requestedAt: string;
  readonly deferred: Deferred.Deferred<boolean>;
}

interface SessionInternal {
  threadId: ThreadId;
  armed: boolean;
  stopped: boolean;
  actionCount: number;
  lastActionAt: number | null;
  lastAction: string | null;
  app: string | null;
  frameSeq: number;
  frame: Uint8Array | null;
  lastFrameAt: number;
  pending: PendingInternal | null;
  /** Confirmation classes the user allowed for this arming, such as physical input. */
  grants: Set<string>;
  refs: Map<string, RefInfo>;
  running: Fiber.Fiber<unknown, unknown> | null;
  touchedAt: number;
}

export class ComputerUse extends Context.Service<
  ComputerUse,
  {
    readonly status: Effect.Effect<ComputerUseStatus>;
    readonly state: Effect.Effect<ComputerUseState>;
    readonly subscribe: Effect.Effect<PubSub.Subscription<ComputerUseState>, never, Scope.Scope>;
    readonly arm: (threadId: ThreadId) => Effect.Effect<ComputerUseSession>;
    readonly stop: (threadId: ThreadId) => Effect.Effect<ComputerUseSession>;
    readonly release: (threadId: ThreadId) => Effect.Effect<ComputerUseSession>;
    readonly respond: (input: {
      readonly threadId: ThreadId;
      readonly requestId: string;
      readonly decision: "allow" | "deny";
    }) => Effect.Effect<ComputerUseSession, ComputerUseError>;
    /** Runs one agent-desktop command for a thread, after the policy and the user's answers. */
    readonly run: (
      threadId: ThreadId,
      args: ReadonlyArray<string>,
    ) => Effect.Effect<ComputerUseRunResult>;
    /** What the agent sees: a downscaled JPEG of the screen or one app's window. */
    readonly screenshot: (
      threadId: ThreadId,
      input: { readonly app?: string | undefined },
    ) => Effect.Effect<ComputerUseShot | ComputerUseRunResult>;
    /** The latest live-view frame, if any. */
    readonly frame: (threadId: ThreadId) => Effect.Effect<Option.Option<Uint8Array>>;
    readonly frameSeq: (threadId: ThreadId) => Effect.Effect<number>;
  }
>()("t3/computerUse/ComputerUseService/ComputerUse") {}

const fail = (reason: string, cause?: unknown) =>
  new ComputerUseError({ reason, ...(cause === undefined ? {} : { cause }) });

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const permissionState = (value: unknown): ComputerUsePermissionState => {
  const state =
    typeof value === "object" && value !== null ? (value as { state?: unknown }).state : undefined;
  return state === "granted" || state === "denied" ? state : "unknown";
};

/** Public so tests and the CLI can tell a broken install from a missing permission. */
const parsePermissions = (stdout: string) => {
  const data = (parseJson(stdout) as { data?: Record<string, unknown> } | undefined)?.data;
  return {
    accessibility: permissionState(data?.accessibility),
    screenRecording: permissionState(data?.screen_recording),
  };
};

export const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;
  const settings = yield* ServerSettings.ServerSettingsService;
  const scope = yield* Effect.scope;
  const clock = yield* Clock.Clock;
  const hostPlatform = yield* HostProcess.Platform;
  const searchPath = yield* Config.String("PATH").pipe(Config.withDefault(""));
  const statePubSub = yield* PubSub.unbounded<ComputerUseState>();
  const sessions = new Map<ThreadId, SessionInternal>();
  const home = path.join(config.baseDir, "computer-use");
  const tmp = path.join(home, "tmp");
  let cachedStatus: { at: number; status: ComputerUseStatus } | undefined;
  let requestCounter = 0;

  const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

  const resolveBinary = Effect.gen(function* () {
    const configured = config.agentDesktopPath;
    if (configured !== undefined && (yield* fileSystem.exists(configured))) return configured;
    for (const directory of searchPath.split(":")) {
      if (directory === "") continue;
      const candidate = path.join(directory, "agent-desktop");
      if (yield* fileSystem.exists(candidate)) return candidate;
    }
    return undefined;
  }).pipe(Effect.orElseSucceed(() => undefined));

  const envFor = (threadId: ThreadId): NodeJS.ProcessEnv => ({
    AGENT_DESKTOP_HOME: home,
    AGENT_DESKTOP_SESSION: `t3-${String(threadId)
      .replace(/[^A-Za-z0-9_-]/g, "")
      .slice(0, 56)}`,
  });

  const execute = (
    binary: string,
    args: ReadonlyArray<string>,
    threadId: ThreadId,
    timeout: Duration.Input = COMMAND_TIMEOUT,
  ) =>
    runner.run({
      command: binary,
      args,
      env: envFor(threadId),
      timeout,
      maxOutputBytes: MAX_OUTPUT_BYTES,
      outputMode: "truncate",
      timeoutBehavior: "timedOutResult",
    });

  const enabledSetting = settings.getSettings.pipe(
    Effect.map((value) => value.enableComputerUse),
    Effect.orElseSucceed(() => false),
  );

  const computeStatus = Effect.gen(function* () {
    const enabled = yield* enabledSetting;
    const platform = hostPlatform;
    const base = {
      enabled,
      platform,
      permissions: { accessibility: "unknown", screenRecording: "unknown" } as const,
    };
    if (platform !== "darwin") return { ...base, availability: "unsupported" } as ComputerUseStatus;
    const binary = yield* resolveBinary;
    if (binary === undefined) return { ...base, availability: "unavailable" } as ComputerUseStatus;
    const probe = yield* execute(binary, ["permissions"], "status" as ThreadId, "15 seconds").pipe(
      Effect.option,
    );
    if (Option.isNone(probe) || probe.value.code !== 0)
      return { ...base, availability: "unavailable" } as ComputerUseStatus;
    const version = yield* execute(binary, ["version"], "status" as ThreadId, "10 seconds").pipe(
      Effect.map((out) => {
        const data = (parseJson(out.stdout) as { data?: { version?: unknown } } | undefined)?.data;
        return typeof data?.version === "string" ? data.version : undefined;
      }),
      Effect.orElseSucceed(() => undefined),
    );
    return {
      enabled,
      platform,
      availability: "ready",
      ...(version === undefined ? {} : { version }),
      permissions: parsePermissions(probe.value.stdout),
    } as ComputerUseStatus;
  }).pipe(
    Effect.orElseSucceed(
      () =>
        ({
          enabled: false,
          platform: hostPlatform,
          availability: "unavailable",
          permissions: { accessibility: "unknown", screenRecording: "unknown" },
        }) as ComputerUseStatus,
    ),
  );

  const status = Effect.gen(function* () {
    const at = clock.currentTimeMillisUnsafe();
    if (cachedStatus !== undefined && at - cachedStatus.at < 2_000) return cachedStatus.status;
    const fresh = yield* computeStatus;
    cachedStatus = { at, status: fresh };
    return fresh;
  });

  const toSession = (session: SessionInternal): ComputerUseSession => {
    const nowMs = clock.currentTimeMillisUnsafe();
    const active = session.lastActionAt !== null && nowMs - session.lastActionAt < ACTIVE_WINDOW_MS;
    return {
      threadId: session.threadId,
      status: session.pending
        ? "waiting"
        : session.stopped
          ? "stopped"
          : session.armed && (active || session.running !== null)
            ? "active"
            : "idle",
      armed: session.armed,
      actionCount: session.actionCount,
      lastActionAt:
        session.lastActionAt === null
          ? null
          : DateTime.formatIso(DateTime.makeUnsafe(session.lastActionAt)),
      lastAction: session.lastAction,
      app: session.app,
      frameSeq: session.frameSeq,
      pending: session.pending
        ? ({
            requestId: session.pending.requestId,
            kind: session.pending.kind,
            summary: session.pending.summary,
            requestedAt: session.pending.requestedAt,
          } satisfies ComputerUsePendingApproval)
        : null,
    };
  };

  const snapshotState = Effect.gen(function* () {
    const nowMs = clock.currentTimeMillisUnsafe();
    for (const [id, session] of sessions) {
      if (
        !session.armed &&
        session.pending === null &&
        nowMs - session.touchedAt > SESSION_RETENTION_MS
      )
        sessions.delete(id);
    }
    return {
      status: yield* status,
      sessions: [...sessions.values()].map(toSession),
    } satisfies ComputerUseState;
  });

  const publish = snapshotState.pipe(
    Effect.flatMap((next) => PubSub.publish(statePubSub, next)),
    Effect.asVoid,
  );

  const sessionFor = (threadId: ThreadId): SessionInternal => {
    let session = sessions.get(threadId);
    if (session === undefined) {
      session = {
        threadId,
        armed: false,
        stopped: false,
        actionCount: 0,
        lastActionAt: null,
        lastAction: null,
        app: null,
        frameSeq: 0,
        frame: null,
        lastFrameAt: 0,
        pending: null,
        grants: new Set(),
        refs: new Map(),
        running: null,
        touchedAt: clock.currentTimeMillisUnsafe(),
      };
      sessions.set(threadId, session);
    }
    session.touchedAt = clock.currentTimeMillisUnsafe();
    return session;
  };

  /** Resets what an arming granted; Stop and release end it. */
  const disarm = (session: SessionInternal, stopped: boolean) => {
    session.armed = false;
    session.stopped = stopped;
    session.grants.clear();
    session.refs.clear();
    session.frame = null;
    session.frameSeq += 1;
    if (session.pending !== null) {
      const { deferred } = session.pending;
      session.pending = null;
      Deferred.doneUnsafe(deferred, Effect.succeed(false));
    }
  };

  const markIdleLater = (session: SessionInternal) => {
    const stamp = session.lastActionAt;
    return Effect.sleep(`${ACTIVE_WINDOW_MS + 200} millis`).pipe(
      Effect.andThen(
        session.lastActionAt === stamp && session.running === null ? publish : Effect.void,
      ),
      Effect.forkIn(scope),
      Effect.asVoid,
    );
  };

  const nextRequestId = () => {
    requestCounter += 1;
    return ComputerUseRequestId.make(
      `cu-${clock.currentTimeMillisUnsafe().toString(36)}-${requestCounter}`,
    );
  };

  /** Holds the call until the user answers, or until it should be repeated. */
  const askUser = Effect.fn("ComputerUse.askUser")(function* (
    session: SessionInternal,
    kind: "arm" | "action",
    summary: string,
    confirmKey: string | null,
  ) {
    const existing = session.pending;
    let pending: PendingInternal;
    if (existing !== null && existing.kind === kind && existing.summary === summary) {
      pending = existing;
    } else {
      if (existing !== null) Deferred.doneUnsafe(existing.deferred, Effect.succeed(false));
      pending = {
        requestId: nextRequestId(),
        kind,
        summary,
        confirmKey,
        requestedAt: yield* nowIso,
        deferred: yield* Deferred.make<boolean>(),
      };
      session.pending = pending;
      yield* publish;
      yield* Effect.sleep(PENDING_EXPIRY).pipe(
        Effect.andThen(
          Effect.suspend(() => {
            if (session.pending?.requestId !== pending.requestId) return Effect.void;
            session.pending = null;
            Deferred.doneUnsafe(pending.deferred, Effect.succeed(false));
            return publish;
          }),
        ),
        Effect.forkIn(scope),
      );
    }
    const answer = yield* Deferred.await(pending.deferred).pipe(
      Effect.timeoutOption(APPROVAL_WAIT),
    );
    return Option.isNone(answer)
      ? ("waiting" as const)
      : answer.value
        ? ("allowed" as const)
        : ("denied" as const);
  });

  const respond: ComputerUse["Service"]["respond"] = Effect.fn("ComputerUse.respond")(
    function* (input) {
      const session = sessions.get(input.threadId);
      const pending = session?.pending;
      if (session === undefined || pending === null || pending === undefined)
        return yield* fail("There is nothing to answer for this thread.");
      if (pending.requestId !== input.requestId)
        return yield* fail("That request is no longer current.");
      session.pending = null;
      if (input.decision === "allow") {
        if (pending.kind === "arm") {
          session.armed = true;
          session.stopped = false;
        } else if (pending.confirmKey !== null) session.grants.add(pending.confirmKey);
      }
      Deferred.doneUnsafe(pending.deferred, Effect.succeed(input.decision === "allow"));
      yield* publish;
      return toSession(session);
    },
  );

  const arm: ComputerUse["Service"]["arm"] = Effect.fn("ComputerUse.arm")(function* (threadId) {
    const session = sessionFor(threadId);
    session.armed = true;
    session.stopped = false;
    if (session.pending?.kind === "arm") {
      const { deferred } = session.pending;
      session.pending = null;
      Deferred.doneUnsafe(deferred, Effect.succeed(true));
    }
    yield* publish;
    return toSession(session);
  });

  const stop: ComputerUse["Service"]["stop"] = Effect.fn("ComputerUse.stop")(function* (threadId) {
    const session = sessionFor(threadId);
    const running = session.running;
    session.running = null;
    disarm(session, true);
    // Interrupting kills the agent-desktop child the runner spawned.
    if (running !== null) yield* Fiber.interrupt(running).pipe(Effect.forkIn(scope));
    yield* publish;
    return toSession(session);
  });

  const release: ComputerUse["Service"]["release"] = Effect.fn("ComputerUse.release")(
    function* (threadId) {
      const session = sessionFor(threadId);
      disarm(session, false);
      yield* publish;
      return toSession(session);
    },
  );

  const downscale = Effect.fn("ComputerUse.downscale")(function* (
    png: string,
    longEdge: number,
    quality: number,
  ) {
    const out = `${png}.jpg`;
    const result = yield* runner.run({
      command: "/usr/bin/sips",
      args: [
        "-Z",
        String(longEdge),
        "-s",
        "format",
        "jpeg",
        "-s",
        "formatOptions",
        String(quality),
        png,
        "--out",
        out,
      ],
      timeout: "20 seconds",
    });
    if (result.code !== 0) return yield* fail("Could not resize the screenshot.");
    const bytes = yield* fileSystem.readFile(out);
    const dimensions = /pixelWidth: (\d+)[\s\S]*pixelHeight: (\d+)/.exec(
      (yield* runner.run({
        command: "/usr/bin/sips",
        args: ["-g", "pixelWidth", "-g", "pixelHeight", out],
        timeout: "10 seconds",
      })).stdout,
    );
    yield* fileSystem.remove(out, { force: true });
    return {
      bytes,
      width: dimensions ? Number(dimensions[1]) : 0,
      height: dimensions ? Number(dimensions[2]) : 0,
    };
  });

  const capture = Effect.fn("ComputerUse.capture")(function* (
    binary: string,
    threadId: ThreadId,
    app: string | undefined,
    longEdge: number,
    quality: number,
  ) {
    yield* fileSystem.makeDirectory(tmp, { recursive: true });
    const png = path.join(
      tmp,
      `shot-${clock.currentTimeMillisUnsafe().toString(36)}-${(requestCounter += 1)}.png`,
    );
    const args =
      app === undefined ? ["screenshot", "--screen", "0", png] : ["screenshot", "--app", app, png];
    const result = yield* execute(
      binary,
      args,
      threadId,
      app === undefined ? SCREEN_CAPTURE_TIMEOUT : APP_CAPTURE_TIMEOUT,
    );
    const envelope = parseJson(result.stdout) as
      | { ok?: boolean; error?: { code?: string; message?: string } }
      | undefined;
    if (result.code !== 0 || envelope?.ok !== true) {
      yield* fileSystem.remove(png, { force: true });
      const reason = [envelope?.error?.code, envelope?.error?.message].filter(Boolean).join(": ");
      return yield* fail(
        app === undefined
          ? `Could not capture the screen${reason ? ` (${reason})` : ""}. Screen Recording permission may be missing; call computer_status.`
          : `Could not capture ${app}${reason ? ` (${reason})` : ""}. Call computer_screenshot without an app for the whole screen.`,
      );
    }
    const shot = yield* downscale(png, longEdge, quality).pipe(
      Effect.ensuring(fileSystem.remove(png, { force: true }).pipe(Effect.ignore)),
    );
    return shot;
  });

  /** Best effort: the live view must never slow or fail an agent step. */
  const refreshFrame = (session: SessionInternal, binary: string) =>
    Effect.suspend(() => {
      const nowMs = clock.currentTimeMillisUnsafe();
      if (!session.armed || nowMs - session.lastFrameAt < FRAME_MIN_INTERVAL_MS) return Effect.void;
      session.lastFrameAt = nowMs;
      return capture(binary, session.threadId, undefined, FRAME_LONG_EDGE, 55).pipe(
        Effect.flatMap((shot) =>
          Effect.suspend(() => {
            if (!session.armed) return Effect.void;
            session.frame = shot.bytes;
            session.frameSeq += 1;
            return publish;
          }),
        ),
        Effect.ignore,
      );
    }).pipe(Effect.forkIn(scope), Effect.asVoid);

  const ensureReady = Effect.fn("ComputerUse.ensureReady")(function* () {
    const current = yield* status;
    if (!current.enabled)
      return {
        binary: undefined,
        refusal: "Computer use is turned off in Settings > Labs.",
      } as const;
    if (current.availability === "unsupported")
      return {
        binary: undefined,
        refusal: "Computer use is only available on macOS for now.",
      } as const;
    const binary = yield* resolveBinary;
    if (binary === undefined || current.availability === "unavailable")
      return {
        binary: undefined,
        refusal: "The computer-use runtime is missing or cannot start. Reinstall Agent-Native.",
      } as const;
    return { binary, refusal: undefined } as const;
  });

  const missingPermissions = (current: ComputerUseStatus) =>
    [
      current.permissions.accessibility === "granted" ? undefined : "Accessibility",
      current.permissions.screenRecording === "granted" ? undefined : "Screen Recording",
    ].filter((name): name is string => name !== undefined);

  /** The gate every step passes: ready, armed, and any per-step answer. Returns a result when it did not pass. */
  const gate = Effect.fn("ComputerUse.gate")(function* (
    session: SessionInternal,
    needsArm: boolean,
    confirm: { readonly key: string; readonly summary: string } | undefined,
  ) {
    if (needsArm) {
      const current = yield* status;
      const missing = missingPermissions(current);
      if (missing.length > 0)
        return {
          status: "needs_user",
          output: `Computer use needs ${missing.join(" and ")} permission on this Mac. Ask the user to open Agent-Native Settings > Labs > Computer use and grant it, then call computer_status.`,
          truncated: false,
        } satisfies ComputerUseRunResult;
      if (!session.armed) {
        const answer = yield* askUser(session, "arm", "Use this Mac's apps in this thread", null);
        if (answer === "waiting")
          return {
            status: "needs_user",
            output:
              "Waiting for the user to allow computer use in this thread. They have been asked; call this again to keep waiting.",
            truncated: false,
          } satisfies ComputerUseRunResult;
        if (answer === "denied")
          return {
            status: "denied",
            output:
              "The user did not allow computer use in this thread. Do not try again unless they ask.",
            truncated: false,
          } satisfies ComputerUseRunResult;
      }
    }
    if (confirm !== undefined && !session.grants.has(confirm.key)) {
      const answer = yield* askUser(session, "action", confirm.summary, confirm.key);
      if (answer === "waiting")
        return {
          status: "needs_user",
          output: `Waiting for the user to approve: ${confirm.summary}. They have been asked; call this exact command again to keep waiting.`,
          truncated: false,
        } satisfies ComputerUseRunResult;
      if (answer === "denied")
        return {
          status: "denied",
          output: `The user declined: ${confirm.summary}. Do not retry it; ask what they want instead.`,
          truncated: false,
        } satisfies ComputerUseRunResult;
    }
    return undefined;
  });

  const run: ComputerUse["Service"]["run"] = Effect.fn("ComputerUse.run")(
    function* (threadId, args) {
      const session = sessionFor(threadId);
      const ready = yield* ensureReady();
      if (ready.binary === undefined)
        return { status: "failed", output: ready.refusal, truncated: false };
      const verdict = classifyComputerUseCommand({
        args,
        refs: session.refs,
        currentApp: session.app,
      });
      if (verdict.action === "deny")
        return { status: "denied", output: verdict.reason, truncated: false };
      const refused = yield* gate(session, verdict.needsArm, verdict.confirm);
      if (refused !== undefined) return refused;
      if (session.stopped)
        return { status: "stopped", output: "The user stopped computer use.", truncated: false };

      const binary = ready.binary;
      const work = execute(binary, args, threadId).pipe(
        Effect.map((out): ComputerUseRunResult => {
          const envelope = parseJson(out.stdout);
          if (envelope !== undefined) {
            collectRefs(envelope, session.refs);
            const data = (envelope as { data?: { app?: unknown } }).data;
            if (typeof data?.app === "string") session.app = data.app;
          }
          const ok = (envelope as { ok?: unknown } | undefined)?.ok === true;
          return {
            status: out.timedOut ? "failed" : ok ? "ok" : "failed",
            output: out.timedOut
              ? "agent-desktop timed out. The app may be busy; check it and retry only if the step is safe to repeat."
              : out.stdout.trim() === ""
                ? out.stderr.slice(0, 2000)
                : out.stdout,
            truncated: out.stdoutTruncated,
          };
        }),
        Effect.catch((cause) =>
          Effect.succeed<ComputerUseRunResult>({
            status: "failed",
            output: `agent-desktop could not run (${(cause as { _tag?: string })._tag ?? "error"}).`,
            truncated: false,
          }),
        ),
      );
      const fiber = yield* Effect.forkIn(work, scope);
      session.running = fiber;
      yield* publish;
      const exit = yield* Fiber.await(fiber);
      if (session.running === fiber) session.running = null;
      if (verdict.mutates || verdict.needsArm) {
        session.actionCount += 1;
        session.lastActionAt = clock.currentTimeMillisUnsafe();
        session.lastAction = verdict.label;
        if (verdict.app !== null) session.app = verdict.app;
      }
      yield* publish;
      yield* markIdleLater(session);
      if (exit._tag === "Failure")
        return { status: "stopped", output: "The user stopped computer use.", truncated: false };
      if (verdict.needsArm) yield* refreshFrame(session, binary);
      return exit.value;
    },
  );

  const screenshot: ComputerUse["Service"]["screenshot"] = Effect.fn("ComputerUse.screenshot")(
    function* (threadId, input) {
      const session = sessionFor(threadId);
      const ready = yield* ensureReady();
      if (ready.binary === undefined)
        return { status: "failed", output: ready.refusal, truncated: false } as const;
      const verdict = classifyComputerUseCommand({
        args: input.app === undefined ? ["screenshot"] : ["screenshot", "--app", input.app],
        refs: session.refs,
        currentApp: session.app,
      });
      if (verdict.action === "deny")
        return { status: "denied", output: verdict.reason, truncated: false } as const;
      const refused = yield* gate(session, true, undefined);
      if (refused !== undefined) return refused;
      const shot = yield* capture(ready.binary, threadId, input.app, AGENT_SHOT_LONG_EDGE, 70).pipe(
        Effect.catch((error) =>
          Effect.succeed<ComputerUseRunResult>({
            status: "failed",
            output: error.message,
            truncated: false,
          }),
        ),
      );
      if ("status" in shot) return shot;
      session.actionCount += 1;
      session.lastActionAt = clock.currentTimeMillisUnsafe();
      session.lastAction = verdict.label;
      yield* publish;
      yield* markIdleLater(session);
      yield* refreshFrame(session, ready.binary);
      return {
        mimeType: "image/jpeg",
        data: shot.bytes,
        width: shot.width,
        height: shot.height,
      } as const;
    },
  );

  return ComputerUse.of({
    status,
    state: snapshotState,
    subscribe: PubSub.subscribe(statePubSub),
    arm,
    stop,
    release,
    respond,
    run,
    screenshot,
    frame: Effect.fn("ComputerUse.frame")((threadId: ThreadId) => {
      const frame = sessions.get(threadId)?.frame;
      return Effect.succeed(
        frame === null || frame === undefined ? Option.none() : Option.some(frame),
      );
    }),
    frameSeq: Effect.fn("ComputerUse.frameSeq")((threadId: ThreadId) =>
      Effect.succeed(sessions.get(threadId)?.frameSeq ?? 0),
    ),
  });
});

export const layer = Layer.effect(ComputerUse, make);

export const stateStream = (service: ComputerUse["Service"]): Stream.Stream<ComputerUseState> =>
  Stream.unwrap(
    Effect.gen(function* () {
      // Subscribe before reading so no change is lost.
      const subscription = yield* service.subscribe;
      const initial = yield* service.state;
      return Stream.concat(Stream.make(initial), Stream.fromSubscription(subscription));
    }),
  ).pipe(Stream.scoped);
