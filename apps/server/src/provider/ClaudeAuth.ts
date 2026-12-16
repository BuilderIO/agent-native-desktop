// @effect-diagnostics nodeBuiltinImport:off globalTimersInEffect:off - Interactive `claude auth login` subprocess with stdin code submission and stdout URL streaming.
import * as NodeChildProcess from "node:child_process";

import {
  ProviderSetupError,
  type ProviderAuthState,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import type { ProviderAuthController } from "@t3tools/provider-core/server/auth";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as SubscriptionRef from "effect/SubscriptionRef";

const SIGN_IN_URL_PATTERN = /https:\/\/[^\s"'<>]+/iu;
const LOGIN_TIMEOUT_MS = 10 * 60_000;

export interface ClaudeAuthChildProcess {
  readonly stdout: NodeJS.ReadableStream | null;
  readonly stderr: NodeJS.ReadableStream | null;
  readonly stdin: NodeJS.WritableStream | null;
  readonly kill: (signal?: NodeJS.Signals) => boolean;
  readonly on: {
    (event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
    (event: "error", listener: (error: Error) => void): void;
  };
}

export type ClaudeAuthSpawn = (
  command: string,
  args: ReadonlyArray<string>,
  options: { readonly env: NodeJS.ProcessEnv },
) => ClaudeAuthChildProcess;

const defaultSpawn: ClaudeAuthSpawn = (command, args, options) =>
  NodeChildProcess.spawn(command, [...args], {
    env: options.env,
    stdio: ["pipe", "pipe", "pipe"],
  });

export function extractClaudeAuthUrl(output: string): string | null {
  const match = SIGN_IN_URL_PATTERN.exec(output);
  if (!match) return null;
  const candidate = match[0].replace(/[.,;:!?)]+$/u, "");
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * `claude auth login` only takes the `code#state` text from its sign-in page. Anything else,
 * including the localhost or sign-in address, gets an error line and leaves it waiting.
 */
function pastedCodeProblem(pasted: string): string | null {
  if (/^https?:\/\//iu.test(pasted)) {
    return "That's a web address, not the sign-in code. Open the sign-in page again and paste the code it shows.";
  }
  const [code, state] = pasted.split("#");
  if (!code || !state) {
    return "That isn't the full code. Copy all of it, including the # in the middle, and paste it again.";
  }
  return null;
}

interface ActiveFlow {
  readonly flowId: string;
  readonly child: ClaudeAuthChildProcess;
  readonly stop: () => void;
  cancelled: boolean;
  verifying: boolean;
}

export const makeClaudeAuthController = Effect.fn("makeClaudeAuthController")(function* (input: {
  readonly instanceId: ProviderInstanceId;
  readonly resolveBinaryPath: Effect.Effect<string>;
  readonly environment: NodeJS.ProcessEnv;
  readonly onAuthChanged: Effect.Effect<void>;
  readonly spawn?: ClaudeAuthSpawn;
}) {
  const random = yield* SecureRandom.SecureRandom;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const spawn = input.spawn ?? defaultSpawn;

  const idleState = (message: string | null = null): ProviderAuthState => ({
    instanceId: input.instanceId,
    phase: "idle",
    flowId: null,
    authorizationUrl: null,
    expiresAt: null,
    message,
    interaction: null,
    credentialOwner: "provider",
  });

  const stateRef = yield* SubscriptionRef.make<ProviderAuthState>(idleState());
  let active: ActiveFlow | undefined;
  let disposed = false;
  let completionFiber: Fiber.Fiber<void, never> | undefined;

  const stopActive = () => {
    const current = active;
    if (!current) return;
    current.cancelled = true;
    active = undefined;
    current.stop();
  };

  const cancelCompletion = Effect.suspend(() => {
    const fiber = completionFiber;
    completionFiber = undefined;
    return fiber ? Fiber.interrupt(fiber).pipe(Effect.ignore) : Effect.void;
  });

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      disposed = true;
      stopActive();
    }).pipe(Effect.andThen(cancelCompletion)),
  );

  const publish = (next: ProviderAuthState, guard?: () => boolean) => {
    runFork(
      Effect.suspend(() =>
        disposed || (guard !== undefined && !guard())
          ? Effect.void
          : SubscriptionRef.set(stateRef, next),
      ),
    );
  };

  const start: ProviderAuthController["start"] = Effect.fn("ClaudeAuth.start")(function* (
    _ownerSessionId: string,
    stopSessions?: Effect.Effect<void, ProviderSetupError>,
  ) {
    stopActive();
    yield* cancelCompletion;
    const binaryPath = yield* input.resolveBinaryPath;
    const flowId = `claude-auth-${yield* random.uuidV4()}`;
    const starting: ProviderAuthState = {
      instanceId: input.instanceId,
      phase: "starting",
      flowId,
      authorizationUrl: null,
      expiresAt: null,
      message: "Opening Claude sign-in...",
      interaction: null,
      credentialOwner: "provider",
    };
    yield* SubscriptionRef.set(stateRef, starting);

    const child = yield* Effect.try({
      try: () =>
        spawn(binaryPath, ["auth", "login", "--claudeai"], {
          env: input.environment,
        }),
      catch: (cause) =>
        new ProviderSetupError({
          instanceId: input.instanceId,
          operation: "start",
          detail: "Could not start Claude sign-in. Make sure Claude is installed and try again.",
          cause,
        }),
    }).pipe(
      Effect.tapError((error) =>
        SubscriptionRef.set(stateRef, {
          ...starting,
          phase: "failed",
          message: error.detail,
        }),
      ),
    );

    let timer: ReturnType<typeof setTimeout> | undefined;
    let waitingFallback: ReturnType<typeof setTimeout> | undefined;
    const flow: ActiveFlow = {
      flowId,
      child,
      cancelled: false,
      verifying: false,
      stop: () => {
        if (waitingFallback !== undefined) {
          clearTimeout(waitingFallback);
          waitingFallback = undefined;
        }
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
        try {
          child.kill("SIGTERM");
        } catch {
          // Process already exited.
        }
      },
    };
    active = flow;

    let outputBuffer = "";
    let publishedUrl: string | null = null;
    const handleChunk = (chunk: string | Buffer) => {
      if (active !== flow || flow.cancelled || flow.verifying) return;
      outputBuffer = (outputBuffer + chunk.toString()).slice(-16_384);
      if (publishedUrl !== null) return;
      const url = extractClaudeAuthUrl(outputBuffer);
      if (url === null) return;
      publishedUrl = url;
      publish(
        {
          instanceId: input.instanceId,
          phase: "waiting",
          flowId,
          authorizationUrl: url,
          expiresAt: null,
          message: "Finish signing in to Claude in your browser.",
          interaction: {
            type: "browser",
            id: flowId,
            url,
            requiresConsent: false,
            acceptsCallback: true,
          },
          credentialOwner: "provider",
        },
        () => active === flow && !flow.cancelled && !flow.verifying,
      );
    };

    child.stdout?.on("data", handleChunk);
    child.stderr?.on("data", handleChunk);
    // A late paste into a CLI that just exited can emit EPIPE on stdin; handle it instead of crashing.
    child.stdin?.on("error", () => {});

    // Move out of "starting" if the CLI opened the browser without printing a fallback URL.
    waitingFallback = setTimeout(() => {
      if (active !== flow || flow.cancelled || flow.verifying || publishedUrl !== null) return;
      publish(
        {
          instanceId: input.instanceId,
          phase: "waiting",
          flowId,
          authorizationUrl: null,
          expiresAt: null,
          message: "Finish signing in to Claude in your browser.",
          interaction: null,
          credentialOwner: "provider",
        },
        () => active === flow && !flow.cancelled && !flow.verifying,
      );
    }, 1_500);
    waitingFallback.unref();

    timer = setTimeout(() => {
      if (active !== flow) return;
      active = undefined;
      flow.cancelled = true;
      flow.stop();
      publish(
        {
          instanceId: input.instanceId,
          phase: "failed",
          flowId,
          authorizationUrl: null,
          expiresAt: null,
          message: "Claude sign-in timed out. Try again.",
          interaction: null,
          credentialOwner: "provider",
        },
        () => active === undefined,
      );
    }, LOGIN_TIMEOUT_MS);
    timer.unref();

    child.on("error", () => {
      if (waitingFallback !== undefined) clearTimeout(waitingFallback);
      if (timer !== undefined) clearTimeout(timer);
      if (active !== flow || flow.cancelled) return;
      active = undefined;
      publish(
        {
          instanceId: input.instanceId,
          phase: "failed",
          flowId,
          authorizationUrl: null,
          expiresAt: null,
          message: "Could not start Claude sign-in. Try again.",
          interaction: null,
          credentialOwner: "provider",
        },
        () => active === undefined,
      );
    });

    child.on("exit", (code) => {
      if (waitingFallback !== undefined) clearTimeout(waitingFallback);
      if (timer !== undefined) clearTimeout(timer);
      if (active !== flow) return;
      active = undefined;
      if (flow.cancelled || disposed) return;
      if (code === 0) {
        const succeeded: ProviderAuthState = {
          instanceId: input.instanceId,
          phase: "succeeded",
          flowId,
          authorizationUrl: null,
          expiresAt: null,
          message: null,
          interaction: null,
          credentialOwner: "provider",
        };
        const fiber = runFork(
          (stopSessions ? stopSessions.pipe(Effect.ignore) : Effect.void).pipe(
            Effect.andThen(
              Effect.suspend(() =>
                disposed || active !== undefined
                  ? Effect.void
                  : SubscriptionRef.set(stateRef, succeeded).pipe(
                      Effect.andThen(input.onAuthChanged.pipe(Effect.ignore)),
                    ),
              ),
            ),
            Effect.ensuring(
              Effect.sync(() => {
                if (completionFiber === fiber) completionFiber = undefined;
              }),
            ),
          ),
        );
        completionFiber = fiber;
      } else {
        publish(
          {
            instanceId: input.instanceId,
            phase: "failed",
            flowId,
            authorizationUrl: null,
            expiresAt: null,
            message: "Claude sign-in did not finish. Try again.",
            interaction: null,
            credentialOwner: "provider",
          },
          () => active === undefined,
        );
      }
    });

    return starting;
  });

  const complete: ProviderAuthController["complete"] = Effect.fn("ClaudeAuth.complete")(function* (
    _ownerSessionId,
    { flowId, callbackUrl },
  ) {
    const current = active;
    if (!current || current.flowId !== flowId) {
      return yield* new ProviderSetupError({
        instanceId: input.instanceId,
        operation: "complete",
        detail: "This Claude sign-in attempt is no longer active. Start sign-in again.",
      });
    }
    const trimmed = callbackUrl.trim();
    if (!trimmed) {
      return yield* new ProviderSetupError({
        instanceId: input.instanceId,
        operation: "complete",
        detail: "Paste the sign-in code from Claude first.",
      });
    }
    if (!current.child.stdin) {
      return yield* new ProviderSetupError({
        instanceId: input.instanceId,
        operation: "complete",
        detail: "This Claude sign-in cannot accept a pasted code. Try signing in again.",
      });
    }
    // Checked before writing so the flow stays "waiting" and the code box stays on screen.
    const problem = pastedCodeProblem(trimmed);
    if (problem !== null) {
      return yield* new ProviderSetupError({
        instanceId: input.instanceId,
        operation: "validate",
        detail: problem,
      });
    }
    // Move to "verifying" before writing so an immediate CLI exit cannot be overwritten back to
    // "verifying" by this call.
    const previous = yield* SubscriptionRef.get(stateRef);
    if (active !== current || current.cancelled) {
      return yield* new ProviderSetupError({
        instanceId: input.instanceId,
        operation: "complete",
        detail: "This Claude sign-in attempt is no longer active. Start sign-in again.",
      });
    }
    current.verifying = true;
    const verifying: ProviderAuthState = {
      ...previous,
      phase: "verifying",
      message: "Finishing Claude sign-in...",
    };
    yield* SubscriptionRef.set(stateRef, verifying);
    yield* Effect.try({
      try: () => {
        current.child.stdin!.write(`${trimmed}\n`);
      },
      catch: (cause) =>
        new ProviderSetupError({
          instanceId: input.instanceId,
          operation: "complete",
          detail: "Could not send the sign-in code to Claude. Try signing in again.",
          cause,
        }),
    }).pipe(
      Effect.tapError(() =>
        Effect.suspend(() => {
          if (active !== current || current.cancelled) return Effect.void;
          current.verifying = false;
          return SubscriptionRef.set(stateRef, previous);
        }),
      ),
    );
    return yield* SubscriptionRef.get(stateRef);
  });

  const cancel: ProviderAuthController["cancel"] = Effect.fn("ClaudeAuth.cancel")(
    function* (_ownerSessionId, flowId) {
      if (active && active.flowId === flowId) {
        stopActive();
        const cancelled: ProviderAuthState = {
          instanceId: input.instanceId,
          phase: "cancelled",
          flowId,
          authorizationUrl: null,
          expiresAt: null,
          message: "Sign-in cancelled.",
          interaction: null,
          credentialOwner: "provider",
        };
        yield* SubscriptionRef.set(stateRef, cancelled);
        return cancelled;
      }
      return yield* SubscriptionRef.get(stateRef);
    },
  );

  const logout: ProviderAuthController["logout"] = Effect.fn("ClaudeAuth.logout")(
    function* (stopSessions) {
      stopActive();
      yield* cancelCompletion;
      yield* stopSessions;
      const binaryPath = yield* input.resolveBinaryPath;
      yield* Effect.tryPromise({
        try: () =>
          new Promise<void>((resolve, reject) => {
            const child = spawn(binaryPath, ["auth", "logout"], { env: input.environment });
            child.on("error", reject);
            child.on("exit", (code) => {
              if (code === 0) resolve();
              else reject(new Error(`claude auth logout exited with code ${code ?? "unknown"}`));
            });
          }),
        catch: (cause) =>
          new ProviderSetupError({
            instanceId: input.instanceId,
            operation: "logout",
            detail: "Could not sign out of Claude.",
            cause,
          }),
      });
      const next = idleState();
      yield* SubscriptionRef.set(stateRef, next);
      yield* input.onAuthChanged.pipe(Effect.ignore);
      return next;
    },
  );

  return {
    start,
    complete,
    cancel,
    logout,
    subscribe: (_ownerSessionId: string) => SubscriptionRef.changes(stateRef),
  } satisfies ProviderAuthController;
});
