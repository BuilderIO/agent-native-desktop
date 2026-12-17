import type { ReviewedFailure } from "@t3tools/contracts";

// @effect-diagnostics-next-line extendsNativeError:off -- Thrown by the imperative launcher and converted to a typed result at the installer boundary.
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
]);
export function reviewedFailure(error: unknown): ReviewedFailure {
  // Native fetch and process errors can carry their OS code on a nested cause.
  for (let depth = 0; depth < 5 && error instanceof Error; depth++) {
    if (error instanceof ReviewedError) return error.failure;
    if ("code" in error && typeof error.code === "string") {
      if (error.code === "ENOSPC" || error.code === "EDQUOT") return { kind: "disk-space" };
      if (networkCodes.has(error.code)) return { kind: "network" };
    }
    error = error.cause;
  }
  return { kind: "unknown" };
}
