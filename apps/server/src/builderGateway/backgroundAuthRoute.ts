// @effect-diagnostics nodeBuiltinImport:off -- Nothing here touches Node; this module is a plain
// promise boundary so it can be exercised offline without an Effect runtime.
/** The QA-only half of "Connect Builder.io": instead of handing the minted `/cli-auth` URL to the */
export const BACKGROUND_AUTH_ROUTE_REFUSED = "QA_BACKGROUND_AUTH_ROUTE_REFUSED";
const BACKGROUND_AUTH_CLEANUP_FAILED = "QA_BACKGROUND_AUTH_CLEANUP_FAILED";
const refuseCleanup = (): never => {
  throw new Error(BACKGROUND_AUTH_CLEANUP_FAILED);
};

import { parseBuilderCliAuthMint } from "../../../../packages/shared/src/builderAuthMint.ts";
export { parseBuilderCliAuthMint } from "../../../../packages/shared/src/builderAuthMint.ts";
const refuse = (): never => {
  throw new Error(BACKGROUND_AUTH_ROUTE_REFUSED);
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
export type BuilderAuthRouteFailure = "refused" | "unavailable" | "invalid";

/**
 * The desktop-owned counterpart reached over the private channel. `route` opens the URL in an
 * owned, non-activating background target and answers with that target's identity; `release` closes
 * exactly that target. Both are attempts, never authentication acceptance.
 */
export interface BuilderAuthRouteHost {
  route(
    input: Readonly<{ authUrl: string; callbackUrl: string }>,
    signal: AbortSignal,
  ): Promise<unknown>;
  release(targetId: string, signal: AbortSignal): Promise<unknown>;
}

export interface BackgroundAuthRoute {
  /** One attempt, one target. Resolves with the owned target id; refuses on every failure path. */
  readonly open: () => Promise<Readonly<{ targetId: string }>>;
}

const targetIdOf = (value: unknown): string | undefined => {
  if (!isRecord(value) || value.status !== "opened") return undefined;
  const targetId = value.targetId;
  return typeof targetId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(targetId)
    ? targetId
    : undefined;
};

/** Closes one owned target. Safe after a broken channel; the host also cleans up at exit. */
export async function releaseBuilderAuthTarget(
  host: BuilderAuthRouteHost | undefined,
  targetId: string,
  signal: AbortSignal,
): Promise<Readonly<{ status: "closed" | "cleanup-failed" }>> {
  try {
    const result = await host?.release(targetId, signal);
    return isRecord(result) && result.status === "closed"
      ? { status: "closed" }
      : { status: "cleanup-failed" };
  } catch {
    return { status: "cleanup-failed" };
  }
}

/** One-shot route. `assertOwnedLease` is the caller's attestation that this process still owns the */
export function createBackgroundAuthRoute(input: {
  readonly authUrl: unknown;
  readonly callbackUrl: unknown;
  readonly host: BuilderAuthRouteHost | undefined;
  readonly assertOwnedLease: () => Promise<boolean | undefined>;
  readonly signal?: AbortSignal;
}): BackgroundAuthRoute {
  // Capture immutable values now: mutating the caller's options object or replacing a getter
  // cannot redirect a run after the service built it.
  const authUrl = input.authUrl;
  const callbackUrl = input.callbackUrl;
  const host = input.host;
  const assertOwnedLease = input.assertOwnedLease;
  const signal = input.signal ?? new AbortController().signal;
  let state: "unused" | "terminal" = "unused";
  let cleanupFailed = false;

  const openTarget = async (): Promise<Readonly<{ targetId: string }>> => {
    const mint = parseBuilderCliAuthMint(authUrl, callbackUrl);
    if (!host) return refuse();
    if ((await assertOwnedLease()) !== true) refuse();
    const opened = targetIdOf(await host.route(mint, signal));
    if (opened === undefined) return refuse();
    let owned = false;
    try {
      if (signal.aborted || (await assertOwnedLease()) !== true) refuse();
      owned = true;
    } finally {
      // The lease moved (or the check threw) after the target appeared, so this run cannot own it.
      if (!owned) {
        const cleanup = await releaseBuilderAuthTarget(host, opened, new AbortController().signal);
        cleanupFailed = cleanup.status !== "closed";
      }
    }
    return Object.freeze({ targetId: opened });
  };

  return Object.freeze({
    async open() {
      if (state !== "unused") refuse();
      // Every attempt is terminal, including a validation, lease or transport failure.
      state = "terminal";
      try {
        return await openTarget();
      } catch {
        if (cleanupFailed) return refuseCleanup();
        return refuse();
      }
    },
  });
}

export type BackgroundAuthDispatch =
  | Readonly<{ route: "external" }>
  | Readonly<{ route: "host"; targetId: string }>;

/** The server-side decision `BuilderGatewayService.beginConnect` makes. `launch` is the bootstrap */
export async function dispatchBuilderAuthRoute(input: {
  readonly launch: "absent" | "refused" | "host";
  readonly authUrl: unknown;
  readonly callbackUrl: unknown;
  readonly host: BuilderAuthRouteHost | undefined;
  readonly assertOwnedLease: () => Promise<boolean | undefined>;
  readonly signal?: AbortSignal;
}): Promise<BackgroundAuthDispatch> {
  const launch = input.launch;
  const authUrl = input.authUrl;
  const callbackUrl = input.callbackUrl;
  const host = input.host;
  const assertOwnedLease = input.assertOwnedLease;
  const signal = input.signal;
  if (launch === "absent") return Object.freeze({ route: "external" });
  if (launch !== "host") return refuse();
  const route = createBackgroundAuthRoute({
    authUrl,
    callbackUrl,
    host,
    assertOwnedLease,
    ...(signal === undefined ? {} : { signal }),
  });
  const opened = await route.open();
  return Object.freeze({ route: "host", targetId: opened.targetId });
}
