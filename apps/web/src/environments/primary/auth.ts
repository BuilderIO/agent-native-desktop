import {
  markedTextEnglish,
  type MarkedText,
  thrownErrorMessage,
} from "@t3tools/client-runtime/errors";
import type { AuthBrowserSessionResult, AuthSessionState } from "@t3tools/contracts/auth";
import {
  EnvironmentHttpCommonError,
  type EnvironmentHttpCommonError as EnvironmentHttpCommonErrorType,
} from "@t3tools/contracts/environmentHttp";
import { PRIMARY_LOCAL_ENVIRONMENT_ID } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HttpClientError from "effect/http/HttpClientError";

import {
  getPairingTokenFromUrl,
  stripPairingTokenFromUrl as stripPairingTokenUrl,
} from "@t3tools/shared/remote";

import { PrimaryEnvironmentHttpClient } from "./httpClient";
import { readDesktopPrimaryBearerToken } from "./desktopAuth";
import { runPrimaryHttp } from "../../lib/runtime";
import { getMessages, msg } from "gt-react";

const PrimaryEnvironmentRequestOperation = Schema.Literals([
  "fetch-session-state",
  "exchange-bootstrap-credential",
  "fetch-environment-descriptor",
  "create-pairing-credential",
  "list-pairing-links",
  "revoke-pairing-link",
  "list-client-sessions",
  "revoke-client-session",
  "revoke-other-client-sessions",
]);
type PrimaryEnvironmentRequestOperation = typeof PrimaryEnvironmentRequestOperation.Type;

export class PrimaryEnvironmentRequestError extends Schema.TaggedError<PrimaryEnvironmentRequestError>()(
  "PrimaryEnvironmentRequestError",
  {
    operation: PrimaryEnvironmentRequestOperation,
    status: Schema.Number,
    pairingLinkId: Schema.optional(Schema.String),
    sessionId: Schema.optional(Schema.String),
    cause: Schema.Defect(),
  },
) {
  static fromCause(input: {
    readonly operation: PrimaryEnvironmentRequestOperation;
    readonly cause: unknown;
    readonly pairingLinkId?: string;
    readonly sessionId?: string;
  }): PrimaryEnvironmentRequestError {
    const status = readHttpApiStatus(input.cause) ?? 500;
    return new PrimaryEnvironmentRequestError({
      operation: input.operation,
      status,
      ...(input.pairingLinkId !== undefined ? { pairingLinkId: input.pairingLinkId } : {}),
      ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
      cause: input.cause,
    });
  }

  override get message(): string {
    return markedTextEnglish(this.i18nMessage);
  }

  get i18nMessage(): MarkedText {
    return [
      msg`Primary environment request failed during ${{ operation: this.operation }} (HTTP ${{ status: this.status }}).`,
    ];
  }
}

const isPrimaryEnvironmentRequestError = Schema.is(PrimaryEnvironmentRequestError);

export class PrimaryEnvironmentPairingCredentialRejectedError extends Schema.TaggedError<PrimaryEnvironmentPairingCredentialRejectedError>()(
  "PrimaryEnvironmentPairingCredentialRejectedError",
  {
    providedLength: Schema.Number,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return markedTextEnglish(this.i18nMessage);
  }

  get i18nMessage(): MarkedText {
    return [msg("Invalid pairing token. Check the token and try again.")];
  }
}

export class PrimaryEnvironmentAuthSessionTimeoutError extends Schema.TaggedError<PrimaryEnvironmentAuthSessionTimeoutError>()(
  "PrimaryEnvironmentAuthSessionTimeoutError",
  {
    timeoutMs: Schema.Number,
    elapsedMs: Schema.Number,
  },
) {
  override get message(): string {
    return markedTextEnglish(this.i18nMessage);
  }

  get i18nMessage(): MarkedText {
    return [msg("Timed out waiting for authenticated session after bootstrap.")];
  }
}

export class PrimaryEnvironmentPairingCredentialRequiredError extends Schema.TaggedError<PrimaryEnvironmentPairingCredentialRequiredError>()(
  "PrimaryEnvironmentPairingCredentialRequiredError",
  {
    providedLength: Schema.Number,
  },
) {
  override get message(): string {
    return markedTextEnglish(this.i18nMessage);
  }

  get i18nMessage(): MarkedText {
    return [msg("Enter a pairing token to continue.")];
  }
}

const isEnvironmentHttpCommonError = Schema.is(EnvironmentHttpCommonError);

type ServerAuthGateState =
  | { status: "authenticated" }
  | {
      status: "requires-auth";
      auth: AuthSessionState["auth"];
      errorMessage?: string;
    };

interface StartupAttempt {
  readonly urlCredential: string | null;
  readonly controller: AbortController;
  readonly answer: Promise<ServerAuthGateState>;
  readonly overdue: Promise<void>;
  answered: boolean;
}

// Lives outside React and the router: only a retry or a new credential replaces it, and its answer
// is kept so that the redirect to the sign-in page still sees the explanation.
let startupAttempt: StartupAttempt | null = null;
let lastExchange: { readonly credential: string; readonly result: Promise<unknown> } | null = null;
let explicitPairingRequested = false;
const AUTH_SESSION_ESTABLISH_TIMEOUT_MS = 2_000;
const AUTH_SESSION_ESTABLISH_STEP_MS = 100;

export function peekPairingTokenFromUrl(): string | null {
  return getPairingTokenFromUrl(new URL(window.location.href));
}

export function stripPairingTokenFromUrl() {
  const url = new URL(window.location.href);
  const next = stripPairingTokenUrl(url);
  if (next.toString() === url.toString()) {
    return;
  }
  window.history.replaceState(window.history.state, document.title, next.toString());
}

export function takePairingTokenFromUrl(): string | null {
  const token = peekPairingTokenFromUrl();
  if (!token) {
    return null;
  }
  stripPairingTokenFromUrl();
  return token;
}

function getDesktopBootstrapCredential(): string | null {
  // DesktopBackendConfiguration gives primary and WSL the same bootstrap token.
  const bootstraps = window.desktopBridge?.getLocalEnvironmentBootstraps() ?? [];
  const primary = bootstraps.find((entry) => entry.id === PRIMARY_LOCAL_ENVIRONMENT_ID);
  return typeof primary?.bootstrapToken === "string" && primary.bootstrapToken.length > 0
    ? primary.bootstrapToken
    : null;
}

/** Asks once. Another device can revoke the desktop app's session; then the app signs in again. */
export const requestSessionStateEffect = Effect.gen(function* () {
  const client = yield* PrimaryEnvironmentHttpClient;
  const request = client.auth.session({ headers: {} });
  // Read first, so a token another caller has since replaced is not dropped too. The requests
  // read it themselves and report why it can't be loaded.
  const token = yield* Effect.promise(() => readDesktopPrimaryBearerToken().catch(() => null));
  const session = yield* request;
  if (session.authenticated || !token) return session;
  yield* Effect.promise(
    () =>
      window.desktopBridge?.getLocalEnvironmentBearerToken(token).catch(() => null) ??
      Promise.resolve(null),
  );
  return yield* request;
});

export async function fetchSessionState(signal?: AbortSignal): Promise<AuthSessionState> {
  return retryTransientBootstrap(
    () =>
      firstAnswer(async () => {
        try {
          return await runPrimaryHttp(
            PrimaryEnvironmentHttpClient.pipe(
              Effect.flatMap((client) => client.auth.session({ headers: {} })),
            ),
            signal && { signal },
          );
        } catch (error) {
          throw PrimaryEnvironmentRequestError.fromCause({
            operation: "fetch-session-state",
            cause: error,
          });
        }
      }, signal),
    signal,
  );
}

function readHttpApiStatus(error: unknown): number | null {
  if (isEnvironmentHttpCommonError(error)) {
    return readEnvironmentHttpErrorStatus(error);
  }
  return HttpClientError.isHttpClientError(error) && error.response !== undefined
    ? error.response.status
    : null;
}

function readEnvironmentHttpErrorStatus(error: EnvironmentHttpCommonErrorType): number {
  switch (error._tag) {
    case "EnvironmentRequestInvalidError":
      return 400;
    case "EnvironmentAuthInvalidError":
      return 401;
    case "EnvironmentScopeRequiredError":
    case "EnvironmentOperationForbiddenError":
    case "EnvironmentConnectApprovalPendingError":
      return 403;
    case "EnvironmentResourceNotFoundError":
      return 404;
    case "EnvironmentInternalError":
      return 500;
  }
}

// Sent once: after a lost answer the server may already have spent a one-time credential.
async function exchangeBootstrapCredential(credential: string): Promise<AuthBrowserSessionResult> {
  try {
    return await runPrimaryHttp(
      PrimaryEnvironmentHttpClient.pipe(
        Effect.flatMap((client) => client.auth.browserSession({ payload: { credential } })),
      ),
    );
  } catch (error) {
    if (
      isEnvironmentHttpCommonError(error) &&
      error._tag === "EnvironmentAuthInvalidError" &&
      error.reason === "invalid_credential"
    ) {
      throw new PrimaryEnvironmentPairingCredentialRejectedError({
        providedLength: credential.length,
        cause: error,
      });
    }
    throw PrimaryEnvironmentRequestError.fromCause({
      operation: "exchange-bootstrap-credential",
      cause: error,
    });
  }
}

// A retried startup joins the exchange an earlier attempt already sent, and a different credential
// waits for it so that the later one's cookie wins.
function exchangeStartupCredential(credential: string, reusable: boolean): Promise<unknown> {
  if (lastExchange?.credential !== credential) {
    const send = () => exchangeBootstrapCredential(credential);
    const previous = lastExchange?.result.catch(() => undefined) ?? Promise.resolve();
    lastExchange = {
      credential,
      result: previous.then(() => (reusable ? retryTransientBootstrap(send) : send())),
    };
  }
  return lastExchange.result;
}

async function waitForAuthenticatedSessionAfterBootstrap(
  signal?: AbortSignal,
): Promise<AuthSessionState> {
  const startedAt = Date.now();

  while (true) {
    const session = await fetchSessionState(signal);
    if (session.authenticated) {
      return session;
    }

    const elapsedMs = Date.now() - startedAt;
    if (elapsedMs >= AUTH_SESSION_ESTABLISH_TIMEOUT_MS) {
      throw new PrimaryEnvironmentAuthSessionTimeoutError({
        timeoutMs: AUTH_SESSION_ESTABLISH_TIMEOUT_MS,
        elapsedMs,
      });
    }

    await waitForBootstrapRetry(AUTH_SESSION_ESTABLISH_STEP_MS);
  }
}

const TRANSIENT_BOOTSTRAP_STATUS_CODES = new Set([502, 503, 504]);
const BOOTSTRAP_RETRY_STEP_MS = 500;
const BOOTSTRAP_RETRY_SLOW_STEP_MS = 5_000;
const STARTUP_OVERDUE_MS = 15_000;
const UNANSWERED_REQUEST_MS = 30_000;

// Covers a request the backend accepted and lost. The earlier ones stay open, so a backend that is
// only slow is never cut off, and the wait doubles to stay below the browser's connection limit.
function firstAnswer<T>(ask: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>;
    const askWithin = (waitMs: number) => {
      timer = setTimeout(() => {
        if (!signal?.aborted) askWithin(waitMs * 2);
      }, waitMs);
      void ask()
        .then(resolve, reject)
        .finally(() => clearTimeout(timer));
    };
    askWithin(UNANSWERED_REQUEST_MS);
  });
}

async function retryTransientBootstrap<T>(
  operation: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const startedAt = Date.now();
  while (true) {
    try {
      return await operation();
    } catch (error) {
      if (!isTransientBootstrapError(error)) {
        throw error;
      }
      await waitForBootstrapRetry(
        Date.now() - startedAt < STARTUP_OVERDUE_MS
          ? BOOTSTRAP_RETRY_STEP_MS
          : BOOTSTRAP_RETRY_SLOW_STEP_MS,
      );
      signal?.throwIfAborted();
    }
  }
}

function waitForBootstrapRetry(delayMs: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, delayMs);
  });
}

function isTransientBootstrapError(error: unknown): boolean {
  if (isPrimaryEnvironmentRequestError(error)) {
    return TRANSIENT_BOOTSTRAP_STATUS_CODES.has(error.status) || isTransportError(error.cause);
  }

  return error instanceof TypeError;
}

function isTransportError(error: unknown): boolean {
  return HttpClientError.isHttpClientError(error) && error.reason._tag === "TransportError";
}

async function bootstrapServerAuth(
  urlCredential: string | null,
  signal: AbortSignal,
): Promise<ServerAuthGateState> {
  const currentSession = await fetchSessionState(signal);
  signal.throwIfAborted();
  if (explicitPairingRequested) {
    return { status: "requires-auth", auth: currentSession.auth };
  }
  if (currentSession.authenticated && !urlCredential) {
    return { status: "authenticated" };
  }

  const bootstrapCredential = urlCredential ?? getDesktopBootstrapCredential();
  if (!bootstrapCredential) {
    return {
      status: "requires-auth",
      auth: currentSession.auth,
    };
  }

  try {
    await exchangeStartupCredential(bootstrapCredential, urlCredential === null);
    await waitForAuthenticatedSessionAfterBootstrap(signal);
    return { status: "authenticated" };
  } catch (error) {
    const m = await getMessages();
    return {
      status: "requires-auth",
      auth: currentSession.auth,
      errorMessage: thrownErrorMessage(error, m) ?? m(msg("Authentication failed.")),
    };
  }
}

export async function submitServerAuthCredential(credential: string): Promise<void> {
  const trimmedCredential = credential.trim();
  if (!trimmedCredential) {
    throw new PrimaryEnvironmentPairingCredentialRequiredError({
      providedLength: credential.length,
    });
  }

  await exchangeBootstrapCredential(trimmedCredential);
  await waitForAuthenticatedSessionAfterBootstrap();
  explicitPairingRequested = false;
  startStartupAttempt(null, async () => ({ status: "authenticated" }));
  stripPairingTokenFromUrl();
}

export class StartupSlowError extends Schema.TaggedError<StartupSlowError>()(
  "StartupSlowError",
  {},
) {}

export const isStartupSlowError = Schema.is(StartupSlowError);

function startStartupAttempt(
  urlCredential: string | null,
  run: (signal: AbortSignal) => Promise<ServerAuthGateState> = (signal) =>
    bootstrapServerAuth(urlCredential, signal),
): StartupAttempt {
  startupAttempt?.controller.abort();
  const controller = new AbortController();
  const attempt: StartupAttempt = {
    urlCredential,
    controller,
    answer: run(controller.signal),
    overdue: waitForBootstrapRetry(STARTUP_OVERDUE_MS),
    answered: false,
  };
  attempt.answer.then(
    () => {
      attempt.answered = true;
    },
    () => undefined,
  );
  startupAttempt = attempt;
  return attempt;
}

function currentStartupAttempt(): StartupAttempt {
  // Preserve explicit grant replacement across the auth-gate reload triggered by token removal.
  const wasExplicit = explicitPairingRequested;
  if (window.location.pathname.replace(/\/+$/, "") !== "/pair") {
    explicitPairingRequested = false;
  } else if (peekPairingTokenFromUrl()) {
    explicitPairingRequested = true;
  }

  // The sign-in page submits an explicit pairing token itself, so it stays in the URL.
  const urlCredential = explicitPairingRequested ? null : takePairingTokenFromUrl();
  // Taking the token can reload the auth gate at once, so look at the attempt only afterwards.
  if (!startupAttempt || urlCredential || wasExplicit !== explicitPairingRequested) {
    return startStartupAttempt(urlCredential);
  }
  return startupAttempt;
}

/** Rejects with StartupSlowError once the attempt is overdue; the attempt itself carries on. */
export async function resolveInitialServerAuthGateState(): Promise<ServerAuthGateState> {
  const attempt = currentStartupAttempt();
  const overdue = attempt.overdue.then((): never => {
    throw new StartupSlowError();
  });
  try {
    return await Promise.race([attempt.answer, overdue]);
  } catch (error) {
    // A route load that was waiting on a replaced attempt follows the new one.
    if (startupAttempt && startupAttempt !== attempt) return resolveInitialServerAuthGateState();
    throw error;
  }
}

export function startupAnswer(): Promise<ServerAuthGateState> {
  return currentStartupAttempt().answer;
}

/** Replaces an attempt that is still pending or failed, keeping its pairing token. */
export function retryStartup(): Promise<ServerAuthGateState> {
  const attempt = currentStartupAttempt();
  return attempt.answered ? attempt.answer : startStartupAttempt(attempt.urlCredential).answer;
}

export function __resetServerAuthBootstrapForTests() {
  startupAttempt?.controller.abort();
  startupAttempt = null;
  lastExchange = null;
  explicitPairingRequested = false;
}
