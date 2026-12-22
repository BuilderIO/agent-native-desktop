import {
  AuthStandardClientScopes,
  DesktopHandoffError,
  type AuthEnvironmentScope,
  type DesktopHandoffApprovalChallenge,
  type DesktopHandoffCancelInput,
  type DesktopHandoffCancelResult,
  type DesktopHandoffModRequestState,
  type DesktopHandoffPrepareApprovalInput,
  type DesktopHandoffRequestInput,
  type DesktopHandoffReviewInput,
  type DesktopHandoffReviewSummary,
  type DesktopHandoffSnapshot,
  type DesktopHandoffStatusReport,
  type DesktopHandoffVerifiedApproval,
  type DesktopTelemetryEditPhoneApp,
  type DesktopTelemetryQueryHandoffStatus,
  type EditPhoneApp,
  type OpenPhoneApp,
  type PhoneAppChat,
  type PhoneAppLaunch,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";

import { phoneChannel } from "./phoneChannel.ts";
import * as ServerConfig from "../config.ts";
import * as DesktopTelemetryReceiver from "../resourceTelemetry/DesktopTelemetryReceiver.ts";

const HANDOFF_QUERY_TIMEOUT = Duration.seconds(15);
const HANDOFF_ACK_TIMEOUT = Duration.seconds(15);
const APPROVAL_TTL_MS = 5 * 60_000;
const MAX_PENDING_APPROVALS = 64;

export interface DesktopHandoffCallerSession {
  readonly sessionId: string;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  readonly expiresAtMs?: number | undefined;
  /** Live verification against EnvironmentAuth; returns current scopes or null if revoked/expired. */
  readonly verifyActive?: () => Effect.Effect<ReadonlyArray<AuthEnvironmentScope> | null>;
  /** Completes when the session is revoked or invalidated, so queued desktop approvals can be cancelled. */
  readonly watchInvalidation?: () => Effect.Effect<void>;
}

interface PendingPhoneApproval {
  readonly kind: "mod_apply" | "mod_undo" | "setup";
  readonly sessionId: string;
  readonly appId: string;
  readonly requestId?: string;
  readonly modId?: string;
  readonly modVersion?: string;
  readonly baseVersion: string;
  readonly planDigest?: string;
  readonly expiresAt: number;
}

function hasFullPhoneApprovalAccess(scopes: ReadonlyArray<AuthEnvironmentScope>): boolean {
  return AuthStandardClientScopes.every((scope) => scopes.includes(scope));
}

export class DesktopHandoffService extends Context.Service<
  DesktopHandoffService,
  {
    readonly available: boolean;
    readonly editApp: (
      input: EditPhoneApp,
      caller?: DesktopHandoffCallerSession,
    ) => Effect.Effect<PhoneAppChat, DesktopHandoffError>;
    readonly openApp: (
      input: OpenPhoneApp,
      sessionId: string,
    ) => Effect.Effect<PhoneAppLaunch, DesktopHandoffError>;
    readonly getStatus: Effect.Effect<DesktopHandoffSnapshot, DesktopHandoffError>;
    readonly subscribe: Stream.Stream<DesktopHandoffSnapshot, DesktopHandoffError>;
    readonly getReview: (
      input: DesktopHandoffReviewInput,
    ) => Effect.Effect<DesktopHandoffReviewSummary, DesktopHandoffError>;
    readonly prepareApproval: (
      input: DesktopHandoffPrepareApprovalInput,
      caller: DesktopHandoffCallerSession,
    ) => Effect.Effect<DesktopHandoffApprovalChallenge, DesktopHandoffError>;
    readonly request: (
      input: DesktopHandoffRequestInput,
      caller?: DesktopHandoffCallerSession,
    ) => Effect.Effect<DesktopHandoffModRequestState, DesktopHandoffError>;
    readonly cancel: (
      input: DesktopHandoffCancelInput,
    ) => Effect.Effect<DesktopHandoffCancelResult, DesktopHandoffError>;
    readonly revokeSession: (sessionId: string) => Effect.Effect<void>;
  }
>()("t3/desktopHandoff/DesktopHandoffService") {}

function requestFromSnapshot(
  snapshot: DesktopHandoffSnapshot,
  requestId: string,
): DesktopHandoffModRequestState | undefined {
  if (snapshot.activeRequest?.requestId === requestId) return snapshot.activeRequest;
  if (snapshot.lastRequest?.requestId === requestId) return snapshot.lastRequest;
  if (snapshot.activeModRequest?.requestId === requestId) return snapshot.activeModRequest;
  if (snapshot.lastModRequest?.requestId === requestId) return snapshot.lastModRequest;
  return undefined;
}

export const make = Effect.fn("desktopHandoff.make")(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const hostPlatform = yield* HostProcess.Platform;
  const random = yield* SecureRandom.SecureRandom;
  const receiver = yield* DesktopTelemetryReceiver.DesktopTelemetryReceiver;
  const pendingApprovalsRef = yield* Ref.make<ReadonlyMap<string, PendingPhoneApproval>>(new Map());

  const available =
    config.mode === "desktop" &&
    hostPlatform === "darwin" &&
    config.desktopHandoff === true &&
    config.desktopTelemetryControlFd !== undefined;

  const requireAvailable = available
    ? Effect.void
    : Effect.fail(
        new DesktopHandoffError({
          reason: "unavailable",
          detail: "Paired Mac handoff is not enabled on this host.",
        }),
      );

  const nextId = random.uuidV4().pipe(
    Effect.tapError((cause) => Effect.logDebug("DesktopHandoffService.nextId failed", { cause })),
    Effect.mapError(
      () =>
        new DesktopHandoffError({
          reason: "failed",
          detail: "Could not allocate a desktop handoff request identifier.",
        }),
    ),
  );

  /** Resolves live scopes from EnvironmentAuth; fails closed if the session is expired or revoked. */
  const resolveLiveScopes = Effect.fn("DesktopHandoffService.resolveLiveScopes")(function* (
    caller: DesktopHandoffCallerSession,
  ) {
    const now = yield* Clock.currentTimeMillis;
    if (caller.expiresAtMs !== undefined && now >= caller.expiresAtMs) {
      return yield* new DesktopHandoffError({
        reason: "approval_expired",
        detail: "This session expired. Reconnect before confirming changes.",
      });
    }
    if (!caller.verifyActive) return caller.scopes;
    const liveScopes = yield* caller.verifyActive();
    if (liveScopes === null) {
      return yield* new DesktopHandoffError({
        reason: "approval_invalid",
        detail: "This session is no longer active. Reconnect before confirming changes.",
      });
    }
    return liveScopes;
  });

  const issueApproval = Effect.fn("DesktopHandoffService.issueApproval")(function* (
    entry: Omit<PendingPhoneApproval, "expiresAt">,
  ) {
    const [approvalId, now] = yield* Effect.all([nextId, Clock.currentTimeMillis]);
    const expiresAt = now + APPROVAL_TTL_MS;
    yield* Ref.update(pendingApprovalsRef, (current) => {
      const next = new Map<string, PendingPhoneApproval>();
      for (const [id, item] of current) {
        if (item.expiresAt > now) next.set(id, item);
      }
      while (next.size >= MAX_PENDING_APPROVALS) {
        const oldest = next.keys().next().value;
        if (!oldest) break;
        next.delete(oldest);
      }
      next.set(approvalId, { ...entry, expiresAt });
      return next;
    });
    return { approvalId, expiresAt };
  });

  const revokeSession: DesktopHandoffService["Service"]["revokeSession"] = Effect.fn(
    "DesktopHandoffService.revokeSession",
  )(function* (sessionId) {
    yield* Ref.update(pendingApprovalsRef, (current) => {
      let changed = false;
      const next = new Map(current);
      for (const [id, entry] of current) {
        if (entry.sessionId === sessionId) {
          next.delete(id);
          changed = true;
        }
      }
      return changed ? next : current;
    });
    if (available) {
      yield* receiver.cancelDesktopHandoff(`revoke:${sessionId}`, sessionId).pipe(Effect.ignore);
    }
  });

  const consumeApproval = Effect.fn("DesktopHandoffService.consumeApproval")(function* (
    approvalId: string,
    caller: DesktopHandoffCallerSession | undefined,
    expected: {
      readonly kind: PendingPhoneApproval["kind"];
      readonly appId: string;
      readonly baseVersion: string;
      readonly requestId?: string;
      readonly modId?: string;
      readonly modVersion?: string;
    },
  ) {
    // Always consume atomically first so a replay or concurrent race can never succeed twice.
    const taken = yield* Ref.modify(pendingApprovalsRef, (current) => {
      const found = current.get(approvalId);
      if (!found) return [undefined, current] as const;
      const next = new Map(current);
      next.delete(approvalId);
      return [found, next] as const;
    });
    if (!taken) {
      return yield* new DesktopHandoffError({
        reason: "approval_invalid",
        detail: "This confirmation was already used or is invalid. Review and confirm again.",
      });
    }
    if (!caller) {
      return yield* new DesktopHandoffError({
        reason: "approval_invalid",
        detail: "Missing caller session for confirmation.",
      });
    }
    const now = yield* Clock.currentTimeMillis;
    if (now > taken.expiresAt) {
      return yield* new DesktopHandoffError({
        reason: "approval_expired",
        detail: "This confirmation expired. Review and confirm again.",
      });
    }
    if (taken.sessionId !== caller.sessionId) {
      return yield* new DesktopHandoffError({
        reason: "approval_invalid",
        detail: "This confirmation belongs to a different session.",
      });
    }
    const liveScopes = yield* resolveLiveScopes(caller);
    if (!hasFullPhoneApprovalAccess(liveScopes)) {
      return yield* new DesktopHandoffError({
        reason: "insufficient_scope",
        detail: "This device does not have full access to confirm changes from the phone.",
      });
    }
    if (
      taken.kind !== expected.kind ||
      taken.appId !== expected.appId ||
      taken.baseVersion !== expected.baseVersion ||
      (taken.requestId !== undefined && taken.requestId !== expected.requestId) ||
      (expected.modId !== undefined && taken.modId !== expected.modId) ||
      (expected.modVersion !== undefined && taken.modVersion !== expected.modVersion)
    ) {
      return yield* new DesktopHandoffError({
        reason: "approval_mismatch",
        detail: "The app or mod changed since you confirmed. Review and try again.",
      });
    }
    if (caller.watchInvalidation) {
      const remainingMs = Math.max(1, taken.expiresAt - now);
      const watch = caller.watchInvalidation();
      yield* Effect.forkDetach(
        watch.pipe(
          Effect.andThen(revokeSession(caller.sessionId)),
          Effect.timeoutOption(Duration.millis(remainingMs)),
          Effect.ignore,
        ),
      );
    }
    return taken;
  });

  const queryStatus = Effect.fn("DesktopHandoffService.queryStatus")(function* (
    open?: DesktopTelemetryQueryHandoffStatus["open"],
    edit?: DesktopTelemetryEditPhoneApp,
  ) {
    yield* requireAvailable;
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const queryId = yield* nextId;
        const { changes } = yield* receiver.desktopHandoffStatus;
        yield* receiver.queryDesktopHandoffStatus(queryId, open, edit).pipe(
          Effect.tapError((cause) =>
            Effect.logDebug("DesktopHandoffService.queryStatus failed", { cause }),
          ),
          Effect.mapError(
            () =>
              new DesktopHandoffError({
                reason: "unavailable",
                detail: "Could not reach the Agent Native desktop app on this Mac.",
              }),
          ),
        );
        const reply = yield* changes.pipe(
          Stream.filter((report: DesktopHandoffStatusReport) => report.queryId === queryId),
          Stream.runHead,
        );
        if (Option.isNone(reply)) {
          return yield* new DesktopHandoffError({
            reason: "unavailable",
            detail: "The Agent Native desktop app stopped reporting handoff status.",
          });
        }
        return reply.value;
      }),
    ).pipe(
      Effect.timeout(open || edit ? Duration.seconds(60) : HANDOFF_QUERY_TIMEOUT),
      Effect.catchTags({
        TimeoutError: () =>
          Effect.fail(
            new DesktopHandoffError({
              reason: "timeout",
              detail: "The Agent Native desktop app did not report handoff status in time.",
            }),
          ),
      }),
    );
  });
  const getStatus = queryStatus().pipe(Effect.map((report) => report.snapshot));
  const openApp = Effect.fn("DesktopHandoffService.openApp")(function* (
    input: OpenPhoneApp,
    sessionId: string,
  ) {
    const launchId = yield* nextId;
    const report = yield* queryStatus({ ...input, channel: phoneChannel(sessionId, launchId) });
    if (!report.opened) return yield* new DesktopHandoffError({ reason: "unavailable" });
    return { launchId };
  });

  const subscribe: DesktopHandoffService["Service"]["subscribe"] = Stream.unwrap(
    Effect.gen(function* () {
      yield* requireAvailable;
      return Stream.unwrap(
        Effect.gen(function* () {
          const { latest, changes } = yield* receiver.desktopHandoffStatus;
          const queryId = yield* nextId;
          yield* receiver.queryDesktopHandoffStatus(queryId).pipe(Effect.ignore);
          const initial = Option.match(latest, {
            onNone: () => Stream.empty,
            onSome: (report) => Stream.make(report.snapshot),
          });
          return Stream.concat(initial, changes.pipe(Stream.map((report) => report.snapshot)));
        }),
      );
    }),
  );

  const getReview: DesktopHandoffService["Service"]["getReview"] = Effect.fn(
    "DesktopHandoffService.getReview",
  )(function* (input) {
    yield* requireAvailable;
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const queryId = yield* nextId;
        const reviews = yield* receiver.desktopHandoffReviews;
        yield* receiver
          .queryDesktopHandoffReview({
            queryId,
            targetKind: input.targetKind,
            targetId: input.targetId,
          })
          .pipe(
            Effect.tapError((cause) =>
              Effect.logDebug("DesktopHandoffService.request failed", { cause }),
            ),
            Effect.mapError(
              () =>
                new DesktopHandoffError({
                  reason: "unavailable",
                  detail: "Could not reach the Agent Native desktop app on this Mac.",
                }),
            ),
          );
        const reply = yield* reviews.pipe(
          Stream.filter((report) => report.queryId === queryId),
          Stream.runHead,
        );
        if (Option.isNone(reply)) {
          return yield* new DesktopHandoffError({
            reason: "unavailable",
            detail: "The Agent Native desktop app stopped responding before returning the review.",
          });
        }
        if (reply.value.review !== undefined) return reply.value.review;
        return yield* new DesktopHandoffError({
          reason: reply.value.errorReason ?? "failed",
          ...(reply.value.errorMessage ? { detail: reply.value.errorMessage } : {}),
        });
      }),
    ).pipe(
      Effect.timeout(HANDOFF_QUERY_TIMEOUT),
      Effect.catchTags({
        TimeoutError: () =>
          Effect.fail(
            new DesktopHandoffError({
              reason: "timeout",
              detail: "The Agent Native desktop app did not return the review in time.",
            }),
          ),
      }),
    );
  });

  const prepareApproval: DesktopHandoffService["Service"]["prepareApproval"] = Effect.fn(
    "DesktopHandoffService.prepareApproval",
  )(function* (input, caller) {
    yield* requireAvailable;
    const liveScopes = yield* resolveLiveScopes(caller);
    const hasFullAccess = hasFullPhoneApprovalAccess(liveScopes);
    const snapshot = yield* getStatus;
    const mod = snapshot.reviewedMods?.find(
      (entry) => entry.appId === input.appId && entry.id === input.modId,
    );
    if (!mod) {
      return yield* new DesktopHandoffError({
        reason: "not_found",
        detail: "This mod is no longer available on your Mac.",
      });
    }
    if (mod.baseVersion !== input.baseVersion) {
      return yield* new DesktopHandoffError({
        reason: "version_changed",
        detail: "A newer version of this app was saved on your Mac. Reopen and try again.",
      });
    }
    if (mod.disabledReason) {
      return yield* new DesktopHandoffError({
        reason: "unsupported",
        detail: mod.disabledReason,
      });
    }
    if (input.kind === "mod_apply" && mod.installed) {
      return yield* new DesktopHandoffError({
        reason: "unsupported",
        detail: `${mod.name} is already applied.`,
      });
    }
    if (input.kind === "mod_undo" && (!mod.installed || !mod.canUndo)) {
      return yield* new DesktopHandoffError({
        reason: "unsupported",
        detail: `${mod.name} cannot be undone from here.`,
      });
    }
    if (!mod.description.trim()) {
      return yield* new DesktopHandoffError({
        reason: "unsupported",
        detail:
          "This mod is missing a description of what it changes and cannot be confirmed here.",
      });
    }
    const canApproveOnPhone = hasFullAccess && !mod.widensPermissions;
    const macApprovalReason = !hasFullAccess
      ? "This phone has limited access. Confirm on your Mac to continue."
      : mod.widensPermissions
        ? "This mod asks for additional permissions. Confirm on your Mac to continue."
        : undefined;
    const issued = canApproveOnPhone
      ? yield* issueApproval({
          kind: input.kind,
          sessionId: caller.sessionId,
          appId: mod.appId,
          modId: mod.id,
          modVersion: mod.modVersion,
          baseVersion: mod.baseVersion,
        })
      : undefined;
    return {
      kind: input.kind,
      appId: mod.appId,
      appName: mod.appName,
      modId: mod.id,
      modName: mod.name,
      description: mod.description,
      baseVersion: mod.baseVersion,
      modVersion: mod.modVersion,
      widensPermissions: mod.widensPermissions,
      ...(mod.permissionsSummary ? { permissionsSummary: mod.permissionsSummary } : {}),
      canApproveOnPhone,
      ...(macApprovalReason ? { macApprovalReason } : {}),
      ...(issued ? { approvalId: issued.approvalId, expiresAt: issued.expiresAt } : {}),
      ...(mod.setupGB !== undefined ? { setupGB: mod.setupGB } : {}),
    } satisfies DesktopHandoffApprovalChallenge;
  });

  const request: DesktopHandoffService["Service"]["request"] = Effect.fn(
    "DesktopHandoffService.request",
  )(function* (input, caller) {
    yield* requireAvailable;
    if (
      input.action === "setup" &&
      input.targetKind !== "editor_source" &&
      input.targetKind !== "t3_mod"
    ) {
      return yield* new DesktopHandoffError({
        reason: "unsupported",
        detail: "Setup confirmation is only supported for source-editable apps.",
      });
    }
    let phoneApproved: DesktopHandoffVerifiedApproval | undefined;
    if (input.approvalId !== undefined) {
      if (
        input.targetKind !== "reviewed_mod" ||
        (input.action !== "install" && input.action !== "rollback") ||
        !input.appId ||
        !input.baseVersion ||
        !input.modVersion
      ) {
        return yield* new DesktopHandoffError({
          reason: "approval_invalid",
          detail: "Phone confirmation is only supported for reviewed mods with an exact target.",
        });
      }
      const verified = yield* consumeApproval(input.approvalId, caller, {
        kind: input.action === "rollback" ? "mod_undo" : "mod_apply",
        appId: input.appId,
        modId: input.targetId,
        modVersion: input.modVersion,
        baseVersion: input.baseVersion,
      });
      phoneApproved = {
        approvalId: input.approvalId,
        sessionId: verified.sessionId,
        appId: verified.appId,
        modId: verified.modId!,
        modVersion: verified.modVersion!,
        baseVersion: verified.baseVersion,
        expiresAt: verified.expiresAt,
      };
    }
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const requestId = yield* nextId;
        const { changes } = yield* receiver.desktopHandoffStatus;
        yield* receiver
          .requestDesktopHandoff({
            requestId,
            targetKind: input.targetKind,
            targetId: input.targetId,
            action: input.action,
            ...(input.expectedReviewDigest !== undefined
              ? { expectedReviewDigest: input.expectedReviewDigest }
              : {}),
            ...(input.appId !== undefined ? { appId: input.appId } : {}),
            ...(input.baseVersion !== undefined ? { baseVersion: input.baseVersion } : {}),
            ...(input.modVersion !== undefined ? { modVersion: input.modVersion } : {}),
            ...(phoneApproved !== undefined ? { phoneApproved } : {}),
          })
          .pipe(
            Effect.tapError((cause) =>
              Effect.logDebug("DesktopHandoffService.request failed", { cause }),
            ),
            Effect.mapError(
              () =>
                new DesktopHandoffError({
                  reason: "unavailable",
                  detail: "Could not reach the Agent Native desktop app on this Mac.",
                }),
            ),
          );
        const acknowledged = yield* changes.pipe(
          Stream.filterMap((report) => {
            const match = requestFromSnapshot(report.snapshot, requestId);
            return match === undefined ? Result.failVoid : Result.succeed(match);
          }),
          Stream.runHead,
        );
        if (Option.isNone(acknowledged)) {
          return yield* new DesktopHandoffError({
            reason: "unavailable",
            detail: "The Agent Native desktop app stopped reporting this request.",
          });
        }
        return acknowledged.value;
      }),
    ).pipe(
      Effect.timeout(HANDOFF_ACK_TIMEOUT),
      Effect.catchTags({
        TimeoutError: () =>
          Effect.fail(
            new DesktopHandoffError({
              reason: "timeout",
              detail: "The Agent Native desktop app did not acknowledge the request in time.",
            }),
          ),
      }),
    );
  });

  const cancel: DesktopHandoffService["Service"]["cancel"] = Effect.fn(
    "DesktopHandoffService.cancel",
  )(function* (input) {
    yield* requireAvailable;
    yield* receiver.cancelDesktopHandoff(input.requestId).pipe(
      Effect.tapError((cause) => Effect.logDebug("DesktopHandoffService.cancel failed", { cause })),
      Effect.mapError(
        () =>
          new DesktopHandoffError({
            reason: "unavailable",
            detail: "Could not reach the Agent Native desktop app on this Mac.",
          }),
      ),
    );
    return { cancelled: true };
  });

  const editApp: DesktopHandoffService["Service"]["editApp"] = Effect.fn(
    "DesktopHandoffService.editApp",
  )(function* (input, caller) {
    let approvedSetup: DesktopTelemetryEditPhoneApp["approvedSetup"];
    let canApproveOnPhone = false;
    if (input.approvalId !== undefined) {
      const verified = yield* consumeApproval(input.approvalId, caller, {
        kind: "setup",
        appId: input.id,
        baseVersion: input.version,
        ...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
      });
      if (!verified.planDigest) {
        return yield* new DesktopHandoffError({ reason: "approval_invalid" });
      }
      approvedSetup = {
        token: input.approvalId,
        sessionId: verified.sessionId,
        requestId: input.requestId ?? input.approvalId,
        appId: verified.appId,
        baseVersion: verified.baseVersion,
        planDigest: verified.planDigest,
        expiresAt: verified.expiresAt,
      };
      canApproveOnPhone = true;
    } else if (caller) {
      const liveScopes = yield* resolveLiveScopes(caller);
      canApproveOnPhone = hasFullPhoneApprovalAccess(liveScopes);
    }
    const { approvalId: _stripClientApprovalId, ...cleanInput } = input;
    const telemetryEdit: DesktopTelemetryEditPhoneApp = {
      ...cleanInput,
      ...(approvedSetup ? { approvedSetup } : {}),
      ...(canApproveOnPhone ? { canApproveOnPhone: true } : {}),
    };
    const report = yield* queryStatus(undefined, telemetryEdit);
    if (report.editError) {
      return yield* new DesktopHandoffError({
        reason: report.editError.reason,
        ...(report.editError.detail ? { detail: report.editError.detail } : {}),
      });
    }
    if (report.chat?.setupPlan) {
      const plan = report.chat.setupPlan;
      // Older phones require threadId on PhoneAppChat; return a legacy-decodable error instead.
      if (input.supportsSetupPlan !== true) {
        return yield* new DesktopHandoffError({
          reason: "unavailable",
          detail: `Open ${plan.appName} on your Mac to finish one-time setup first.`,
        });
      }
      if (canApproveOnPhone && caller && !plan.requiresMacApproval) {
        const issued = yield* issueApproval({
          kind: "setup",
          sessionId: caller.sessionId,
          appId: plan.appId,
          ...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
          baseVersion: plan.baseVersion,
          planDigest: plan.planDigest,
        });
        return {
          setupPlan: {
            ...plan,
            approvalId: issued.approvalId,
            requiresMacApproval: false,
          },
        };
      }
      return {
        setupPlan: {
          ...plan,
          requiresMacApproval: true,
        },
      };
    }
    if (!report.chat?.threadId) {
      return yield* new DesktopHandoffError({ reason: "unavailable" });
    }
    return report.chat;
  });

  return DesktopHandoffService.of({
    available,
    editApp,
    openApp,
    getStatus,
    subscribe,
    getReview,
    prepareApproval,
    request,
    cancel,
    revokeSession,
  });
});

export const layer = Layer.effect(DesktopHandoffService, make());

const unavailableFailure = Effect.fail(new DesktopHandoffError({ reason: "unavailable" }));

export const layerUnavailable = Layer.succeed(
  DesktopHandoffService,
  DesktopHandoffService.of({
    available: false,
    editApp: Effect.fn("DesktopHandoffService.editApp")(function* () {
      return yield* unavailableFailure;
    }),
    openApp: Effect.fn("DesktopHandoffService.openApp")(function* () {
      return yield* unavailableFailure;
    }),
    getStatus: unavailableFailure,
    subscribe: Stream.fail(new DesktopHandoffError({ reason: "unavailable" })),
    getReview: Effect.fn("DesktopHandoffService.getReview")(function* () {
      return yield* unavailableFailure;
    }),
    prepareApproval: Effect.fn("DesktopHandoffService.prepareApproval")(function* () {
      return yield* unavailableFailure;
    }),
    request: Effect.fn("DesktopHandoffService.request")(function* () {
      return yield* unavailableFailure;
    }),
    cancel: Effect.fn("DesktopHandoffService.cancel")(function* () {
      return yield* unavailableFailure;
    }),
    revokeSession: Effect.fn("DesktopHandoffService.revokeSession")(function* () {
      yield* Effect.void;
    }),
  }),
);
