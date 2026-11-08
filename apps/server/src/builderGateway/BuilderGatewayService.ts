import { createBuilderAuthTargetOwner } from "./BuilderAuthTargetOwner.ts";
// @effect-diagnostics nodeBuiltinImport:off - Random sign-in nonces and the pi agent directory path are plain Node values handed to Promise-based helpers.
/**
 * Owns the Builder.io connection of this server: the private key from browser sign-in, the
 * loopback proxy in front of the Builder gateway, and the managed `builder` pi instance that
 * routes through that proxy. Connecting makes the instance appear in the provider list;
 * disconnecting removes it and forgets the key.
 */
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";

import { ProviderSetupError } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as DesktopNativeRouteHost from "../agent-native/DesktopNativeRouteHost.ts";
import * as ServerConfig from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import {
  buildBuilderCliAuthUrl,
  startBuilderCallbackListener,
  type BuilderCallbackListener,
} from "./connectCallback.ts";
import {
  BACKGROUND_AUTH_ROUTE_REFUSED,
  dispatchBuilderAuthRoute,
  releaseBuilderAuthTarget,
  type BuilderAuthRouteHost,
} from "./backgroundAuthRoute.ts";
import { DEFAULT_BUILDER_GATEWAY_BASE_URL, fetchBuilderGatewayModels } from "./models.ts";
import {
  BUILDER_PI_INSTANCE_ID,
  planBuilderPiProvider,
  removeBuilderPiProviderMutation,
  writeBuilderPiModelsFile,
} from "./piProvider.ts";
import { ensureBuilderRuntime } from "./builderRuntime.ts";
import { startBuilderGatewayProxy, type BuilderGatewayProxy } from "./proxy.ts";

const BUILDER_KEY_SECRET = "builder-private-key";
const SIGN_IN_TIMEOUT_MS = 10 * 60_000;

const setupError = (operation: string, detail: string, cause?: unknown) =>
  new ProviderSetupError({
    instanceId: BUILDER_PI_INSTANCE_ID,
    operation,
    detail,
    ...(cause === undefined ? {} : { cause }),
  });

export class BuilderGatewayService extends Context.Service<
  BuilderGatewayService,
  {
    /**
     * Starts browser sign-in and returns the page to open; the instance appears once it finishes.
     * `route: "host"` means the QA-only background target already holds this exact URL, so the
     * renderer must not also open it in the OS browser. Absent keeps the shipped shape.
     */
    readonly beginConnect: Effect.Effect<
      { readonly authUrl: string; readonly route?: "host" },
      ProviderSetupError
    >;
    readonly disconnect: Effect.Effect<void, ProviderSetupError>;
  }
>()("t3/builderGateway/BuilderGatewayService") {}

export interface BuilderGatewayServiceOptions {
  /** Where the model catalog comes from; tests point it at a local gateway. */
  readonly gatewayBaseUrl?: string;
  /** Installs the agent runtime; tests skip the npm install. */
  readonly ensureRuntime?: (runtimeDir: string) => Promise<string>;
  /**
   * QA-only route over the private desktop-native channel. Absent is the shipped browser flow;
   * `refused` is terminal so a half-attested launch can never fall back to the OS browser.
   */
  readonly backgroundAuth?:
    | { readonly launch: "host"; readonly host: BuilderAuthRouteHost }
    | { readonly launch: "refused" }
    | undefined;
}

export const make = Effect.fn("BuilderGatewayService.make")(function* (
  options: BuilderGatewayServiceOptions = {},
) {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const settings = yield* ServerSettingsService;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const platform = yield* HostProcess.Platform;
  const scope = yield* Effect.scope;
  const agentDir = NodePath.join(stateDir, "builder-pi");

  // Read on every gateway request, so disconnecting stops use at once.
  let builderKey: string | undefined;
  let proxy: BuilderGatewayProxy | undefined;
  let pending: BuilderCallbackListener | undefined;
  const ownedBackgroundTargets = createBuilderAuthTargetOwner({
    release: (targetId) =>
      releaseBuilderAuthTarget(
        options.backgroundAuth?.launch === "host" ? options.backgroundAuth.host : undefined,
        targetId,
        new AbortController().signal,
      ),
  });

  // The QA-only background target outlives no exit path: disconnect, a replaced or rejected sign-in
  // and the service finalizer all release it. A close we cannot confirm is reported, not hidden.
  const releaseOwnedBackgroundTarget: Effect.Effect<"none" | "closed" | "cleanup-failed"> =
    Effect.promise(() => ownedBackgroundTargets.release());

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      // Infallible by construction (`releaseBuilderAuthTarget` absorbs transport errors), so the
      // status is the only signal; it is logged as a fixed line with no target detail.
      const released = yield* releaseOwnedBackgroundTarget;
      if (released === "cleanup-failed")
        yield* Effect.logWarning("Builder.io background target could not be closed");
      yield* Effect.promise(async () => {
        pending?.close();
        await proxy?.close();
      });
    }),
  );

  const ensureProxy = Effect.tryPromise({
    try: async () => {
      proxy ??= await startBuilderGatewayProxy({
        getBuilderToken: () => builderKey,
        ...(options.gatewayBaseUrl === undefined ? {} : { gatewayBaseUrl: options.gatewayBaseUrl }),
      });
      return proxy;
    },
    catch: (cause) => setupError("proxy", "Could not start the Builder.io connection.", cause),
  });

  const runtimeDir = NodePath.join(stateDir, "builder-runtime");
  const ensureRuntime = Effect.tryPromise({
    try: () =>
      options.ensureRuntime
        ? options.ensureRuntime(runtimeDir)
        : ensureBuilderRuntime(runtimeDir, platform),
    catch: (cause) =>
      setupError(
        "runtime",
        cause instanceof Error ? cause.message : "Could not set up Builder.io.",
        cause,
      ),
  });

  const activate = Effect.fn("BuilderGatewayService.activate")(function* (key: string) {
    builderKey = key;
    const binaryPath = yield* ensureRuntime;
    const running = yield* ensureProxy;
    const models = yield* Effect.tryPromise({
      try: () =>
        fetchBuilderGatewayModels({
          gatewayBaseUrl: options.gatewayBaseUrl ?? DEFAULT_BUILDER_GATEWAY_BASE_URL,
        }),
      catch: (cause) =>
        setupError(
          "models",
          cause instanceof Error ? cause.message : "Could not load the Builder.io models.",
          cause,
        ),
    });
    const plan = planBuilderPiProvider({
      hasBuilderToken: true,
      proxy: { baseUrl: running.baseUrl, bearer: running.bearer },
      models,
      agentDir,
      piBinaryPath: binaryPath,
    });
    if (plan.kind === "skipped") {
      return yield* setupError("configure", `Builder.io was not configured (${plan.reason}).`);
    }
    yield* Effect.tryPromise({
      try: () => writeBuilderPiModelsFile(plan),
      catch: (cause) =>
        setupError("configure", "Could not write the Builder.io model list.", cause),
    });
    yield* settings
      .updateProviderInstance(plan.mutation)
      .pipe(
        Effect.mapError((cause) =>
          setupError("configure", "Could not save the Builder.io connection.", cause),
        ),
      );
  });

  const finishSignIn = (listener: BuilderCallbackListener) =>
    Effect.tryPromise({
      try: () => listener.privateKey,
      catch: (cause) =>
        setupError(
          "sign-in",
          cause instanceof Error ? cause.message : "Builder.io sign-in did not finish.",
          cause,
        ),
    }).pipe(
      Effect.flatMap((key) =>
        secrets.set(BUILDER_KEY_SECRET, new TextEncoder().encode(key)).pipe(
          Effect.mapError((cause) =>
            setupError("sign-in", "Could not store the Builder.io key.", cause),
          ),
          Effect.andThen(activate(key)),
        ),
      ),
      Effect.catch((error) =>
        // A replaced or cancelled sign-in is not a failure worth a warning.
        pending === listener
          ? Effect.logWarning("Builder.io sign-in failed", { detail: error.detail })
          : Effect.void,
      ),
      Effect.ensuring(
        Effect.gen(function* () {
          // The route target belongs to this sign-in attempt and never outlives it.
          const released = yield* Effect.promise(() => ownedBackgroundTargets.release(listener));
          if (released === "cleanup-failed")
            yield* Effect.logWarning("Builder.io background target could not be closed");
          yield* Effect.sync(() => {
            if (pending === listener) pending = undefined;
          });
        }),
      ),
    );

  const beginConnect = Effect.fn("BuilderGatewayService.beginConnect")(function* () {
    // Installing first means a missing Node.js fails here, in front of the user, not after sign-in.
    yield* ensureRuntime;
    const route = options.backgroundAuth;
    // A launch that asked for the route but cannot prove isolation is terminal here: never the
    // product path and never a system browser, because either would open a foreground window.
    if (route?.launch === "refused")
      return yield* setupError("sign-in", "Builder.io background sign-in is unavailable.");
    yield* Effect.tryPromise({
      try: () => ownedBackgroundTargets.requireClean(),
      catch: () => setupError("sign-in", "QA_BACKGROUND_AUTH_CLEANUP_FAILED"),
    });
    pending?.close();
    const listener = yield* Effect.tryPromise({
      try: () =>
        startBuilderCallbackListener({
          state: NodeCrypto.randomBytes(24).toString("base64url"),
          timeoutMs: SIGN_IN_TIMEOUT_MS,
        }),
      catch: (cause) =>
        setupError("sign-in", "Could not open a local address for the Builder.io sign-in.", cause),
    });
    pending = listener;
    const authUrl = buildBuilderCliAuthUrl({ callbackUrl: listener.callbackUrl });
    yield* Effect.forkIn(finishSignIn(listener), scope);
    // Daily launches return the same object as before; only a classified QA launch routes.
    if (route?.launch !== "host") return { authUrl };
    const dispatch = yield* Effect.tryPromise({
      try: async () => {
        const result = await dispatchBuilderAuthRoute({
          launch: "host",
          authUrl,
          callbackUrl: listener.callbackUrl,
          host: route.host,
          // The server still owns this sign-in only while this listener is the pending one.
          assertOwnedLease: async () => pending === listener,
        });
        if (result.route !== "host") throw new Error(BACKGROUND_AUTH_ROUTE_REFUSED);
        return result;
      },
      catch: () => setupError("sign-in", "Builder.io background sign-in did not open."),
    }).pipe(
      Effect.onError(() =>
        Effect.sync(() => {
          // No orphan loopback listener when the route refuses or the broker is unavailable.
          if (pending === listener) {
            pending = undefined;
            listener.close();
          }
        }),
      ),
    );
    ownedBackgroundTargets.adopt(dispatch.targetId, listener);
    if (pending !== listener) {
      const released = yield* Effect.promise(() => ownedBackgroundTargets.release(listener));
      return yield* setupError(
        "sign-in",
        released === "cleanup-failed"
          ? "QA_BACKGROUND_AUTH_CLEANUP_FAILED"
          : "Builder.io background sign-in is no longer current.",
      );
    }
    return { authUrl, route: "host" as const };
  });

  const disconnect = Effect.fn("BuilderGatewayService.disconnect")(function* () {
    const released = yield* releaseOwnedBackgroundTarget;
    pending?.close();
    pending = undefined;
    builderKey = undefined;
    yield* secrets
      .remove(BUILDER_KEY_SECRET)
      .pipe(
        Effect.mapError((cause) =>
          setupError("disconnect", "Could not remove the stored Builder.io key.", cause),
        ),
      );
    yield* settings
      .updateProviderInstance(removeBuilderPiProviderMutation())
      .pipe(
        Effect.mapError((cause) =>
          setupError("disconnect", "Could not remove the Builder.io connection.", cause),
        ),
      );
    // Reported after the provider is removed, so a leaked target never blocks signing out.
    if (released === "cleanup-failed")
      return yield* setupError(
        "disconnect",
        "Builder.io disconnected, but its background target could not be closed.",
      );
  });

  // The proxy address and bearer are per run, so a stored key re-creates the instance each start.
  const restore = secrets.get(BUILDER_KEY_SECRET).pipe(
    Effect.mapError((cause) => setupError("restore", "Could not read the Builder.io key.", cause)),
    Effect.flatMap((stored) =>
      Option.isSome(stored) ? activate(new TextDecoder().decode(stored.value)) : Effect.void,
    ),
    Effect.catch((error) =>
      Effect.logWarning("Builder.io connection was not restored", { detail: error.detail }),
    ),
  );
  yield* Effect.forkIn(settings.ready.pipe(Effect.ignore, Effect.andThen(restore)), scope);

  return BuilderGatewayService.of({ beginConnect: beginConnect(), disconnect: disconnect() });
});

// The QA route needs the one shared desktop-native endpoint; when it is absent the classification
// degrades to "refused" (terminal), never to the product browser path.
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const routeHost = yield* Effect.serviceOption(DesktopNativeRouteHost.DesktopNativeRouteHost);
    const declared = config.builderAuthRoute;
    const backgroundAuth =
      declared === "refused"
        ? ({ launch: "refused" } as const)
        : declared === "host" && Option.isSome(routeHost)
          ? ({ launch: "host", host: routeHost.value } as const)
          : declared === "host"
            ? ({ launch: "refused" } as const)
            : undefined;
    return Layer.effect(
      BuilderGatewayService,
      make(backgroundAuth === undefined ? {} : { backgroundAuth }),
    );
  }),
);
