import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { GitDesktopContext, GitDesktopRequest, GitDesktopStatus } from "./gitDesktopClient";

const live = vi.hoisted(() => ({
  status: vi.fn(),
  action: vi.fn(),
}));
vi.mock("./gitDesktopClient", () => ({
  gitStatus: live.status,
  gitAction: live.action,
}));

import {
  clearGitShares,
  confirmGitReview,
  dropGitShare,
  readSharedGit,
  reconcileGitShares,
  shareGitRequest,
} from "./gitReviewShare";

const HEAD = "9d0aec90dd8f48d8523478e23987f69986db6bb3";
const TREE = "7e1d9c1c3d5a0b8f9e2a4c6d8f0b1a3c5e7f9a2b";
const captured = { headSha: HEAD, treeSha: TREE };
const selection = {
  kind: "hunk" as const,
  repoPath: "/work/repo",
  repoName: "repo",
  revision: { headSha: HEAD, branch: "main", commitSha: null, blobSha: "c".repeat(40) },
  filePath: "src/app.ts",
  hunkHeader: "@@ -7,7 +7,8 @@",
  side: "new" as const,
  startLine: 7,
  endLine: 14,
  hunkText: "@@ -7,7 +7,8 @@\n" + "+line\n".repeat(5000),
  truncated: false,
};
const ask: GitDesktopRequest = {
  id: "ask",
  question: "Review this hunk",
  agent: { handle: "claude", name: "Claude" },
  kind: "ask-hunk",
  createdAt: 1,
  selection,
  repoPath: "/work/repo",
  repoName: "repo",
  review: null,
};
const review: GitDesktopRequest = {
  id: "review",
  question: null,
  agent: null,
  kind: "review-since-last-pass",
  createdAt: 2,
  selection: null,
  repoPath: "/work/repo",
  repoName: "repo",
  review: {
    mode: "since-last-pass",
    note: null,
    files: [{ status: "M", path: "src/app.ts" }],
    patch: "diff --git a/src/app.ts b/src/app.ts\n+later",
    truncated: false,
  },
};

let liveContext: GitDesktopContext;
let running: boolean;
let liveHead: { repoPath: string | null; headSha: string | null; treeSha?: string | null };

function context(over: Partial<GitDesktopContext> = {}): GitDesktopContext {
  return {
    app: { name: "Agent Native Git", version: "1" },
    repository: { path: "/work/repo", name: "repo" },
    selection,
    pendingRequests: 0,
    findingCount: 0,
    lastPass: null,
    ...over,
  };
}

beforeEach(() => {
  clearGitShares();
  liveContext = context();
  running = true;
  liveHead = { repoPath: "/work/repo", headSha: HEAD, treeSha: TREE };
  live.status.mockImplementation(
    async () => ({ running, bridge: running ? liveContext : null }) as GitDesktopStatus,
  );
  live.action.mockImplementation(async () => liveHead);
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("readSharedGit", () => {
  it("returns the full shared hunk while repository, selection and revision still match", async () => {
    shareGitRequest("git:ask", ask, null);
    const result = await readSharedGit("git:ask");
    expect(result).toMatchObject({
      status: "shared",
      kind: "hunk",
      repository: "repo",
      file: "src/app.ts",
      lines: "7-14",
      headSha: HEAD,
    });
    // The mention text is capped at 8,000 characters; the shared diff is not.
    expect(result.status === "shared" && result.text.length).toBeGreaterThan(8_000);
    expect(live.action).toHaveBeenCalledWith("get_head");
  });

  it("shares only the diff it was handed, to the conversation it was handed to", async () => {
    shareGitRequest("git:ask", ask, null);
    expect(await readSharedGit("git:other")).toEqual({ status: "revoked" });
    expect(live.status).not.toHaveBeenCalled();
    expect(await readSharedGit("git:ask")).toMatchObject({ status: "shared" });
  });

  it.each([
    [
      "the repository changes",
      () => (liveContext = context({ repository: { path: "/x", name: "x" } })),
    ],
    [
      "the selection changes",
      () => (liveContext = context({ selection: { ...selection, endLine: 20 } })),
    ],
    [
      "the selection is replaced by another file",
      () => (liveContext = context({ selection: { ...selection, filePath: "src/other.ts" } })),
    ],
    [
      "the file object changes even when the hunk text stays the same",
      () =>
        (liveContext = context({
          selection: { ...selection, revision: { ...selection.revision, blobSha: "d".repeat(40) } },
        })),
    ],
    [
      "the revision changes",
      () => (liveHead = { repoPath: "/work/repo", headSha: "b".repeat(40) }),
    ],
    [
      "the repository has no readable revision",
      () => (liveHead = { repoPath: "/work/repo", headSha: null }),
    ],
    ["the app closes", () => (running = false)],
    ["the app cannot be read", () => live.status.mockRejectedValue(new Error("gone"))],
  ])("revokes for good when %s", async (_name, change) => {
    shareGitRequest("git:ask", ask, null);
    expect(await readSharedGit("git:ask")).toMatchObject({ status: "shared" });
    change();
    expect(await readSharedGit("git:ask")).toEqual({ status: "revoked" });
    // Going back to what was shared does not bring the share back.
    liveContext = context();
    liveHead = { repoPath: "/work/repo", headSha: HEAD };
    running = true;
    live.status.mockImplementation(
      async () => ({ running, bridge: liveContext }) as GitDesktopStatus,
    );
    expect(await readSharedGit("git:ask")).toEqual({ status: "revoked" });
  });

  it("revokes immediately on close, on a newer share, and after ten minutes", async () => {
    shareGitRequest("git:ask", ask, null, 1_000);
    expect(await readSharedGit("git:ask", 1_000 + 9 * 60_000)).toMatchObject({ status: "shared" });
    expect(await readSharedGit("git:ask", 1_000 + 10 * 60_000 + 1)).toEqual({ status: "revoked" });

    shareGitRequest("git:ask", ask, null);
    shareGitRequest("git:next", ask, null);
    expect(await readSharedGit("git:ask")).toEqual({ status: "revoked" });
    expect(await readSharedGit("git:next")).toMatchObject({ status: "shared" });

    clearGitShares();
    expect(await readSharedGit("git:next")).toEqual({ status: "revoked" });

    shareGitRequest("git:ask", ask, null);
    dropGitShare("git:ask");
    expect(await readSharedGit("git:ask")).toEqual({ status: "revoked" });
  });

  it("lets a change that lands during a read win", async () => {
    shareGitRequest("git:ask", ask, null);
    let release!: () => void;
    live.status.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ running, bridge: liveContext } as GitDesktopStatus);
        }),
    );
    const pending = readSharedGit("git:ask");
    await vi.waitFor(() => expect(live.status).toHaveBeenCalled());
    clearGitShares();
    release();
    expect(await pending).toEqual({ status: "revoked" });
  });

  it("asks for the working tree only when the share is a review", async () => {
    shareGitRequest("git:ask", ask, null);
    await readSharedGit("git:ask");
    expect(live.action).toHaveBeenLastCalledWith("get_head");
    shareGitRequest("git:review", review, captured);
    await readSharedGit("git:review");
    expect(live.action).toHaveBeenLastCalledWith("get_head", { tree: true });
  });

  it("shares a review only against the revision and tree it was captured at", async () => {
    shareGitRequest("git:review", review, null);
    expect(await readSharedGit("git:review")).toEqual({ status: "revoked" });
    shareGitRequest("git:review", review, { headSha: HEAD, treeSha: null });
    expect(await readSharedGit("git:review")).toEqual({ status: "revoked" });
    shareGitRequest("git:review", review, { headSha: null, treeSha: TREE });
    expect(await readSharedGit("git:review")).toEqual({ status: "revoked" });

    shareGitRequest("git:review", review, captured);
    liveContext = context({ selection: null });
    expect(await readSharedGit("git:review")).toMatchObject({
      status: "shared",
      kind: "review",
      text: expect.stringContaining("+later"),
    });
    liveHead = { repoPath: "/work/repo", headSha: "c".repeat(40), treeSha: TREE };
    expect(await readSharedGit("git:review")).toEqual({ status: "revoked" });
  });

  it("ends a review share when the working tree changes after it was sent", async () => {
    shareGitRequest("git:review", review, captured);
    liveContext = context({ selection: null });
    expect(await readSharedGit("git:review")).toMatchObject({ status: "shared" });
    liveHead = { repoPath: "/work/repo", headSha: HEAD, treeSha: "d".repeat(40) };
    expect(await readSharedGit("git:review")).toEqual({ status: "revoked" });
    // Undoing the edit does not bring the old diff back.
    liveHead = { repoPath: "/work/repo", headSha: HEAD, treeSha: TREE };
    expect(await readSharedGit("git:review")).toEqual({ status: "revoked" });

    shareGitRequest("git:review", review, captured);
    liveHead = { repoPath: "/work/repo", headSha: HEAD, treeSha: null };
    expect(await readSharedGit("git:review")).toEqual({ status: "revoked" });
  });

  it("ends a hunk share when the working tree edits the shared hunk's text", async () => {
    shareGitRequest("git:ask", ask, null);
    liveContext = context({
      selection: { ...selection, hunkText: `${selection.hunkText}+edit\n` },
    });
    expect(await readSharedGit("git:ask")).toEqual({ status: "revoked" });
  });

  it("keeps a review only if the recorded pass is the snapshot it was shared from", async () => {
    const pass = { headSha: HEAD, treeSha: TREE, at: 9 };
    shareGitRequest("git:review", review, captured);
    liveContext = context({ selection: null });
    confirmGitReview("git:review", pass);
    expect(await readSharedGit("git:review")).toMatchObject({ status: "shared" });

    // A commit or edit landed between the snapshot and the share, or the pass was not recorded.
    for (const recorded of [
      { ...pass, headSha: "e".repeat(40) },
      { ...pass, treeSha: "f".repeat(40) },
      null,
    ]) {
      shareGitRequest("git:review", review, captured);
      confirmGitReview("git:review", recorded);
      expect(await readSharedGit("git:review")).toEqual({ status: "revoked" });
    }

    // Confirming never revives a share or touches another conversation's.
    confirmGitReview("git:review", pass);
    shareGitRequest("git:ask", ask, null);
    confirmGitReview("git:ask", null);
    liveContext = context();
    expect(await readSharedGit("git:ask")).toMatchObject({ status: "shared" });
  });

  it("revokes a share whose selection or revision changed while the chat was still being opened", async () => {
    // The poll does not run during delivery, so only the read itself can notice.
    shareGitRequest("git:ask", ask, null);
    liveContext = context({ selection: { ...selection, startLine: 1 } });
    expect(await readSharedGit("git:ask")).toEqual({ status: "revoked" });

    shareGitRequest("git:ask", ask, null);
    liveHead = { repoPath: "/work/repo", headSha: "b".repeat(40), treeSha: TREE };
    expect(await readSharedGit("git:ask")).toEqual({ status: "revoked" });

    // The next request's share withdraws the previous chat's before that chat is bound.
    liveContext = context();
    liveHead = { repoPath: "/work/repo", headSha: HEAD, treeSha: TREE };
    shareGitRequest("git:first", ask, null);
    shareGitRequest("git:second", ask, null);
    expect(await readSharedGit("git:first")).toEqual({ status: "revoked" });
    expect(await readSharedGit("git:second")).toMatchObject({ status: "shared" });
  });
});

describe("reconcileGitShares", () => {
  it("drops a share as soon as a status read shows another repository or selection", async () => {
    shareGitRequest("git:ask", ask, null);
    reconcileGitShares(context());
    expect(await readSharedGit("git:ask")).toMatchObject({ status: "shared" });
    reconcileGitShares(context({ selection: { ...selection, startLine: 1 } }));
    expect(await readSharedGit("git:ask")).toEqual({ status: "revoked" });

    shareGitRequest("git:ask", ask, null);
    reconcileGitShares(null);
    expect(await readSharedGit("git:ask")).toEqual({ status: "revoked" });
  });
});
