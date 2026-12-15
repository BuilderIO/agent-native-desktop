import type { GitContextResult } from "@t3tools/contracts";
import {
  gitAction,
  gitStatus,
  type GitDesktopContext,
  type GitDesktopRequest,
} from "./gitDesktopClient";

const SHARE_TTL_MS = 10 * 60_000;
const maxTextChars = 64_000;

type Shared = Extract<GitContextResult, { status: "shared" }>;

interface Share {
  readonly repoPath: string;
  readonly headSha: string;
  /** A review is the working tree as of its snapshot; any later edit ends the share. */
  readonly treeSha: string | null;
  /** A hunk or line share ends when the open selection changes; a review has none. */
  readonly selectionKey: string | null;
  readonly expiresAt: number;
  readonly result: Shared;
}

/** At most one diff is shared at a time, held only in this window's memory. */
const shares = new Map<string, Share>();
const REVOKED: GitContextResult = { status: "revoked" };

type LiveSelection = GitDesktopContext["selection"];

function selectionKey(selection: NonNullable<LiveSelection>) {
  return JSON.stringify([
    selection.kind,
    selection.repoPath,
    selection.revision.headSha,
    selection.revision.commitSha,
    selection.revision.blobSha,
    selection.filePath,
    selection.hunkHeader,
    selection.side,
    selection.startLine,
    selection.endLine,
    selection.hunkText,
  ]);
}

export function clearGitShares() {
  shares.clear();
}

/** Drops every share the live context no longer matches. Runs on each status read. */
export function reconcileGitShares(context: GitDesktopContext | null) {
  for (const [id, share] of shares) {
    if (
      context?.repository?.path !== share.repoPath ||
      (share.selectionKey !== null &&
        (!context.selection || selectionKey(context.selection) !== share.selectionKey))
    )
      shares.delete(id);
  }
}

/**
 * Records the one diff a request carries as readable by the chat it was delivered to.
 * A review also needs the revision and working tree it was captured at; without them nothing is
 * shared.
 */
export function shareGitRequest(
  conversationId: string,
  request: GitDesktopRequest,
  captured: { readonly headSha: string | null; readonly treeSha: string | null } | null,
  now = Date.now(),
) {
  shares.clear();
  const selection = request.selection;
  const review = request.review;
  const repoPath = selection?.repoPath ?? request.repoPath;
  const revisionSha = selection?.revision.headSha ?? captured?.headSha ?? null;
  const treeSha = selection ? null : (captured?.treeSha ?? null);
  if (!revisionSha || (!selection && !treeSha)) return;
  let result: Shared | null = null;
  if (request.kind !== "review-since-last-pass" && selection) {
    result = {
      status: "shared",
      kind: selection.kind,
      repository: selection.repoName.slice(0, 200),
      branch: selection.revision.branch?.slice(0, 200) ?? null,
      headSha: selection.revision.headSha,
      commitSha: selection.revision.commitSha,
      file: selection.filePath.slice(0, 1024),
      lines:
        selection.startLine === selection.endLine
          ? `${selection.startLine}`
          : `${selection.startLine}-${selection.endLine}`,
      truncated: selection.truncated || selection.hunkText.length > maxTextChars,
      text: selection.hunkText.slice(0, maxTextChars),
    };
  } else if (request.kind === "review-since-last-pass" && review && review.files.length > 0) {
    result = {
      status: "shared",
      kind: "review",
      repository: request.repoName.slice(0, 200),
      branch: null,
      headSha: revisionSha,
      commitSha: null,
      truncated: review.truncated || review.patch.length > maxTextChars,
      text: review.patch.slice(0, maxTextChars),
    };
  }
  if (!result) return;
  shares.set(conversationId, {
    repoPath,
    headSha: revisionSha,
    treeSha,
    selectionKey: selection && result.kind !== "review" ? selectionKey(selection) : null,
    expiresAt: now + SHARE_TTL_MS,
    result,
  });
}

export function dropGitShare(conversationId: string) {
  shares.delete(conversationId);
}

/**
 * Once the fork has recorded the pass, its snapshot is the review's identity. If the repository
 * moved between the snapshot and this share, the text and the identity differ: end the share.
 */
export function confirmGitReview(conversationId: string, pass: GitDesktopContext["lastPass"]) {
  const share = shares.get(conversationId);
  if (share?.treeSha && (pass?.headSha !== share.headSha || pass.treeSha !== share.treeSha))
    shares.delete(conversationId);
}

/** The shared diff while the repository, selection and revision still match; otherwise revoked. */
export async function readSharedGit(
  conversationId: string,
  now = Date.now(),
): Promise<GitContextResult> {
  const share = shares.get(conversationId);
  if (!share) return REVOKED;
  if (now > share.expiresAt) {
    shares.delete(conversationId);
    return REVOKED;
  }
  try {
    const [status, head] = await Promise.all([
      gitStatus(),
      share.treeSha ? gitAction("get_head", { tree: true }) : gitAction("get_head"),
    ]);
    reconcileGitShares(status.running ? status.bridge : null);
    // A change that landed while this read was in flight wins.
    if (shares.get(conversationId) !== share) return REVOKED;
    if (
      head.repoPath !== share.repoPath ||
      head.headSha !== share.headSha ||
      (share.treeSha !== null && head.treeSha !== share.treeSha)
    ) {
      shares.delete(conversationId);
      return REVOKED;
    }
    return share.result;
  } catch {
    shares.delete(conversationId);
    return REVOKED;
  }
}
