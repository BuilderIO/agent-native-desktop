import type { ReviewedFailure } from "@t3tools/contracts/reviewedMods";

/**
 * Which tool step stopped and how, recorded where the process runner knows it. It travels beside
 * the error, not inside it, so wrapping an error with a cause never hides it and never changes
 * the error's own class, which the installer branches on.
 */
export type FailureEvidence = Pick<ReviewedFailure, "stage" | "cause">;
const evidence = new WeakMap<Error, FailureEvidence>();
export function withFailureEvidence<E extends Error>(error: E, found: FailureEvidence): E {
  if (found.stage || found.cause) evidence.set(error, found);
  return error;
}

// oxlint-disable-next-line effecttsgo/extends-native-error -- Thrown by the imperative launcher and converted to a typed result at the installer boundary.
export class ReviewedError extends Error {
  readonly failure: ReviewedFailure;
  constructor(kind: ReviewedFailure["kind"], message: string, options?: ErrorOptions) {
    super(message, options);
    this.failure = { kind };
  }
}

const blocked = {
  "blocked-preview": "Keep or discard your preview before changing mods.",
  "operation-unavailable": "This change can no longer be undone.",
  "stale-revision": "This update is no longer available. Refresh the catalog.",
  "deletion-prevented": "This update would delete a file. Your current version was kept.",
  "no-change": "No source changes found.",
} as const satisfies Partial<Record<ReviewedFailure["kind"], string>>;

export function reviewedBlock(kind: keyof typeof blocked, options?: ErrorOptions) {
  return new ReviewedError(kind, blocked[kind], options);
}

const networkCodes = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "ENOTFOUND",
  "ENETUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
]);
export function reviewedFailure(error: unknown): ReviewedFailure {
  // Native fetch and process errors can carry their OS code on a nested cause. A specific reason
  // anywhere in the chain wins over the step that happened to be running.
  let found: FailureEvidence | undefined;
  for (let depth = 0; depth < 5 && error instanceof Error; depth++) {
    if (error instanceof ReviewedError) return error.failure;
    found ??= evidence.get(error);
    // Only a download's own time limit ends this way. A stopped build or a cancel does not.
    if (error.name === "TimeoutError") return { kind: "network", ...found };
    if ("code" in error && typeof error.code === "string") {
      if (error.code === "ENOSPC" || error.code === "EDQUOT")
        return { kind: "disk-space", ...found };
      if (networkCodes.has(error.code)) return { kind: "network", ...found };
    }
    error = error.cause;
  }
  return { kind: "unknown", ...found };
}
