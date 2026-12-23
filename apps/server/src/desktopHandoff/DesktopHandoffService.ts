import {
  DesktopHandoffError,
  type OpenPhoneApp,
  type ClosePhoneApp,
  type EditPhoneApp,
  type PhoneRequestInput,
  type PhoneRequest,
  type PhoneAppChat,
  type PhoneAppLaunch,
  type DesktopTelemetryQueryHandoffStatus,
  type DesktopHandoffCancelInput,
  type DesktopHandoffCancelResult,
  type DesktopHandoffRequestInput,
  type DesktopHandoffRequestState,
  type DesktopHandoffReviewInput,
  type DesktopHandoffReviewSummary,
  type DesktopHandoffSnapshot,
  type DesktopHandoffStatusReport,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";

import { phoneChannel } from "./phoneChannel.ts";
import * as ServerConfig from "../config.ts";
import * as DesktopTelemetryReceiver from "../resourceTelemetry/DesktopTelemetryReceiver.ts";

const HANDOFF_QUERY_TIMEOUT = Duration.seconds(15);
const HANDOFF_ACK_TIMEOUT = Duration.seconds(15);

export class DesktopHandoffService extends Context.Service<
  DesktopHandoffService,
  {
    readonly available: boolean;
    readonly phoneRequest: (
      input: PhoneRequestInput,
      sessionId: string,
    ) => Effect.Effect<PhoneRequest, DesktopHandoffError>;
    readonly serveAccess: (
      check: (session: string) => Effect.Effect<boolean>,
      removed: Stream.Stream<string>,
    ) => Effect.Effect<void>;
    readonly editApp: (
      input: EditPhoneApp,
      sessionId: string,
    ) => Effect.Effect<PhoneAppChat, DesktopHandoffError>;
    readonly openApp: (
      input: OpenPhoneApp,
      sessionId: string,
    ) => Effect.Effect<PhoneAppLaunch, DesktopHandoffError>;
    readonly closeApp: (
      input: ClosePhoneApp,
      sessionId: string,
    ) => Effect.Effect<{}, DesktopHandoffError>;
    readonly getStatus: Effect.Effect<DesktopHandoffSnapshot, DesktopHandoffError>;
    readonly subscribe: (
      sessionId: string,
    ) => Stream.Stream<DesktopHandoffSnapshot, DesktopHandoffError>;
    readonly getReview: (
      input: DesktopHandoffReviewInput,
    ) => Effect.Effect<DesktopHandoffReviewSummary, DesktopHandoffError>;
    readonly request: (
      input: DesktopHandoffRequestInput,
    ) => Effect.Effect<DesktopHandoffRequestState, DesktopHandoffError>;
    readonly cancel: (
      input: DesktopHandoffCancelInput,
    ) => Effect.Effect<DesktopHandoffCancelResult, DesktopHandoffError>;
  }
>()("t3/desktopHandoff/DesktopHandoffService") {}

function requestFromSnapshot(
  snapshot: DesktopHandoffSnapshot,
  requestId: string,
): DesktopHandoffRequestState | undefined {
  if (snapshot.activeRequest?.requestId === requestId) return snapshot.activeRequest;
  if (snapshot.lastRequest?.requestId === requestId) return snapshot.lastRequest;
  return undefined;
}

export const make = Effect.fn("desktopHandoff.make")(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const hostPlatform = yield* HostProcess.Platform;
  const random = yield* SecureRandom.SecureRandom;
  const receiver = yield* DesktopTelemetryReceiver.DesktopTelemetryReceiver;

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

  const queryStatus = Effect.fn("DesktopHandoffService.queryStatus")(function* (
    open?: DesktopTelemetryQueryHandoffStatus["open"],
    edit?: DesktopTelemetryQueryHandoffStatus["edit"],
    close?: DesktopTelemetryQueryHandoffStatus["close"],
  ) {
    yield* requireAvailable;
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const queryId = yield* nextId;
        const { changes } = yield* receiver.desktopHandoffStatus;
        yield* receiver.queryDesktopHandoffStatus(queryId, open, edit, close).pipe(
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
    return { launchId, closable: true };
  });
  const closeApp = Effect.fn("DesktopHandoffService.closeApp")(function* (
    input: ClosePhoneApp,
    sessionId: string,
  ) {
    // The channel is bound to the session, so one phone cannot end another's launch.
    const channel = phoneChannel(sessionId, input.launchId);
    yield* queryStatus(undefined, undefined, { channel });
    return {};
  });

  const subscribe: DesktopHandoffService["Service"]["subscribe"] = (sessionId) =>
    Stream.unwrap(
      Effect.gen(function* () {
        yield* requireAvailable;
        return Stream.unwrap(
          Effect.gen(function* () {
            const { latest, changes } = yield* receiver.desktopHandoffStatus;
            const queryId = yield* nextId;
            yield* receiver.queryDesktopHandoffStatus(queryId).pipe(Effect.ignore);
            const visible = (report: DesktopHandoffStatusReport) => ({
              ...report.snapshot,
              ...(report.requests && {
                phoneRequests: report.requests
                  .filter((r) => r.session === phoneChannel(sessionId, "requests"))
                  .map((r) => r.request),
              }),
            });
            return Stream.concat(
              Option.match(latest, {
                onNone: () => Stream.empty,
                onSome: (r) => Stream.make(visible(r)),
              }),
              changes.pipe(Stream.map(visible)),
            );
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

  const request: DesktopHandoffService["Service"]["request"] = Effect.fn(
    "DesktopHandoffService.request",
  )(function* (input) {
    yield* requireAvailable;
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

  const phoneRequest = Effect.fn("DesktopHandoffService.phoneRequest")(function* (
    input: PhoneRequestInput,
    sessionId: string,
  ) {
    const report = yield* queryStatus(undefined, {
      input,
      session: phoneChannel(sessionId, "requests"),
    });
    if (!report.phoneResult)
      return yield* new DesktopHandoffError({
        reason: "unavailable",
        detail: report.snapshot.phoneRequestError ?? "Open the Mac app and try again.",
      });
    return report.phoneResult;
  });
  return DesktopHandoffService.of({
    available,
    phoneRequest,
    serveAccess: Effect.fn("DesktopHandoffService.serveAccess")((check, removed) =>
      Effect.scoped(
        Effect.gen(function* () {
          const changes = yield* receiver.desktopHandoffReviews;
          const send = (
            id: string,
            control: Pick<DesktopTelemetryQueryHandoffStatus, "access" | "removed">,
          ) =>
            receiver
              .queryDesktopHandoffStatus(id, undefined, undefined, undefined, control)
              .pipe(Effect.ignore);
          yield* Effect.all(
            [
              Stream.runForEach(changes, (r) =>
                r.checkAccess && r.queryId
                  ? Effect.flatMap(check(r.checkAccess), (allowed) =>
                      send(r.queryId!, { access: { allowed } }),
                    )
                  : Effect.void,
              ),
              Stream.runForEach(removed, (id) =>
                send("removed", { removed: phoneChannel(id, "requests") }),
              ),
            ],
            { concurrency: "unbounded", discard: true },
          );
        }),
      ),
    ),
    editApp: Effect.fn("DesktopHandoffService.editApp")(function* (input, sessionId) {
      const r = yield* phoneRequest(
        { ...input, action: "edit", requestId: input.requestId ?? (yield* nextId) },
        sessionId,
      );
      if (!r.threadId || r.state === "failed" || r.state === "busy" || r.state === "needs_setup")
        return yield* new DesktopHandoffError({
          reason: r.state === "busy" ? "busy" : "failed",
          detail: r.reason ?? "Update the phone app to finish setup.",
        });
      return { threadId: r.threadId };
    }),
    openApp,
    closeApp,
    getStatus,
    subscribe,
    getReview,
    request,
    cancel,
  });
});

export const layer = Layer.effect(DesktopHandoffService, make());

const unavailableFailure = Effect.fail(new DesktopHandoffError({ reason: "unavailable" }));

export const layerUnavailable = Layer.succeed(
  DesktopHandoffService,
  DesktopHandoffService.of({
    available: false,
    serveAccess: Effect.fn("DesktopHandoffService.serveAccess")(() => Effect.void),
    phoneRequest: Effect.fn("DesktopHandoffService.phoneRequest")(() => unavailableFailure),
    editApp: Effect.fn("DesktopHandoffService.editApp")(function* () {
      return yield* unavailableFailure;
    }),
    openApp: Effect.fn("DesktopHandoffService.openApp")(function* () {
      return yield* unavailableFailure;
    }),
    closeApp: Effect.fn("DesktopHandoffService.closeApp")(function* () {
      return yield* unavailableFailure;
    }),
    getStatus: unavailableFailure,
    subscribe: () => Stream.fail(new DesktopHandoffError({ reason: "unavailable" })),
    getReview: Effect.fn("DesktopHandoffService.getReview")(function* () {
      return yield* unavailableFailure;
    }),
    request: Effect.fn("DesktopHandoffService.request")(function* () {
      return yield* unavailableFailure;
    }),
    cancel: Effect.fn("DesktopHandoffService.cancel")(function* () {
      return yield* unavailableFailure;
    }),
  }),
);
