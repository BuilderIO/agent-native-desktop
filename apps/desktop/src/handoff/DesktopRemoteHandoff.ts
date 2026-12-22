// oxlint-disable effecttsgo/node-builtin-import -- Mod digests and local Mac hostname run in the Electron main process.
import { artcraftCatalog, type ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { editorSourceById, editorSourceSpecs } from "@agent-native/shell/editorSources";
import type {
  PhoneAppChat,
  DesktopHandoffEditorItem,
  DesktopHandoffErrorReason,
  DesktopHandoffModAction,
  DesktopHandoffModRequestState,
  DesktopHandoffPackageItem,
  DesktopHandoffRequestState,
  DesktopHandoffReviewSummary,
  DesktopHandoffReviewTargetKind,
  DesktopHandoffSnapshot,
  DesktopHandoffT3ModItem,
  DesktopHandoffT3Status,
  DesktopTelemetryQueryHandoffReview,
  DesktopTelemetryRequestHandoff,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";

import * as DesktopObservability from "../app/DesktopObservability.ts";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import type { SourceMod } from "../electron/SourceModStore.ts";
import type { DesktopLauncherHandoffRuntime } from "../ipc/methods/launcherPackages.ts";
import * as DesktopTelemetryPublisher from "../telemetry/DesktopTelemetryPublisher.ts";

const { logInfo, logError } = DesktopObservability.makeComponentLogger("desktop-remote-handoff");

const MAX_REVIEW_EXCERPT_CHARS = 20_000;
const MAX_MOD_INSTRUCTIONS_CHARS = 1_000;

const packageCatalogApps: readonly (ArtcraftApp & {
  readonly web: NonNullable<ArtcraftApp["web"]>;
})[] = artcraftCatalog.filter(
  (app): app is ArtcraftApp & { readonly web: NonNullable<ArtcraftApp["web"]> } =>
    app.web !== undefined,
);

class DesktopHandoffRuntimeError extends Schema.TaggedError<DesktopHandoffRuntimeError>()(
  "DesktopHandoffRuntimeError",
  {
    detail: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return this.detail;
  }
}

function tryAsync<A>(run: () => Promise<A>): Effect.Effect<A, DesktopHandoffRuntimeError> {
  return Effect.tryPromise({
    try: run,
    catch: (cause) =>
      new DesktopHandoffRuntimeError({
        detail: formatErrorMessage(cause, "Desktop handoff operation failed."),
        cause,
      }),
  });
}

export function t3ModDigest(mod: Pick<SourceMod, "base" | "patch">): string {
  return NodeCrypto.createHash("sha256").update(mod.base).update(mod.patch).digest("hex");
}

export function patchDigest(patch: string): string {
  return NodeCrypto.createHash("sha256").update(patch).digest("hex");
}

export function summarizeUnifiedDiff(input: {
  readonly targetKind: DesktopHandoffReviewTargetKind;
  readonly targetId: string;
  readonly targetName: string;
  readonly patch: string;
}): DesktopHandoffReviewSummary {
  const files: string[] = [];
  const seen = new Set<string>();
  let additions = 0;
  let deletions = 0;
  for (const line of input.patch.split("\n")) {
    const fileMatch = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
    if (fileMatch) {
      const file = fileMatch[2]!;
      if (!seen.has(file)) {
        seen.add(file);
        files.push(file);
      }
      continue;
    }
    if (line.startsWith("+") && !line.startsWith("+++ ")) additions += 1;
    else if (line.startsWith("-") && !line.startsWith("--- ")) deletions += 1;
  }
  const truncated = input.patch.length > MAX_REVIEW_EXCERPT_CHARS;
  const diffExcerpt = truncated ? input.patch.slice(0, MAX_REVIEW_EXCERPT_CHARS) : input.patch;
  return {
    targetKind: input.targetKind,
    targetId: input.targetId,
    targetName: input.targetName,
    reviewDigest: patchDigest(input.patch),
    files,
    additions,
    deletions,
    diffExcerpt,
    truncated,
  };
}

function localHostName(): string {
  const raw = NodeOS.hostname()
    .replace(/\.local$/i, "")
    .trim();
  return raw.length > 0 ? raw : "This Mac";
}

function truncateText(text: string, maxLength: number): string {
  const normalized = text.trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

function formatErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim().length > 0
    ? error.message.trim()
    : fallback;
}

function parseSourceMods(value: unknown): readonly SourceMod[] {
  if (!Array.isArray(value)) return [];
  const result: SourceMod[] = [];
  for (const entry of value) {
    if (
      entry &&
      typeof entry === "object" &&
      (entry as Partial<SourceMod>).version === 1 &&
      (entry as Partial<SourceMod>).app === "t3" &&
      typeof (entry as Partial<SourceMod>).base === "string" &&
      typeof (entry as Partial<SourceMod>).name === "string" &&
      typeof (entry as Partial<SourceMod>).instructions === "string" &&
      typeof (entry as Partial<SourceMod>).patch === "string"
    ) {
      result.push(entry as SourceMod);
    }
  }
  return result;
}

interface ConsentPrompt {
  readonly message: string;
  readonly detail: string;
  readonly approveLabel: string;
}

interface HandoffExecutionOutcome {
  readonly stage: "completed" | "ready_for_review" | "declined" | "failed";
  readonly message?: string;
  readonly reviewDigest?: string;
}

function isLegacyRequestState(
  state: DesktopHandoffModRequestState,
): state is DesktopHandoffRequestState {
  return state.targetKind !== "reviewed_mod" && state.action !== "setup";
}

function buildConsentPrompt(input: {
  readonly action: DesktopHandoffModAction;
  readonly targetName: string;
  readonly targetKind: DesktopTelemetryRequestHandoff["targetKind"];
  readonly versionInfo?: string;
  readonly sourceUrl?: string;
  readonly summary?: string;
}): ConsentPrompt {
  const sourceLine = input.sourceUrl ? `Source: ${input.sourceUrl}` : "";
  const versionLine = input.versionInfo ? `Version: ${input.versionInfo}` : "";
  const summaryLine = input.summary ? truncateText(input.summary, 240) : "";
  const guardLine =
    "Requested from a paired mobile device. Nothing runs until you approve on this Mac.";
  const detail = [versionLine, sourceLine, summaryLine, guardLine].filter(Boolean).join("\n");

  switch (input.action) {
    case "setup":
      return {
        message: `Set up ${input.targetName} on this Mac?`,
        detail,
        approveLabel: "Set up",
      };
    case "install":
      return input.targetKind === "t3_mod"
        ? {
            message: `Preview "${input.targetName}" on this Mac?`,
            detail,
            approveLabel: "Build preview",
          }
        : {
            message: `Install ${input.targetName} on this Mac?`,
            detail,
            approveLabel: `Install ${input.targetName}`,
          };
    case "keep":
      return {
        message: `Keep previewed ${input.targetName} changes on this Mac?`,
        detail,
        approveLabel: "Keep changes",
      };
    case "discard":
      return {
        message: `Discard previewed ${input.targetName} changes on this Mac?`,
        detail,
        approveLabel: "Discard preview",
      };
    case "rollback":
      return {
        message: `Roll back ${input.targetName} on this Mac?`,
        detail,
        approveLabel: "Roll back",
      };
  }
}

export const listen = Effect.fn("DesktopRemoteHandoff.listen")(function* (
  runtime: DesktopLauncherHandoffRuntime,
  options: { readonly hostName?: string; readonly platform: NodeJS.Platform },
): Effect.fn.Return<
  void,
  never,
  DesktopTelemetryPublisher.DesktopTelemetryPublisher | ElectronDialog.ElectronDialog | Scope.Scope
> {
  const publisher = yield* DesktopTelemetryPublisher.DesktopTelemetryPublisher;
  const dialog = yield* ElectronDialog.ElectronDialog;
  const hostName = options.hostName ?? localHostName();
  const isMacHost = options.platform === "darwin";

  const activeRequestRef = yield* Ref.make(Option.none<DesktopHandoffRequestState>());
  const lastRequestRef = yield* Ref.make(Option.none<DesktopHandoffRequestState>());
  const activeModRequestRef = yield* Ref.make(Option.none<DesktopHandoffModRequestState>());
  const lastModRequestRef = yield* Ref.make(Option.none<DesktopHandoffModRequestState>());
  const inFlightSlotRef = yield* Ref.make(
    Option.none<{
      readonly requestId: string;
      readonly targetName: string;
      readonly sessionId?: string;
    }>(),
  );
  const cancelledIdsRef = yield* Ref.make<ReadonlySet<string>>(new Set());
  const revokedSessionsRef = yield* Ref.make<ReadonlySet<string>>(new Set());

  const readLivePatch = async (
    targetKind: DesktopHandoffReviewTargetKind,
    targetId: string,
  ): Promise<string | null> => {
    if (!runtime.source) return null;
    if (targetKind === "t3_mod") {
      if (!runtime.t3Supported) return null;
      const result = await runtime.source.handle({ action: "review" });
      return typeof result.patch === "string" && result.patch.trim().length > 0
        ? result.patch
        : null;
    }
    const spec = editorSourceById(targetId);
    if (!spec) return null;
    const result = await runtime.source.handle({ action: "editorReview", id: spec.id });
    return typeof result.patch === "string" && result.patch.trim().length > 0 ? result.patch : null;
  };

  const readT3Catalog = Effect.fn("DesktopRemoteHandoff.readT3Catalog")(function* () {
    if (!isMacHost || !runtime.t3Supported || !runtime.source) {
      return {
        mods: [] as readonly SourceMod[],
        installedPatches: new Set<string>(),
      };
    }
    const raw = yield* tryAsync(() => runtime.source!.handle({ action: "catalog" })).pipe(
      Effect.orElseSucceed(() => ({}) as Record<string, unknown>),
    );
    const mods = parseSourceMods(raw.mods);
    const installedPatches = new Set(
      Array.isArray(raw.installedPatches)
        ? raw.installedPatches.filter((entry): entry is string => typeof entry === "string")
        : [],
    );
    return { mods, installedPatches };
  });

  const buildSnapshot = Effect.fn("DesktopRemoteHandoff.buildSnapshot")(function* () {
    const [activeRequest, lastRequest, activeModRequest, lastModRequest, updatedAt] =
      yield* Effect.all([
        Ref.get(activeRequestRef),
        Ref.get(lastRequestRef),
        Ref.get(activeModRequestRef),
        Ref.get(lastModRequestRef),
        Clock.currentTimeMillis,
      ]);
    if (!isMacHost) {
      return {
        available: false,
        hostName,
        packages: [],
        editors: [],
        t3: {
          supported: false,
          prepared: false,
          saved: false,
          previewing: false,
          updating: false,
          canRollback: false,
          mods: [],
        },
        ...(Option.isSome(lastRequest) ? { lastRequest: lastRequest.value } : {}),
        ...(Option.isSome(lastModRequest) ? { lastModRequest: lastModRequest.value } : {}),
        updatedAt,
      } satisfies DesktopHandoffSnapshot;
    }

    const packages: DesktopHandoffPackageItem[] = yield* Effect.forEach(
      packageCatalogApps,
      (app) =>
        tryAsync(() => runtime.packages.status(app.id)).pipe(
          Effect.map((status): DesktopHandoffPackageItem => ({
            id: app.id,
            name: app.name,
            catalogVersion: app.web.version,
            ...(status.version ? { installedVersion: status.version } : {}),
            ...(status.previousVersion ? { previousVersion: status.previousVersion } : {}),
            canRollback: status.canRollback,
            ...(status.rollbackBlockedReason
              ? { rollbackBlockedReason: status.rollbackBlockedReason }
              : {}),
            ...(status.sourceVersion ? { sourceVersion: status.sourceVersion } : {}),
            sourceEditable: editorSourceById(app.id) !== undefined,
          })),
          Effect.orElseSucceed((): DesktopHandoffPackageItem => ({
            id: app.id,
            name: app.name,
            catalogVersion: app.web.version,
            canRollback: false,
            sourceEditable: editorSourceById(app.id) !== undefined,
          })),
        ),
      { concurrency: 4 },
    );

    const editors: DesktopHandoffEditorItem[] = runtime.source
      ? yield* Effect.forEach(
          editorSourceSpecs,
          (spec) =>
            tryAsync(() => runtime.source!.handle({ action: "editorStatus", id: spec.id })).pipe(
              Effect.map((status): DesktopHandoffEditorItem => ({
                id: spec.id,
                name: spec.name,
                version: typeof status.version === "string" ? status.version : spec.version,
                ...(typeof status.activeVersion === "string"
                  ? { activeVersion: status.activeVersion }
                  : {}),
                prepared: status.prepared === true,
                saved: status.saved === true,
                previewing: status.previewing === true,
                building: status.building === true,
                canRollback: status.canRollback === true,
                ...(typeof status.rollbackUnavailableReason === "string"
                  ? { rollbackUnavailableReason: status.rollbackUnavailableReason }
                  : {}),
              })),
              Effect.orElseSucceed((): DesktopHandoffEditorItem => ({
                id: spec.id,
                name: spec.name,
                version: spec.version,
                prepared: false,
                saved: false,
                previewing: false,
                building: false,
                canRollback: false,
              })),
            ),
          { concurrency: 4 },
        )
      : [];

    let t3: DesktopHandoffT3Status = {
      supported: runtime.t3Supported && runtime.source !== undefined,
      prepared: false,
      saved: false,
      previewing: false,
      updating: false,
      canRollback: false,
      mods: [],
    };
    if (runtime.t3Supported && runtime.source) {
      const [rawStatus, catalog] = yield* Effect.all([
        tryAsync(() => runtime.source!.handle({ action: "status" })).pipe(
          Effect.orElseSucceed(() => ({}) as Record<string, unknown>),
        ),
        readT3Catalog(),
      ]);
      const mods: DesktopHandoffT3ModItem[] = catalog.mods.map((mod) => ({
        id: t3ModDigest(mod),
        name: mod.name,
        instructions: truncateText(mod.instructions, MAX_MOD_INSTRUCTIONS_CHARS),
        installed: catalog.installedPatches.has(mod.patch),
      }));
      t3 = {
        supported: true,
        prepared: rawStatus.prepared === true,
        saved: rawStatus.saved === true,
        previewing: rawStatus.previewing === true,
        updating: rawStatus.updating === true,
        canRollback: rawStatus.canRollback === true,
        ...(typeof rawStatus.updatePending === "boolean"
          ? { updatePending: rawStatus.updatePending }
          : {}),
        ...(typeof rawStatus.updateError === "string"
          ? { updateError: rawStatus.updateError }
          : {}),
        mods,
      };
    }

    const phoneApps = runtime.source?.phoneApps
      ? yield* tryAsync(() => runtime.source!.phoneApps!.list()).pipe(
          Effect.orElseSucceed(() => []),
        )
      : undefined;
    const reviewedMods = runtime.source?.reviewedMods
      ? yield* tryAsync(() => runtime.source!.reviewedMods!()).pipe(Effect.orElseSucceed(() => []))
      : undefined;
    const canEditOnHost = runtime.source?.editApp !== undefined;
    return {
      available: true,
      pushesUpdates: true,
      ...(phoneApps
        ? {
            phoneApps: phoneApps.map((app) =>
              app.canEdit && canEditOnHost
                ? { ...app, canEdit: true }
                : app.canEdit !== undefined && !canEditOnHost
                  ? { ...app, canEdit: false }
                  : app,
            ),
          }
        : {}),
      ...(reviewedMods ? { reviewedMods } : {}),
      hostName,
      packages,
      editors,
      t3,
      ...(Option.isSome(activeRequest) ? { activeRequest: activeRequest.value } : {}),
      ...(Option.isSome(lastRequest) ? { lastRequest: lastRequest.value } : {}),
      ...(Option.isSome(activeModRequest) ? { activeModRequest: activeModRequest.value } : {}),
      ...(Option.isSome(lastModRequest) ? { lastModRequest: lastModRequest.value } : {}),
      updatedAt,
    } satisfies DesktopHandoffSnapshot;
  });

  const publishCurrentSnapshot = (
    queryId?: string,
    opened?: boolean,
    chat?: PhoneAppChat,
    editError?: { readonly reason: DesktopHandoffErrorReason; readonly detail?: string },
  ) =>
    buildSnapshot().pipe(
      Effect.flatMap((snapshot) =>
        publisher.publishHandoffStatus({
          version: 1,
          type: "desktopHandoffStatus",
          ...(queryId ? { queryId } : {}),
          ...(chat ? { chat } : {}),
          ...(editError ? { editError } : {}),
          ...(opened === undefined ? {} : { opened }),
          snapshot,
        }),
      ),
    );

  const setLastRequest = (state: DesktopHandoffModRequestState) =>
    isLegacyRequestState(state)
      ? Ref.set(lastRequestRef, Option.some(state))
      : Ref.set(lastModRequestRef, Option.some(state));

  const publishTerminal = (state: DesktopHandoffModRequestState) =>
    Effect.all([
      isLegacyRequestState(state)
        ? Ref.update(activeRequestRef, (current) =>
            Option.isSome(current) && current.value.requestId === state.requestId
              ? Option.none()
              : current,
          )
        : Ref.update(activeModRequestRef, (current) =>
            Option.isSome(current) && current.value.requestId === state.requestId
              ? Option.none()
              : current,
          ),
      setLastRequest(state),
    ]).pipe(Effect.andThen(publishCurrentSnapshot()));

  const publishActive = (state: DesktopHandoffModRequestState) =>
    (isLegacyRequestState(state)
      ? Ref.set(activeRequestRef, Option.some(state))
      : Ref.set(activeModRequestRef, Option.some(state))
    ).pipe(Effect.andThen(publishCurrentSnapshot()));

  const handleReviewQuery = Effect.fn("DesktopRemoteHandoff.handleReviewQuery")(function* (
    query: DesktopTelemetryQueryHandoffReview,
  ) {
    const failReview = (errorReason: DesktopHandoffErrorReason, errorMessage: string) =>
      publisher.publishHandoffReview({
        version: 1,
        type: "desktopHandoffReview",
        queryId: query.queryId,
        errorReason,
        errorMessage,
      });

    if (!isMacHost) {
      yield* failReview("unsupported", "Paired Mac handoff is only supported on macOS.");
      return;
    }
    if (!runtime.source) {
      yield* failReview("unsupported", "Source review is not available on this Mac.");
      return;
    }
    if (query.targetKind === "t3_mod") {
      if (!runtime.t3Supported) {
        yield* failReview("unsupported", "T3 source mods require an Apple silicon Mac.");
        return;
      }
      const result = yield* tryAsync(() => readLivePatch("t3_mod", query.targetId)).pipe(
        Effect.map((patch) => ({ ok: true as const, patch })),
        Effect.catch((error) =>
          Effect.succeed({
            ok: false as const,
            message: formatErrorMessage(error, "Could not load the T3 review diff."),
          }),
        ),
      );
      if (!result.ok) {
        yield* failReview("failed", result.message);
        return;
      }
      if (!result.patch) {
        yield* failReview("not_found", "There are no pending T3 changes to review on this Mac.");
        return;
      }
      yield* publisher.publishHandoffReview({
        version: 1,
        type: "desktopHandoffReview",
        queryId: query.queryId,
        review: summarizeUnifiedDiff({
          targetKind: "t3_mod",
          targetId: query.targetId,
          targetName: "T3",
          patch: result.patch,
        }),
      });
      return;
    }

    const spec = editorSourceById(query.targetId);
    if (!spec) {
      yield* failReview("not_found", "This editor does not support source review on this Mac.");
      return;
    }
    const result = yield* tryAsync(() => readLivePatch("editor_source", spec.id)).pipe(
      Effect.map((patch) => ({ ok: true as const, patch })),
      Effect.catch((error) =>
        Effect.succeed({
          ok: false as const,
          message: formatErrorMessage(error, `Could not load ${spec.name} changes.`),
        }),
      ),
    );
    if (!result.ok) {
      yield* failReview("failed", result.message);
      return;
    }
    if (!result.patch) {
      yield* failReview(
        "not_found",
        `There are no pending ${spec.name} changes to review on this Mac.`,
      );
      return;
    }
    yield* publisher.publishHandoffReview({
      version: 1,
      type: "desktopHandoffReview",
      queryId: query.queryId,
      review: summarizeUnifiedDiff({
        targetKind: "editor_source",
        targetId: spec.id,
        targetName: spec.name,
        patch: result.patch,
      }),
    });
  });

  const handleRequest = Effect.fn("DesktopRemoteHandoff.handleRequest")(function* (
    request: DesktopTelemetryRequestHandoff,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const makeState = (
      targetName: string,
      stage: DesktopHandoffModRequestState["stage"],
      extra?: {
        readonly message?: string;
        readonly reviewDigest?: string;
      },
    ): DesktopHandoffModRequestState => ({
      requestId: request.requestId,
      targetKind: request.targetKind,
      targetId: request.targetId,
      targetName,
      action: request.action,
      stage,
      ...(extra?.message ? { message: extra.message } : {}),
      ...(extra?.reviewDigest ? { reviewDigest: extra.reviewDigest } : {}),
      updatedAt: now,
    });

    if (!isMacHost) {
      yield* publishTerminal(
        makeState(request.targetId, "failed", {
          message: "Paired Mac handoff is only supported on macOS.",
        }),
      );
      return;
    }

    // Reserve the single active-request slot atomically before any asynchronous catalog or disk read
    // so two concurrent confirmations can never race past the busy check.
    const conflict = yield* Ref.modify(inFlightSlotRef, (current) =>
      Option.isSome(current)
        ? ([current.value, current] as const)
        : ([
            null,
            Option.some({
              requestId: request.requestId,
              targetName: request.targetId,
              ...(request.phoneApproved?.sessionId
                ? { sessionId: request.phoneApproved.sessionId }
                : {}),
            }),
          ] as const),
    );
    if (conflict) {
      yield* setLastRequest(
        makeState(request.targetId, "failed", {
          message: `Another request (${conflict.targetName}) is already in progress on ${hostName}.`,
        }),
      );
      yield* publishCurrentSnapshot();
      return;
    }

    const releaseSlot = Effect.all([
      Ref.update(inFlightSlotRef, (current) =>
        Option.isSome(current) && current.value.requestId === request.requestId
          ? Option.none()
          : current,
      ),
      Ref.update(activeRequestRef, (current) =>
        Option.isSome(current) && current.value.requestId === request.requestId
          ? Option.none()
          : current,
      ),
      Ref.update(activeModRequestRef, (current) =>
        Option.isSome(current) && current.value.requestId === request.requestId
          ? Option.none()
          : current,
      ),
    ]).pipe(Effect.asVoid);

    return yield* Effect.gen(function* () {
      let targetName = request.targetId;
      let consent: ConsentPrompt;
      let execute: () => Promise<HandoffExecutionOutcome>;
      let skipMacDialog = false;

      const verifyReviewDigestMatches = async (
        kind: DesktopHandoffReviewTargetKind,
        id: string,
        expectedDigest: string | undefined,
      ): Promise<string | null> => {
        if (!expectedDigest) {
          return "Review the changes before keeping them on this Mac.";
        }
        const livePatch = await readLivePatch(kind, id);
        if (!livePatch || patchDigest(livePatch) !== expectedDigest) {
          return "The changes on this Mac changed since your review. Review them again before keeping.";
        }
        return null;
      };

      if (request.targetKind === "app") {
        const app = packageCatalogApps.find((entry) => entry.id === request.targetId);
        if (!app) {
          yield* publishTerminal(
            makeState(request.targetId, "failed", {
              message: "This app is not available for paired Mac installation.",
            }),
          );
          return;
        }
        targetName = app.name;
        if (request.action === "install") {
          consent = buildConsentPrompt({
            action: "install",
            targetKind: "app",
            targetName: app.name,
            versionInfo: `v${app.web.version}`,
            sourceUrl: app.source,
            summary: app.summary,
          });
          execute = async () => {
            const installed = await runtime.packages.ensure(app.id, "now");
            return {
              stage: "completed",
              message: `${app.name} v${installed.version} is ready on ${hostName}.`,
            };
          };
        } else if (request.action === "rollback") {
          const status: Awaited<ReturnType<DesktopLauncherHandoffRuntime["packages"]["status"]>> =
            yield* tryAsync(() => runtime.packages.status(app.id)).pipe(
              Effect.orElseSucceed(() => ({ canRollback: false })),
            );
          const expectedVersion = status.previousVersion;
          if (!expectedVersion || !status.canRollback || status.rollbackBlockedReason) {
            yield* publishTerminal(
              makeState(app.name, "failed", {
                message:
                  status.rollbackBlockedReason ??
                  `No earlier ${app.name} version is available to roll back on ${hostName}.`,
              }),
            );
            return;
          }
          const versionInfo =
            status.version && status.previousVersion
              ? `v${status.version} -> v${status.previousVersion}`
              : undefined;
          consent = buildConsentPrompt({
            action: "rollback",
            targetKind: "app",
            targetName: app.name,
            ...(versionInfo ? { versionInfo } : {}),
          });
          execute = async () => {
            const restored = await runtime.packages.rollback(app.id, expectedVersion);
            const after = await runtime.packages.status(app.id);
            if (restored.version !== expectedVersion || after.version !== expectedVersion)
              throw new Error("The restored package version could not be verified.");
            return {
              stage: "completed",
              message: `Rolled back ${app.name} to v${restored.version} on ${hostName}.`,
            };
          };
        } else {
          yield* publishTerminal(
            makeState(app.name, "failed", {
              message: "Only install and roll back are supported for desktop app packages.",
            }),
          );
          return;
        }
      } else if (request.targetKind === "t3_mod") {
        if (!runtime.t3Supported || !runtime.source) {
          yield* publishTerminal(
            makeState("T3", "failed", {
              message: "T3 source mods require an Apple silicon Mac with launcher enabled.",
            }),
          );
          return;
        }
        if (request.action === "setup") {
          targetName = "T3";
          const status = yield* tryAsync(() => runtime.source!.handle({ action: "status" })).pipe(
            Effect.orElseSucceed(() => ({}) as Record<string, unknown>),
          );
          if (status.prepared === true) {
            yield* publishTerminal(
              makeState("T3", "completed", {
                message: `T3 is already set up on ${hostName}.`,
              }),
            );
            return;
          }
          const plan = runtime.source.inspectSetupPlan
            ? yield* tryAsync(() => runtime.source!.inspectSetupPlan!("t3", "t3")).pipe(
                Effect.orElseSucceed(() => null),
              )
            : null;
          const planSummary = plan
            ? [
                plan.tools.length > 0 ? `Tools: ${plan.tools.join(", ")}` : "",
                plan.diskGB > 0 ? `Needs about ${plan.diskGB} GB free.` : "",
              ]
                .filter(Boolean)
                .join(" ")
            : undefined;
          consent = buildConsentPrompt({
            action: "setup",
            targetKind: "t3_mod",
            targetName: "T3",
            ...(planSummary ? { summary: planSummary } : {}),
          });
          execute = async () => {
            const prepared = await runtime.source!.handle({ action: "prepare" });
            if (prepared.setupIssue === "cancelled") {
              return { stage: "declined", message: "Setup was cancelled on this Mac." };
            }
            if (prepared.setupIssue === "failed") {
              return {
                stage: "failed",
                message:
                  typeof prepared.setupError === "string" && prepared.setupError.trim().length > 0
                    ? prepared.setupError.trim()
                    : "Could not set up T3 on this Mac.",
              };
            }
            return {
              stage: "completed",
              message: `T3 is set up on ${hostName}.`,
            };
          };
        } else if (request.action === "install") {
          const catalog = yield* readT3Catalog();
          const mod = catalog.mods.find((entry) => t3ModDigest(entry) === request.targetId);
          if (!mod) {
            yield* publishTerminal(
              makeState("T3 mod", "failed", {
                message: "This mod is not in the verified T3 catalog on your Mac.",
              }),
            );
            return;
          }
          targetName = mod.name;
          consent = buildConsentPrompt({
            action: "install",
            targetKind: "t3_mod",
            targetName: mod.name,
            summary: mod.instructions,
          });
          execute = async () => {
            const applied = await runtime.source!.handle({ action: "apply", mod });
            if (applied.setupIssue === "cancelled") {
              return { stage: "declined", message: "Setup was cancelled on this Mac." };
            }
            if (applied.setupIssue === "failed") {
              return {
                stage: "failed",
                message: "Could not set up T3 source editing on this Mac.",
              };
            }
            const patch = typeof applied.patch === "string" ? applied.patch : "";
            if (!patch.trim()) {
              return { stage: "failed", message: "The mod produced no reviewable patch." };
            }
            const previewed = await runtime.source!.handle({
              action: "preview",
              reviewedPatch: patch,
            });
            if (previewed.setupIssue === "cancelled") {
              return { stage: "declined", message: "Preview build was cancelled on this Mac." };
            }
            if (previewed.setupIssue === "failed") {
              return { stage: "failed", message: "Preview build failed on this Mac." };
            }
            return {
              stage: "ready_for_review",
              message: `${mod.name} preview is ready on ${hostName}. Review changes, Keep, or Discard.`,
              reviewDigest: patchDigest(patch),
            };
          };
        } else {
          targetName = "T3";
          const status = yield* tryAsync(() => runtime.source!.handle({ action: "status" })).pipe(
            Effect.orElseSucceed(() => ({}) as Record<string, unknown>),
          );
          if (
            (request.action === "keep" || request.action === "discard") &&
            status.previewing !== true
          ) {
            yield* publishTerminal(
              makeState("T3", "failed", {
                message: `There is no active T3 preview on ${hostName}.`,
              }),
            );
            return;
          }
          if (request.action === "keep") {
            const mismatch = yield* tryAsync(() =>
              verifyReviewDigestMatches("t3_mod", request.targetId, request.expectedReviewDigest),
            ).pipe(
              Effect.orElseSucceed(
                () => "Could not verify the current T3 review changes on this Mac.",
              ),
            );
            if (mismatch) {
              yield* publishTerminal(makeState("T3", "failed", { message: mismatch }));
              return;
            }
          }
          if (request.action === "rollback" && status.canRollback !== true) {
            yield* publishTerminal(
              makeState("T3", "failed", {
                message: `No prior T3 edition is available to roll back on ${hostName}.`,
              }),
            );
            return;
          }
          consent = buildConsentPrompt({
            action: request.action,
            targetKind: "t3_mod",
            targetName: "T3",
          });
          const sourceAction =
            request.action === "keep"
              ? "save"
              : request.action === "discard"
                ? "discard"
                : "rollback";
          execute = async () => {
            if (request.action === "keep") {
              const mismatch = await verifyReviewDigestMatches(
                "t3_mod",
                request.targetId,
                request.expectedReviewDigest,
              );
              if (mismatch) return { stage: "failed", message: mismatch };
            }
            await runtime.source!.handle({ action: sourceAction });
            return {
              stage: "completed",
              message:
                request.action === "keep"
                  ? `Kept T3 customization on ${hostName}.`
                  : request.action === "discard"
                    ? `Discarded T3 preview on ${hostName}.`
                    : `Rolled back T3 on ${hostName}.`,
            };
          };
        }
      } else if (request.targetKind === "reviewed_mod") {
        if (!runtime.source?.reviewedMods || !runtime.source.runReviewedMod) {
          yield* publishTerminal(
            makeState(request.targetId, "failed", {
              message: "Reviewed mods are not available on this Mac.",
            }),
          );
          return;
        }
        if (request.action !== "install" && request.action !== "rollback") {
          yield* publishTerminal(
            makeState(request.targetId, "failed", {
              message: "Only apply and undo are supported for reviewed mods.",
            }),
          );
          return;
        }
        const mods = yield* tryAsync(() => runtime.source!.reviewedMods!()).pipe(
          Effect.orElseSucceed(() => []),
        );
        const mod = mods.find(
          (entry) =>
            entry.id === request.targetId &&
            (request.appId === undefined || entry.appId === request.appId),
        );
        if (!mod) {
          yield* publishTerminal(
            makeState(request.targetId, "failed", {
              message: "This mod is not available on this Mac.",
            }),
          );
          return;
        }
        targetName = mod.name;
        const expectedBase = request.phoneApproved?.baseVersion ?? request.baseVersion;
        const expectedModVersion = request.phoneApproved?.modVersion ?? request.modVersion;
        if (
          (expectedBase !== undefined && mod.baseVersion !== expectedBase) ||
          (expectedModVersion !== undefined && mod.modVersion !== expectedModVersion) ||
          (request.phoneApproved !== undefined &&
            (request.phoneApproved.appId !== mod.appId || request.phoneApproved.modId !== mod.id))
        ) {
          yield* publishTerminal(
            makeState(mod.name, "failed", {
              message: "The app or mod changed before your confirmation could run.",
            }),
          );
          return;
        }
        if (mod.disabledReason) {
          yield* publishTerminal(makeState(mod.name, "failed", { message: mod.disabledReason }));
          return;
        }
        if (request.action === "install" && mod.installed) {
          yield* publishTerminal(
            makeState(mod.name, "failed", { message: `${mod.name} is already applied.` }),
          );
          return;
        }
        if (request.action === "rollback" && (!mod.installed || !mod.canUndo)) {
          yield* publishTerminal(
            makeState(mod.name, "failed", {
              message: `${mod.name} cannot be undone on ${hostName}.`,
            }),
          );
          return;
        }
        if (!mod.description.trim()) {
          yield* publishTerminal(
            makeState(mod.name, "failed", {
              message:
                "This mod is missing a description of what it changes and cannot be confirmed.",
            }),
          );
          return;
        }
        if (request.phoneApproved) {
          const revoked = (yield* Ref.get(revokedSessionsRef)).has(request.phoneApproved.sessionId);
          const nowMs = yield* Clock.currentTimeMillis;
          if (revoked) {
            yield* publishTerminal(
              makeState(mod.name, "failed", {
                message: "This session was revoked before the change could run.",
              }),
            );
            return;
          }
          if (nowMs > request.phoneApproved.expiresAt) {
            yield* publishTerminal(
              makeState(mod.name, "failed", {
                message: "This confirmation expired before it could run. Review and confirm again.",
              }),
            );
            return;
          }
          if (mod.widensPermissions) {
            yield* publishTerminal(
              makeState(mod.name, "failed", {
                message: `${mod.name} requests additional permissions and must be confirmed on ${hostName}.`,
              }),
            );
            return;
          }
          skipMacDialog = true;
        }
        const operation = request.action === "rollback" ? ("undo" as const) : ("install" as const);
        consent = buildConsentPrompt({
          action: request.action,
          targetKind: "reviewed_mod",
          targetName: `${mod.name} (${mod.appName})`,
          summary: mod.description,
        });
        const verifiedApproval = request.phoneApproved;
        execute = async () => {
          if (verifiedApproval) {
            // oxlint-disable-next-line effecttsgo/global-date -- Recheck server-issued expiry right before execution.
            if (Date.now() > verifiedApproval.expiresAt) {
              return {
                stage: "failed",
                message: "This confirmation expired before it could run. Review and confirm again.",
              };
            }
          }
          await runtime.source!.runReviewedMod!({
            appId: mod.appId,
            modId: mod.id,
            modVersion: mod.modVersion,
            baseVersion: mod.baseVersion,
            operation,
            ...(verifiedApproval
              ? {
                  sessionId: verifiedApproval.sessionId,
                  expiresAt: verifiedApproval.expiresAt,
                }
              : {}),
          });
          return {
            stage: "completed",
            message:
              operation === "undo"
                ? `Undid ${mod.name} on ${mod.appName}.`
                : `Applied ${mod.name} to ${mod.appName}.`,
          };
        };
      } else {
        const spec = editorSourceById(request.targetId);
        if (!spec || !runtime.source) {
          yield* publishTerminal(
            makeState(request.targetId, "failed", {
              message: "Source edition handoff is not available for this editor.",
            }),
          );
          return;
        }
        targetName = spec.name;
        if (request.action === "setup") {
          const status = yield* tryAsync(() =>
            runtime.source!.handle({ action: "editorStatus", id: spec.id }),
          ).pipe(Effect.orElseSucceed(() => ({}) as Record<string, unknown>));
          if (status.prepared === true) {
            yield* publishTerminal(
              makeState(spec.name, "completed", {
                message: `${spec.name} is already set up on ${hostName}.`,
              }),
            );
            return;
          }
          const plan = runtime.source.inspectSetupPlan
            ? yield* tryAsync(() =>
                runtime.source!.inspectSetupPlan!(
                  spec.id,
                  typeof status.activeVersion === "string" ? status.activeVersion : spec.version,
                ),
              ).pipe(Effect.orElseSucceed(() => null))
            : null;
          const planSummary = plan
            ? [
                plan.tools.length > 0 ? `Tools: ${plan.tools.join(", ")}` : "",
                plan.diskGB > 0 ? `Needs about ${plan.diskGB} GB free.` : "",
              ]
                .filter(Boolean)
                .join(" ")
            : undefined;
          consent = buildConsentPrompt({
            action: "setup",
            targetKind: "editor_source",
            targetName: spec.name,
            versionInfo:
              typeof status.version === "string" ? `v${status.version}` : `v${spec.version}`,
            ...(planSummary ? { summary: planSummary } : {}),
          });
          execute = async () => {
            const prepared = await runtime.source!.handle({
              action: "editorPrepare",
              id: spec.id,
              authorized: true,
            });
            if (prepared.setupIssue === "cancelled") {
              return { stage: "declined", message: "Setup was cancelled on this Mac." };
            }
            if (prepared.setupIssue === "failed") {
              return {
                stage: "failed",
                message:
                  typeof prepared.setupError === "string" && prepared.setupError.trim().length > 0
                    ? prepared.setupError.trim()
                    : `Could not set up ${spec.name} on this Mac.`,
              };
            }
            return {
              stage: "completed",
              message: `${spec.name} is set up on ${hostName}.`,
            };
          };
        } else if (request.action === "install") {
          yield* publishTerminal(
            makeState(spec.name, "failed", {
              message: `Author ${spec.name} source customizations on ${hostName}, then review, keep, or roll back from mobile.`,
            }),
          );
          return;
        } else {
          const status = yield* tryAsync(() =>
            runtime.source!.handle({ action: "editorStatus", id: spec.id }),
          ).pipe(Effect.orElseSucceed(() => ({}) as Record<string, unknown>));
          if (
            (request.action === "keep" || request.action === "discard") &&
            status.previewing !== true
          ) {
            yield* publishTerminal(
              makeState(spec.name, "failed", {
                message: `There is no active ${spec.name} preview on ${hostName}.`,
              }),
            );
            return;
          }
          if (request.action === "keep") {
            const mismatch = yield* tryAsync(() =>
              verifyReviewDigestMatches("editor_source", spec.id, request.expectedReviewDigest),
            ).pipe(
              Effect.orElseSucceed(
                () => `Could not verify the current ${spec.name} review changes on this Mac.`,
              ),
            );
            if (mismatch) {
              yield* publishTerminal(makeState(spec.name, "failed", { message: mismatch }));
              return;
            }
          }
          if (request.action === "rollback" && status.canRollback !== true) {
            yield* publishTerminal(
              makeState(spec.name, "failed", {
                message:
                  typeof status.rollbackUnavailableReason === "string"
                    ? status.rollbackUnavailableReason
                    : `No prior ${spec.name} edition is available to roll back on ${hostName}.`,
              }),
            );
            return;
          }
          consent = buildConsentPrompt({
            action: request.action,
            targetKind: "editor_source",
            targetName: spec.name,
            versionInfo:
              typeof status.version === "string" ? `v${status.version}` : `v${spec.version}`,
          });
          const sourceAction =
            request.action === "keep"
              ? "editorSave"
              : request.action === "discard"
                ? "editorDiscard"
                : "editorRollback";
          execute = async () => {
            if (request.action === "keep") {
              const mismatch = await verifyReviewDigestMatches(
                "editor_source",
                spec.id,
                request.expectedReviewDigest,
              );
              if (mismatch) return { stage: "failed", message: mismatch };
            }
            await runtime.source!.handle({ action: sourceAction, id: spec.id });
            return {
              stage: "completed",
              message:
                request.action === "keep"
                  ? `Kept ${spec.name} customization on ${hostName}.`
                  : request.action === "discard"
                    ? `Discarded ${spec.name} preview on ${hostName}.`
                    : `Rolled back ${spec.name} on ${hostName}.`,
            };
          };
        }
      }

      yield* Ref.update(inFlightSlotRef, (current) =>
        Option.isSome(current) && current.value.requestId === request.requestId
          ? Option.some({ ...current.value, targetName })
          : current,
      );

      if (!skipMacDialog) {
        // Require explicit local Mac consent before any download, build, keep, discard, or rollback.
        yield* publishActive(
          makeState(targetName, "awaiting_approval", {
            message: `Approve on ${hostName} to continue.`,
          }),
        );
        yield* logInfo("paired Mac handoff awaiting local consent", {
          requestId: request.requestId,
          targetKind: request.targetKind,
          targetId: request.targetId,
          action: request.action,
        });

        const approved = yield* dialog
          .showMessageBox({
            type: "question",
            message: consent.message,
            detail: consent.detail,
            buttons: [consent.approveLabel, "Decline"],
            defaultId: 1,
            cancelId: 1,
          })
          .pipe(
            Effect.map((result) => result.response === 0),
            Effect.orElseSucceed(() => false),
          );

        const wasCancelled = (yield* Ref.get(cancelledIdsRef)).has(request.requestId);
        const stillActive = yield* Effect.all([
          Ref.get(activeRequestRef),
          Ref.get(activeModRequestRef),
        ]).pipe(
          Effect.map(
            ([legacy, mod]) =>
              (Option.isSome(legacy) && legacy.value.requestId === request.requestId) ||
              (Option.isSome(mod) && mod.value.requestId === request.requestId),
          ),
        );
        if (wasCancelled || !stillActive) {
          yield* Ref.update(cancelledIdsRef, (ids) => {
            if (!ids.has(request.requestId)) return ids;
            const next = new Set(ids);
            next.delete(request.requestId);
            return next;
          });
          yield* publishTerminal(
            makeState(targetName, "cancelled", {
              message: `Cancelled ${targetName} request before running.`,
            }),
          );
          return;
        }

        if (!approved) {
          yield* publishTerminal(
            makeState(targetName, "declined", {
              message: `Declined on ${hostName}. Nothing changed.`,
            }),
          );
          return;
        }
      }

      const runningAt = yield* Clock.currentTimeMillis;
      yield* publishActive({
        ...makeState(targetName, "running", {
          message:
            request.action === "setup"
              ? `Setting up ${targetName} on ${hostName}…`
              : request.action === "install"
                ? request.targetKind === "t3_mod"
                  ? `Building ${targetName} preview on ${hostName}…`
                  : `Installing ${targetName} on ${hostName}…`
                : request.action === "keep"
                  ? `Keeping ${targetName} changes on ${hostName}…`
                  : request.action === "discard"
                    ? `Discarding ${targetName} preview on ${hostName}…`
                    : `Rolling back ${targetName} on ${hostName}…`,
        }),
        updatedAt: runningAt,
      });

      const outcome: HandoffExecutionOutcome = yield* tryAsync(execute).pipe(
        Effect.catch((error) =>
          Effect.succeed<HandoffExecutionOutcome>({
            stage: "failed",
            message: formatErrorMessage(error, `${targetName} handoff failed on ${hostName}.`),
          }),
        ),
      );

      const finishedAt = yield* Clock.currentTimeMillis;
      yield* publishTerminal({
        ...makeState(targetName, outcome.stage, {
          ...(outcome.message ? { message: outcome.message } : {}),
          ...(outcome.reviewDigest ? { reviewDigest: outcome.reviewDigest } : {}),
        }),
        updatedAt: finishedAt,
      });
    }).pipe(Effect.ensuring(releaseSlot));
  });

  if (runtime.source?.onEditionChange) {
    const editionUpdates = yield* Queue.sliding<void>(1);
    const unsubscribeEditions = runtime.source.onEditionChange(() => {
      Queue.offerUnsafe(editionUpdates, undefined);
    });
    yield* Effect.addFinalizer(() => Effect.sync(unsubscribeEditions));
    yield* Stream.runForEach(Stream.fromQueue(editionUpdates), () =>
      publishCurrentSnapshot().pipe(
        Effect.catchCause((cause) =>
          logError("desktop handoff edition push failed", { cause: String(cause) }),
        ),
      ),
    ).pipe(Effect.forkScoped);
  }

  yield* Stream.runForEach(publisher.handoffStatusQueries, (query) =>
    Effect.gen(function* () {
      if (query.edit) {
        const edit = query.edit;
        const source = runtime.source;
        const submit = source?.editApp;
        const apps = source?.phoneApps;
        if (!isMacHost || !submit || !apps) {
          return yield* publishCurrentSnapshot(query.queryId, undefined, undefined, {
            reason: "unavailable",
            detail: "Editing from your phone is not available on this Mac.",
          });
        }
        const list = yield* tryAsync(() => apps.list()).pipe(Effect.orElseSucceed(() => []));
        const current = list.find((app) => app.id === edit.id);
        if (!current) {
          return yield* publishCurrentSnapshot(query.queryId, undefined, undefined, {
            reason: "not_found",
            detail: "This app is no longer saved on this Mac.",
          });
        }
        if (!current.canEdit) {
          return yield* publishCurrentSnapshot(query.queryId, undefined, undefined, {
            reason: "unsupported",
            detail: `${current.name} cannot be edited from your phone yet.`,
          });
        }
        if (current.version !== edit.version) {
          return yield* publishCurrentSnapshot(query.queryId, undefined, undefined, {
            reason: "version_changed",
            detail: `A newer version of ${current.name} was saved on ${hostName}. Reopen it first.`,
          });
        }
        let setupApprovalToken: string | undefined;
        if (source.inspectSetupPlan) {
          const setupPlan = yield* tryAsync(() =>
            source.inspectSetupPlan!(edit.id, edit.version),
          ).pipe(Effect.orElseSucceed(() => null));
          if (setupPlan) {
            if (edit.approvedSetup) {
              const nowMs = yield* Clock.currentTimeMillis;
              const revoked = (yield* Ref.get(revokedSessionsRef)).has(
                edit.approvedSetup.sessionId,
              );
              if (revoked) {
                return yield* publishCurrentSnapshot(query.queryId, undefined, undefined, {
                  reason: "approval_invalid",
                  detail: "This session was revoked before setup could start.",
                });
              }
              if (nowMs > edit.approvedSetup.expiresAt) {
                return yield* publishCurrentSnapshot(query.queryId, undefined, undefined, {
                  reason: "approval_expired",
                  detail: `Setup confirmation for ${setupPlan.appName} expired. Review and confirm again.`,
                });
              }
              if (
                edit.approvedSetup.appId !== setupPlan.appId ||
                edit.approvedSetup.baseVersion !== setupPlan.baseVersion ||
                edit.approvedSetup.planDigest !== setupPlan.planDigest
              ) {
                return yield* publishCurrentSnapshot(query.queryId, undefined, undefined, {
                  reason: "approval_mismatch",
                  detail: `Setup requirements for ${setupPlan.appName} changed. Review and confirm again.`,
                });
              }
              setupApprovalToken = edit.approvedSetup.token;
              source.approvePhoneSetup?.(edit.approvedSetup);
            } else {
              return yield* publishCurrentSnapshot(query.queryId, undefined, {
                setupPlan: {
                  ...setupPlan,
                  requiresMacApproval: edit.canApproveOnPhone !== true,
                },
              });
            }
          }
        }
        const { approvedSetup: _a, canApproveOnPhone: _c, ...clientEdit } = edit;
        const result = yield* tryAsync(() =>
          submit({
            ...clientEdit,
            ...(setupApprovalToken ? { setupApprovalToken } : {}),
          }),
        ).pipe(
          Effect.orElseSucceed(() => ({
            errorReason: "failed" as const,
            errorDetail: `Could not reach ${hostName} to start this change.`,
          })),
        );
        if (!result) {
          if (setupApprovalToken) source.clearPhoneSetupApproval?.(setupApprovalToken);
          return yield* publishCurrentSnapshot(query.queryId, undefined, undefined, {
            reason: "unavailable",
            detail: `Could not start editing ${current.name} on ${hostName}.`,
          });
        }
        if ("errorReason" in result) {
          if (setupApprovalToken) source.clearPhoneSetupApproval?.(setupApprovalToken);
          return yield* publishCurrentSnapshot(query.queryId, undefined, undefined, {
            reason: result.errorReason,
            ...(result.errorDetail ? { detail: result.errorDetail } : {}),
          });
        }
        if (!result.threadId && setupApprovalToken) {
          source.clearPhoneSetupApproval?.(setupApprovalToken);
        }
        return yield* publishCurrentSnapshot(query.queryId, undefined, result);
      }
      if (!query.open) return yield* publishCurrentSnapshot(query.queryId);
      const open = query.open;
      const apps = runtime.source?.phoneApps;
      const opened =
        isMacHost &&
        apps !== undefined &&
        (yield* tryAsync(() => apps.open(open)).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        ));
      yield* publishCurrentSnapshot(query.queryId, opened);
    }).pipe(
      Effect.catchCause((cause) =>
        logError("desktop handoff status query failed", {
          queryId: query.queryId,
          cause: String(cause),
        }),
      ),
    ),
  ).pipe(Effect.forkScoped);

  yield* Stream.runForEach(publisher.handoffReviewQueries, (query) =>
    handleReviewQuery(query).pipe(
      Effect.catchCause((cause) =>
        logError("desktop handoff review query failed", {
          queryId: query.queryId,
          cause: String(cause),
        }),
      ),
    ),
  ).pipe(Effect.forkScoped);

  yield* Stream.runForEach(publisher.handoffRequests, (request) =>
    handleRequest(request).pipe(
      Effect.catchCause((cause) =>
        logError("desktop handoff request failed unexpectedly", {
          requestId: request.requestId,
          cause: String(cause),
        }),
      ),
      Effect.forkScoped,
      Effect.asVoid,
    ),
  ).pipe(Effect.forkScoped);

  yield* Stream.runForEach(publisher.handoffCancellations, (cancellation) =>
    Effect.gen(function* () {
      if (cancellation.revokeSessionId) {
        const revokedSessionId = cancellation.revokeSessionId;
        yield* Ref.update(revokedSessionsRef, (ids) => {
          const next = new Set(ids);
          next.add(revokedSessionId);
          return next;
        });
        runtime.source?.revokePhoneSessionApprovals?.(revokedSessionId);
        const slot = yield* Ref.get(inFlightSlotRef);
        if (Option.isSome(slot) && slot.value.sessionId === revokedSessionId) {
          yield* Ref.update(cancelledIdsRef, (ids) => {
            const next = new Set(ids);
            next.add(slot.value.requestId);
            return next;
          });
        }
      }
      yield* Ref.update(cancelledIdsRef, (ids) => {
        const next = new Set(ids);
        next.add(cancellation.requestId);
        return next;
      });
      const [activeLegacy, activeMod] = yield* Effect.all([
        Ref.get(activeRequestRef),
        Ref.get(activeModRequestRef),
      ]);
      const matchingActive =
        Option.isSome(activeLegacy) &&
        activeLegacy.value.requestId === cancellation.requestId &&
        activeLegacy.value.stage === "awaiting_approval"
          ? activeLegacy.value
          : Option.isSome(activeMod) &&
              activeMod.value.requestId === cancellation.requestId &&
              activeMod.value.stage === "awaiting_approval"
            ? activeMod.value
            : undefined;
      if (matchingActive) {
        const updatedAt = yield* Clock.currentTimeMillis;
        yield* publishTerminal({
          ...matchingActive,
          stage: "cancelled",
          message: `Cancelled ${matchingActive.targetName} request.`,
          updatedAt,
        });
      }
    }),
  ).pipe(Effect.forkScoped);
});
